// A Claude Code that knows no model: it works, judges and reviews as the words it gets say.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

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
const home = process.env.USERPROFILE || process.env.HOME;
const project = path.join(home, ".claude", "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
mkdirSync(project, { recursive: true });
const transcript = path.join(project, `${sessionId}.jsonl`);
const usage = { input_tokens: 10, output_tokens: 10 };
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let turn = null;
const running = { interrupted: false };

function keep(entry) {
  const common = { sessionId, cwd: process.cwd(), timestamp: new Date().toISOString() };
  appendFileSync(transcript, `${JSON.stringify({ uuid: randomUUID(), ...entry, ...common })}\n`);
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
function callTool(name, input, output) {
  const id = `toolu_${randomUUID()}`;
  say([{ type: "tool_use", id, name, input }]);
  const content = [{ type: "tool_result", tool_use_id: id, content: output }];
  const message = { role: "user", content };
  const uuid = randomUUID();
  keep({ type: "user", uuid, message });
  send({ type: "user", session_id: sessionId, uuid, parent_tool_use_id: null, message });
}
function write(name, content) {
  const file = path.join(process.cwd(), name);
  writeFileSync(file, content);
  callTool("Write", { file_path: file, content }, `File created successfully at: ${file}`);
}

function judge(text) {
  if (/bloque/.test(text))
    return {
      verdict: "blocked",
      reason: "La publication demande un jeton npm que seul l'utilisateur peut donner.",
    };
  if (/The chat's latest messages[\s\S]*42 passed/.test(text))
    return { verdict: "done", reason: "Les 42 tests passent et le fichier demandé existe." };
  return {
    verdict: "continue",
    reason: "Le fichier est écrit, mais aucun test n'a été lancé.",
    next_step: "Lancer les tests et montrer leur résultat.",
  };
}
const REVIEW = `1. **reglages.js:1** La valeur par défaut est vide : une première ouverture échoue. Donner \`{}\`.
2. **reglages.js** Aucun test ne couvre la lecture d'un fichier illisible. En ajouter un.`;

/** What it answers, or null for a turn that fails. */
async function work(text) {
  if (text.includes("Goal review:")) return JSON.stringify(judge(text));
  if (text.includes("Review, adversarially"))
    return text.includes("reglages.test.js") ? "No findings." : REVIEW;
  if (text.startsWith("[Review]")) {
    write("reglages.js", "export const reglages = {};\n");
    write("reglages.test.js", "// lit un fichier illisible\n");
    return "Les deux points sont corrigés : la valeur par défaut, et un test du fichier illisible.";
  }
  if (text.startsWith("[Goal] Not met yet") || text.includes("passing failure")) {
    const once = path.join(home, `panne-${sessionId}`);
    if (/panne/.test(text) && !existsSync(once)) {
      writeFileSync(once, "");
      return null;
    }
    callTool("Bash", { command: "npm test" }, "42 passed");
    return "Les 42 tests passent.";
  }
  if (text.startsWith("[Goal]") || /écris/i.test(text)) {
    write("reglages.js", "export const reglages = null;\n");
    return "Le module des réglages est écrit.";
  }
  return `J'ai lu : « ${text} »`;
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
  running.interrupted = false;
  for (let k = 0; k < (/\blent\b/.test(text) ? 40 : 2) && !running.interrupted; k++)
    await pause(500);
  const reply = running.interrupted ? "" : await work(text);
  const { interrupted } = running;
  const failed = reply === null;
  if (reply) say([{ type: "text", text: reply }]);
  send({
    type: "result",
    subtype: failed || interrupted ? "error_during_execution" : "success",
    is_error: failed || interrupted,
    result: reply ?? "",
    ...(failed ? { errors: ["API Error: 529 Overloaded"] } : {}),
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
  if (message.type === "control_request") {
    if (message.request.subtype === "interrupt") running.interrupted = true;
    const response =
      message.request.subtype === "initialize"
        ? {
            commands: [],
            output_style: "default",
            available_output_styles: ["default"],
            account: {},
            models: [
              { value: "claude-opus-5-6", displayName: "Opus 5.6", description: "Demo" },
              { value: "claude-sonnet-5-6", displayName: "Sonnet 5.6", description: "Demo" },
            ],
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
    turn = (turn ?? Promise.resolve()).then(() => run(text));
  }
});
