const PARENT_LABEL = "paseo.parent-agent-id";

/** What is read of an agent as it is stored. */
export interface StoredChat {
  labels: Readonly<Record<string, string>>;
  persistence?: unknown;
}

/** Null once it is gone. */
export type FindAgent = (agentId: string) => Promise<StoredChat | null>;

/**
 * The chats above a subagent. It gives the paths of its images in its report, and any of them may
 * then show one in Markdown, which nothing tells us.
 */
export async function parentsOf(parentId: string | null, find: FindAgent): Promise<string[]> {
  const parents: string[] = [];
  let id = parentId;
  while (id && !parents.includes(id)) {
    const parent = await find(id);
    if (!parent) break;
    parents.push(id);
    id = parent.labels[PARENT_LABEL] ?? null;
  }
  return parents;
}
