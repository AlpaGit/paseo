import { expect, test } from "vitest";
import { passingCause, retryDelay } from "./failures.js";

// As the CLIs wrote them, against a fake API that failed on purpose.
test.each([
  [
    "Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-neon on the server)",
    "busy",
  ],
  [
    "Our servers are experiencing high traffic right now, please try again in a minute. (RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).)",
    "busy",
  ],
  ["There was a network issue connecting to the server, please try again.", "network"],
  ["INTERNAL (code 500): Internal error encountered.", "server"],
  ["unexpected status 529 <unknown status code>: Overloaded, url: http://127.0.0.1/v1", "busy"],
  ["exceeded retry limit, last status: 429 Too Many Requests", "busy"],
  ["stream disconnected before completion: error sending request", "network"],
  ["We’re currently experiencing high demand, which may cause temporary errors.", "busy"],
  ["Server is temporarily limiting requests (not your usage limit)", "busy"],
  ["Codex app-server exited with code 1 and signal null", "process"],
  [
    "API Error: Connection dropped (ECONNRESET). Check the gateway set in ANTHROPIC_BASE_URL",
    "network",
  ],
  ["API Error: 529 Overloaded. This is a server-side issue, usually temporary", "busy"],
  ["API Error: 500 Internal server error. This is a server-side issue", "server"],
  ["Claude Code process exited with code 1", "process"],
  ["ACP process exited (3221225786)", "process"],
])("%s", (message, cause) => {
  expect(passingCause({ message })).toBe(cause);
});

test.each([
  "PERMISSION_DENIED (code 403): The caller does not have permission",
  "INVALID_ARGUMENT (code 400): Corrupted thought signature.",
  "API Error: 400 messages: bad",
  '{"type":"error","error":{"type":"invalid_request_error","message":"messages: bad"}}',
  "unexpected status 404 Not Found: no such model, url: http://127.0.0.1/v1/responses",
  "generating and executing: Error 404, Message: model not exist, Status: NOT_FOUND, Details: []",
  "Your access token could not be refreshed because your refresh token was revoked.",
  "Authentication required",
  "Your credit balance is too low to access the Anthropic API.",
  "Codex ran out of room in the model's context window.",
  "Something nobody has seen yet",
])("never asked again by itself: %s", (message) => {
  expect(passingCause({ message })).toBeNull();
});

test("Codex's own name for a failure counts when its words say nothing", () => {
  expect(passingCause({ message: "Reconnect failed", code: "responseStreamDisconnected" })).toBe(
    "network",
  );
});

test("tries come further and further apart, and two chats never at the same instant", () => {
  const delays = [1, 2, 3, 12, 20].map((attempt) => retryDelay(attempt, "a"));
  expect(delays[1]).toBe(delays[0]! * 2);
  expect(delays[3]).toBe(delays[4]);
  expect(delays[4]).toBeLessThanOrEqual(18 * 60_000);
  expect(retryDelay(1, "a")).not.toBe(retryDelay(1, "b"));
});
