import { useRpc, useSubscription, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { followImport, lookInA1pa, type Run } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";

const LOOK = ["import"];
const NOTHING = {};

export function useLook() {
  const look = useRpc(lookInA1pa);
  // Asking starts a1pa's own command: once per visit, then on the user's word.
  return useQuery({ queryKey: LOOK, queryFn: () => look({}), staleTime: 60_000, retry: false });
}

export function useLookAgain(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries({ queryKey: LOOK }), [client]);
}

/** The import at work, and what a1pa holds read again once it ends. */
export function useRun(): Run | null {
  const lookAgain = useLookAgain();
  const [run, setRun] = useState<Run | null>(null);
  useSubscription(followImport, NOTHING, (next) => {
    if (next.phase === "idle" && run && run.phase !== "idle") void lookAgain();
    setRun(next);
  });
  return run;
}

/** Runs an action, and says so when it fails. */
export function useAct(): (action: () => Promise<unknown>) => Promise<boolean> {
  const { t } = useTranslation(messages);
  const toast = useToast();
  return useCallback(
    async (action) => {
      try {
        await action();
        return true;
      } catch (error) {
        console.warn("[import]", error);
        toast.error(t("actionFailed"));
        return false;
      }
    },
    [t, toast],
  );
}
