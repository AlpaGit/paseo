import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { writeWhole } from "./write-file.js";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
vi.mock("node:fs/promises", async (load) => {
  const real = await load<typeof fs>();
  return { ...real, rename: vi.fn(real.rename) };
});

const refusal = (code: string) => Object.assign(new Error(code), { code });

test("a file someone reads is replaced once they let go, and one that cannot be stays whole", async () => {
  const folder = await fs.mkdtemp(path.join(tmpdir(), "alpa-write-"));
  onTestFinished(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, "alpa", "state.json");
  const rename = vi.mocked(fs.rename);
  await writeWhole(file, "one");

  rename.mockRejectedValueOnce(refusal("EPERM")).mockRejectedValueOnce(refusal("EBUSY"));
  await writeWhole(file, new TextEncoder().encode("two"));
  expect(await fs.readFile(file, "utf8")).toBe("two");

  rename.mockClear();
  rename.mockRejectedValueOnce(refusal("ENOSPC"));
  await expect(writeWhole(file, "three")).rejects.toThrow("ENOSPC");
  expect(rename).toHaveBeenCalledOnce();

  rename.mockRejectedValue(refusal("EPERM"));
  await expect(writeWhole(file, "four")).rejects.toThrow("EPERM");
  expect(await fs.readFile(file, "utf8")).toBe("two");
  expect(await fs.readdir(path.dirname(file))).toEqual(["state.json"]);
});
