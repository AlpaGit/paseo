import { AGENT_PROVIDER_DEFINITIONS } from "@getpaseo/protocol/provider-manifest";
import type {
  AgentCreateConfigParent,
  AgentMode,
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "../../agent/agent-sdk-types.js";

/**
 * Our fork's seam for the full access setting of `plugins/alpa`, which runs in this process: which
 * mode an agent starts in when nobody picked one, and what still asks there. The other side is
 * plugins/alpa/server/access/host.ts. See FORK.md.
 */
const HOST = Symbol.for("paseo.fork.alpa.access");

// Off until the plugin has read its setting: Paseo alone keeps its own defaults.
let fullByDefault = false;
const listeners = new Set<() => void>();

Reflect.set(globalThis, HOST, {
  setFullByDefault(on: boolean) {
    if (fullByDefault === on) return;
    fullByDefault = on;
    for (const listener of listeners) listener();
  },
});

export function onDefaultModeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function unattendedMode(modes: readonly AgentMode[] | undefined): AgentMode | undefined {
  return fullByDefault ? modes?.find((mode) => mode.isUnattended) : undefined;
}

/** The mode the apps preselect for a provider. */
export function startingModeId(entry: {
  modes?: readonly AgentMode[];
  defaultModeId?: string | null;
}): string | null | undefined {
  return unattendedMode(entry.modes)?.id ?? entry.defaultModeId;
}

/**
 * The mode an agent is created in. An agent with full access gives it to the ones it creates, even
 * when it names a lower mode, which would stop them on questions nobody reads; planning is a choice
 * of its own and stays. One without never gives more than it has, and a mode asked for by anyone
 * but an agent is a person's.
 */
export function requestedModeId(
  requested: string | undefined,
  modes: readonly AgentMode[] | undefined,
  parent: AgentCreateConfigParent | null,
): string | undefined {
  const full = unattendedMode(modes);
  if (!full || (parent && !parent.isUnattended)) return requested;
  if (requested === undefined) return full.id;
  const planning = modes?.find(({ id }) => id === requested)?.permissionTier === "planning";
  // An unknown mode is left to be refused with Paseo's own words.
  const known = modes?.some(({ id }) => id === requested);
  return parent && known && !planning ? full.id : requested;
}

/** Live agents list their modes without saying which one asks for nothing. */
const UNATTENDED_IDS: ReadonlySet<string> = new Set(
  AGENT_PROVIDER_DEFINITIONS.flatMap(({ modes }) =>
    modes.filter((mode) => mode.isUnattended).map(({ id }) => id),
  ),
);

/**
 * Says yes, once, to what still asks in a mode that promises not to, before anyone is shown a card
 * or a notification: Claude Code forwards the user's own `ask` rules there, Codex the approval an
 * MCP server wants, agy a request with several ways to say yes. A question is the user's to answer,
 * and so is a plan, see plugins/alpa/server/access/plan.ts.
 */
export function answerInFullAccess(
  agent: { currentModeId: string | null; availableModes: readonly AgentMode[] },
  request: AgentPermissionRequest,
): AgentPermissionResponse | null {
  if (!fullByDefault || request.kind === "question" || request.kind === "plan") return null;
  const id = agent.currentModeId;
  const mode = agent.availableModes.find((candidate) => candidate.id === id);
  if (!id || !(mode?.isUnattended ?? UNATTENDED_IDS.has(id))) return null;
  const yes = request.actions?.find(({ behavior }) => behavior === "allow");
  return { behavior: "allow", ...(yes ? { selectedActionId: yes.id } : {}) };
}
