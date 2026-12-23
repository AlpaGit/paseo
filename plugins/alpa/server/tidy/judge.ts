/** A conversation as the rules see it. */
export interface Chat {
  id: string;
  parentId: string | null;
  /** Another agent or a schedule started it: only these are ever touched. */
  launched: boolean;
  archivedAt: number | null;
  /** Its last activity. */
  lastAt: number;
  /** Never put away nor deleted. */
  keep: boolean;
  /** Not put away on its own; once the user does, its days count. */
  show: boolean;
}

export interface Verdict {
  /** What is due now, a child always before what started it. */
  archive: string[];
  delete: string[];
  /** When each conversation put away goes for good, unless something happens in it. */
  deletesAt: Map<string, number>;
  /** When something is next due; null when nothing is. */
  nextAt: number | null;
}

/** A conversation with all it launched, at any depth. */
interface Tree {
  keep: boolean;
  show: boolean;
  /** Something in it is not put away. */
  open: boolean;
  lastAt: number;
}

/** Labels that loop: what is in the loop stays. */
const LOOP: Tree = { keep: true, show: true, open: true, lastAt: 0 };

function treeOf(chat: Chat, below: readonly Tree[]): Tree {
  const open = chat.archivedAt === null;
  return {
    keep: chat.keep || below.some(({ keep }) => keep),
    show: (chat.show && open) || below.some(({ show }) => show),
    open: open || below.some((tree) => tree.open),
    lastAt: below.reduce(
      (last, { lastAt }) => Math.max(last, lastAt),
      Math.max(chat.lastAt, chat.archivedAt ?? 0),
    ),
  };
}

function groupByParent(chats: readonly Chat[]): Map<string, Chat[]> {
  const children = new Map<string, Chat[]>();
  for (const chat of chats) {
    if (!chat.parentId) continue;
    const siblings = children.get(chat.parentId);
    if (siblings) siblings.push(chat);
    else children.set(chat.parentId, [chat]);
  }
  return children;
}

/** Every conversation with its tree, what it launched first. */
function* foldTrees(chats: readonly Chat[]): Generator<[Chat, Tree]> {
  const children = groupByParent(chats);
  const trees = new Map<string, Tree>();
  const entered = new Set<string>();
  // Without recursion: agents launch agents as deep as they care to.
  const stack = [...chats];
  for (let chat = stack.at(-1); chat; chat = stack.at(-1)) {
    const below = children.get(chat.id) ?? [];
    if (!entered.has(chat.id)) {
      entered.add(chat.id);
      stack.push(...below.filter(({ id }) => !entered.has(id)));
      continue;
    }
    stack.pop();
    if (trees.has(chat.id)) continue;
    const tree = treeOf(
      chat,
      below.map(({ id }) => trees.get(id) ?? LOOP),
    );
    trees.set(chat.id, tree);
    yield [chat, tree];
  }
}

/**
 * What is due at `now`. A conversation goes with all it launched, so a child that stays keeps
 * everything above it, and the last activity of the whole tree counts.
 */
export function judge(
  chats: readonly Chat[],
  options: { now: number; archiveAfter: number; deleteAfter: number | null },
): Verdict {
  const { now, archiveAfter, deleteAfter } = options;
  const verdict: Verdict = { archive: [], delete: [], deletesAt: new Map(), nextAt: null };
  const plan = (list: string[], id: string, at: number) => {
    if (at <= now) list.push(id);
    else verdict.nextAt = Math.min(verdict.nextAt ?? at, at);
  };
  for (const [{ id, launched, archivedAt }, tree] of foldTrees(chats)) {
    if (!launched || tree.keep) continue;
    if (archivedAt === null) {
      if (!tree.show) plan(verdict.archive, id, tree.lastAt + archiveAfter);
    } else if (!tree.open && deleteAfter !== null) {
      const at = tree.lastAt + deleteAfter;
      verdict.deletesAt.set(id, at);
      plan(verdict.delete, id, at);
    }
  }
  return verdict;
}
