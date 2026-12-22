import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentToolContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CHAT_KEY, type SkillsChoices } from "../../shared/skills/contracts.js";
import { SkillLibrary } from "./library.js";
import { SkillsRuntime } from "./runtime.js";

type Paseo = AgentToolContext["paseo"];

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "alpa-skills-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface Agent {
  id: string;
  parent?: string;
  metadata?: Record<string, unknown>;
}

const PARENT = "paseo.parent-agent-id";

/** The daemon as the feature reads it: its agents, and one workspace in one project. */
function daemon(agents: readonly Agent[]): Paseo {
  const snapshot = ({ id, parent, metadata }: Agent) => ({
    agent: { id, labels: parent ? { [PARENT]: parent } : {}, metadata: metadata ?? {} },
  });
  return {
    agents: {
      ref: (id: string) => ({
        refresh: async () => {
          const agent = agents.find((candidate) => candidate.id === id);
          return agent ? snapshot(agent) : null;
        },
      }),
      list: async ({ filter }: { filter: { labels: Record<string, string> } }) => ({
        entries: agents.filter(({ parent }) => parent === filter.labels[PARENT]).map(snapshot),
      }),
    },
    workspaces: { ref: () => ({ refresh: async () => ({ projectId: "shop" }) }) },
  } as unknown as Paseo;
}

async function open({
  files = ["README.md"],
  request = {},
  tools = true,
  choices = {},
  agents = [],
  known = [],
}: {
  files?: string[];
  request?: Partial<PluginSessionOpenRequest>;
  tools?: boolean;
  choices?: Partial<SkillsChoices>;
  agents?: Agent[];
  known?: string[];
}) {
  const cwd = path.join(root, "project");
  for (const file of files) {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), "");
  }
  const runtime = new SkillsRuntime({
    library: new SkillLibrary(root),
    readChoices: async () => ({ modes: {}, projects: {}, ...choices }),
    windows: false,
    skillsOfCli: async () => new Set(known),
  });
  const { prompt, tool } = await runtime.open(daemon(agents), {
    agentId: "me",
    workspaceId: "w",
    provider: "claude",
    cwd,
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    capabilities: { tools, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    tools: [],
    env: {},
    mcpServers: {},
    ...request,
  });
  const load = async (name: string) =>
    (await tool!.execute({ name }, {} as AgentToolContext)) as { text: string; isError?: boolean };
  return {
    prompt: prompt ?? "",
    tool,
    load,
    given: [...(prompt ?? "").matchAll(/<skill name="([^"]+)">/g)].map((match) => match[1]),
  };
}

test("a session starts with the skills its project calls for", async () => {
  const rust = await open({ files: ["AGENTS.md", "crates/core/Cargo.toml", "crates/core/a.rs"] });
  expect(rust.given).toEqual([
    "natural-writing",
    "unfinished-work",
    "testing",
    "rust",
    "agents-md",
    "quiet-windows",
    "decisions",
  ]);
  expect(rust.prompt).not.toContain("- frontend-design:");
  expect(rust.prompt).toContain("- paseo-handoff:");
});

test("an empty folder says nothing of the work to come", async () => {
  const { given, prompt } = await open({});
  expect(given).not.toContain("rust");
  for (const name of ["rust", "frontend-design", "testing"]) expect(prompt).toContain(`- ${name}:`);
});

test("the closest choice wins: the chat's, the project's, then everywhere", async () => {
  const choices: SkillsChoices = {
    modes: { testing: "off", "natural-writing": "off", "parallel-agents": "always" },
    projects: { shop: { modes: { testing: "always", rust: "always" }, development: false } },
  };
  const metadata = { [CHAT_KEY]: { modes: { rust: "off" } } };
  const { given } = await open({ choices, request: { metadata } });
  expect(given).toEqual([
    "unfinished-work",
    "testing",
    "quiet-windows",
    "parallel-agents",
    "decisions",
  ]);
});

test("a skill the CLI lists too is described once, and loaded from here", async () => {
  const { prompt, load } = await open({ known: ["paseo-handoff", "other"] });
  expect(prompt).not.toContain("- paseo-handoff:");
  expect(prompt).toContain("not with your own skill tool: paseo-handoff.");
  expect((await load("paseo-handoff")).text).toContain("# Handoff");
});

test("an agent without Paseo's tools reads only what it can follow", async () => {
  const { prompt, given, tool } = await open({ tools: false });
  expect(tool).toBeNull();
  expect(given).toEqual(["natural-writing", "unfinished-work", "quiet-windows"]);
  expect(prompt).not.toContain("Listed skills:");
});

test("an agent that takes no instructions finds its skills on the tool", async () => {
  const { prompt, tool } = await open({
    request: {
      provider: "copilot",
      capabilities: {
        tools: true,
        disabledTools: ["ask"],
        appendSystemPrompt: false,
        mcpServers: true,
      },
    },
  });
  expect(prompt).toBe("");
  expect(tool!.description).toContain("natural-writing, unfinished-work, quiet-windows.");
  expect(tool!.description).toContain("- testing:");
});

test("the tool gives a skill's text as it is now, and names the ones there are", async () => {
  const { load } = await open({});
  await new SkillLibrary(root).save("testing", "---\nname: testing\n---\nOne test a rule.");
  expect((await load("testing")).text).toBe('<skill name="testing">\nOne test a rule.\n</skill>');
  expect(await load("cooking")).toMatchObject({ isError: true });
});

test("a chat that comes back with subagents leads them", async () => {
  const agents = [{ id: "worker", parent: "me" }];
  expect((await open({ agents })).given).not.toContain("orchestrator");
  expect((await open({ agents, request: { reason: "resume" } })).given).toContain("orchestrator");
});

test("a hard cutover follows what the user said is not in production", async () => {
  const agents = [
    { id: "lead", metadata: { [CHAT_KEY]: { unreleased: true } } },
    { id: "worker", parent: "lead" },
  ];
  const request = { labels: { [PARENT]: "worker" } };
  expect((await open({ agents, request })).given.at(-1)).toBe("hardcutover-feature");
  const projects = { shop: { modes: {}, development: true } };
  const covered = await open({ agents, request, choices: { projects } });
  expect(covered.given.at(-1)).toBe("hardcutover");
  const always = await open({ choices: { modes: { hardcutover: "always" } } });
  expect(always.given).not.toContain("hardcutover");
});

test("a skill of the user's applies where its paths match", async () => {
  await new SkillLibrary(root).save(null, "---\nname: sql\npaths: '*.sql'\n---\nIndexes first.");
  expect((await open({})).prompt).toContain("- sql: Indexes first.");
  expect((await open({ files: ["db/schema.sql"] })).given).toContain("sql");
});
