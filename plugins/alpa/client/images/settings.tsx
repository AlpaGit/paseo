import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { imagesSettings, type ImageKind } from "../../shared/images/contracts.js";
import { messages } from "./messages.js";

export function ImagesSettings() {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const settings = useSettings(imagesSettings);
  const options = useMemo(
    () => (["google", "codex"] as const).map((value) => ({ value, label: t(value) })),
    [t],
  );
  const change = useCallback(
    async (first: ImageKind) => {
      if (settings.status !== "ready") return;
      if (!(await settings.save({ first }, settings.revision))) toast.error(t("saveFailed"));
    },
    [settings, t, toast],
  );
  const reset = useCallback(() => void settings.reset(), [settings]);
  if (settings.status === "loading") return null;
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        {settings.status === "ready" ? (
          <SettingsSelect
            label={t("first")}
            hint={t("firstHint")}
            value={settings.values.first}
            options={options}
            disabled={settings.saving}
            onValueChange={change}
          />
        ) : (
          <SettingsAction label={t("invalid")} actionLabel={t("reset")} onPress={reset} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
