// The shared Discord bridge, without Discord: it writes down what it is asked and sends nothing.
import { createServer } from "node:http";

const ANSWERS = {
  discord_me: "Account: Démo (@demo uid=1)\nOpen: serveur Atelier, #general (channel_id=20)",
  discord_guilds: "guild_id=10 | Atelier\nguild_id=11 | Lecture",
  discord_dms: "Recent DMs (1):\n- channel_id=30 | Alex (@alex, uid=2)",
  discord_channels: "Channels in Atelier (1):\n- channel_id=20 | #general | topic: tout et rien",
  discord_read:
    "[2026-12-22 14:02 id=100] Alex(uid=2): La maquette est prête.\n[2026-12-22 14:05 id=101] Sam(uid=3): Je regarde ce soir.",
};

export function startFakeDiscord(port) {
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const json = (body) => response.end(JSON.stringify(body));
    if (request.url === "/health")
      return json({ ok: true, server: "discord-phoenix-mcp", sunbirdConnected: true });
    const { name, arguments: input } = JSON.parse(text);
    console.log(`[fake discord] ${name} ${JSON.stringify(input)}`);
    if (name === "discord_send")
      return json({
        ok: true,
        text: `Sent 1 message(s) to channel_id=${input.channel_id} (id=102).`,
      });
    const answer = ANSWERS[name];
    return json(answer ? { ok: true, text: answer } : { ok: false, error: "Not in this demo." });
  });
  server.listen(port, "127.0.0.1");
  return server;
}
