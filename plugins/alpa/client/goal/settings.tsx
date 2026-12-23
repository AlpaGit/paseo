import { usePaseo, useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { MAX_ROUNDS, reviewSettings } from "../../shared/review/contracts.js";
import { messages } from "./messages.js";

const SAME = "";
const ROUNDS = Array.from({ length: MAX_ROUNDS }, (_, index) => {
  const value = String(index + 1);
  return { value, label: value };
});

export function GoalSettings() {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const settings = useSettings(reviewSettings);
  const models = useModels();
  const save = useCallback(
    async (change: { model: string | null } | { rounds: number }) => {
      if (settings.status !== "ready") return;
      const saved = await settings.save({ ...settings.values, ...change }, settings.revision);
      if (!saved) toast.error(t("saveFailed"));
    },
    [settings, t, toast],
  );
  const onModel = useCallback((value: string) => void save({ model: value || null }), [save]);
  const onRounds = useCallback((value: string) => void save({ rounds: Number(value) }), [save]);
  const reset = useCallback(() => void settings.reset(), [settings]);
  const chosen = settings.status === "ready" ? (settings.values.model ?? SAME) : SAME;
  const options = useMemo(() => {
    const own = { value: SAME, label: t("sameModel") };
    const isListed = chosen === SAME || models.some(({ value }) => value === chosen);
    // A model whose provider is off for now stays the user's choice.
    return [own, ...models, ...(isListed ? [] : [{ value: chosen, label: chosen }])];
  }, [chosen, models, t]);
  if (settings.status === "loading") return null;
  return (
    <SettingsSection title={t("settingsTitle")}>
      <SettingsCard>
        {settings.status === "ready" ? (
          <>
            <SettingsSelect
              label={t("reviewerModel")}
              hint={t("reviewerModelHint")}
              value={chosen}
              options={options}
              disabled={settings.saving}
              onValueChange={onModel}
            />
            <SettingsSelect
              label={t("rounds")}
              hint={t("roundsHint")}
              value={String(settings.values.rounds)}
              options={ROUNDS}
              disabled={settings.saving}
              onValueChange={onRounds}
            />
          </>
        ) : (
          <SettingsAction label={t("settingsInvalid")} actionLabel={t("reset")} onPress={reset} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

/** Every model the host offers now, as `provider/model`. */
function useModels() {
  const paseo = usePaseo();
  const { data } = useQuery({
    queryKey: ["goal", "models"],
    queryFn: () => paseo.providers.snapshot(),
    staleTime: 60_000,
  });
  return useMemo(
    () =>
      (data?.entries ?? []).flatMap(({ provider, label, models = [] }) =>
        models.map((model) => ({
          value: `${provider}/${model.id}`,
          label: `${label ?? provider}, ${model.label}`,
        })),
      ),
    [data],
  );
}
