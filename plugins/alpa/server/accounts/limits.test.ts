import { expect, test } from "vitest";
import { isForeignSessionMessage, isLimitMessage, limitScope, parseReset } from "./limits.js";

const NOW = Date.parse("2026-12-22T14:00:00Z");
const at = (iso: string) => Date.parse(iso);

test("tells a used-up plan from throttling", () => {
  expect(
    isLimitMessage("claude", "You've hit your session limit · resets 6pm (Europe/Paris)"),
  ).toBe(true);
  expect(isLimitMessage("claude", "You’ve hit your limit · resets 6pm")).toBe(true);
  expect(isLimitMessage("claude", "You've reached your Fable 5.2 limit.")).toBe(true);
  expect(
    isLimitMessage("codex", "You've hit your usage limit. Try again in 2 hours 5 minutes."),
  ).toBe(true);
  expect(
    isLimitMessage(
      "google",
      "You have exhausted your capacity on this model. Your quota will reset after 2h13m5s.",
    ),
  ).toBe(true);
  expect(
    isLimitMessage(
      "google",
      "Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-neon on the server)",
    ),
  ).toBe(false);
  expect(isLimitMessage("claude", "API Error: Overloaded")).toBe(false);
  expect(
    isLimitMessage("claude", "Server is temporarily limiting requests (not your usage limit)"),
  ).toBe(false);
  expect(isLimitMessage("codex", "Rate limit reached for requests, try again in 20ms")).toBe(false);
});

test("reads when the limit resets", () => {
  const read = (text: string) => parseReset(text, NOW, "UTC");
  expect(read("resets 6pm (Europe/Paris)")).toBe(at("2026-12-22T17:00:00Z"));
  expect(read("resets 6:30pm")).toBe(at("2026-12-22T18:30:00Z"));
  expect(read("resets 3am")).toBe(at("2026-12-23T03:00:00Z"));
  expect(read("resets Dec 24, 3am")).toBe(at("2026-12-24T03:00:00Z"));
  expect(read("try again at Dec 24th, 2026 8:30 PM")).toBe(at("2026-12-24T20:30:00Z"));
  expect(read("Try again in 2 days 3 hours")).toBe(NOW + 51 * 3_600_000);
  expect(read("Try again in 2 hours 5 minutes.")).toBe(NOW + 125 * 60_000);
  expect(read("Your quota will reset after 2h13m5s.")).toBe(NOW + 7_985_000);
  expect(read("Your quota will reset after 48s.")).toBe(NOW + 48_000);
  expect(read(`Claude AI usage limit reached|${NOW / 1000 + 600}`)).toBe(NOW + 600_000);
});

test("a limit binds what the provider counts apart, not the whole account", () => {
  expect(limitScope("google", "gemini-4-neon", "")).toBe("gemini");
  expect(limitScope("google", "claude-opus-5-5", "")).toBe("3p");
  expect(limitScope("claude", "claude-opus-5-6", "You've hit your Opus limit · resets 3pm")).toBe(
    "opus",
  );
  expect(limitScope("claude", "claude-opus-5-6", "You've hit your weekly limit")).toBeNull();
});

test("does not believe a reset that has just passed, is too far or names no known zone", () => {
  const read = (text: string) => parseReset(text, NOW, "UTC");
  expect(read("resets 1:55pm")).toBeNull();
  expect(read("resets Jan 20, 3am")).toBeNull();
  expect(read("resets 6pm (Nowhere/City)")).toBeNull();
  expect(read("You've hit your limit")).toBeNull();
});

test("recognizes a session another account signed or encrypted", () => {
  expect(
    isForeignSessionMessage(
      '{"error":{"message":"The encrypted content gAAA... could not be verified. Reason: Encrypted content organization_id did not match the target organization.","code":"invalid_encrypted_content"}}',
    ),
  ).toBe(true);
  expect(isForeignSessionMessage("INVALID_ARGUMENT (code 400): Corrupted thought signature.")).toBe(
    true,
  );
  expect(isForeignSessionMessage("stream disconnected before completion")).toBe(false);
});
