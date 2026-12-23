import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { finishVersion, makeVersion, Stop } from "../update.mjs";
import { currentVersion } from "../versions.mjs";

let place;
let repo;
let steps;
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const read = (root, file) => readFileSync(path.join(root, file), "utf8").trim();

function commit(cwd, file, text) {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), `${text}\n`);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", file);
  return git(cwd, "rev-parse", "HEAD");
}

/** Paseo's `main` one commit ahead of what `alpa` was made from; `alpa` is checked out. */
function paseoWrites(file, text) {
  git(repo, "switch", "-q", "main");
  const upstream = commit(repo, file, text);
  git(repo, "switch", "-q", "alpa");
  return upstream;
}

beforeEach(() => {
  place = mkdtempSync(path.join(tmpdir(), "alpa-update-"));
  repo = path.join(place, "paseo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  for (const [name, value] of [
    ["user.name", "T"],
    ["user.email", "t@example.test"],
    ["core.autocrlf", "false"],
  ])
    git(repo, "config", name, value);
  commit(repo, "scripts/alpa/start.mjs", "start");
  commit(repo, "shared.txt", "first");
  git(repo, "switch", "-qc", "alpa");
  commit(repo, "ours.txt", "ours");
  steps = {
    repo,
    folder: path.join(place, "versions"),
    home: path.join(place, "home"),
    log() {},
    build(root) {
      writeFileSync(path.join(root, "built.txt"), "built");
    },
    check() {},
  };
});
afterEach(() => rmSync(place, { recursive: true, force: true, maxRetries: 5 }));

test("a checked version is put in use and the branch follows it", async () => {
  const upstream = paseoWrites("theirs.txt", "theirs");
  const before = git(repo, "rev-parse", "alpa");

  const root = await makeVersion({ ...steps, upstream });

  assert.equal(currentVersion(steps.folder), root);
  assert.equal(read(root, "built.txt"), "built");
  // The folder the branch is checked out in has both sides, and the next update is a plain merge.
  assert.deepEqual([read(repo, "ours.txt"), read(repo, "theirs.txt")], ["ours", "theirs"]);
  assert.equal(git(repo, "rev-parse", "alpa^1"), before);
  assert.equal(git(repo, "rev-parse", "alpa^2"), upstream);
  assert.equal(await makeVersion({ ...steps, upstream }), null);
});

test("a red check changes neither the version in use nor the branch, and can be repaired", async () => {
  const first = await makeVersion({ ...steps, upstream: paseoWrites("a.txt", "a") });
  const branch = git(repo, "rev-parse", "alpa");
  const red = {
    ...steps,
    check(root) {
      if (!existsSync(path.join(root, "repair.txt"))) throw new Stop("tests");
    },
  };

  await assert.rejects(makeVersion({ ...red, upstream: paseoWrites("b.txt", "b") }), /tests/);
  assert.equal(currentVersion(steps.folder), first);
  assert.equal(git(repo, "rev-parse", "alpa"), branch);

  const { root } = JSON.parse(read(steps.folder, "pending.json"));
  commit(root, "repair.txt", "repaired");
  assert.equal(await finishVersion(red), root);
  assert.equal(currentVersion(steps.folder), root);
  assert.equal(read(repo, "repair.txt"), "repaired");
});

test("a conflict stops before anything is built, and says where", async () => {
  commit(repo, "shared.txt", "ours");
  const branch = git(repo, "rev-parse", "alpa");
  const upstream = paseoWrites("shared.txt", "theirs");
  const build = () => assert.fail("built a conflict");

  await assert.rejects(makeVersion({ ...steps, build, upstream }), /shared\.txt/);
  await assert.rejects(finishVersion({ ...steps, build }), /Commit the repair/);
  assert.equal(currentVersion(steps.folder), null);
  assert.equal(git(repo, "rev-parse", "alpa"), branch);
});

test("work that is not committed stops the update before it starts", async () => {
  const upstream = paseoWrites("theirs.txt", "theirs");
  writeFileSync(path.join(repo, "ours.txt"), "not committed\n");

  await assert.rejects(makeVersion({ ...steps, upstream }), /not committed/);
  assert.equal(read(repo, "ours.txt"), "not committed");
  assert.equal(existsSync(steps.folder), false);
});

test("only the version in use and the one it replaced are kept", async () => {
  const roots = [];
  for (const name of ["a", "b", "c"])
    roots.push(await makeVersion({ ...steps, upstream: paseoWrites(name, name) }));

  assert.deepEqual(roots.map(existsSync), [false, true, true]);
});
