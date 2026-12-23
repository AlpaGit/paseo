// `agy acp` with an image tool and no network, as agy 1.6.2 talks. The words of a description
// choose the answer: "limite", "refus" and "panne" fail, "lent" takes a minute, anything else is a
// drawing. "jeton" also has the login written anew, under its name. In a chat, "propre outil" makes an image with agy's own tool.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { picture } from "../picture.mjs";

const args = process.argv.slice(2);
const flag = args.indexOf("--gemini_dir");
const home = process.env.USERPROFILE || process.env.HOME;
const app = path.join(flag === -1 ? path.join(home, ".gemini") : args[flag + 1], "antigravity-cli");
const signedIn = existsSync(path.join(app, "antigravity-oauth-token"));

if (args.includes("--version")) {
  console.log("1.6.2");
  process.exit(0);
}
if (args.includes("--status")) {
  if (!signedIn) console.error("Error: not signed in; run 'agy login' to sign in");
  process.exit(signedIn ? 0 : 1);
}

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, content) =>
  send({ method: "session/update", params: { sessionId, update: content } });
const PIXELS = { "1:1": [1024, 1024], "3:2": [1248, 832], "2:3": [832, 1248] };
const QUOTA =
  "image generation quota exceeded, try again later: You have exhausted your capacity on this model. Your quota will reset after 2h0m0s.";
const FAILURES = [
  ["limite", QUOTA],
  ["refus", "image failed to generate: no image generated in response"],
  ["panne", "image failed to generate: UNAVAILABLE (code 503): The model is overloaded."],
];

function draw(sessionId, request, done) {
  const call = { sessionUpdate: "tool_call_update", toolCallId: "call1", name: "generate_image" };
  update(sessionId, { ...call, sessionUpdate: "tool_call", status: "in_progress" });
  const failure = FAILURES.find(([word]) => request.includes(word))?.[1];
  if (failure) {
    update(sessionId, { ...call, status: "failed", rawOutput: failure });
    return done(failure);
  }
  const [width, height] = PIXELS[/AspectRatio: (\d:\d)/.exec(request)?.[1] ?? "1:1"];
  if (request.includes("jeton")) {
    const token = path.join(app, "antigravity-oauth-token");
    writeFileSync(`${token}.new`, "renewed");
    renameSync(`${token}.new`, token);
  }
  const folder = path.join(app, "brain", sessionId);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, `dessin_${Date.now()}.png`), picture(width, height, request));
  update(sessionId, { ...call, status: "completed" });
  done("done");
}

const models = ["gemini-4-neon", "gemini-3.8-flash", "gemini-3.8-flash-lite"];
const option = (id, name, values) => ({
  id,
  name,
  category: id,
  type: "select",
  currentValue: values[0],
  options: values.map((value) => ({ value, name: value })),
});
const configOptions = [
  option("model", "Model", models),
  option("mode", "Mode", ["default", "accept-edits"]),
];
const ANSWERS = {
  initialize: () => ({
    protocolVersion: 1,
    agentInfo: { name: "Antigravity ACP Server", version: "1.6.2" },
    agentCapabilities: {
      loadSession: true,
      mcpCapabilities: { http: true },
      _meta: { antigravity: { systemPrompt: { append: true } } },
    },
  }),
  "session/new": () => ({
    sessionId: randomUUID(),
    configOptions,
    models: {
      currentModelId: models[0],
      availableModels: models.map((modelId) => ({ modelId, name: modelId })),
    },
  }),
  "session/set_config_option": () => ({ configOptions }),
};

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "session/new" && !signedIn)
      return send({ id, error: { code: -32000, message: "Authentication required" } });
    if (method !== "session/prompt") return send({ id, result: ANSWERS[method]?.() ?? {} });
    const { sessionId, prompt } = params;
    const request = prompt.map((block) => block.text ?? "").join("");
    const say = (text) => {
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      send({ id, result: { stopReason: "end_turn" } });
    };
    const isImage = request.startsWith("Description:");
    if (!isImage && !request.includes("propre outil")) return say(`J'ai lu : « ${request} »`);
    const reply = isImage ? say : () => say("Voilà l'image.");
    setTimeout(draw, request.includes("lent") ? 60_000 : 10, sessionId, request, reply);
  })
  .on("close", () => process.exit(0));
