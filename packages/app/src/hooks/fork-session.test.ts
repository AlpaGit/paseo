import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { expect, test, vi } from "vitest";
import { forkSession } from "./fork-session";

function host(answer: () => Promise<unknown>) {
  const invokePluginRpc = vi.fn<DaemonClient["invokePluginRpc"]>(answer);
  return { client: { invokePluginRpc } as unknown as DaemonClient, invokePluginRpc };
}

const COPIED = { fork: { agentId: "fork-1", workspaceId: "workspace-1" }, notice: null };

test.each([
  [undefined, null],
  [{ boundaryCursor: { epoch: "e", seq: 4 }, boundaryMessageId: "m" }, { seq: 4 }],
  [{ boundaryMessageId: "m" }, { messageId: "m" }],
])("asks the host for a copy through the chosen reply", async (boundary, through) => {
  const { client, invokePluginRpc } = host(async () => COPIED);

  await expect(forkSession(client, "agent-1", boundary)).resolves.toEqual(COPIED);
  expect(invokePluginRpc).toHaveBeenCalledWith(
    "alpa",
    "fork.copy",
    expect.objectContaining({ agentId: "agent-1", through }),
  );
});

test("a host without the plugin leaves the excerpt as the way to fork", async () => {
  const { client } = host(async () => {
    throw new Error("Plugin is not running");
  });

  await expect(forkSession(client, "agent-1", undefined)).resolves.toBeNull();
});
