// `codex app-server` with an image tool and no network. The words of a description choose the
// answer: "limite" (but not "limite google") and "refus" fail, "lent" takes a minute, anything else is a drawing.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { picture } from "../picture.mjs";

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.177.1");
  process.exit(0);
}
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const threadId = "thread-1";
const codexHome =
  process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME, ".codex");

function item(content) {
  send({ method: "item/completed", params: { threadId, turnId: "turn-1", item: content } });
}
function end(text) {
  if (text) item({ type: "agentMessage", id: "m", text });
  const turn = { id: "turn-1", status: "completed", items: [], error: null };
  send({ method: "turn/completed", params: { threadId, turn } });
}

function draw(request) {
  const image = { type: "imageGeneration", id: "call_1", result: "" };
  if (/limite(?! google)/.test(request)) {
    const resetsAt = Math.round(Date.now() / 1000) + 7200;
    return item({ ...image, status: "failed", failure: { type: "usageLimitExceeded", resetsAt } });
  }
  if (request.includes("refus")) {
    item({ ...image, status: "failed" });
    return end("The request was rejected by our safety system.");
  }
  const [, width = 1024, height = 1024] = /(\d{3,4})x(\d{3,4})/.exec(request) ?? [];
  const savedPath = path.join(codexHome, "generated_images", threadId, "call_1.png");
  mkdirSync(path.dirname(savedPath), { recursive: true });
  writeFileSync(savedPath, picture(Number(width), Number(height), request));
  item({ ...image, status: "completed", savedPath });
}

const ANSWERS = {
  initialize: {},
  "model/list": {
    data: [
      { id: "gpt-6.1-sol", isDefault: true },
      { id: "gpt-6-luna", supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
    ],
  },
  "thread/start": { thread: { id: threadId } },
  "turn/start": { turn: { id: "turn-1" } },
  "turn/interrupt": {},
};
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (!ANSWERS[method]) return send({ id, error: { code: -32601, message: "Not supported" } });
    send({ id, result: ANSWERS[method] });
    if (method !== "turn/start") return;
    const request = params.input[0].text;
    setTimeout(draw, request.includes("lent") ? 60_000 : 20, request);
  })
  .on("close", () => process.exit(0));
