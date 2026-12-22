import { createHash } from "node:crypto";
import type {
  Cli,
  Context,
  FoundChat,
  FoundProject,
  LeftOut,
  NativeSession,
} from "../../shared/import/contracts.js";
import type { Conversation, Header } from "./format.js";
import type { Ledger } from "./ledger.js";

/** The same chat always gets the same agent, so no second import can make another of it. */
export function agentIdOf(id: string): string {
  const hash = createHash("sha256").update(`a1pa:${id}`).digest("hex");
  const variant = ((Number.parseInt(hash.slice(16, 17), 16) & 3) | 8).toString(16);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `${variant}${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");
}

export function workspaceIdOf(id: string): string {
  return `wks_${id}`;
}

/** The CLI of each kind of a1pa's connectors; one of its own servers has none. */
const CLI_OF_KIND: Readonly<Record<string, Cli>> = {
  "anthropic-account": "claude",
  "anthropic-api": "claude",
  "chatgpt-account": "codex",
  "openai-api": "codex",
  "google-account": "antigravity",
};

export interface PlannedChat {
  chat: Conversation;
  root: Conversation;
  provider: Cli;
  /** Whether its account in a1pa is one of that CLI. */
  ownAccount: boolean;
  archived: boolean;
  context: Context;
  session: NativeSession | null;
}

export interface Plan {
  /** Every chat but the rooms, launchers before what they launched. */
  chats: PlannedChat[];
  rooms: Conversation[];
}

/** The CLI an account of a1pa's runs on; Claude Code for what has none here. */
export function cliOf(header: Header, connector: string | undefined): Cli {
  const kind = header.connectors.find(({ id }) => id === connector)?.kind;
  return CLI_OF_KIND[kind ?? ""] ?? "claude";
}

export function planImport(header: Header, sessions: ReadonlyMap<string, NativeSession>): Plan {
  const byId = new Map<string, Conversation>();
  const rooms: Conversation[] = [];
  for (const chat of header.conversations) {
    if (chat.room) rooms.push(chat);
    else byId.set(chat.id, chat);
  }

  const roots = new Map<string, { root: Conversation; depth: number }>();
  function rootOf(chat: Conversation): { root: Conversation; depth: number } {
    const known = roots.get(chat.id);
    if (known) return known;
    // Set first: a damaged record that launches itself stops there.
    roots.set(chat.id, { root: chat, depth: 0 });
    const launcher = chat.launched_by ? byId.get(chat.launched_by) : undefined;
    if (launcher) {
      const { root, depth } = rootOf(launcher);
      roots.set(chat.id, { root, depth: depth + 1 });
    }
    return roots.get(chat.id)!;
  }

  const chats = [...byId.values()]
    .map((chat) => ({ chat, root: rootOf(chat).root, depth: rootOf(chat).depth }))
    .sort((a, b) => a.depth - b.depth || a.chat.created - b.chat.created)
    .map(({ chat, root }): PlannedChat => {
      const session = sessions.get(chat.id) ?? null;
      const accountCli = cliOf(header, chat.pick?.connector);
      const seen = chat.session?.upto ?? 0;
      let context: Context = "history";
      if (session) context = seen < (chat.pages ?? seen) ? "partial" : "session";
      return {
        chat,
        root,
        // Its session says it best: its account may have changed since.
        provider: session?.cli ?? accountCli,
        ownAccount: !session || session.cli === accountCli,
        archived: chat.settled || root.settled,
        context,
        session,
      };
    });
  return { chats, rooms };
}

/** What is still to bring: new chats, and those that went on in a1pa since. */
export function toImport(
  plan: Plan,
  ledger: Pick<Ledger, "chat">,
  except: ReadonlySet<string>,
): PlannedChat[] {
  return plan.chats.filter(({ chat, root }) => {
    if (except.has(root.id)) return false;
    const known = ledger.chat(chat.id);
    return !known?.whole || (!known.removed && known.pages !== chat.pages);
  });
}

/** The chats the user picks from: the roots, under their projects. */
export function describeProjects(
  header: Header,
  plan: Plan,
  ledger: Pick<Ledger, "chat">,
  continued: ReadonlySet<string>,
): FoundProject[] {
  const children = new Map<string, number>();
  const grown = new Set<string>();
  for (const { chat, root } of plan.chats) {
    if (chat !== root) children.set(root.id, (children.get(root.id) ?? 0) + 1);
    const known = ledger.chat(chat.id);
    if (!known?.whole || known.pages !== chat.pages) grown.add(root.id);
  }
  function state(id: string): FoundChat["state"] {
    const known = ledger.chat(id);
    if (!known?.whole) return "new";
    if (known.removed) return "removed";
    if (continued.has(id)) return "continued";
    return grown.has(id) ? "grown" : "here";
  }
  const names = new Map(header.projects.map(({ folder, name }) => [folder, name]));
  const projects = new Map<string | null, FoundProject>();
  for (const { chat, root, archived, context } of plan.chats) {
    if (chat !== root) continue;
    const folder = chat.project ?? null;
    const project = projects.get(folder) ?? {
      folder,
      name: folder === null ? "" : (names.get(folder) ?? folder),
      chats: [],
    };
    projects.set(folder, project);
    project.chats.push({
      id: chat.id,
      title: chat.title,
      updatedAt: chat.updated,
      archived,
      context,
      children: children.get(chat.id) ?? 0,
      state: state(chat.id),
    });
  }
  const found = [...projects.values()];
  for (const { chats } of found) chats.sort((a, b) => b.updatedAt - a.updatedAt);
  return found.sort((a, b) => b.chats.length - a.chats.length || a.name.localeCompare(b.name));
}

/** What a1pa holds that has no place here. */
export function listLeftOut(header: Header, plan: Plan): LeftOut[] {
  const left: LeftOut[] = [];
  for (const room of plan.rooms) {
    left.push({ id: room.id, kind: "room", title: room.title, detail: String(room.pages ?? 0) });
  }
  for (const { chat } of plan.chats) {
    if (chat.goal) {
      left.push({ id: chat.id, kind: "goal", title: chat.title, detail: chat.goal.text });
    }
    if (chat.queue.length > 0) {
      left.push({
        id: chat.id,
        kind: "queue",
        title: chat.title,
        detail: String(chat.queue.length),
      });
    }
  }
  for (const { id, title } of header.work_lists) {
    left.push({ id, kind: "work_list", title, detail: null });
  }
  for (const { id, name, next } of header.schedules) {
    if (next === undefined) left.push({ id, kind: "ended_schedule", title: name, detail: null });
  }
  if (header.schedules_unread > 0) {
    const detail = String(header.schedules_unread);
    left.push({ id: "", kind: "unread_schedule", title: "", detail });
  }
  return left;
}
