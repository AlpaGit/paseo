import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { makeCodexImage } from "./codex.js";
import type { ImageRequest } from "./outcome.js";

/** A Codex without a network, run as the real one is. */
const FAKE = fileURLToPath(new URL("../../test/images/bin/codex.mjs", import.meta.url));

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "alpa-codex-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));

function make(request: Partial<ImageRequest>, signal = new AbortController().signal) {
  return makeCodexImage(
    { command: [process.execPath, FAKE], env: { ...process.env, CODEX_HOME: home }, home },
    { prompt: "A kite", size: "1024x1024", start: [], transparent: false, ...request },
    signal,
  );
}

test("an image comes back in its shape, and leaves nothing of ours in Codex's folder", async () => {
  const mine = path.join(home, "generated_images", "mine", "a.png");
  await mkdir(path.dirname(mine), { recursive: true });
  await writeFile(mine, "the user's own");
  const outcome = await make({ size: "1536x1024" });
  const bytes = Buffer.from(outcome.kind === "made" ? outcome.bytes : []);
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1536, 1024]);
  expect(existsSync(path.join(home, "generated_images", "thread-1"))).toBe(false);
  expect(await readFile(mine, "utf8")).toBe("the user's own");
});

test("a limit and a refusal are told apart", async () => {
  const [limit, refusal] = await Promise.all([
    make({ prompt: "limite" }),
    make({ prompt: "refus" }),
  ]);
  expect(limit).toMatchObject({ kind: "limit", until: expect.any(Number) });
  expect(refusal).toMatchObject({ kind: "refused" });
});

test("a computer without Codex makes none", async () => {
  const outcome = await makeCodexImage(
    { command: [path.join(home, "codex-absent")], env: process.env, home },
    { prompt: "A kite", size: "auto", start: [], transparent: false },
    new AbortController().signal,
  );
  expect(outcome).toMatchObject({ kind: "unable" });
});

test("a Stop ends the image at once", async () => {
  const stop = new AbortController();
  const making = make({ prompt: "lent" }, stop.signal);
  setTimeout(() => stop.abort(), 150);
  await expect(making).rejects.toThrow();
});
