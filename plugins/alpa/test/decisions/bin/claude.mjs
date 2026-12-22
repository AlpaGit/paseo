// A Claude Code that knows no model: a word of the message picks what it asks.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const COLOR = {
  question: "Quelle base de données pour les réglages ?",
  context: "Les deux conviennent. SQLite demande une dépendance de plus.",
  options: [
    {
      label: "Un fichier JSON",
      detail: "Rien à installer, lisible à la main.",
      recommended: true,
    },
    { label: "SQLite", detail: "Plus rapide au-delà de quelques milliers d'entrées." },
  ],
};
const PLATFORMS = {
  question: "Quelles plateformes couvrir d'abord ?",
  options: [
    { label: "Windows", recommended: true },
    { label: "macOS", recommended: true },
    { label: "Linux" },
  ],
  multiple: true,
};
const PUBLISH = {
  question: "Publier la version 1.2 sur npm ?",
  context: "Une version publiée ne se retire plus après 72 heures.",
  options: [{ label: "Attendre la relecture", recommended: true }, { label: "Publier maintenant" }],
  blocks: true,
};
const NAME = {
  question: "Comment nommer le projet ?",
  context: "Le nom apparaît dans le menu et sur le site.",
};
const CALLS = {
  une: { questions: [COLOR] },
  trois: { questions: [COLOR, PLATFORMS, PUBLISH], next: "écrire les tests" },
  libre: { questions: [NAME] },
  bloque: { questions: [PUBLISH] },
  suite: { next: "écrire les tests du module" },
  long: { questions: [COLOR] },
  mixte: { questions: [COLOR] },
};
const NATIVE = {
  questions: [
    {
      question: "Quel style de test ?",
      header: "Tests",
      multiSelect: false,
      options: [
        { label: "Unitaires (Recommended)", description: "Rapides et ciblés." },
        { label: "De bout en bout", description: "Plus lents." },
      ],
    },
  ],
};

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.354 (Claude Code)");
  process.exit(0);
}
function option(name) {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const model = option("--model") ?? "claude-opus-5-6";
const project = path.join(
  process.env.USERPROFILE || process.env.HOME,
  ".claude",
  "projects",
  process.cwd().replace(/[^a-zA-Z0-9]/g, "-"),
);
mkdirSync(project, { recursive: true });
const transcript = path.join(project, `${sessionId}.jsonl`);
const usage = { input_tokens: 10, output_tokens: 10 };

const waiting = new Map();
/** Messages that came while a turn ran. */
const steered = [];
let turn = null;

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function keep(entry) {
  const common = { sessionId, cwd: process.cwd(), timestamp: new Date().toISOString() };
  appendFileSync(transcript, `${JSON.stringify({ uuid: randomUUID(), ...entry, ...common })}\n`);
}
function request(body) {
  const id = randomUUID();
  send({ type: "control_request", request_id: id, request: body });
  return new Promise((resolve) => waiting.set(id, resolve));
}
function say(content) {
  const message = {
    id: `msg_${randomUUID()}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: "end_turn",
    stop_sequence: null,
    usage,
  };
  const uuid = randomUUID();
  keep({ type: "assistant", uuid, message });
  send({ type: "assistant", session_id: sessionId, uuid, parent_tool_use_id: null, message });
}
function toolResult(id, content) {
  const message = { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] };
  send({
    type: "user",
    session_id: sessionId,
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message,
  });
}
async function mcp(method, params) {
  const { mcp_response: reply } = await request({
    subtype: "mcp_message",
    server_name: "paseo",
    message: { jsonrpc: "2.0", id: randomUUID(), method, params },
  });
  return reply?.result;
}
async function ask(input) {
  const id = `toolu_${randomUUID()}`;
  say([{ type: "tool_use", id, name: "mcp__paseo__ask", input }]);
  await mcp("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "2.1.354" },
  });
  const result = await mcp("tools/call", { name: "ask", arguments: input });
  const text = result?.content?.[0]?.text ?? "L'outil ask n'est pas offert.";
  toolResult(id, text);
  return text;
}
async function askNatively() {
  const id = `toolu_${randomUUID()}`;
  say([{ type: "tool_use", id, name: "AskUserQuestion", input: NATIVE }]);
  const answer = await request({
    subtype: "can_use_tool",
    tool_name: "AskUserQuestion",
    input: NATIVE,
    tool_use_id: id,
  });
  const text = JSON.stringify(answer?.updatedInput?.answers ?? answer?.message ?? null);
  toolResult(id, text);
  return text;
}

async function run(text) {
  send({
    type: "system",
    subtype: "init",
    session_id: sessionId,
    uuid: randomUUID(),
    cwd: process.cwd(),
    model,
    tools: [],
    mcp_servers: [],
    permissionMode: "default",
    apiKeySource: "none",
    slash_commands: [],
    output_style: "default",
    skills: [],
    plugins: [],
    claude_code_version: "2.1.354",
  });
  const word = Object.keys(CALLS).find((candidate) => new RegExp(`\\b${candidate}\\b`).test(text));
  let reply = `J'ai lu : « ${text} »`;
  if (/^(Answers to your|Go on with)/.test(text)) reply = "Bien reçu, je continue avec ça.";
  else if (/\bnative\b/.test(text)) reply = `Réponse native : ${await askNatively()}`;
  else if (word) {
    const told = await ask(CALLS[word]);
    reply = `L'outil m'a dit :\n\n${told}`;
  }
  if (word === "mixte") reply += `\n\nRéponse native : ${await askNatively()}`;
  if (word === "long") for (let k = 0; k < 30 && steered.length === 0; k++) await pause(500);
  if (steered.length > 0) reply += `\n\nReçu pendant le tour : ${steered.splice(0).join(" / ")}`;
  say([{ type: "text", text: reply }]);
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    result: reply,
    session_id: sessionId,
    uuid: randomUUID(),
    duration_ms: 10,
    duration_api_ms: 10,
    num_turns: 1,
    total_cost_usd: 0,
    usage,
    modelUsage: {},
    permission_denials: [],
    stop_reason: "end_turn",
  });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_response") {
    const { request_id: id, response } = message.response;
    waiting.get(id)?.(response);
    waiting.delete(id);
  } else if (message.type === "control_request") {
    const response =
      message.request.subtype === "initialize"
        ? {
            commands: [],
            output_style: "default",
            available_output_styles: ["default"],
            account: {},
            models: [{ value: "claude-opus-5-6", displayName: "Opus 5.6", description: "Demo" }],
          }
        : {};
    send({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response },
    });
  } else if (message.type === "user") {
    const { content } = message.message;
    const text =
      typeof content === "string" ? content : content.map((block) => block.text ?? "").join("");
    keep({ type: "user", uuid: message.uuid, message: message.message });
    if (turn) steered.push(text);
    else
      turn = run(text).finally(() => {
        turn = null;
      });
  }
});
