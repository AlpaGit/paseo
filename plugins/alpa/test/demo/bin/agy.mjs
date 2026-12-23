// An agy that knows no model: over ACP, it says which Google account and which session it runs on.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const home = process.env.USERPROFILE || process.env.HOME;
const flag = args.indexOf("--gemini_dir");
const folder = flag === -1 ? path.join(home, ".gemini") : args[flag + 1];
const app = path.join(folder, "antigravity-cli");
const token = path.join(app, "antigravity-oauth-token");
const login = existsSync(token) ? readFileSync(token, "utf8").trim() : null;
const usageOf = (name) =>
  JSON.parse(readFileSync(path.join(process.env.ALPA_DEMO, "usage.json"), "utf8"))[name];

if (args.includes("--version")) {
  console.log("1.6.2");
} else if (args.includes("--status")) {
  if (!login) console.error("Error: not signed in; run 'agy login' to sign in");
  process.exit(login ? 0 : 1);
} else if (args.includes("--login")) {
  console.log("Open this link in a browser to log in with Google:\n");
  console.log("  https://accounts.google.com/o/oauth2/auth?state=demo\n");
  createInterface({ input: process.stdin }).once("line", (line) => {
    if (!line.endsWith("demo")) process.exit(1);
    mkdirSync(app, { recursive: true });
    writeFileSync(token, path.basename(folder));
    process.exit(0);
  });
} else if (args.includes("/usage")) {
  printUsage();
} else {
  serve();
}

function printUsage() {
  const usage = usageOf(login);
  if (!usage) {
    console.error("Authentication required.");
    process.exit(1);
  }
  const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const buckets = (id, fiveHours, week) => [
    {
      id: `${id}-weekly`,
      name: "Weekly Limit Remaining",
      window: "weekly",
      remaining_fraction: 1 - week / 100,
      reset_time: inHours(usage.weekResetsIn),
    },
    {
      id: `${id}-5h`,
      name: "Five Hour Limit Remaining",
      window: "5h",
      remaining_fraction: 1 - fiveHours / 100,
      reset_time: inHours(1.4),
    },
  ];
  const groups = [
    { name: "Gemini Models", buckets: buckets("gemini", usage.fiveHours, usage.week) },
    { name: "Claude and GPT models", buckets: buckets("3p", 12, 30) },
  ];
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }));
}

function serve() {
  const send = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
  const update = (sessionId, sessionUpdate, rest) =>
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...rest } } });
  const file = (sessionId) => path.join(app, "conversations", `${sessionId}.db`);
  /** "panne" in a message: the network is gone for this chat until `reseau.txt` says "ok". */
  const isCut = (sessionId, prompt) => {
    const mark = `${file(sessionId)}.cut`;
    if (prompt.some((block) => /panne/.test(block.text ?? ""))) writeFileSync(mark, "");
    const network = path.join(process.env.ALPA_DEMO, "reseau.txt");
    const back = existsSync(network) && readFileSync(network, "utf8").trim() === "ok";
    return existsSync(mark) && !back;
  };
  const select = (id, name, category, options) => ({
    id,
    name,
    category,
    type: "select",
    currentValue: options[0][0],
    options: options.map(([value, label]) => ({ value, name: label })),
  });
  const configOptions = [
    select("model", "Model", "model", [
      ["gemini-4-neon", "Gemini 4 Neon"],
      ["gemini-3.8-flash", "Gemini 3.8 Flash"],
      ["claude-opus-5-5", "Claude Opus 5.5"],
    ]),
    select("mode", "Mode", "mode", [
      ["default", "Default"],
      ["accept-edits", "Accept edits"],
    ]),
  ];
  const opened = (sessionId) =>
    setTimeout(() => update(sessionId, "available_commands_update", { availableCommands: [] }), 5);

  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize")
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "Antigravity ACP Server", version: "1.6.2" },
          agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
        },
      });
    if (method === "session/new" || method === "session/load") {
      if (!login) return send({ id, error: { code: -32000, message: "Authentication required" } });
      const sessionId = params.sessionId ?? randomUUID();
      if (params.sessionId && !existsSync(file(sessionId)))
        return send({ id, error: { code: -32002, message: `Session not found: ${sessionId}` } });
      if (params.sessionId)
        for (const entry of readFileSync(file(sessionId), "utf8").split("\n").filter(Boolean)) {
          const { role, text } = JSON.parse(entry);
          update(sessionId, `${role}_message_chunk`, { content: { type: "text", text } });
        }
      send({ id, result: { sessionId, configOptions } });
      return opened(sessionId);
    }
    if (method === "session/set_config_option") {
      const option = configOptions.find((candidate) => candidate.id === params.configId);
      if (option) option.currentValue = params.value;
      return send({ id, result: { configOptions } });
    }
    if (method !== "session/prompt") return id === undefined ? undefined : send({ id, result: {} });
    const { sessionId } = params;
    mkdirSync(path.dirname(file(sessionId)), { recursive: true });
    const keep = (role, text) =>
      appendFileSync(file(sessionId), `${JSON.stringify({ role, text })}\n`);
    keep("user", params.prompt.map((block) => block.text ?? "").join(""));
    const count = readFileSync(file(sessionId), "utf8").split('"role":"user"').length - 1;
    const full =
      configOptions[0].currentValue.startsWith("gemini") && usageOf(login)?.fiveHours >= 100;
    if (isCut(sessionId, params.prompt)) {
      const text = "\n⚠ There was a network issue connecting to the server, please try again.\n";
      update(sessionId, "agent_message_chunk", { content: { type: "text", text } });
      return send({ id, result: { stopReason: "end_turn" } });
    }
    const text = full
      ? "\n⚠ You have exhausted your capacity on this model. Your quota will reset after 1h24m0s.\n"
      : `Je tourne sur le compte Google « ${login} ». Session ${sessionId.slice(0, 8)}, message ${count} de cette session.`;
    if (!full) keep("agent", text);
    update(sessionId, "agent_message_chunk", { content: { type: "text", text } });
    send({ id, result: { stopReason: "end_turn" } });
  });
}
