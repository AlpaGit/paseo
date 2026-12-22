// `codex app-server`'s sign-in, without any network.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const lines = createInterface({ input: process.stdin });
lines.on("close", () => process.exit(0));
lines.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: {} });
  if (method !== "account/login/start") return;
  if (process.env.FAKE_DEVICE_CODE_OFF)
    return send({ id, error: { message: "device code login is not enabled for this account" } });
  const loginId = "login-1";
  send({
    id,
    result:
      params.type === "chatgptDeviceCode"
        ? {
            type: params.type,
            loginId,
            verificationUrl: "https://chatgpt.example/device",
            userCode: "AB12-CD34",
          }
        : { type: params.type, loginId, authUrl: "https://chatgpt.example/oauth" },
  });
  setTimeout(() => {
    writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "{}");
    send({ method: "account/login/completed", params: { loginId, success: true } });
  }, 20);
});
