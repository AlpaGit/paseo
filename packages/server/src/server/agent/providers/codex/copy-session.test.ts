import { expect, test } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { CodexAppServerAgentClient } from "../codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./test-utils/fake-app-server.js";

test("a thread another app writes to is forked, never resumed", async () => {
  const appServer = createFakeCodexAppServer({
    initialize: () => ({ userAgent: "paseo/0.177.1 (Windows; x86_64) (paseo; 0)" }),
  });
  const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    appServerProcess: {
      resolvePrefix: async () => ({ command: "codex", args: [] }),
      spawn: () => appServer.child,
    },
  });

  const copy = await client.copySession({ sessionId: "theirs", cwd: "/workspace/project" });

  expect(copy).toMatchObject({
    provider: "codex",
    sessionId: "forked-thread",
    metadata: { threadId: "forked-thread", cwd: "/workspace/project" },
  });
  const threads = appServer.requests().filter(({ method }) => method.startsWith("thread/"));
  expect(threads.map(({ method }) => method)).toEqual(["thread/fork"]);
  expect(threads[0]?.params).toMatchObject({ threadId: "theirs", cwd: "/workspace/project" });
});
