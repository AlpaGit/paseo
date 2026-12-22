import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { decisionsSettings } from "../../shared/decisions/contracts.js";
import { messages } from "./messages.js";

export function DecisionsSettings() {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const settings = useSettings(decisionsSettings);
  const setAuto = useCallback(
    async (auto: boolean) => {
      if (settings.status !== "ready") return;
      if (!(await settings.save({ auto }, settings.revision))) toast.error(t("saveFailed"));
    },
    [settings, t, toast],
  );
  const reset = useCallback(() => void settings.reset(), [settings]);
  if (settings.status === "loading") return null;
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        {settings.status === "ready" ? (
          <SettingsSwitch
            label={t("autoEverywhere")}
            hint={t("autoEverywhereHint")}
            value={settings.values.auto}
            disabled={settings.saving}
            onValueChange={setAuto}
          />
        ) : (
          <SettingsAction label={t("settingsInvalid")} actionLabel={t("reset")} onPress={reset} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
