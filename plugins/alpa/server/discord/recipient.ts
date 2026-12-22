import type { RemoteBridge } from "./remote.js";

const MAX_NAME = 160;

function nameIn(list: string, channelId: string): string | null {
  const start = `- channel_id=${channelId} | `;
  const lines = list.split("\n").filter((entry) => entry.startsWith(start));
  // Twice the same ID: a name made to look like a line of the list.
  if (lines.length !== 1) return null;
  return lines[0]!.slice(start.length).split(" | topic: ", 1)[0]!.slice(0, MAX_NAME);
}

/** The name Discord gives a channel. The agent's own word for it is never shown to the user. */
export async function recipientName(
  bridge: RemoteBridge,
  { channelId, guildId }: { channelId: string; guildId: string | undefined },
  signal: AbortSignal,
): Promise<string | null> {
  const direct = nameIn(await bridge.ask({ action: "dms", limit: 150 }, signal), channelId);
  if (direct || !guildId) return direct;
  const list = await bridge.ask({ action: "channels", guild_id: guildId }, signal);
  const channel = nameIn(list, channelId);
  const server = /^Channels in (.*) \(\d+\):/.exec(list)?.[1]?.slice(0, MAX_NAME);
  return channel && server ? `${channel}, ${server}` : channel;
}
