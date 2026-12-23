import { expect, test } from "vitest";
import { translate, type Shell } from "./command.js";
import { convertProjectFile } from "./project-file.js";
import { parseToml } from "./toml.js";

const SOURCE = `
# How a copy is prepared
setup = [
  "npm ci && npm run build", # the whole of it
  'cp "$A1PA_SOURCE/.env" .',
]
teardown = ["docker compose down"]
previewUrl = "http://127.0.0.1:$A1PA_PORT/admin"

[scripts.web]
run = "npm run dev -- --port $A1PA_PORT --api \${A1PA_SERVICE_MY_API_URL}"
service = true
health = "/healthz"

[scripts."my api"]
run = "node server.js"
service = true

[scripts.test]
run = "npm test"
`;

test("a project's file becomes a paseo.json with Paseo's names, off Windows as it is", () => {
  const { text, missing } = convertProjectFile(SOURCE, "linux");
  expect(JSON.parse(text!)).toEqual({
    worktree: {
      setup: ["npm ci && npm run build", 'cp "${PASEO_SOURCE_CHECKOUT_PATH}/.env" .'],
      teardown: ["docker compose down"],
    },
    scripts: {
      "my api": { type: "service", command: "node server.js" },
      test: { command: "npm test" },
      web: {
        type: "service",
        command: "npm run dev -- --port ${PASEO_PORT} --api ${PASEO_SERVICE_MY_API_URL}",
      },
    },
  });
  expect(missing).toEqual([
    { kind: "health", detail: "web: /healthz" },
    { kind: "preview", detail: "http://127.0.0.1:$A1PA_PORT/admin" },
  ]);
});

test("on Windows each command is told to the shell Paseo runs it in, or said to be missing", () => {
  const { text, missing } = convertProjectFile(SOURCE, "win32");
  expect(JSON.parse(text!)).toMatchObject({
    worktree: { setup: ["npm ci; if (-not $?) { exit 1 }; npm run build"] },
    scripts: {
      web: { command: "npm run dev -- --port %PASEO_PORT% --api %PASEO_SERVICE_MY_API_URL%" },
    },
  });
  expect(missing[0]).toEqual({ kind: "command", detail: 'cp "$A1PA_SOURCE/.env" .' });
});

const variables = new Map([["A1PA_PORT", "PASEO_PORT"]]);

test.each<[Shell, string, string | null]>([
  [
    "powershell",
    "npm run dev -- --port=$A1PA_PORT",
    `npm run dev '--' "--port=\${env:PASEO_PORT}"`,
  ],
  ["powershell", "npm i @scope/pkg -Pa.b", "npm i '@scope/pkg' '-Pa.b'"],
  ["cmd", "node -e 'go now' && npm test", 'node -e "go now" && npm test'],
  // What bash alone does, or would do otherwise.
  ["cmd", "rm -rf dist", null],
  ["cmd", "NODE_ENV=test npm test", null],
  ["cmd", "./run.sh", null],
  ["cmd", "echo $(date)", null],
  ["cmd", "npm test; npm run lint", null],
  ["cmd", "npm test || true", null],
  ["cmd", "ls *.ts", null],
  ["cmd", "echo 100%", null],
  ["cmd", "echo $HOME", null],
  ["bash", "PORT=${A1PA_PORT:-3000} npm start", null],
  ["bash", "echo $A1PA_SOURCE", null],
  ["bash", "PORT=$A1PA_PORT npm start | tee log", "PORT=${PASEO_PORT} npm start | tee log"],
])("%s: %s", (shell, command, expected) => {
  expect(translate(command, shell, variables)).toBe(expected);
});

test("TOML is read as it is written, and a file that is not is refused whole", () => {
  const file = parseToml(
    'a.b = "x\\ty\\u00e9"\n"c d" = \'\'\'\nraw \\n\'\'\'\ne = { f = true, g = [1, 2.5] }\n[h]\ni = """one \\\n   two"""\r\n',
  );
  expect(file.get("a")).toEqual(new Map([["b", "x\tyé"]]));
  expect(file.get("c d")).toBe("raw \\n");
  expect(file.get("e")).toEqual(
    new Map<string, unknown>([
      ["f", true],
      ["g", ["1", "2.5"]],
    ]),
  );
  expect(file.get("h")).toEqual(new Map([["i", "one two"]]));
  for (const wrong of [
    'a = "x',
    "a = 1\na = 2",
    "[a]\n[a]",
    "a = [1",
    "[[a]]",
    "a = 1 b = 2",
    "a =",
  ]) {
    expect(() => parseToml(wrong)).toThrow(/\(line \d\)/u);
  }
});
