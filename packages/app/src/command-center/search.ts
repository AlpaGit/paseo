import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  createArchivedAgentSource,
  type ArchivedAgent,
  type ArchivedAgentScope,
  type WorkspaceRef,
} from "@/archived-agents";
import {
  createArchivedWorkspaceSource,
  holdLatestArchivedWorkspaces,
  type ArchiveScope,
  type ArchivedWorkspace,
  type ArchivedWorkspaceHit,
  type HeldArchivedWorkspaces,
} from "@/archived-workspaces";
import { createSearchSession, type SearchSession, type SearchSnapshot } from "@/search";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import type { CommandCenterInteraction } from "./interaction";
import {
  connectedMessageSearchers,
  createMessageSource,
  type FoundMessage,
  type MessagePart,
  type MessageScope,
} from "./message-source";
import { availableCommandCenterTabs, resolveCommandCenterTab, type CommandCenterTab } from "./tabs";

export type ArchiveHit = ArchivedWorkspaceHit | ArchivedAgent | FoundMessage;
type CommandCenterSearchScope = ArchiveScope & ArchivedAgentScope & MessageScope;

/** What the list says about the messages, which plugins find. */
export interface MessageSearchState {
  title: string;
  /** What a running search says of itself. */
  note: string | null;
  /** The row that searches the agents' steps too. Null when no plugin finds messages. */
  stepsTitle: string | null;
  /** The user chose that row. */
  searchesSteps: boolean;
}

export interface CommandCenterArchiveSearch {
  /** The view lists archived results. Otherwise the rest is stale and not shown. */
  asked: boolean;
  snapshot: SearchSnapshot<ArchiveHit>;
  /**
   * The latest archived workspaces All and Workspaces end with before anything is typed. Taken
   * when the user opens Command Center, switches tab or clears the field, and held until then.
   */
  preview: readonly ArchivedWorkspace[];
  messages: MessageSearchState;
}

interface View {
  tab: CommandCenterTab;
  inSublist: boolean;
  query: string;
}

/** Read when Command Center opens. Neither changes while it is open. */
interface OpenContext {
  workspace: WorkspaceRef | null;
  showBackground: boolean;
}

/** What the list end pages. Without archived agents, it pages only archived workspaces. */
export interface LoadMore {
  archivedAgents: boolean;
}

const NO_PREVIEW: readonly ArchivedWorkspace[] = [];

const NO_MESSAGES: MessageSearchState = {
  title: "",
  note: null,
  stepsTitle: null,
  searchesSteps: false,
};

const IDLE: CommandCenterArchiveSearch = {
  messages: NO_MESSAGES,
  preview: NO_PREVIEW,
  asked: false,
  snapshot: {
    query: "",
    rows: [],
    pending: false,
    landed: false,
    hasMore: false,
    loadingMore: false,
    errors: [],
  },
};

/**
 * All and Workspaces search the archive once something is typed, and All the messages too. Archived lists it, and the open
 * workspace's archived agents, with or without a query. Actions and sub-lists never ask.
 */
function scopeFor(
  view: View,
  context: OpenContext,
  messages: readonly MessagePart[],
): CommandCenterSearchScope | null {
  if (view.inSublist) return null;
  const typed = view.query.trim() !== "";
  if (view.tab === "archived") {
    // Someone searching for a workspace wants it whether or not it ran in the background.
    return {
      includeBackground: typed || context.showBackground,
      agentsOf: context.workspace,
      messages: [],
    };
  }
  if ((view.tab === "all" || view.tab === "workspaces") && typed) {
    return {
      includeBackground: true,
      agentsOf: null,
      messages: view.tab === "all" ? messages : [],
    };
  }
  return null;
}

/** The view that ends with the archived preview, or null when it shows none. */
function previewOf(view: View): CommandCenterTab | null {
  if (view.inSublist || view.query.trim() !== "") return null;
  return view.tab === "all" || view.tab === "workspaces" ? view.tab : null;
}

function scopeKey(scope: CommandCenterSearchScope): string {
  const workspace = scope.agentsOf;
  const agentsOf = workspace ? `${workspace.serverId}:${workspace.workspaceId}` : "";
  return `${scope.includeBackground}:${agentsOf}:${scope.messages.join()}`;
}

/** The archive search behind one Command Center open. */
function createCommandCenterSearch() {
  const listeners = new Set<() => void>();
  let state = IDLE;
  let session: SearchSession<CommandCenterSearchScope, ArchiveHit> | null = null;
  let context: OpenContext = { workspace: null, showBackground: false };
  let asked = false;
  let lastAsk: { query: string; scope: string } | null = null;
  let held: HeldArchivedWorkspaces | null = null;
  let heldFor: CommandCenterTab | null = null;
  let workspaceSourceId: string | null = null;
  let messages = NO_MESSAGES;

  function refresh() {
    if (!session) return;
    const snapshot = session.getSnapshot();
    const preview = held?.get() ?? NO_PREVIEW;
    if (
      asked === state.asked &&
      snapshot === state.snapshot &&
      preview === state.preview &&
      messages === state.messages
    )
      return;
    state = { asked, snapshot, preview, messages };
    for (const listener of listeners) listener();
  }

  function noteMessages(note: string | null) {
    if (note === messages.note) return;
    messages = { ...messages, note };
    refresh();
  }

  /** Takes the preview again when the user arrives at a view that ends with it. */
  function holdPreview(view: View) {
    const next = previewOf(view);
    if (next === heldFor) return;
    heldFor = next;
    held?.release();
    held = next
      ? holdLatestArchivedWorkspaces({
          includeBackground: context.showBackground,
          onChange: refresh,
        })
      : null;
  }

  /** Asks for what the view lists, in the same tick as the input that changed it. */
  function show(view: View) {
    if (!session) return;
    holdPreview(view);
    const scope = scopeFor(view, context, messages.searchesSteps ? ["said", "steps"] : ["said"]);
    if (!scope) {
      asked = false;
      lastAsk = null;
      refresh();
      return;
    }
    const ask = { query: view.query, scope: scopeKey(scope) };
    if (lastAsk?.query === ask.query && lastAsk.scope === ask.scope) return;
    lastAsk = ask;
    asked = true;
    session.ask(view.query, scope);
    refresh();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(openContext: OpenContext, view: View) {
      context = openContext;
      const workspaceSource = createArchivedWorkspaceSource();
      workspaceSourceId = workspaceSource.id;
      const searchers = connectedMessageSearchers();
      const [first] = searchers;
      messages = first
        ? { ...NO_MESSAGES, title: first.title, stepsTitle: first.stepsTitle }
        : NO_MESSAGES;
      session = createSearchSession<CommandCenterSearchScope, ArchiveHit>({
        sources: [
          createArchivedAgentSource(),
          workspaceSource,
          createMessageSource({ part: "said", searchers, onNote: noteMessages }),
          createMessageSource({ part: "steps", searchers, onNote: noteMessages }),
        ],
      });
      session.subscribe(refresh);
      show(view);
    },
    show,
    searchSteps(view: View) {
      if (messages.searchesSteps) return;
      messages = { ...messages, searchesSteps: true };
      show(view);
    },
    loadMore(input: LoadMore) {
      if (!asked || !session || !workspaceSourceId) return;
      session.loadMore(input.archivedAgents ? undefined : [workspaceSourceId]);
    },
    close() {
      session?.close();
      session = null;
      held?.release();
      held = null;
      heldFor = null;
      asked = false;
      lastAsk = null;
      messages = NO_MESSAGES;
      state = IDLE;
      for (const listener of listeners) listener();
    },
  };
}

function readView(interaction: CommandCenterInteraction): View {
  const store = useKeyboardShortcutsStore.getState();
  return {
    tab: resolveCommandCenterTab(store.commandCenterTab, availableCommandCenterTabs()),
    inSublist: store.commandCenterSublist !== null,
    query: interaction.getSnapshot().query,
  };
}

/**
 * The archive search while Command Center is open. It asks from the query and tab stores'
 * own notifications, so a keystroke's archived matches land in the render the keystroke causes.
 */
export function useCommandCenterArchiveSearch(input: {
  open: boolean;
  interaction: CommandCenterInteraction;
  workspace: WorkspaceRef | null;
  showBackground: boolean;
}): {
  search: CommandCenterArchiveSearch;
  loadMore(input: LoadMore): void;
  searchSteps(): void;
} {
  const [model] = useState(createCommandCenterSearch);
  const context = useRef<OpenContext>({ workspace: null, showBackground: false });
  const { open, interaction, workspace, showBackground } = input;
  useLayoutEffect(() => {
    context.current = { workspace, showBackground };
  }, [showBackground, workspace]);
  useLayoutEffect(() => {
    if (!open) return;
    model.open(context.current, readView(interaction));
    const show = () => model.show(readView(interaction));
    const stopQuery = interaction.subscribe(show);
    const stopTab = useKeyboardShortcutsStore.subscribe(show);
    return () => {
      stopQuery();
      stopTab();
      model.close();
    };
  }, [interaction, model, open]);
  const search = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const searchSteps = useCallback(
    () => model.searchSteps(readView(interaction)),
    [interaction, model],
  );
  return { search, loadMore: model.loadMore, searchSteps };
}
