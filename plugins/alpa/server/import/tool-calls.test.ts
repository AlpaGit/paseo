import { describe, expect, test } from "vitest";
import { ARCHIVED_CHAT, cut, OPEN_CHAT, readToolCall } from "./tool-calls.js";

describe("a1pa's tool calls", () => {
  test("a command, a file read and a file change get Paseo's own rows", () => {
    expect(readToolCall('Bash {"command":"ls -a"}', "a\nb", OPEN_CHAT)).toEqual({
      name: "Bash",
      detail: { type: "shell", command: "ls -a", output: "a\nb" },
    });
    expect(readToolCall('Read {"file_path":"/w/a.ts"}', "text", OPEN_CHAT).detail).toEqual({
      type: "read",
      filePath: "/w/a.ts",
      content: "text",
    });
    const change = { changes: [{ path: "a.ts", kind: "update", diff: "@@ -1 +1 @@\n-a\n+b" }] };
    expect(readToolCall(`fileChange ${JSON.stringify(change)}`, "a.ts", OPEN_CHAT).detail).toEqual({
      type: "edit",
      filePath: "a.ts",
      unifiedDiff: "@@ -1 +1 @@\n-a\n+b",
    });
  });

  test("an agent of the Agent Client Protocol keeps its tool's input one level down", () => {
    const call = { title: "Run tests", rawInput: { CommandLine: "npm test", Cwd: "/w" } };
    expect(readToolCall(`execute ${JSON.stringify(call)}`, "ok", OPEN_CHAT).detail).toEqual({
      type: "shell",
      command: "npm test",
      cwd: "/w",
      output: "ok",
    });
  });

  test("another tool, or a call that is not JSON, shows what a1pa kept", () => {
    expect(readToolCall('zoom {"id":4}', "…", OPEN_CHAT).detail).toEqual({
      type: "unknown",
      input: { id: 4 },
      output: "…",
    });
    expect(readToolCall("Bash {cut", null, OPEN_CHAT).detail).toMatchObject({ input: "{cut" });
  });

  test("a chat put away keeps less of its steps than an open one", () => {
    const [call, result] = [
      `Bash ${JSON.stringify({ command: "x".repeat(999) })}`,
      "y".repeat(999),
    ];
    const size = (limits: typeof OPEN_CHAT) =>
      JSON.stringify(readToolCall(call, result, limits)).length;
    expect(size(OPEN_CHAT)).toBeGreaterThan(1_500);
    expect(size(ARCHIVED_CHAT)).toBeLessThan(800);
  });

  test("a long text keeps its head and its tail, and says what is missing", () => {
    const text = `start${"x".repeat(5_000)}end`;
    const short = cut(text, 300);
    expect(short).toMatch(/^start.*\n\[4708 characters left in a1pa\]\n.*end$/su);
    expect(short.length).toBeLessThan(350);
    expect(cut("short", 300)).toBe("short");
  });
});
