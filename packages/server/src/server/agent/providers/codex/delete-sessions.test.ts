import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { CodexAppServerAgentClient } from "../codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./test-utils/fake-app-server.js";

test("a thread is archived then deleted by Codex, and one it refuses is left out", async () => {
  const folder = await createTempDir("codex-delete-");
  const rollout = path.join(folder, "rollout.jsonl");
  await writeFile(rollout, "x".repeat(1_234));
  const refuse = (message: string) => {
    throw new Error(message);
  };
  const threadOf = (params: unknown) => (params as { threadId: string }).threadId;
  const appServer = createFakeCodexAppServer({
    initialize: () => ({ userAgent: "paseo/0.177.1 (Windows; x86_64) (paseo; 0)" }),
    "thread/read": (params) =>
      threadOf(params) === "whole" ? { thread: { path: rollout } } : refuse("no rollout found"),
    "thread/archive": (params) => (threadOf(params) === "whole" ? {} : refuse("no rollout found")),
    "thread/delete": (params) => (threadOf(params) === "held" ? refuse("busy") : {}),
  });
  const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    appServerProcess: {
      resolvePrefix: async () => ({ command: "codex", args: [] }),
      spawn: () => appServer.child,
    },
  });
  try {
    expect(await client.deleteSessions(["whole", "headless", "held"])).toEqual([
      { sessionId: "whole", bytes: 1_234 },
      { sessionId: "headless", bytes: 0 },
    ]);
  } finally {
    await removeTempDir(folder);
  }
});
