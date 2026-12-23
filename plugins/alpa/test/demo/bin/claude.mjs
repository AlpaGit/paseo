// A Claude Code that knows no model: it says which login and which session it runs on.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const option = (name) => {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const home = process.env.USERPROFILE || process.env.HOME;
const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
const loginDir = process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR || configDir;
const demo = process.env.ALPA_DEMO;

if (args.includes("--version")) {
  console.log("2.1.354 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "login") {
  console.log(
    "If the browser didn't open, visit: https://claude.example/oauth/authorize?state=demo",
  );
  createInterface({ input: process.stdin }).once("line", (line) => {
    if (!line.endsWith("#demo")) {
      console.error("Invalid code");
      process.exit(1);
    }
    const accessToken = path.basename(configDir);
    writeFileSync(
      path.join(configDir, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken, subscriptionType: "max", expiresAt: 4e12 } }),
    );
    process.exit(0);
  });
} else {
  converse();
}

function textOf({ message: { content } }) {
  return typeof content === "string" ? content : content.map(({ text = "" }) => text).join("");
}

function converse() {
  const login = JSON.parse(readFileSync(path.join(loginDir, ".credentials.json"), "utf8"))
    .claudeAiOauth.accessToken;
  const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
  const project = path.join(configDir, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
  const transcript = path.join(project, `${sessionId}.jsonl`);
  if (option("--resume") && !existsSync(transcript)) {
    console.error(`No conversation found with session ID: ${sessionId}`);
    process.exit(1);
  }
  mkdirSync(project, { recursive: true });
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const keep = (entry) =>
    appendFileSync(
      transcript,
      `${JSON.stringify({ ...entry, uuid: entry.uuid ?? randomUUID(), sessionId, cwd: process.cwd(), timestamp: new Date().toISOString() })}\n`,
    );
  const count = () =>
    existsSync(transcript)
      ? readFileSync(transcript, "utf8")
          .split("\n")
          .filter((line) => line.includes('"type":"user"')).length
      : 0;
  const model = option("--model") ?? "claude-opus-5-6";

  const asked = new Map();
  const calls = new Map();
  /** One of Paseo's own tools, reached as Claude Code reaches it. */
  async function mcp(method, params) {
    const requestId = randomUUID();
    const message = { jsonrpc: "2.0", id: randomUUID(), method, params };
    const answer = new Promise((resolve) => calls.set(requestId, resolve));
    send({
      type: "control_request",
      request_id: requestId,
      request: { subtype: "mcp_message", server_name: "paseo", message },
    });
    return (await answer)?.mcp_response?.result;
  }
  const approved = new Set();
  createInterface({ input: process.stdin }).on("line", (line) => void receive(JSON.parse(line)));
  /** "accord": asks for an approval, as a rule of the user's own makes Claude Code do in any mode. */
  function asksFirst(message) {
    if (approved.has(message.uuid) || !JSON.stringify(message.message).includes("accord"))
      return false;
    const requestId = randomUUID();
    asked.set(requestId, message);
    send({
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "echo demo" },
        tool_use_id: `toolu_${randomUUID()}`,
        matched_ask_rule: "Bash(echo:*)",
        decision_reason_type: "rule",
      },
    });
    return true;
  }
  async function receive(message) {
    if (message.type === "control_request") {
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
      return send({
        type: "control_response",
        response: { subtype: "success", request_id: message.request_id, response },
      });
    }
    if (message.type === "control_response" && calls.has(message.response?.request_id))
      return calls.get(message.response.request_id)(message.response.response);
    if (message.type === "control_response" && asked.has(message.response?.request_id)) {
      const waiting = asked.get(message.response.request_id);
      asked.delete(message.response.request_id);
      approved.add(waiting.uuid);
      return receive(waiting);
    }
    if (message.type !== "user") return;
    if (asksFirst(message)) return;
    keep({ type: "user", uuid: message.uuid, message: message.message });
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
    // A turn that only ends when it is cut.
    if (JSON.stringify(message.message).includes("longtemps")) return;
    const [, tool, input] = /outil ([a-z_]+) (\{.*?\})/.exec(textOf(message)) ?? [];
    if (tool) {
      await mcp("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "2.1.354" },
      });
      await mcp("tools/call", { name: tool, arguments: JSON.parse(input) });
    }
    const full =
      JSON.parse(readFileSync(path.join(demo, "usage.json"), "utf8"))[login]?.fiveHours >= 100;
    const text = full
      ? "You've hit your session limit · resets in 2 hours"
      : `Je tourne sur la connexion « ${login} ». Session ${sessionId.slice(0, 8)}, message ${count()} de cette session.`;
    const usage = {
      input_tokens: 10,
      output_tokens: 10,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    const reply = {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage,
    };
    const uuid = randomUUID();
    if (!full) keep({ type: "assistant", uuid, message: reply });
    send({
      type: "assistant",
      session_id: sessionId,
      uuid,
      parent_tool_use_id: null,
      message: reply,
      ...(full ? { error: "rate_limit" } : {}),
    });
    send({
      type: "result",
      subtype: "success",
      is_error: full,
      result: text,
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
}
