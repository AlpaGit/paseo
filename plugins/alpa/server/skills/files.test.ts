import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { glob } from "./glob.js";
import { parseSkill, unwrap } from "./header.js";
import { SkillLibrary } from "./library.js";
import { PROJECT_PROBES, ProjectLooks } from "./project.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-skills-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function write(file: string, text = ""): Promise<void> {
  const at = path.join(root, file);
  await mkdir(path.dirname(at), { recursive: true });
  await writeFile(at, text);
}

test("a header reads as people write it", () => {
  expect(
    parseSkill(
      '\ufeff---\r\nname: "sql"\r\ndescription: >\r\n  Use for queries:\r\n  any engine.\r\nalways: true\r\npaths: ["*.{sql,ddl}", \'db/**\']\r\n---\r\n\r\n# SQL\r\n',
    ),
  ).toEqual({
    name: "sql",
    description: "Use for queries: any engine.",
    always: true,
    paths: ["*.{sql,ddl}", "db/**"],
    body: "# SQL",
  });
  expect(parseSkill("---\npaths:\n  - a/*.go\n  - '*.mod'\n---\nText").paths).toEqual([
    "a/*.go",
    "*.mod",
  ]);
  expect(parseSkill("# House style\n\nShort lines.")).toMatchObject({
    name: null,
    description: "House style",
    body: "# House style\n\nShort lines.",
  });
});

test("a wrapped text keeps its paragraphs, lists and code on their own lines", () => {
  expect(
    unwrap("# Title\nOne\ntwo\n\n- a\n  b\n- c\n  - d\n1. e\n   f\n```\nx\ny\n```\nEnd\nhere"),
  ).toBe("# Title\nOne two\n\n- a b\n- c\n  - d\n1. e f\n```\nx\ny\n```\nEnd here");
});

test.each([
  ["*.rs", "src/deep/lib.rs", true],
  ["src/*.rs", "src/a/lib.rs", false],
  ["**/*.{ts,tsx}", "app.tsx", true],
  ["/Cargo.toml", "crates/a/Cargo.toml", false],
  ["**/Cargo.toml", "NotCargo.toml", false],
  ["docs/**", "docs/a/b.md", true],
  ["a+b.?s", "a+b.ts", true],
  ["*.{ts", "a.ts", false],
])("%s on %s: %s", (pattern, file, matches) => {
  expect(glob(pattern)(file)).toBe(matches);
});

test("a project is known by its own files, not by what it ignores or builds", async () => {
  await write(".gitignore", "/site/\n*.py\n!keep.py\n");
  await write("site/index.html");
  await write("node_modules/x/index.html");
  await write("tools/gen.py");
  await write("tools/keep.py");
  await write("crates/a/Cargo.toml");
  const found = await new ProjectLooks().at(root, PROJECT_PROBES);
  expect(Object.fromEntries(found)).toEqual({
    rust: "crates/a/Cargo.toml",
    code: "tools/keep.py",
  });
});

test("a look cut short keeps what an earlier one saw", async () => {
  await write("a/b/main.rs");
  let time = 0;
  let step = 0;
  const looks = new ProjectLooks(() => (time += step));
  await looks.at(root, PROJECT_PROBES);
  time += 200_000;
  step = 5_000;
  expect((await looks.at(root, PROJECT_PROBES)).get("rust")).toBe("a/b/main.rs");
});

test("the user's text takes the place of ours, which comes back when it goes", async () => {
  const library = new SkillLibrary(root);
  const original = (await library.find("rust"))!;
  const source = (await library.source(original)).replace(original.body, "Only safe Rust.");
  expect(await library.save("rust", source)).toBeNull();
  expect(await library.find("rust")).toMatchObject({
    origin: "changed",
    description: original.description,
    body: "Only safe Rust.",
  });
  await library.remove("rust");
  expect(await library.find("rust")).toEqual(original);
});

test("the user's own skills are files, with or without a folder", async () => {
  const library = new SkillLibrary(root);
  expect(await library.save(null, "---\nname: sql\n---\nIndexes first.")).toBeNull();
  await write("alpa/skills/deploy/SKILL.md", "---\ndescription: Ship it\n---\nRun ship.sh.");
  await write("alpa/skills/notes.txt", "not a skill");
  const own = (await library.all()).filter(({ origin }) => origin === "own");
  expect(own.map(({ name, folder }) => [name, folder])).toEqual([
    ["deploy", path.join(root, "alpa", "skills", "deploy")],
    ["sql", null],
  ]);
  expect(await library.save("deploy", "---\ndescription: Ship\n---\nAsk first.")).toBeNull();
  expect(await readFile(path.join(own[0]!.folder!, "SKILL.md"), "utf8")).toContain("Ask first.");
});

test("a text that would not be a skill, or would hide another, is refused", async () => {
  const library = new SkillLibrary(root);
  expect(await library.save(null, "---\nname: ../evil\n---\nText")).toBe("name");
  expect(await library.save(null, "---\nname: rust\n---\nText")).toBe("taken");
  expect(await library.save("rust", "---\nname: my-rust\n---\nText")).toBe("name");
  expect(await library.save(null, "---\nname: sql\n---\n")).toBe("empty");
  expect((await library.all()).every(({ origin }) => origin === "shipped")).toBe(true);
});
