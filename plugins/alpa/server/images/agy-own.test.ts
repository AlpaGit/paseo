import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentToolContext, PluginHookAgent } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { ImagesRow } from "../../shared/images/contracts.js";
import { AgyImages } from "./agy-own.js";
import { ImageStore } from "./store.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-agy-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const png = (content: string) =>
  Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from(content)]);

test("an image agy made with its own tool shows once, at the end of its turn", async () => {
  const sessionId = "60bb2ef6-65ca-4031-b423-d9a5a6b30d90";
  const folder = path.join(root, "agy", "brain", sessionId);
  await mkdir(path.join(folder, ".user_uploaded"), { recursive: true });
  const rows: ImagesRow[] = [];
  const paseo = {
    agents: {
      ref: () => ({
        timeline: { append: async (row: { data: ImagesRow }) => rows.push(row.data) },
      }),
    },
  } as unknown as AgentToolContext["paseo"];
  const store = new ImageStore(root);
  const images = new AgyImages({
    store,
    find: async () => ({
      labels: {},
      persistence: { metadata: { pluginProviderPersistence: { data: { sessionId } } } },
    }),
    sessions: path.join(root, "agy"),
  });
  const agent = { id: "a", parentAgentId: null, background: false } as PluginHookAgent;
  const write = (name: string, content: string) => writeFile(path.join(folder, name), png(content));

  await write(`before_${Date.now() - 60_000}.png`, "an earlier turn's");
  images.turnStarted("a");
  await write(`lake_${Date.now() + 5}.png`, "made");
  await write(`shown_${Date.now() + 6}.png`, "shown by the agent");
  await store.keep("a", png("shown by the agent"));
  await write("notes.png", "not of the tool");
  await images.turnEnded(paseo, agent);
  await images.turnEnded(paseo, agent);

  expect(rows).toHaveLength(1);
  expect(await Promise.all(rows[0]!.files.map((file) => readFile(file)))).toEqual([png("made")]);
});
