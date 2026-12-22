import { usePaseo, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { listSkills, readSkill } from "../../shared/skills/contracts.js";
import { messages } from "./messages.js";

const SKILLS = "alpa.skills";

/** What the settings are for: everywhere (both null), a project, or a chat. */
export interface Scope {
  projectId: string | null;
  agentId: string | null;
}

export function useSkills({ projectId, agentId }: Scope) {
  const list = useRpc(listSkills);
  return useQuery({
    queryKey: [SKILLS, "list", projectId, agentId],
    queryFn: () => list({ projectId, agentId }),
    // The user may have changed a file: read again each time the screen opens.
    staleTime: 0,
    placeholderData: (previous) => previous,
  });
}

export function useSkillText(name: string) {
  const read = useRpc(readSkill);
  return useQuery({
    queryKey: [SKILLS, "text", name],
    queryFn: () => read({ name }),
    staleTime: 0,
  });
}

export function useProjects() {
  const paseo = usePaseo();
  return useQuery({
    queryKey: [SKILLS, "projects"],
    queryFn: async () => (await paseo.projects.list()).projects,
    staleTime: 60_000,
  });
}

export function useRefresh(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries({ queryKey: [SKILLS] }), [client]);
}

/** Runs an action then reads the skills again, and says so when it fails. */
export function useAct(): (action: () => Promise<unknown>) => Promise<boolean> {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const refresh = useRefresh();
  return useCallback(
    async (action) => {
      try {
        await action();
        await refresh();
        return true;
      } catch (error) {
        console.warn("[skills]", error);
        toast.error(t("failed"));
        return false;
      }
    },
    [refresh, t, toast],
  );
}
