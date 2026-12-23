import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import { joinSettings } from "../../client/switch/app-settings.js";
import { headerSchema } from "../import/format.js";
import { appSettingsOf, carrySettings } from "./settings.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-settings-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function skill(folder: string, name: string, text: string): Promise<void> {
  await mkdir(path.join(folder, name), { recursive: true });
  await writeFile(path.join(folder, name, "SKILL.md"), text);
}

test("the rules, presets and skills come once, beside what the user has here", async () => {
  const theirs = path.join(home, "a1pa-skills");
  const ours = path.join(home, "alpa", "skills");
  await skill(theirs, "deploy", "a1pa's");
  await skill(theirs, "notes", "a1pa's");
  await skill(ours, "notes", "mine");
  const preset = {
    connector: "claude",
    model: "opus",
    effort: null,
    mode: null,
    when: "Hard work",
  };
  const header = headerSchema.parse({
    format: "a1pa-export",
    version: 1,
    files: home,
    connectors: [{ id: "claude", kind: "anthropic-account" }],
    presets: [
      { ...preset, name: "Deep" },
      { ...preset, name: "Mine" },
    ],
    projects: [],
    conversations: [],
    schedules: [],
    schedules_unread: 0,
    work_lists: [],
    settings: { rules: "Be brief.", skills_folder: theirs, auto_answers: true },
  });
  const mine = { id: "mine", name: "Mine", provider: "codex" };
  let config: Record<string, unknown> = { agentProfiles: [mine], appendSystemPrompt: "Hello." };
  const paseo = {
    config: {
      get: async () => ({ config }),
      patch: async (change: object) => void (config = { ...config, ...change }),
    },
  } as unknown as PluginHandlerContext["paseo"];
  const written: unknown[] = [];
  const write = async (...values: unknown[]) => void written.push(values);
  // Cut and done again.
  for (const _ of [1, 2]) await carrySettings(paseo, header, { home, catalog: [], write });

  expect(config.appendSystemPrompt).toBe("Hello.\n\nBe brief.");
  expect(config.agentProfiles).toMatchObject([
    mine,
    { id: "a1pa-deep", name: "Deep", provider: "claude", model: "opus", notes: "Hard work" },
  ]);
  expect(await readFile(path.join(ours, "deploy", "SKILL.md"), "utf8")).toBe("a1pa's");
  expect(await readFile(path.join(ours, "notes", "SKILL.md"), "utf8")).toBe("mine");
  expect(written[0]).toEqual(["decisions", { auto: true }]);
});

test("the look of a1pa is taken where the user chose none here", () => {
  const theirs = appSettingsOf({ settings: { theme: "dark", language: "french" } });
  expect(joinSettings({ theme: "light" }, theirs)).toEqual({ theme: "light", language: "fr" });
  expect(joinSettings({ theme: "light", language: "en" }, theirs)).toBeNull();
});
