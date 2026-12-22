import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { GEMINI_DIR_ENV, GEMINI_DIR_FALLBACK_ENV, withGeminiDir } from "./gemini-dir.js";

afterEach(() => vi.unstubAllEnvs());

it("runs agy in the folder the environment names, with its token there", () => {
  const launch = { command: "agy", args: ["acp"], env: { [GEMINI_DIR_ENV]: "/accounts/work" } };
  expect(withGeminiDir(launch)).toEqual({
    command: "agy",
    args: ["--gemini_dir", "/accounts/work", "acp"],
    env: {
      [GEMINI_DIR_ENV]: "/accounts/work",
      ANTIGRAVITY_HOME: path.join("/accounts/work", "antigravity-cli"),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    },
  });
});

it("leaves agy's own folder and login alone when none is named", () => {
  const launch = { command: "agy", args: ["acp"], env: { [GEMINI_DIR_ENV]: "" } };
  expect(withGeminiDir(launch)).toBe(launch);
});

it("sends only a launch that names no folder to the daemon's current one", () => {
  vi.stubEnv(GEMINI_DIR_FALLBACK_ENV, "/accounts/work");
  const launch = { command: "agy", args: ["acp"], env: {} };
  expect(withGeminiDir(launch).args).toEqual(["--gemini_dir", "/accounts/work", "acp"]);
  const own = { ...launch, env: { [GEMINI_DIR_ENV]: "" } };
  expect(withGeminiDir(own)).toBe(own);
});
