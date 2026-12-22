import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { resumeTimer, type Timer } from "../../shared/import/contracts.js";
import { cadenceWords } from "./cadence.js";
import { messages } from "./messages.js";
import { useAct, useLookAgain } from "./queries.js";

const STATUS = { paused: "timerPaused", active: "timerActive", completed: "timerDone" } as const;

export function Timers({ timers }: { timers: readonly Timer[] }) {
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("timers")}>
      <SettingsCard>
        {timers.map((timer) => (
          <TimerRow key={`${timer.kind}:${timer.chat}:${timer.name}`} timer={timer} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

function TimerRow({ timer }: { timer: Timer }) {
  const { t, locale } = useTranslation(messages);
  const toast = useToast();
  const act = useAct();
  const lookAgain = useLookAgain();
  const resume = useRpc(resumeTimer);
  const [busy, setBusy] = useState(false);
  const { scheduleId, status, name, cadence, runsInA1pa } = timer;

  const onResume = useCallback(async () => {
    if (!scheduleId) return;
    setBusy(true);
    if (await act(() => resume({ scheduleId }))) {
      if (runsInA1pa) toast.show(t("resumed", { name }));
      await lookAgain();
    }
    setBusy(false);
  }, [act, lookAgain, name, resume, runsInA1pa, scheduleId, t, toast]);
  const onPress = useCallback(() => void onResume(), [onResume]);

  function every(): string {
    const { key, values } = cadenceWords(cadence, locale);
    switch (key) {
      case "everyDay":
        return t(key, values);
      case "everyWeekday":
        return t(key, values);
      case "everyCron":
        return t(key, values);
      default:
        return t(key, values);
    }
  }
  const when = timer.chat ? `${every()}, ${t("inChat", { title: timer.chat })}` : every();
  const hint = [
    when,
    t(status ? STATUS[status] : "timerPlanned"),
    ...(status === "paused" ? [t(runsInA1pa ? "timerStopFirst" : "timerPausedThere")] : []),
  ].join(". ");
  if (status !== "paused") return <SettingsRow label={name} hint={hint} />;
  return (
    <SettingsAction
      label={name}
      hint={hint}
      actionLabel={t("resumeHere")}
      disabled={busy}
      onPress={onPress}
    />
  );
}
