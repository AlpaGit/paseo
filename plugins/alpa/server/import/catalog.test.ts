import { expect, test } from "vitest";
import { chatConfig } from "./catalog.js";

const efforts = [{ id: "high" }, { id: "xhigh" }];
const catalog = [
  {
    provider: "claude",
    models: [
      { id: "claude-opus-5-6", thinkingOptions: efforts },
      { id: "claude-opus-5-5", thinkingOptions: efforts },
      { id: "claude-haiku-5-5" },
    ],
  },
  { provider: "codex", models: [{ id: "gpt-6.3-astra", thinkingOptions: efforts }] },
  { provider: "antigravity" },
];
const pick = (model: string, effort?: string) => ({ connector: "x", model, effort });

test("a family of Claude's is its current model, any other its exact id", () => {
  expect(chatConfig("claude", pick("opus", "xhigh"), "full", catalog)).toEqual({
    modeId: "bypassPermissions",
    model: "claude-opus-5-6",
    thinkingOptionId: "xhigh",
  });
  expect(chatConfig("codex", pick("gpt-6.3-astra", "high"), undefined, catalog)).toEqual({
    modeId: "full-access",
    model: "gpt-6.3-astra",
    thinkingOptionId: "high",
  });
});

test("a model or an effort Paseo does not list is left to its default", () => {
  expect(chatConfig("codex", pick("gpt-5"), "full", catalog)).toEqual({ modeId: "full-access" });
  expect(chatConfig("claude", pick("haiku", "high"), "plan", catalog)).toEqual({
    modeId: "plan",
    model: "claude-haiku-5-5",
  });
});

test("with no models read yet, a1pa's own word stands", () => {
  expect(chatConfig("antigravity", pick("gemini-4-neon", "high"), "full", catalog)).toEqual({
    modeId: "full-access",
    model: "gemini-4-neon",
    thinkingOptionId: "high",
  });
});
