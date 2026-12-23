import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { GOOGLE_TOKEN } from "../accounts/gemini-home.js";
import { dimensions } from "./format.js";
import { makeGoogleImage } from "./google.js";
import type { ImageRequest } from "./outcome.js";

/** An agy without a network, run as the real one is. */
const FAKE = fileURLToPath(new URL("../../test/images/bin/agy.mjs", import.meta.url));

let folder: string;
beforeEach(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "alpa-google-"));
  await mkdir(path.dirname(path.join(folder, GOOGLE_TOKEN)), { recursive: true });
  await writeFile(path.join(folder, GOOGLE_TOKEN), "token");
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));

function make(request: Partial<ImageRequest>, signal = new AbortController().signal) {
  return makeGoogleImage(
    { command: [process.execPath, FAKE], env: process.env, folder },
    { prompt: "A kite", size: "1536x1024", start: [], transparent: false, ...request },
    signal,
  );
}

test("an image comes back in its shape, and the account's folder is as it was", async () => {
  const outcome = await make({});
  expect(outcome.kind === "made" && dimensions(outcome.bytes)).toEqual({
    width: 1248,
    height: 832,
  });
  expect(await readdir(folder)).toEqual(["antigravity-cli"]);
  expect(await readFile(path.join(folder, GOOGLE_TOKEN), "utf8")).toBe("token");
});

test("a login agy renews during an image is kept", async () => {
  expect((await make({ prompt: "jeton" })).kind).toBe("made");
  expect(await readFile(path.join(folder, GOOGLE_TOKEN), "utf8")).toBe("renewed");
  expect(await readdir(folder)).toEqual(["antigravity-cli"]);
});

test("what agy says of a limit, a refusal and an outage is told apart", async () => {
  const outcomes = await Promise.all(
    ["limite", "refus", "panne"].map((prompt) => make({ prompt })),
  );
  expect(outcomes.map(({ kind }) => kind)).toEqual(["limit", "refused", "passing"]);
  const [limit] = outcomes;
  const hours = limit?.kind === "limit" ? (limit.until! - Date.now()) / 3_600_000 : 0;
  expect(hours).toBeCloseTo(2, 1);
});

test("a signed-out account makes none", async () => {
  rmSync(path.join(folder, GOOGLE_TOKEN));
  expect(await make({})).toMatchObject({ kind: "unable", why: "Authentication required" });
});

test("a Stop ends the image at once, and leaves nothing", async () => {
  const stop = new AbortController();
  const making = make({ prompt: "lent" }, stop.signal);
  setTimeout(() => stop.abort(), 150);
  await expect(making).rejects.toThrow();
  expect(await readdir(folder)).toEqual(["antigravity-cli"]);
});
