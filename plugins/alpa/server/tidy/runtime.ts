import { setImmediate } from "node:timers/promises";
import type { Overview } from "../../shared/tidy/contracts.js";
import { IMPORT_KEY, importMetadataSchema } from "../../shared/import/contracts.js";
import { forgetImported, isImporting } from "../import/for-tidy.js";
import type { CliHomes } from "../import/sessions.js";
import { clearHistory, findWritten, giveSpaceBack } from "./database.js";
import { describe, readContext, type Context } from "./facts.js";
import type { StoredAgent, TidyHost } from "./host.js";
import { judge, type Verdict } from "./judge.js";
import { deleteSessions, isInUse, sessionsInUse, sessionsOf } from "./sessions.js";
import type { TidyStore } from "./store.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** As long as Paseo keeps an idle runtime: until then, its parent may still write to it at once. */
export const ARCHIVE_AFTER_MS = 60 * MINUTE_MS;
/** The daemon's own start comes first. */
const FIRST_PASS_MS = 3 * MINUTE_MS;
/** Time to take back a shorter delay chosen by mistake. */
const SETTINGS_PASS_MS = MINUTE_MS;
/** The longest `setTimeout` takes. */
const LONGEST_WAIT_MS = 2 ** 31 - 1;
/** A CLI that refuses to delete a session is asked again by the next passes, not for ever. */
const SESSION_TRIES = 5;
const SHOWN = 100;

interface TidyDeps {
  host(): TidyHost;
  store: TidyStore;
  /** Paseo's own folder. */
  home: string;
  cliHomes: CliHomes;
  /** In days; 0 is never. */
  readDeleteAfter(): Promise<number>;
  /** Whether something the user has to see first keeps all as it is. */
  isHeld(): Promise<boolean>;
  /** Lets go of the images a deleted conversation showed. Answers the bytes given back. */
  forgetImages(agentId: string): Promise<number>;
  now(): number;
}

interface Survey {
  records: Map<string, StoredAgent>;
  context: Context;
  verdict: Verdict;
}

/**
 * Puts finished subagents and scheduled runs away, then deletes them. Nothing polls: whatever
 * happens in a conversation asks for a pass once its delay is over, and a pass asks for the next.
 */
export class TidyRuntime {
  private timer: NodeJS.Timeout | null = null;
  private wakeAt = Infinity;
  private working: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly deps: TidyDeps) {}

  started(): void {
    this.wakeIn(FIRST_PASS_MS);
  }

  /** A conversation was made, or ended a turn. */
  touched(): void {
    this.wakeIn(ARCHIVE_AFTER_MS);
  }

  /** The user, or Paseo, put one away. */
  async archived(): Promise<void> {
    const days = await this.deps.readDeleteAfter();
    if (days > 0) this.wakeIn(days * DAY_MS);
  }

  settingsChanged(): void {
    this.wakeIn(SETTINGS_PASS_MS);
  }

  /** Its session was there before Paseo: it is the user's. */
  async openedForeign(agentId: string): Promise<void> {
    await this.deps.store.change((state) => {
      state.foreign[agentId] = this.deps.now();
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.working;
  }

  async restore(agentId: string): Promise<void> {
    await this.deps.host().restore(agentId);
    // Told apart from one its parent wrote to again by the turn it is still at.
    await this.settleRestored();
  }

  async look(): Promise<Overview> {
    const { records, verdict } = await this.survey();
    const state = await this.deps.store.read();
    const archived = Object.keys(state.archived).flatMap((agentId) => {
      const record = records.get(agentId);
      if (!record?.archivedAt) return [];
      return {
        agentId,
        title: record.title ?? null,
        archivedAt: Date.parse(record.archivedAt),
        deletesAt: verdict.deletesAt.get(agentId) ?? null,
      };
    });
    archived.sort((a, b) => b.archivedAt - a.archivedAt);
    const dates = [...verdict.deletesAt.values()];
    return {
      archived: archived.slice(0, SHOWN),
      coming:
        dates.length === 0
          ? null
          : { chats: dates.length, at: dates.reduce((first, at) => Math.min(first, at)) },
      last: state.last,
      total: state.total,
    };
  }

  /** One pass, after the one at work. */
  pass(): Promise<void> {
    this.working = this.working.then(() => this.tidy());
    return this.working;
  }

  private wakeIn(delay: number): void {
    const at = this.deps.now() + delay;
    if (this.stopped || at >= this.wakeAt) return;
    if (this.timer) clearTimeout(this.timer);
    this.wakeAt = at;
    this.timer = setTimeout(
      () => {
        this.wakeAt = Infinity;
        this.timer = null;
        this.pass().catch((error: unknown) => {
          console.warn("[tidy] a pass stopped before its end", error);
          this.wakeIn(ARCHIVE_AFTER_MS);
        });
      },
      Math.min(delay, LONGEST_WAIT_MS),
    );
    this.timer.unref();
  }

  private async survey(): Promise<Survey> {
    const host = this.deps.host();
    const [records, state, days] = await Promise.all([
      host.records(),
      this.deps.store.read(),
      this.deps.readDeleteAfter(),
    ]);
    const context = await readContext(host, records, this.deps.home, state);
    const verdict = judge(
      records.map((record) => describe(record, context, host.isWorking)),
      {
        now: this.deps.now(),
        archiveAfter: ARCHIVE_AFTER_MS,
        deleteAfter: days > 0 ? days * DAY_MS : null,
      },
    );
    return { records: new Map(records.map((record) => [record.id, record])), context, verdict };
  }

  /** Those that are back in the list: kept if the user brought them, forgotten if a turn did. */
  private async settleRestored(): Promise<void> {
    const records = new Map((await this.deps.host().records()).map((one) => [one.id, one]));
    const state = await this.deps.store.read();
    const back = Object.keys(state.archived).filter((id) => !records.get(id)?.archivedAt);
    const left = Object.keys(state.kept).filter((id) => {
      const record = records.get(id);
      return !record || (record.lastSettledTurnId ?? null) !== state.kept[id]?.turn;
    });
    const old = Object.entries(state.foreign)
      // A session being opened has no record yet.
      .filter(([id, at]) => !records.has(id) && this.deps.now() - at > DAY_MS)
      .map(([id]) => id);
    if (back.length + left.length + old.length === 0) return;
    await this.deps.store.change(({ archived, kept, foreign }) => {
      for (const id of left) delete kept[id];
      for (const id of old) delete foreign[id];
      for (const id of back) {
        const turn = archived[id]?.turn ?? null;
        delete archived[id];
        if ((records.get(id)?.lastSettledTurnId ?? null) === turn && records.has(id)) {
          kept[id] = { turn };
        }
      }
    });
  }

  private async tidy(): Promise<void> {
    // The end of an import asks for a pass itself.
    if (this.stopped || isImporting()) return;
    if (await this.deps.isHeld()) {
      this.wakeIn(ARCHIVE_AFTER_MS);
      return;
    }
    await this.settleRestored();
    const survey = await this.survey();
    const { verdict } = survey;
    let archived = 0;
    for (const id of verdict.archive) {
      if (this.stopped || isImporting()) return;
      if (await this.archiveOne(id, survey)) archived += 1;
    }
    let deleted = 0;
    let imageBytes = 0;
    for (const id of verdict.delete) {
      if (this.stopped || isImporting()) break;
      if (await this.deleteOne(id, survey)) {
        deleted += 1;
        imageBytes += await this.deps.forgetImages(id).catch((error: unknown) => {
          // The next start of the daemon lets go of them.
          console.warn("[tidy] a conversation's images stay for now", error);
          return 0;
        });
      }
      await setImmediate();
    }
    await this.finishDeleting(deleted, imageBytes);
    if (verdict.nextAt !== null) this.wakeIn(verdict.nextAt - this.deps.now());
    if (archived > 0) await this.archived();
  }

  /**
   * Whether it is still as it was judged. True for as long as the caller has the agent to itself:
   * a message that comes meanwhile waits for its turn.
   */
  private async isUnchanged(id: string, { records, context }: Survey): Promise<boolean> {
    const host = this.deps.host();
    const [judged, record] = [records.get(id), await host.record(id)];
    if (!judged || !record) return false;
    if (record.updatedAt !== judged.updatedAt || record.archivedAt !== judged.archivedAt) {
      return false;
    }
    const written = findWritten(host.database, id);
    return !describe(record, { ...context, written }, host.isWorking).keep;
  }

  private archiveOne(id: string, survey: Survey): Promise<boolean> {
    const host = this.deps.host();
    return host.exclusive(id, async () => {
      if (!(await this.isUnchanged(id, survey))) return false;
      // Paseo would put away with it a child that started, or stayed, since.
      const hasChild = (await host.records()).some(
        ({ labels, archivedAt }) => labels["paseo.parent-agent-id"] === id && !archivedAt,
      );
      if (hasChild) return false;
      const turn = survey.records.get(id)?.lastSettledTurnId ?? null;
      await this.deps.store.change((state) => {
        state.archived[id] = { turn };
      });
      await host.archive(id);
      return true;
    });
  }

  private deleteOne(id: string, survey: Survey): Promise<boolean> {
    const host = this.deps.host();
    const { store } = this.deps;
    return host.exclusive(id, async () => {
      // Open: someone is reading it.
      if (host.isBusy(id) || !(await this.isUnchanged(id, survey))) return false;
      const record = survey.records.get(id)!;
      await store.change((state) => {
        if (state.foreign[id] === undefined) {
          state.sessions.push(...sessionsOf(record));
        }
      });
      await clearHistory(host.database, id);
      await host.removeStored(id);
      await store.change((state) => {
        delete state.archived[id];
        delete state.foreign[id];
      });
      const imported = importMetadataSchema.safeParse(record.metadata[IMPORT_KEY]).data;
      if (imported) await forgetImported(imported.id);
      if (record.workspaceId) await this.removeEmptyWorkspace(record.workspaceId);
      return true;
    });
  }

  /** The one a scheduled run had to itself. A worktree's keeps the way back to its commits. */
  private async removeEmptyWorkspace(workspaceId: string): Promise<void> {
    const host = this.deps.host();
    const workspace = (await host.workspaces()).find((one) => one.workspaceId === workspaceId);
    if (!workspace?.archivedAt || workspace.kind === "worktree" || workspace.pinnedAt) return;
    await host.removeWorkspace(workspaceId);
  }

  /** The sessions of what is gone, those of an earlier pass included, then the space. */
  private async finishDeleting(chats: number, imageBytes: number): Promise<void> {
    const { store, cliHomes } = this.deps;
    const host = this.deps.host();
    const { sessions } = await store.read();
    if (chats === 0 && sessions.length === 0) return;
    const used = sessionsInUse(await host.records(), cliHomes);
    const ours = sessions.filter((session) => !isInUse(used, session));
    const { bytes: freed, left } = await deleteSessions(ours, cliHomes, (ids) =>
      host.deleteSessions("codex", ids),
    );
    const bytes = imageBytes + freed + (await giveSpaceBack(host.database));
    const again = left
      .map(({ provider, id, tries }) => ({ provider, id, tries: tries + 1 }))
      .filter(({ tries }) => tries < SESSION_TRIES);
    await store.change((state) => {
      state.sessions = again;
      state.total.chats += chats;
      state.total.bytes += bytes;
      if (chats > 0) state.last = { at: this.deps.now(), chats, bytes };
    });
  }
}
