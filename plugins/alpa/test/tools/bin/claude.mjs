// A Claude Code that knows no model. `discord {"action":"me"}` calls that tool with that input, and
// `tools` lists the tools the session got.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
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

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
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
  appendFileSync(
    transcript,
    `${JSON.stringify({ type: "assistant", uuid, message, sessionId })}\n`,
  );
  send({ type: "assistant", session_id: sessionId, uuid, parent_tool_use_id: null, message });
}
async function mcp(method, params) {
  const id = randomUUID();
  send({
    type: "control_request",
    request_id: id,
    request: {
      subtype: "mcp_message",
      server_name: "paseo",
      message: { jsonrpc: "2.0", id: randomUUID(), method, params },
    },
  });
  const response = await new Promise((resolve) => waiting.set(id, resolve));
  return response?.mcp_response?.result;
}

async function callTool(name, input) {
  const id = `toolu_${randomUUID()}`;
  say([{ type: "tool_use", id, name: `mcp__paseo__${name}`, input }]);
  const result = await mcp("tools/call", { name, arguments: input });
  const block = {
    type: "tool_result",
    tool_use_id: id,
    content: result?.content ?? "No such tool.",
    is_error: result?.isError === true,
  };
  send({
    type: "user",
    session_id: sessionId,
    uuid: randomUUID(),
    parent_tool_use_id: null,
    message: { role: "user", content: [block] },
  });
  return result?.isError ? "L'outil a refusé." : "C'est fait.";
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
  await mcp("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "2.1.354" },
  });
  const [, name, input] = /^([a-z_]+) (\{.*\})/.exec(text) ?? [];
  let reply = `J'ai lu : « ${text} »`;
  if (name) reply = await callTool(name, JSON.parse(input));
  else if (text.startsWith("tools"))
    reply = JSON.stringify((await mcp("tools/list", {})).tools.map((tool) => tool.name));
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
    return;
  }
  if (message.type === "control_request") {
    const response =
      message.request.subtype === "initialize"
        ? {
            commands: [],
            output_style: "default",
            available_output_styles: ["default"],
            account: {},
            models: [{ value: model, displayName: "Opus 5.6", description: "Demo" }],
          }
        : {};
    send({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response },
    });
    return;
  }
  if (message.type !== "user") return;
  appendFileSync(
    transcript,
    `${JSON.stringify({ type: "user", uuid: message.uuid, message: message.message, sessionId })}\n`,
  );
  const { content } = message.message;
  const text =
    typeof content === "string"
      ? content
      : content.map((block) => (block.type === "text" ? block.text : "")).join("");
  void run(text);
});
