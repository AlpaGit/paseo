import { useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { messages } from "./messages.js";

/** Runs an action, and says so when it fails. */
export function useAct(): (action: () => Promise<unknown>) => Promise<void> {
  const { t } = useTranslation(messages);
  const toast = useToast();
  return useCallback(
    async (action) => {
      try {
        await action();
      } catch (error) {
        console.warn("[switch]", error);
        toast.error(t("actionFailed"));
      }
    },
    [t, toast],
  );
}
