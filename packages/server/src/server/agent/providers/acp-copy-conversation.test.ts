import { afterEach, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ACPAgentSession } from "./acp-agent.js";

/** An ACP agent that answers with the capabilities it is given and says which sessions it closed. */
const AGENT = `
  const sessionCapabilities = JSON.parse(process.argv[1]);
  let closed = 0;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    const answers = {
      initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities } }),
      "session/new": () => ({ sessionId: "source" }),
      "session/fork": () => ({ sessionId: "copy-of-" + params.sessionId + "-after-" + closed }),
      "session/close": () => { if (params.sessionId !== "source") closed += 1; return {}; },
    };
    if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: answers[method]?.() ?? {} }));
  });
`;

const sessions: ACPAgentSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

async function open(sessionCapabilities: object): Promise<ACPAgentSession> {
  const session = new ACPAgentSession(
    { provider: "demo-acp", cwd: process.cwd() },
    {
      provider: "demo-acp",
      logger: createTestLogger(),
      defaultCommand: [process.execPath, "-e", AGENT, JSON.stringify(sessionCapabilities)],
      defaultModes: [],
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
    },
  );
  sessions.push(session);
  await session.initializeNewSession();
  return session;
}

test("copies a whole session, releases the copy, and keeps the source", async () => {
  const session = await open({ fork: {}, close: {} });

  const first = await session.copyConversation({ beforeMessageId: null });
  const second = await session.copyConversation({ beforeMessageId: null });

  expect(first).toMatchObject({ provider: "demo-acp", sessionId: "copy-of-source-after-0" });
  expect(second?.sessionId).toBe("copy-of-source-after-1");
  expect(session.describePersistence()?.sessionId).toBe("source");
});

test("copies nothing without the capability, nor up to a prompt", async () => {
  const [without, whole] = await Promise.all([open({}), open({ fork: {} })]);

  expect(await without.copyConversation({ beforeMessageId: null })).toBeNull();
  expect(await whole.copyConversation({ beforeMessageId: "message-1" })).toBeNull();
});
