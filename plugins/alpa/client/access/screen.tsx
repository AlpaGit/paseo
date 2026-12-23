import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { accessSettings } from "../../shared/access/contracts.js";
import { messages } from "./messages.js";

export function AccessScreen() {
  const { t } = useTranslation(messages);
  const settings = useSettings(accessSettings);
  const toast = useToast();
  const reset = useCallback(() => void settings.reset(), [settings]);
  const setFull = useCallback(
    async (full: boolean) => {
      if (settings.status !== "ready") return;
      if (!(await settings.save({ full }, settings.revision))) toast.error(t("saveFailed"));
    },
    [settings, t, toast],
  );
  if (settings.status === "loading") return <Loading />;
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        {settings.status === "ready" ? (
          <SettingsSwitch
            label={t("full")}
            hint={t("fullHint")}
            value={settings.values.full}
            disabled={settings.saving}
            onValueChange={setFull}
          />
        ) : (
          <SettingsAction label={t("settingsInvalid")} actionLabel={t("reset")} onPress={reset} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
