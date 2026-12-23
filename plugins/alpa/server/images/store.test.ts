import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { ImagesRow } from "../../shared/images/contracts.js";
import { locate } from "./source.js";
import { ImageStore } from "./store.js";
import { showImageTool } from "./tools.js";

let root: string;
let store: ImageStore;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-images-"));
  store = new ImageStore(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const png = (content: string) =>
  Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from(content)]);
const kept = () => readdir(store.folder).catch(() => []);

test("an image is kept once, until the last chat that shows it goes", async () => {
  const file = await store.keep("a", png("same"));
  expect(await store.keep("b", png("same"))).toBe(file);
  expect(await readFile(file!)).toEqual(png("same"));
  await store.keep("a", png("only a"));
  expect(await store.forget("a")).toBe(png("only a").length);
  expect(await kept()).toEqual([path.basename(file!)]);
  // The list is on the disk: another start of the daemon goes on from it.
  expect(await new ImageStore(root).forget("b")).toBe(png("same").length);
  expect(await kept()).toEqual([]);
});

test("a start forgets the chats that are gone, and files nobody lists", async () => {
  const file = await store.keep("here", png("1"));
  await store.keep("gone", png("2"));
  await writeFile(path.join(store.folder, "left.png.1.tmp"), "half");
  await store.sweep(async (agentId) => agentId === "here");
  expect(await kept()).toEqual([path.basename(file!)]);
});

test("a sweep that cannot tell deletes nothing", async () => {
  await store.keep("a", png("1"));
  await expect(store.sweep(() => Promise.reject(new Error("starting")))).rejects.toThrow();
  expect(await kept()).toHaveLength(1);
});

async function show(
  images: string[],
  caption?: string,
  { id = "a", parentAgentId = null as string | null, parents = {} as Record<string, string> } = {},
) {
  const rows: ImagesRow[] = [];
  const cwd = path.join(root, "project");
  const context = {
    agent: { id, cwd, parentAgentId },
    paseo: {
      agents: {
        ref: () => ({
          timeline: { append: async (row: { data: ImagesRow }) => rows.push(row.data) },
        }),
      },
    },
  } as unknown as AgentToolContext;
  const answer = await showImageTool(store, async (agentId) =>
    agentId in parents ? { labels: { "paseo.parent-agent-id": parents[agentId]! } } : null,
  ).execute({ images, caption }, context);
  return { rows, answer: answer as { text: string; isError?: boolean } };
}

test("the images an agent names show in one row, and it hears of the ones that do not", async () => {
  await mkdir(path.join(root, "project/shots"), { recursive: true });
  await writeFile(path.join(root, "project/shots/one.png"), png("one"));
  await writeFile(path.join(root, "two.jpg"), png("two"));
  await writeFile(path.join(root, "project/notes.png"), "not an image");
  const { rows, answer } = await show(
    ["shots/one.png", path.join(root, "two.jpg"), "shots/one.png", "notes.png", "absent.png"],
    "Both widths",
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ caption: "Both widths", madeBy: null });
  expect(await Promise.all(rows[0]!.files.map((file) => readFile(file)))).toEqual([
    png("one"),
    png("two"),
  ]);
  // Named by what it is, not by what its file was called.
  expect(rows[0]!.files[1]).toMatch(/\.png$/);
  expect(answer.text).toContain("2 images");
  expect(answer.text).toContain("no file at absent.png");
  expect(answer.text).toContain("notes.png is not a PNG");
});

test("nothing to show leaves the chat as it is", async () => {
  const { rows, answer } = await show(["absent.png"]);
  expect(rows).toEqual([]);
  expect(answer).toMatchObject({ isError: true });
});

test("a fork keeps the images of its history once the original is deleted", async () => {
  const file = await store.keep("original", png("shown"));
  await store.share("original", "fork");
  // What the original shows afterwards is not in the fork's history.
  await store.keep("original", png("later"));
  expect(await store.forget("original")).toBe(png("later").length);
  expect(await kept()).toEqual([path.basename(file!)]);
  expect(await store.forget("fork")).toBe(png("shown").length);
});

test("a subagent's image stays for every chat above it, which may show it by its path", async () => {
  await mkdir(path.join(root, "project"), { recursive: true });
  await writeFile(path.join(root, "project/result.png"), png("result"));
  const { rows } = await show(["result.png"], undefined, {
    id: "worker",
    parentAgentId: "lead",
    parents: { lead: "top", top: "deleted" },
  });
  const [file] = rows[0]!.files;
  for (const gone of ["worker", "lead"]) expect(await store.forget(gone)).toBe(0);
  expect(await readFile(file!)).toEqual(png("result"));
  expect(await store.forget("top")).toBe(png("result").length);
  expect(await kept()).toEqual([]);
});

test("a path of Git Bash is one of Windows", () => {
  expect(locate("/d/shots/a.png", "C:\\work", "win32")).toBe("D:\\shots\\a.png");
});
