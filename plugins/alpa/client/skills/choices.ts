import { useAgent, usePaseo, useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { useCallback, useMemo } from "react";
import {
  CHAT_KEY,
  chatChoicesSchema,
  skillsSettings,
  type Mode,
  type Modes,
} from "../../shared/skills/contracts.js";
import { useAct, type Scope } from "./queries.js";

export interface Choices {
  /** The choices made here. */
  modes: Modes;
  /** What holds here without one. Null everywhere: nothing stands above. */
  above: Modes | null;
  /** The project is in development, or the chat's feature is not in production. */
  unreleased: boolean;
  setMode(name: string, mode: Mode | null): void;
  setUnreleased(on: boolean): void;
}

export type ChoicesState =
  | { status: "loading" }
  | { status: "invalid"; reset(): void }
  | { status: "ready"; choices: Choices };

/** The user's choices in a scope, each written where that scope keeps them. */
export function useChoices({ projectId, agentId }: Scope): ChoicesState {
  const paseo = usePaseo();
  const act = useAct();
  const settings = useSettings(skillsSettings);
  const chatProject = useAgentProject(agentId);
  const stored = useAgent(agentId ?? "", (agent) => agent.metadata?.[CHAT_KEY]);
  const reset = useCallback(() => void act(() => settings.reset()), [act, settings]);
  const chat = useMemo(() => {
    const parsed = chatChoicesSchema.safeParse(stored ?? {});
    return parsed.success ? parsed.data : { modes: {}, unreleased: false };
  }, [stored]);
  if (settings.status === "invalid") return { status: "invalid", reset };
  if (settings.status !== "ready") return { status: "loading" };
  const { values, revision } = settings;

  function saveHost(next: typeof values): void {
    void act(async () => {
      if (!(await settings.save(next, revision))) throw new Error("The settings were not saved");
    });
  }

  if (agentId !== null) {
    const save = (next: typeof chat) =>
      void act(() => paseo.agents.ref(agentId).setMetadata({ [CHAT_KEY]: next }));
    const project = chatProject === null ? undefined : values.projects[chatProject];
    return ready({
      ...chat,
      above: { ...values.modes, ...project?.modes },
      setMode: (name, mode) => save({ ...chat, modes: withMode(chat.modes, name, mode) }),
      setUnreleased: (unreleased) => save({ ...chat, unreleased }),
    });
  }
  if (projectId !== null) {
    const project = values.projects[projectId] ?? { modes: {}, development: false };
    const save = (next: typeof project) =>
      saveHost({ ...values, projects: { ...values.projects, [projectId]: next } });
    return ready({
      modes: project.modes,
      above: values.modes,
      unreleased: project.development,
      setMode: (name, mode) => save({ ...project, modes: withMode(project.modes, name, mode) }),
      setUnreleased: (development) => save({ ...project, development }),
    });
  }
  return ready({
    modes: values.modes,
    above: null,
    unreleased: false,
    setMode: (name, mode) =>
      saveHost({
        ...values,
        modes: withMode(values.modes, name, mode === "auto" ? null : mode),
      }),
    setUnreleased: () => undefined,
  });
}

function ready(choices: Choices): ChoicesState {
  return { status: "ready", choices };
}

function withMode(modes: Modes, name: string, mode: Mode | null): Modes {
  const { [name]: _replaced, ...others } = modes;
  return mode === null ? others : { ...others, [name]: mode };
}

function useAgentProject(agentId: string | null): string | null {
  const workspaceId = useAgent(agentId ?? "", (agent) => agent.workspaceId ?? null);
  return useWorkspace(workspaceId ?? "", (workspace) => workspace.projectId ?? null);
}
