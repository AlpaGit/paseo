import { agentIdOf } from "../import/plan.js";

/** A conversation of a1pa's: 64 bits, where an agent's id has 128. */
const A1PA_ID = /^[0-9a-f]{16}$/iu;

/** The agent an id names, when what an agent remembers of a1pa is a conversation's id there. */
export function ownAgentId(id: string): string {
  const known = id.trim();
  return A1PA_ID.test(known) ? agentIdOf(known.toLowerCase()) : id;
}
