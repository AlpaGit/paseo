// Fake Anthropic and OpenAI APIs for the real CLIs. The words of the last prompt choose the answer:
// "outil" runs a slow command, "fork_chat" forks, "réveil" sets a heartbeat.
import { randomUUID } from "node:crypto";
import http from "node:http";

const SLOW_MS = 45_000;

function lastPrompt(texts) {
  return texts.findLast((text) => !text.startsWith("<system-reminder>")) ?? "";
}

function answer({ prompt, prompts, afterTool, toolNames }) {
  const tool = (suffix) => toolNames.find((name) => name.endsWith(suffix));
  if (afterTool) return { text: "C'est lancé. Je continue de mon côté." };
  if (prompt.includes("You are now a fork"))
    return {
      text: `Piste explorée. Je connais les ${prompts.length} messages échangés avant moi.`,
    };
  if (prompt.includes("fork_chat") && tool("fork_chat"))
    return {
      tool: tool("fork_chat"),
      input: { title: "Piste SQLite", task: "Explore la piste SQLite et rends compte." },
    };
  if (prompt.includes("réveil") && tool("create_heartbeat"))
    return {
      tool: tool("create_heartbeat"),
      input: {
        name: "Surveiller la CI",
        prompt: "Regarde si la CI est passée.",
        cron: "*/20 * * * *",
        timezone: "Europe/Paris",
      },
    };
  if (prompt.includes("outil") && tool("Bash"))
    return { tool: tool("Bash"), input: { command: "sleep 40", description: "Attendre" } };
  const slow = prompt.includes("lentement");
  return {
    text: `Réponse ${prompts.length}. J'ai lu ${prompts.length} messages de vous dans cette session.`,
    delay: slow ? SLOW_MS : 0,
  };
}

function readAnthropic(body) {
  const blocks = (message) =>
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  const users = body.messages.filter((message) => message.role === "user");
  const texts = users.flatMap((message) =>
    blocks(message).flatMap((block) => (block.type === "text" ? [block.text] : [])),
  );
  return {
    prompt: lastPrompt(texts),
    prompts: texts.filter((text) => !text.startsWith("<")),
    afterTool: blocks(users.at(-1)).some((block) => block.type === "tool_result"),
    toolNames: (body.tools ?? []).map((tool) => tool.name),
  };
}

function readOpenAi(body) {
  const texts = body.input
    .filter((item) => item.type === "message" && item.role === "user")
    .flatMap((item) => item.content.map((part) => part.text ?? ""))
    .filter((text) => !/^(?:<|# AGENTS)/.test(text));
  return {
    prompt: lastPrompt(texts),
    prompts: texts,
    afterTool: body.input.at(-1).type.endsWith("_output"),
    toolNames: [],
  };
}

function anthropicEvents(model, reply) {
  const block = reply.tool
    ? { type: "tool_use", id: `toolu_${randomUUID()}`, name: reply.tool, input: {} }
    : { type: "text", text: "" };
  const delta = reply.tool
    ? { type: "input_json_delta", partial_json: JSON.stringify(reply.input) }
    : { type: "text_delta", text: reply.text };
  const usage = { input_tokens: 10, output_tokens: 10 };
  const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model };
  return [
    {
      type: "message_start",
      message: { ...message, content: [], stop_reason: null, stop_sequence: null, usage },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: reply.tool ? "tool_use" : "end_turn", stop_sequence: null },
      usage,
    },
    { type: "message_stop" },
  ];
}

function openAiEvents(reply) {
  const id = `resp_${randomUUID()}`;
  const content = [{ type: "output_text", text: reply.text }];
  const item = { type: "message", role: "assistant", id: `msg_${randomUUID()}`, content };
  const usage = { input_tokens: 10, output_tokens: 10, total_tokens: 20 };
  return [
    { type: "response.created", response: { id } },
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id, usage } },
  ];
}

export async function startFakeModels() {
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const anthropic = request.url.startsWith("/v1/messages") && !request.url.includes("count");
    if (request.method !== "POST" || !(anthropic || request.url.includes("/responses"))) {
      response.writeHead(404, { "content-type": "application/json" });
      return response.end("{}");
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const reply = answer(anthropic ? readAnthropic(body) : readOpenAi(body));
    const events = anthropic ? anthropicEvents(body.model, reply) : openAiEvents(reply);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const [first, ...rest] = events.map(
      (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
    );
    response.write(first);
    setTimeout(() => response.end(rest.join("")), reply.delay ?? 0);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
