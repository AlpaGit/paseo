import { expect, test } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "../codex-app-server-agent.js";
import { createFakeCodexAppServer, type FakeCodexAppServer } from "./test-utils/fake-app-server.js";

const VERSION = { initialize: () => ({ userAgent: "paseo/0.177.1 (Windows; x86_64) (paseo; 0)" }) };

function forks(appServer: FakeCodexAppServer) {
  return appServer.requests().filter((request) => request.method === "thread/fork");
}

/** A session with one finished turn and one at work, and the spare server a copy runs on. */
async function openChat() {
  const [main, spare] = [createFakeCodexAppServer(VERSION), createFakeCodexAppServer(VERSION)];
  const servers = [main, spare];
  const session = new CodexAppServerAgentSession(
    { provider: "codex", cwd: "/workspace/project", modeId: "auto", model: "gpt-5.4" },
    null,
    createTestLogger(),
    async () => servers.shift()!.child,
  );
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const prompt = async (id: string, turnId: string) => {
    await session.startTurn(id);
    main.startsTurn({ threadId: "thread-1", turnId });
    main.acceptsUserMessage({ threadId: "thread-1", turnId, itemId: id, text: id });
    await settle();
  };
  await prompt("first", "turn-first");
  main.completeTurn();
  await settle();
  await settle();
  await prompt("second", "turn-second");
  return { session, main, spare };
}

test("copies the thread on a server of its own, while the source goes on with its turn", async () => {
  const { session, main, spare } = await openChat();

  const copy = await session.copyConversation({ beforeMessageId: null });

  expect(copy).toMatchObject({ provider: "codex", sessionId: "forked-thread" });
  expect(copy?.metadata).toMatchObject({ threadId: "forked-thread", cwd: "/workspace/project" });
  expect(forks(spare)[0]?.params).toMatchObject({ threadId: "thread-1", beforeTurnId: null });
  expect(forks(main)).toEqual([]);
  expect(session.describePersistence()?.sessionId).toBe("thread-1");
  await session.close();
});

test("cuts before a prompt that opened its turn, and refuses one steered into it", async () => {
  const { session, main, spare } = await openChat();
  main.acceptsUserMessage({
    threadId: "thread-1",
    turnId: "turn-second",
    itemId: "steered",
    text: "steered",
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(await session.copyConversation({ beforeMessageId: "steered" })).toBeNull();
  await session.copyConversation({ beforeMessageId: "second" });

  expect(forks(spare).map((request) => request.params)).toMatchObject([
    { beforeTurnId: "turn-second" },
  ]);
  await session.close();
});
