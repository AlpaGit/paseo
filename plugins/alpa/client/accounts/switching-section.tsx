import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo } from "react";
import { switchingSettings, type SwitchingSettings } from "../../shared/accounts/contracts.js";
import { messages } from "./messages.js";

const THRESHOLDS = [70, 75, 80, 85, 90, 95];
const WEEK_THRESHOLDS = [90, 95, 97, 99];
const SAME = "same";

export function SwitchingSection() {
  const { t } = useTranslation(messages);
  const settings = useSettings(switchingSettings);
  const reset = useCallback(() => void settings.reset(), [settings]);
  if (settings.status === "loading") return null;
  return (
    <SettingsSection title={t("autoSection")}>
      <SettingsCard>
        {settings.status === "ready" ? (
          <SwitchingControls settings={settings} />
        ) : (
          <SettingsAction label={t("settingsInvalid")} actionLabel={t("reset")} onPress={reset} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

type ReadySettings = Extract<
  ReturnType<typeof useSettings<typeof switchingSettings.schema>>,
  { status: "ready" }
>;

function SwitchingControls({ settings }: { settings: ReadySettings }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { values, saving } = settings;
  const save = useCallback(
    async (change: Partial<SwitchingSettings>) => {
      const saved = await settings.save({ ...settings.values, ...change }, settings.revision);
      if (!saved) toast.error(t("saveFailed"));
    },
    [settings, t, toast],
  );
  const setAuto = useCallback((auto: boolean) => void save({ auto }), [save]);
  const setThreshold = useCallback(
    (value: string) => void save({ threshold: Number(value) }),
    [save],
  );
  const setWeekThreshold = useCallback(
    (value: string) => void save({ weekThreshold: value === SAME ? null : Number(value) }),
    [save],
  );
  const [thresholds, weekThresholds] = useMemo(() => {
    const option = (percent: number) => ({ value: String(percent), label: t("used", { percent }) });
    return [
      THRESHOLDS.map(option),
      [{ value: SAME, label: t("weekSame") }, ...WEEK_THRESHOLDS.map(option)],
    ];
  }, [t]);
  return (
    <>
      <SettingsSwitch
        label={t("auto")}
        hint={t("autoHint")}
        value={values.auto}
        disabled={saving}
        onValueChange={setAuto}
      />
      {values.auto ? (
        <>
          <SettingsSelect
            label={t("threshold")}
            hint={t("thresholdHint")}
            value={String(values.threshold)}
            options={thresholds}
            disabled={saving}
            onValueChange={setThreshold}
          />
          <SettingsSelect
            label={t("weekThreshold")}
            value={values.weekThreshold === null ? SAME : String(values.weekThreshold)}
            options={weekThresholds}
            disabled={saving}
            onValueChange={setWeekThreshold}
          />
        </>
      ) : null}
    </>
  );
}
