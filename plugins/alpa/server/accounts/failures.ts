import type { FailureCause } from "../../shared/accounts/contracts.js";

/**
 * What a turn's failure says when asking again as it is would fail alike: a login, a credit, a
 * refused request, a model that does not exist. Read first: a CLI may word a refusal around a
 * status or a stream that also names a passing failure.
 */
const REFUSALS = [
  /\b(?:401|403) (?:unauthorized|forbidden)\b/i,
  /authentication[ _](?:required|failed|error)|invalid (?:x-)?api[ -]key|invalid_api_key/i,
  /not (?:logged|signed) in|(?:log|sign) ?in again|please run \/login|\/login\b|token (?:has )?(?:expired|revoked)/i,
  /could not be refreshed|unauthenticated|permission_denied|sign in to network or proxy/i,
  /insufficient_quota|credit balance|prepaid balance|billing_error|out of credits|spend cap|payment required/i,
  /invalid_request_error|invalid_argument|failed_precondition|not_found\b/i,
  /prompt is too long|context_length_exceeded|context window|ran out of room/i,
  /model .{0,60}(?:not (?:exist|found|supported)|does not exist)|model not (?:exist|specified)|must specify a valid model/i,
  /content_filter|usage policy|policy violation|self-signed certificate|certificate (?:has|is|host|verif)/i,
  /unexpected argument|unknown option|unrecognized option|cannot be used with root/i,
  /no conversation found|session not found|command not found|ENOENT|not installed/i,
  // Any 4xx but a timeout (408), a conflict (409) and throttling (429).
  /(?:api error:?|unexpected status|http|\(code)\s*4(?!08|09|29)\d\d\b/i,
];

/** In the order they are looked for: the first that fits names the failure. */
const PASSING: readonly [FailureCause, RegExp][] = [
  [
    "busy",
    /at capacity|no capacity|overloaded|high (?:traffic|demand|load)|server is busy|slow_down|temporarily (?:unavailable|limiting)|currently unavailable|try again later/i,
  ],
  ["busy", /too many requests|rate[ _-]?limit|resource_exhausted|\b(?:429|529)\b/i],
  [
    "network",
    /network (?:issue|error)|connection (?:error|failed|reset|refused|closed|timed out)|unable to connect|error sending request|stream (?:disconnected|error|closed|ended prematurely)|fetch failed|socket hang up|getaddrinfo|terminated: other side closed/i,
  ],
  [
    "network",
    /\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETDOWN|ENETUNREACH|EHOSTUNREACH|EPIPE)\b|timed? ?out\b/i,
  ],
  [
    "server",
    /internal (?:server )?error|bad gateway|service unavailable|gateway time-?out|(?:api error:?|unexpected status|http|last status:|\(code)\s*5\d\d\b/i,
  ],
  [
    "process",
    /process exited|app-server exited|terminated by signal|transport closed unexpectedly|stopped unexpectedly/i,
  ],
];

/** Codex names a failure beside its words, which change more often. */
const CODEX_CODES: Readonly<Record<string, FailureCause>> = {
  serverOverloaded: "busy",
  httpConnectionFailed: "network",
  responseStreamConnectionFailed: "network",
  responseStreamDisconnected: "network",
  internalServerError: "server",
};

/**
 * Why a failed turn can go on by itself later, or null when only the user can act, or when nothing
 * says what failed. Its CLI has given up by then: Claude Code asks ten times over three minutes,
 * agy twelve over two and a half, Codex thirty in thirty seconds but never after a 429, and agy
 * not at all when the model has no capacity (measured with 2.1.354, 1.6.2 and 0.177.1).
 */
export function passingCause(error: { message: string; code?: string }): FailureCause | null {
  const { message, code } = error;
  if (REFUSALS.some((pattern) => pattern.test(message))) return null;
  const found = PASSING.find(([, pattern]) => pattern.test(message));
  return found?.[0] ?? (code ? (CODEX_CODES[code] ?? null) : null);
}

const FIRST_DELAY_MS = 20_000;
const LAST_DELAY_MS = 15 * 60_000;
/** About four hours in all. An outage longer than that is worth the user's eye. */
export const MAX_TRIES = 20;

/**
 * How long before try number `attempt`, from 1: it doubles from 20 seconds to 15 minutes. Each chat
 * adds up to a fifth of its own, so those that one outage cut do not all come back at once.
 */
export function retryDelay(attempt: number, agentId: string): number {
  const delay = Math.min(FIRST_DELAY_MS * 2 ** (attempt - 1), LAST_DELAY_MS);
  let hash = 0;
  for (let index = 0; index < agentId.length; index++)
    hash = (hash * 31 + agentId.charCodeAt(index)) % 1_000;
  return Math.round(delay * (1 + hash / 5_000));
}
