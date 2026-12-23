import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginHandlerContext,
  type PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { REVIEW_KEY } from "../../shared/review/contracts.js";
import {
  CHAT_KEY,
  chatChoicesSchema,
  type ChatChoices,
  type Mode,
  type SkillsChoices,
  type SkillView,
} from "../../shared/skills/contracts.js";
import {
  estimateTokens,
  LOAD_TOOL,
  skillsPrompt,
  toolDescription,
  whole,
  type Selection,
} from "./block.js";
import { skillsOfCli, takesInstructions } from "./cli.js";
import type { Skill, SkillLibrary } from "./library.js";
import { ProjectLooks } from "./project.js";
import { judge, probesFor, type Situation, type Verdict } from "./state.js";

type Paseo = PluginHandlerContext["paseo"];
type Metadata = Readonly<Record<string, unknown>>;

const PARENT_LABEL = "paseo.parent-agent-id";
const NO_CHOICES: ChatChoices = { modes: {}, unreleased: false };

export interface RuntimeOptions {
  library: SkillLibrary;
  readChoices(): Promise<SkillsChoices>;
  windows: boolean;
  /** The names of the skills an agent's CLI lists by itself. */
  skillsOfCli?: typeof skillsOfCli;
}

/** One place where skills apply: a project, or a chat in it. */
interface Place {
  cwd: string;
  projectId: string | null;
  agent: { id: string; metadata: Metadata; parentId: string | null; isNew: boolean } | null;
  asks: boolean;
  delegates: boolean;
}

interface Judged {
  skill: Skill;
  verdict: Verdict;
}

export class SkillsRuntime {
  private readonly looks = new ProjectLooks();
  private readonly options: Required<RuntimeOptions>;

  constructor(options: RuntimeOptions) {
    this.options = { skillsOfCli, ...options };
  }

  /** What a session that opens reads of the skills, by each way its provider takes. */
  async open(
    paseo: Paseo,
    request: PluginSessionOpenRequest,
  ): Promise<{ prompt: string | null; tool: AgentToolDefinition | null }> {
    const { capabilities, provider, cwd, env, labels, metadata } = request;
    const has = (tool: string) => capabilities.tools && !capabilities.disabledTools.includes(tool);
    const choices = await this.options.readChoices();
    const judged = await this.judgeAll(paseo, choices, {
      cwd,
      projectId: await projectOf(paseo, choices, request.workspaceId),
      agent: {
        id: request.agentId,
        metadata,
        parentId: labels[PARENT_LABEL] ?? null,
        isNew: request.reason === "create",
      },
      asks: has("ask"),
      delegates: has("create_agent"),
    });
    const listed = skillsIn(judged, "listed");
    const loads = has(LOAD_TOOL);
    const selection: Selection = {
      given: skillsIn(judged, "given"),
      listed,
      known:
        loads && listed.length > 0
          ? await this.options.skillsOfCli(provider, cwd, env)
          : new Set<string>(),
    };
    const prompt = capabilities.appendSystemPrompt ? skillsPrompt(selection, loads) : null;
    const instructed = takesInstructions(provider, capabilities.appendSystemPrompt);
    const needsTool = listed.length > 0 || (!instructed && selection.given.length > 0);
    return { prompt, tool: loads && needsTool ? this.tool(selection, instructed) : null };
  }

  /** Every skill, with what it does in a project or a chat when one is named. */
  async view(
    paseo: Paseo,
    { projectId, agentId }: { projectId: string | null; agentId: string | null },
  ): Promise<{ skills: SkillView[]; tokens: number | null }> {
    const place = await findPlace(paseo, projectId, agentId);
    if (!place) {
      const skills = await this.options.library.all();
      return { skills: skills.map((skill) => toView(skill, null)), tokens: null };
    }
    const judged = await this.judgeAll(paseo, await this.options.readChoices(), place);
    const selection = {
      given: skillsIn(judged, "given"),
      listed: skillsIn(judged, "listed"),
      known: new Set<string>(),
    };
    return {
      skills: judged.map(({ skill, verdict }) => toView(skill, verdict)),
      tokens: estimateTokens(skillsPrompt(selection, true) ?? ""),
    };
  }

  private async judgeAll(paseo: Paseo, choices: SkillsChoices, place: Place): Promise<Judged[]> {
    const skills = await this.options.library.all();
    const chat = readChatChoices(place.agent?.metadata);
    const project = place.projectId === null ? undefined : choices.projects[place.projectId];
    const modeOf = (name: string): Mode =>
      chat.modes[name] ?? project?.modes[name] ?? choices.modes[name] ?? "auto";
    const situation: Situation = {
      windows: this.options.windows,
      asks: place.asks,
      delegates: place.delegates,
      reviewed: place.agent?.metadata[REVIEW_KEY] === true,
      leads:
        place.delegates && modeOf("orchestrator") === "auto" && (await leads(paseo, place.agent)),
      cutover: await cutover(paseo, project?.development === true, chat, place.agent),
      found: await this.looks.at(place.cwd, probesFor(skills)),
    };
    return skills.map((skill) => ({
      skill,
      verdict: judge(skill, modeOf(skill.name), situation),
    }));
  }

  private tool(selection: Selection, instructed: boolean): AgentToolDefinition {
    const names = [...selection.given, ...selection.listed].map(({ name }) => name);
    return defineAgentTool({
      name: LOAD_TOOL,
      title: "Load a skill",
      description: toolDescription(selection, instructed),
      input: z.object({ name: z.string().describe("The skill's name, as listed") }),
      execute: async ({ name }) => {
        const wanted = name.trim().toLowerCase();
        // Read now: the user may have changed its text since the session opened.
        const skill = names.includes(wanted) ? await this.options.library.find(wanted) : null;
        if (skill) return { text: whole(skill) };
        return { isError: true, text: `No skill "${name}". The skills are: ${names.join(", ")}.` };
      },
    });
  }
}

function skillsIn(judged: readonly Judged[], state: Verdict["state"]): Skill[] {
  return judged.filter(({ verdict }) => verdict.state === state).map(({ skill }) => skill);
}

function toView(skill: Skill, verdict: Verdict | null): SkillView {
  const { name, description, origin, body } = skill;
  return {
    name,
    description,
    origin,
    tokens: estimateTokens(body),
    state: verdict?.state ?? null,
    because: verdict?.because ?? null,
  };
}

function readChatChoices(metadata: Metadata | undefined): ChatChoices {
  const parsed = chatChoicesSchema.safeParse(metadata?.[CHAT_KEY] ?? {});
  return parsed.success ? parsed.data : NO_CHOICES;
}

/** Asked only when a project has choices of its own. */
async function projectOf(
  paseo: Paseo,
  choices: SkillsChoices,
  workspaceId: string | null,
): Promise<string | null> {
  if (workspaceId === null || Object.keys(choices.projects).length === 0) return null;
  return (await paseo.workspaces.ref(workspaceId).refresh())?.projectId ?? null;
}

async function leads(paseo: Paseo, agent: Place["agent"]): Promise<boolean> {
  if (!agent || agent.isNew) return false;
  const { entries } = await paseo.agents.list({
    filter: { labels: { [PARENT_LABEL]: agent.id } },
    page: { limit: 1 },
  });
  return entries.length > 0;
}

/** A project in development covers everything in it; else the chat's mark, or its parents'. */
async function cutover(
  paseo: Paseo,
  development: boolean,
  chat: ChatChoices,
  agent: Place["agent"],
): Promise<Situation["cutover"]> {
  if (development) return "project";
  if (chat.unreleased) return "feature";
  const seen = new Set<string>();
  let parentId = agent?.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = (await paseo.agents.ref(parentId).refresh())?.agent;
    if (readChatChoices(parent?.metadata).unreleased) return "feature";
    parentId = parent?.labels[PARENT_LABEL] ?? null;
  }
  return null;
}

async function findPlace(
  paseo: Paseo,
  projectId: string | null,
  agentId: string | null,
): Promise<Place | null> {
  const able = { asks: true, delegates: true };
  if (agentId !== null) {
    const agent = (await paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent) return null;
    const { workspaceId, cwd, metadata = {}, labels } = agent;
    const workspace = workspaceId ? await paseo.workspaces.ref(workspaceId).refresh() : null;
    const parentId = labels[PARENT_LABEL] ?? null;
    return {
      ...able,
      cwd,
      projectId: workspace?.projectId ?? null,
      agent: { id: agentId, metadata, parentId, isNew: false },
    };
  }
  if (projectId === null) return null;
  const { projects } = await paseo.projects.list();
  const project = projects.find((candidate) => candidate.projectId === projectId);
  return project ? { ...able, cwd: project.projectRootPath, projectId, agent: null } : null;
}
