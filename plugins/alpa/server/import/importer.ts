import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import { gzip } from "node:zlib";
import { ACCOUNT_KEY } from "../../shared/accounts/contracts.js";
import { AUTO_KEY } from "../../shared/decisions/contracts.js";
import {
  IMPORT_KEY,
  IMPORT_ROW,
  importMetadataSchema,
  type FoundFile,
  type FoundRoom,
  type ImportMetadata,
  type ImportRow,
  type Look,
  type Run,
} from "../../shared/import/contracts.js";
import { REVIEW_KEY } from "../../shared/review/contracts.js";
import { DRAFT_KEY } from "../../shared/switch/contracts.js";
import type { Account } from "../accounts/store.js";
import { withFiles } from "../switch/words.js";
import { clearHistory, giveSpaceBack } from "../tidy/database.js";
import type { Database } from "../tidy/host.js";
import { A1paMissingError, A1paOutdatedError, type ExportRequest } from "./a1pa.js";
import { listUnmatchedAccounts, matchAccounts } from "./account-match.js";
import { chatConfig, type ProviderEntry } from "./catalog.js";
import { readMessages, type Conversation, type Header } from "./format.js";
import type { ImportedRooms } from "../rooms/for-import.js";
import type { AgentRecord, ImportHost } from "./host.js";
import { IMAGE_FOLDER, ImageCopies } from "./images.js";
import { Ledger, type KnownChat } from "./ledger.js";
import {
  agentIdOf,
  describeProjects,
  listLeftOut,
  planImport,
  toImport,
  workspaceIdOf,
  type Plan,
  type PlannedChat,
} from "./plan.js";
import { findProjectFiles, removeProjectFiles, writeProjectFiles } from "./project-files.js";
import { requireRoom, type Need } from "./room.js";
import { describeRooms, importRoom, removeRooms } from "./rooms.js";
import {
  findSessions,
  indexSessions,
  sessionNeed,
  type CliHomes,
  type SessionIndex,
} from "./sessions.js";
import { HistoryWriter, type Entry } from "./timeline.js";
import { ARCHIVED_CHAT, OPEN_CHAT } from "./tool-calls.js";
import {
  describeTimers,
  importTimers,
  planTimers,
  removeTimers,
  type PlannedTimer,
} from "./timers.js";

const PARENT_LABEL = "paseo.parent-agent-id";
/** Rows committed together: a few milliseconds, and the daemon answers its apps in between. */
const ROWS = 100;
/** What a1pa writes for us at a time, in pages of its journals: some 20 MB on the disk. */
const BATCH_PAGES = 50_000;
const BATCH_CHATS = 100;

const IDLE: Run = {
  phase: "idle",
  done: 0,
  total: 0,
  messages: 0,
  title: null,
  error: null,
  interrupted: false,
};

/** What a message takes in `paseo.db`, over rather than under: 1,200 as measured. */
const PAGE_BYTES = 2_000;

interface ImporterDeps {
  host(): ImportHost;
  exportFromA1pa(request: ExportRequest): Promise<Header>;
  accounts(): Promise<readonly Account[]>;
  /** Paseo's own folder. */
  home: string;
  cliHomes: CliHomes;
  /** `paseo.db`; none where the daemon does not lend it. */
  database?(): Database | null;
  /** Rooms of this plugin's own; none where it does not run. */
  rooms?(): ImportedRooms | null;
  now(): number;
}

/** What an import is asked to bring. */
export interface ImportRequest {
  /** The chats left out, by their a1pa id. */
  except: readonly string[];
  /** The projects that get a `paseo.json`. */
  files?: readonly string[];
  /** The work itself moves here, and a1pa stops: `switch`. */
  move?: Move;
}

export interface Move {
  /** The accounts here, by a1pa's ids: its own folders, adopted. */
  accounts: ReadonlyMap<string, string>;
  /** a1pa has let go: what it holds changes no more, and what is here is made the same. */
  isFinal: boolean;
}

/** The key of the project these agents are in, for its room. */
type ProjectKeyOf = (agentIds: readonly string[]) => Promise<string | null>;

interface Found {
  header: Header;
  plan: Plan;
}

type Catalog = readonly ProviderEntry[];

interface ChatContext {
  /** The file of its messages, and the pages it holds. */
  source: string;
  pages: number;
  images: ImageCopies;
  catalog: Catalog;
  /** The accounts here of a1pa's, by their ids there. */
  accounts: ReadonlyMap<string, string>;
  /** What was pending in a1pa goes on here: nothing of it is told as left there. */
  isMove: boolean;
  /** Where a1pa keeps the files joined to a message. */
  files: string;
  /** Whether a1pa reviews the work of a chat that says nothing of it. */
  reviews: boolean;
}

export class Importer {
  private readonly directory: string;
  private readonly listeners = new Set<(run: Run) => void>();
  private readonly ledger: Promise<Ledger>;
  private run: Run = IDLE;
  private abort: AbortController | null = null;
  private working: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ImporterDeps) {
    this.directory = path.join(deps.home, "alpa", "import");
    this.ledger = Ledger.open(this.directory);
    // Read here only to be told; each use of it meets the same failure.
    this.ledger.then(
      ({ unfinished }) => this.tell({ interrupted: unfinished !== null }),
      (error: unknown) => console.warn("[import] its ledger could not be opened", error),
    );
  }

  get isBusy(): boolean {
    return this.run.phase !== "idle";
  }

  /** Deleted here since: a later import leaves it out. */
  async forgetDeleted(id: string): Promise<void> {
    const ledger = await this.ledger;
    if (ledger.chat(id)) await ledger.add({ t: "removed", id });
  }

  follow(listener: (run: Run) => void): () => void {
    this.listeners.add(listener);
    listener(this.run);
    return () => this.listeners.delete(listener);
  }

  async look(catalog: Catalog): Promise<Look> {
    const folder = path.join(this.directory, `look-${this.deps.now()}`);
    try {
      const signal = AbortSignal.timeout(120_000);
      const index = await indexSessions(this.deps.cliHomes);
      const { header, plan } = await this.find({ folder, chats: [], signal }, index);
      const ledger = await this.ledger;
      const continued = await this.continued(ledger);
      const timers = planTimers(header, plan, catalog, homedir());
      const around = await this.lookAround(header, plan);
      return {
        state: "found",
        found: {
          projects: describeProjects(header, plan, ledger, continued),
          timers: await describeTimers(timers, ledger, this.deps.host()),
          left: [
            ...listUnmatchedAccounts(
              header,
              plan.chats.map(({ chat }) => chat),
              matchAccounts(header, await this.deps.accounts()),
            ),
            ...listLeftOut(header, plan),
          ],
          ...around,
          keptIn: path.join(this.directory, "kept"),
          imported: ledger.chatIds().length,
        },
      };
    } catch (error) {
      if (error instanceof A1paMissingError) return { state: "missing" };
      if (error instanceof A1paOutdatedError) return { state: "outdated" };
      return { state: "failed", message: error instanceof Error ? error.message : String(error) };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** Starts an import, or goes on with one that was cut. */
  async start(
    { except, files = [], move }: ImportRequest,
    catalog: Catalog,
    projectKeyOf: ProjectKeyOf = async () => null,
  ): Promise<void> {
    this.begin("running", async (signal) => {
      const ledger = await this.ledger;
      await ledger.add({ t: "start", except: [...except], files: [...files] });
      await this.importAll(ledger, new Set(except), { catalog, projectKeyOf, signal, move });
      if (signal.aborted) return;
      await writeProjectFiles(files, ledger);
      // Stopped by the user, it is still to finish; what is here stays.
      await ledger.add({ t: "end" });
    });
  }

  /** Goes on with an import that was cut, as it was asked. */
  async goOn(catalog: Catalog, projectKeyOf?: ProjectKeyOf): Promise<void> {
    const { unfinished } = await this.ledger;
    if (unfinished && this.run.phase === "idle")
      await this.start(unfinished, catalog, projectKeyOf);
  }

  async stop(): Promise<void> {
    if (this.run.phase === "running") this.tell({ phase: "stopping" });
    this.abort?.abort();
    await this.working;
  }

  /** How the import at work ended; the last one, when none is. */
  async settled(): Promise<Run> {
    await this.working;
    return this.run;
  }

  /** What a1pa holds now, no message read. */
  async read(catalog: Catalog = []): Promise<Found & { ledger: Ledger; timers: PlannedTimer[] }> {
    const folder = path.join(this.directory, `read-${this.deps.now()}`);
    try {
      const index = await indexSessions(this.deps.cliHomes);
      const signal = AbortSignal.timeout(120_000);
      const found = await this.find({ folder, chats: [], signal }, index);
      const timers = planTimers(found.header, found.plan, catalog, homedir());
      return { ...found, ledger: await this.ledger, timers };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /**
   * What a move writes, by folder: the messages that are not here yet, and the sessions of the
   * chats that go on at once. Those of the others are copied one at a time, as each is opened.
   */
  async needs(plan: Plan, goOn: (chat: Conversation) => boolean): Promise<Need[]> {
    const ledger = await this.ledger;
    const index = await indexSessions(this.deps.cliHomes);
    const pages = plan.chats.reduce(
      (sum, { chat }) => sum + Math.max(0, (chat.pages ?? 0) - (ledger.chat(chat.id)?.pages ?? 0)),
      0,
    );
    const sessions = plan.chats.flatMap(({ chat, session }) =>
      session && goOn(chat) ? [sessionNeed(session, this.deps.cliHomes, index)] : [],
    );
    return [
      { folder: this.deps.home, bytes: pages * PAGE_BYTES },
      ...(await Promise.all(sessions)),
    ];
  }

  /** What is around the chats: their projects' files, and the rooms. */
  async lookAround(
    header: Header,
    plan: Plan,
  ): Promise<{ files: FoundFile[]; rooms: FoundRoom[] }> {
    const ledger = await this.ledger;
    const rooms = this.deps.rooms?.();
    return {
      files: await findProjectFiles(header, ledger),
      rooms: rooms ? await describeRooms(plan.rooms, ledger, rooms) : [],
    };
  }

  /** By a1pa's ids, the chats gone on with here. */
  async continuedChats(): Promise<Set<string>> {
    return this.continued(await this.ledger);
  }

  /** The chats that came from a1pa, by their ids there, and where the history of each ended then. */
  async chats(): Promise<Map<string, number>> {
    const ledger = await this.ledger;
    return new Map(ledger.chatIds().map((id) => [id, ledger.chat(id)?.seq ?? 0]));
  }

  /** The schedules that came from a1pa, by the key of what each was there. */
  async schedules(): Promise<Map<string, string>> {
    const ledger = await this.ledger;
    return new Map(
      ledger.timerKeys().flatMap((key) => {
        const id = ledger.schedule(key);
        return id ? [[id, key] as const] : [];
      }),
    );
  }

  async undo(): Promise<void> {
    this.begin("undoing", async () => this.undoAll(await this.ledger));
  }

  private begin(phase: "running" | "undoing", work: (signal: AbortSignal) => Promise<void>): void {
    if (this.run.phase !== "idle") throw new Error("An import is at work already");
    this.abort = new AbortController();
    this.tell({ ...IDLE, phase });
    this.working = this.finish(work, this.abort.signal);
  }

  private async finish(
    work: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    let failure: string | null = null;
    try {
      await work(signal);
    } catch (error) {
      if (!signal.aborted) {
        console.warn("[import] stopped before its end", error);
        failure = error instanceof Error ? error.message : String(error);
      }
    }
    const interrupted = await this.ledger.then(
      ({ unfinished }) => unfinished !== null,
      () => false,
    );
    this.abort = null;
    this.tell({ phase: "idle", title: null, error: failure, interrupted });
  }

  private tell(change: Partial<Run>): void {
    this.run = { ...this.run, ...change };
    for (const listener of this.listeners) listener(this.run);
  }

  private async find(request: ExportRequest, index: SessionIndex): Promise<Found> {
    const header = await this.deps.exportFromA1pa(request);
    const sessions = await findSessions(header, index, this.deps.cliHomes);
    return { header, plan: planImport(header, sessions) };
  }

  /** The chats gone on with here since they were brought: they are the user's now. */
  private async continued(ledger: Ledger): Promise<Set<string>> {
    const continued = new Set<string>();
    for (const id of ledger.chatIds()) {
      const agentId = agentIdOf(id);
      const record = await this.deps.host().record(agentId);
      if (record && (await this.isUsers(ledger, id, record))) continued.add(id);
    }
    return continued;
  }

  /** What it answers holds for as long as the caller has the agent to itself (`exclusive`). */
  private async isUsers(ledger: Ledger, id: string, record: AgentRecord): Promise<boolean> {
    const host = this.deps.host();
    const agentId = agentIdOf(id);
    const imported = importMetadataSchema.safeParse(record.metadata[IMPORT_KEY]);
    // Opened for a message that is not in the history yet.
    if (host.isBusy(agentId) || (imported.success && imported.data.first === "done")) return true;
    const head = await host.head(agentId);
    return head !== ledger.settle(id, head)?.seq;
  }

  private async importAll(
    ledger: Ledger,
    except: ReadonlySet<string>,
    context: { catalog: Catalog; projectKeyOf: ProjectKeyOf; signal: AbortSignal; move?: Move },
  ): Promise<void> {
    const { catalog, projectKeyOf, signal, move } = context;
    const folder = path.join(this.directory, "export");
    try {
      await rm(folder, { recursive: true, force: true });
      const index = await indexSessions(this.deps.cliHomes);
      const { header, plan } = await this.find({ folder, chats: [], signal }, index);
      const chats = toImport(plan, ledger, except);
      this.tell({ total: chats.length });
      const images = new ImageCopies(header.files, path.join(this.deps.home, "uploads"));
      const accounts = move?.accounts ?? matchAccounts(header, await this.deps.accounts());
      const isMove = move !== undefined;
      for (const batch of batches(chats)) {
        if (signal.aborted) return;
        await requireRoom([{ folder: this.deps.home, bytes: 0 }]);
        await this.importBatch(ledger, batch, {
          folder,
          images,
          index,
          catalog,
          accounts,
          isMove,
          files: header.files,
          reviews: header.settings.review === true,
          signal,
        });
      }
      if (signal.aborted) return;
      if (move?.isFinal) {
        const { files, settings } = header;
        const reviews = settings.review === true;
        await this.matchRest(ledger, plan, { images, catalog, accounts, isMove, files, reviews });
        // Made anew, as they stand now; one resumed here before is at work and stays.
        const schedules = await removeTimers(ledger, this.deps.host());
        await ledger.add({ ...NOTHING_FORGOTTEN, schedules });
      }
      // A move brings them once a1pa runs them no more.
      if (!move || move.isFinal) {
        const timers = planTimers(header, plan, catalog, homedir());
        await importTimers(timers, ledger, this.deps.host());
      }
      await this.keepRooms(ledger, folder, plan, {
        projectKeyOf,
        signal,
        isFinal: move?.isFinal === true,
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /** The chats with no new message: their title, their draft, their place may have changed. */
  private async matchRest(
    ledger: Ledger,
    plan: Plan,
    context: Omit<ChatContext, "source" | "pages">,
  ): Promise<void> {
    const host = this.deps.host();
    const there = new Set(plan.chats.map(({ chat }) => chat.id));
    for (const id of ledger.chatIds()) {
      if (there.has(id)) continue;
      // In a1pa's trash since: gone here too, unless the user went on with it.
      if (await this.undoChat(ledger, id)) await ledger.add({ ...NOTHING_FORGOTTEN, chats: [id] });
    }
    for (const planned of plan.chats) {
      const known = ledger.chat(planned.chat.id);
      if (!known?.whole || known.removed) continue;
      const agentId = agentIdOf(planned.chat.id);
      await host.exclusive(agentId, async () => {
        const record = await host.record(agentId);
        if (!record || (await this.isUsers(ledger, planned.chat.id, record))) return;
        const { chat, archived } = planned;
        const grown = this.grown(
          record,
          planned,
          { ...context, source: "", pages: known.pages },
          null,
        );
        const next: AgentRecord = {
          ...grown,
          title: chat.title,
          archivedAt: archived ? (record.archivedAt ?? grown.updatedAt) : null,
        };
        if (!isDeepStrictEqual(withoutTime(next), withoutTime(record))) await host.save(next);
      });
      if (planned.chat === planned.root) await this.placeChat(ledger, planned);
    }
  }

  private async importBatch(
    ledger: Ledger,
    batch: readonly PlannedChat[],
    context: {
      folder: string;
      images: ImageCopies;
      index: SessionIndex;
      catalog: Catalog;
      accounts: ReadonlyMap<string, string>;
      isMove: boolean;
      files: string;
      reviews: boolean;
      signal: AbortSignal;
    },
  ): Promise<void> {
    const { folder, index, signal } = context;
    const ids = batch.map(({ chat }) => chat.id);
    // Read again: a1pa may have gone on since the plan was made.
    const { plan } = await this.find({ folder, chats: ids, signal }, index);
    const fresh = new Map(plan.chats.map((planned) => [planned.chat.id, planned]));
    for (const id of ids) {
      if (signal.aborted) return;
      const planned = fresh.get(id);
      const file = planned?.chat.file;
      // Put in a1pa's trash meanwhile.
      if (planned && file) {
        this.tell({ title: planned.chat.title });
        const source = path.join(folder, file.path);
        await this.importChat(ledger, planned, { ...context, source, pages: file.pages });
        await rm(source, { force: true });
      }
      this.tell({ done: this.run.done + 1 });
    }
  }

  private async importChat(
    ledger: Ledger,
    planned: PlannedChat,
    context: ChatContext,
  ): Promise<void> {
    const host = this.deps.host();
    const { id } = planned.chat;
    const agentId = agentIdOf(id);
    const [head, record] = [await host.head(agentId), await host.record(agentId)];
    let known = ledger.settle(id, head);
    if (record && !known?.whole) {
      // Cut between its record and its line. With no line at all, it is left as the user's.
      const { pages, seq } = known ?? { pages: 0, seq: -1 };
      await ledger.add({ t: "chat", id, pages, seq });
      known = ledger.chat(id);
    }
    if (known?.whole) {
      // Alone with it: a message that comes meanwhile waits, then finds the chat up to date.
      return host.exclusive(agentId, () => this.bringRest(ledger, planned, context));
    }

    let from: KnownChat | undefined = known;
    if ((head ?? 0) !== (known?.seq ?? 0)) {
      // The machine stopped before the disk had all the ledger tells: from the start.
      await host.remove(agentId);
      await ledger.add({ t: "forget", chats: [id], workspaces: [], projects: [], schedules: [] });
      from = undefined;
    }
    const cwd = await this.placeChat(ledger, planned);
    const { seq, lastUserAt } = await this.writeHistory(ledger, planned, context, from);
    await host.save(this.record(planned, cwd, context, lastUserAt));
    await ledger.add({ t: "chat", id, pages: context.pages, seq });
  }

  /** Adds what a1pa has more of a chat that is here, unless it is the user's now. */
  private async bringRest(
    ledger: Ledger,
    planned: PlannedChat,
    context: ChatContext,
  ): Promise<void> {
    const host = this.deps.host();
    const { id } = planned.chat;
    const record = await host.record(agentIdOf(id));
    if (!record) return ledger.add({ t: "removed", id });
    // The two histories part.
    if (await this.isUsers(ledger, id, record)) {
      if (!context.isMove) return;
      return this.joinBoth(ledger, planned, context, record);
    }
    const { seq, lastUserAt } = await this.writeHistory(ledger, planned, context, ledger.chat(id));
    await host.save(this.grown(record, planned, context, lastUserAt));
    await ledger.add({ t: "chat", id, pages: context.pages, seq });
  }

  /**
   * A chat that went on in both apps, and goes on here alone from now on: what was said in a1pa
   * comes after what was said here, and its next message carries both to a new session.
   */
  private async joinBoth(
    ledger: Ledger,
    planned: PlannedChat,
    context: ChatContext,
    record: AgentRecord,
  ): Promise<void> {
    const host = this.deps.host();
    const known = ledger.chat(planned.chat.id);
    if (!known || known.pages === context.pages) return;
    const seq = (await host.head(record.id)) ?? 0;
    const rest = { ...planned, session: null, context: "history" as const };
    const written = await this.writeHistory(ledger, rest, context, { ...known, seq, row: false });
    await host.save(this.grown(record, rest, context, written.lastUserAt));
    await ledger.add({ t: "chat", id: planned.chat.id, pages: context.pages, seq: written.seq });
  }

  /** A root gets a workspace of its own; what it launched joins it there. */
  private async placeChat(ledger: Ledger, { chat, root, archived }: PlannedChat): Promise<string> {
    const cwd = chat.folders[0] ?? null;
    if (chat !== root) {
      const launcher = await this.deps.host().record(agentIdOf(root.id));
      return cwd ?? launcher?.cwd ?? homedir();
    }
    const workspaceId = workspaceIdOf(chat.id);
    await ledger.add({ t: "workspace", id: workspaceId });
    const updatedAt = new Date(chat.updated).toISOString();
    const folder = chat.project ?? cwd;
    const placed = await this.deps.host().place({
      workspaceId,
      title: chat.title,
      cwd,
      project: folder === null ? null : { folder, name: path.basename(folder) },
      createdAt: new Date(chat.created).toISOString(),
      updatedAt,
      archivedAt: archived ? updatedAt : null,
      pinnedAt: chat.pinned === undefined ? null : new Date(chat.pinned).toISOString(),
    });
    if (placed.createdProjectId) {
      await ledger.add({ t: "project", id: placed.createdProjectId });
    }
    return placed.cwd;
  }

  /** Brings what the history does not hold yet, then the line that ends it. */
  private async writeHistory(
    ledger: Ledger,
    planned: PlannedChat,
    { source, pages, images, isMove }: ChatContext,
    from: Pick<KnownChat, "pages" | "seq" | "row"> = { pages: 0, seq: 0, row: false },
  ): Promise<{ seq: number; lastUserAt: number | null }> {
    const host = this.deps.host();
    const { id } = planned.chat;
    const writer = new HistoryWriter({
      provider: planned.provider,
      limits: planned.archived ? ARCHIVED_CHAT : OPEN_CHAT,
      agentIdOf,
      images: (ids) => images.copy(ids),
    });
    let { seq } = from;
    let rows: Entry[] = [];
    let read = 0;
    let goingOn = from.pages === 0;
    const commit = async (upTo: number, row: boolean) => {
      if (rows.length > 0) {
        seq += rows.length;
        await ledger.add({ t: "writing", id, pages: upTo, seq, row });
        await host.write(agentIdOf(id), rows);
      }
      rows = [];
      this.tell({ messages: this.run.messages + read });
      read = 0;
      await setImmediate();
    };
    for await (const message of readMessages(source)) {
      if (message.i < from.pages) {
        // Here already, and read again for the turn and the calls it leaves open.
        await writer.read(message);
        continue;
      }
      if (!goingOn) writer.goOnFromHere();
      goingOn = true;
      // Only where nothing is held back: what is told as written is then whole.
      const full = rows.length >= ROWS || read >= ROWS * 4;
      if (full && writer.settled) await commit(message.i, from.row);
      rows.push(...(await writer.read(message)));
      read += 1;
    }
    if (!goingOn) writer.goOnFromHere();
    rows.push(...writer.end());
    if (!from.row) rows.push(this.row(planned, isMove));
    await commit(pages, true);
    return { seq, lastUserAt: writer.lastUserAt };
  }

  private metadata({ chat, context, session }: PlannedChat, pages: number): ImportMetadata {
    const { pinned, snoozed, questions, draft, queue, wakes, goal } = chat;
    const pending = [...queue, ...wakes, ...questions.filter(({ answered }) => !answered)];
    return {
      id: chat.id,
      pages,
      context,
      session,
      first: "waiting",
      importedAt: this.deps.now(),
      open:
        pinned !== undefined ||
        snoozed !== undefined ||
        goal !== undefined ||
        draft !== "" ||
        pending.length > 0,
    };
  }

  private record(
    planned: PlannedChat,
    cwd: string,
    context: ChatContext,
    lastUserAt: number | null,
  ): AgentRecord {
    const { pages, catalog, accounts, isMove } = context;
    const { chat, root, provider, archived } = planned;
    const updatedAt = new Date(chat.updated).toISOString();
    // A chat just moved to another kind of account still runs on its last session's CLI.
    const account = planned.ownAccount ? accounts.get(chat.pick?.connector ?? "") : undefined;
    const config = chatConfig(provider, chat.pick, chat.mode, catalog);
    return {
      id: agentIdOf(chat.id),
      provider,
      cwd,
      workspaceId: workspaceIdOf(root.id),
      createdAt: new Date(chat.created).toISOString(),
      updatedAt,
      lastActivityAt: updatedAt,
      lastUserMessageAt: lastUserAt === null ? null : new Date(lastUserAt).toISOString(),
      title: chat.title,
      labels:
        chat !== root && chat.launched_by ? { [PARENT_LABEL]: agentIdOf(chat.launched_by) } : {},
      metadata: {
        [IMPORT_KEY]: this.metadata(planned, pages),
        ...(account ? { [ACCOUNT_KEY]: account } : {}),
        ...(isMove ? carriedMetadata(chat, context) : {}),
      },
      lastStatus: "closed",
      lastModeId: config.modeId ?? null,
      config,
      persistence: null,
      ...(archived ? { archivedAt: new Date(root.updated).toISOString() } : {}),
    };
  }

  /** The record of a chat that went on in a1pa: its first message is prepared anew. */
  private grown(
    record: AgentRecord,
    planned: PlannedChat,
    context: ChatContext,
    lastUserAt: number | null,
  ): AgentRecord {
    const { pages, accounts, isMove } = context;
    const account = planned.ownAccount
      ? accounts.get(planned.chat.pick?.connector ?? "")
      : undefined;
    const updatedAt = new Date(planned.chat.updated).toISOString();
    return {
      ...record,
      updatedAt,
      lastActivityAt: updatedAt,
      ...(lastUserAt === null ? {} : { lastUserMessageAt: new Date(lastUserAt).toISOString() }),
      metadata: {
        ...record.metadata,
        [IMPORT_KEY]: this.metadata(planned, pages),
        ...(isMove && account ? { [ACCOUNT_KEY]: account } : {}),
        ...(isMove ? carriedMetadata(planned.chat, context) : {}),
      },
      persistence: null,
    };
  }

  private row({ chat, context, session, provider }: PlannedChat, isMove: boolean): Entry {
    const data: ImportRow = {
      at: this.deps.now(),
      context,
      cli: session?.cli ?? null,
      // What moves is not left there: it is where Paseo shows it.
      questions: isMove
        ? []
        : chat.questions
            .filter(({ answered }) => !answered)
            .map(({ question: { text, choices } }) => ({
              text,
              choices: choices.map(({ label, recommended }) => ({ label, recommended })),
            })),
      goal: isMove ? null : (chat.goal?.text ?? null),
      draft: isMove ? null : chat.draft || null,
      queue: isMove ? [] : chat.queue.map(({ text }) => text),
    };
    return {
      item: { type: "plugin", id: `imported-${chat.id}`, pluginId: "alpa", ...IMPORT_ROW, data },
      provider,
      timestamp: new Date(chat.updated).toISOString(),
    };
  }

  /** Brings the rooms, and keeps their messages and a1pa's own account of what has no place here. */
  private async keepRooms(
    ledger: Ledger,
    folder: string,
    plan: Plan,
    {
      projectKeyOf,
      signal,
      isFinal,
    }: { projectKeyOf: ProjectKeyOf; signal: AbortSignal; isFinal: boolean },
  ): Promise<void> {
    const kept = path.join(this.directory, "kept");
    await mkdir(kept, { recursive: true });
    const ids = plan.rooms.map(({ id }) => id);
    const header = await this.deps.exportFromA1pa({ folder, chats: ids, signal });
    // a1pa's own file, not what the import reads of it: the rest has no other place.
    const text = await readFile(path.join(folder, "export.json"));
    await writeFile(path.join(kept, "export.json.gz"), await promisify(gzip)(text));
    const rooms = this.deps.rooms?.();
    for (const room of header.conversations) {
      if (!room.file || !ids.includes(room.id)) continue;
      const source = path.join(folder, room.file.path);
      await cp(source, path.join(kept, `${room.id}.jsonl.zst`));
      if (!rooms) continue;
      await importRoom(room, source, {
        ledger,
        host: this.deps.host(),
        rooms,
        draft: path.join(this.directory, "room.jsonl"),
        isFinal,
        projectKeyOf: (project) => {
          const inIt = plan.chats.filter(({ chat }) => chat.project === project);
          return projectKeyOf(inIt.map(({ chat }) => agentIdOf(chat.id)));
        },
      });
    }
  }

  private async removeImages(): Promise<void> {
    const uploads = path.join(this.deps.home, "uploads");
    const names = await readdir(uploads).catch(() => []);
    for (const name of names) {
      if (name.startsWith(IMAGE_FOLDER)) {
        await rm(path.join(uploads, name), { recursive: true, force: true });
      }
    }
  }

  /** Judged and removed in one go: no message can come in between. False: it is the user's. */
  private undoChat(ledger: Ledger, id: string): Promise<boolean> {
    const host = this.deps.host();
    const agentId = agentIdOf(id);
    return host.exclusive(agentId, async () => {
      const record = await host.record(agentId);
      if (record && (await this.isUsers(ledger, id, record))) return false;
      const database = this.deps.database?.();
      if (database) await clearHistory(database, agentId);
      await host.removeStored(agentId);
      return true;
    });
  }

  private async undoAll(ledger: Ledger): Promise<void> {
    const host = this.deps.host();
    const ids = ledger.chatIds();
    this.tell({ total: ids.length });
    const chats: string[] = [];
    for (const id of ids) {
      if (await this.undoChat(ledger, id)) chats.push(id);
      this.tell({ done: this.run.done + 1 });
      await setImmediate();
    }
    const schedules = await removeTimers(ledger, host);
    const workspaces: string[] = [];
    for (const id of ledger.workspaces) {
      if (await host.removeWorkspace(id)) workspaces.push(id);
    }
    const projects: string[] = [];
    for (const id of ledger.projects) if (await host.removeProject(id)) projects.push(id);
    if (chats.length === ids.length) await this.removeImages();
    await rm(path.join(this.directory, "kept"), { recursive: true, force: true });
    const ownRooms = this.deps.rooms?.();
    const rooms = ownRooms ? await removeRooms(ledger, ownRooms) : [];
    const files = await removeProjectFiles(ledger);
    await ledger.add({ t: "forget", chats, workspaces, projects, schedules, rooms, files });
    await ledger.add({ t: "end" });
    const database = this.deps.database?.();
    if (database) await giveSpaceBack(database);
  }
}

const NOTHING_FORGOTTEN = {
  t: "forget",
  chats: [],
  workspaces: [],
  projects: [],
  schedules: [],
} as const;

/** The moment it was read again is no change. */
function withoutTime(record: AgentRecord): unknown {
  const imported = record.metadata[IMPORT_KEY] as ImportMetadata;
  const metadata = { ...record.metadata, [IMPORT_KEY]: { ...imported, importedAt: null } };
  return JSON.parse(JSON.stringify({ ...record, metadata }));
}

/** What the user left in a chat that Paseo keeps on an agent, or that its app takes from there. */
function carriedMetadata(
  { draft, draft_files: files, auto_answers: auto, review, launched_by: parent }: Conversation,
  { files: folder, reviews }: Pick<ChatContext, "files" | "reviews">,
): Record<string, unknown> {
  const begun = withFiles({ text: draft, files }, folder);
  return {
    [DRAFT_KEY]: begun || undefined,
    ...(auto === undefined ? {} : { [AUTO_KEY]: auto }),
    // The one that launched a chat reads its work.
    ...((review ?? reviews) && !parent ? { [REVIEW_KEY]: true } : {}),
  };
}

function* batches(chats: readonly PlannedChat[]): Generator<PlannedChat[]> {
  let batch: PlannedChat[] = [];
  let pages = 0;
  for (const planned of chats) {
    batch.push(planned);
    pages += planned.chat.pages ?? 0;
    if (pages < BATCH_PAGES && batch.length < BATCH_CHATS) continue;
    yield batch;
    batch = [];
    pages = 0;
  }
  if (batch.length > 0) yield batch;
}
