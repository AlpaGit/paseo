import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import {
  cancelSwitch,
  lookAtSwitch,
  startSwitch,
  switchAtRest,
  switchNow,
  type Problem,
  type SwitchPlan,
  type SwitchState,
} from "../../shared/switch/contracts.js";
import { useAct } from "./act.js";
import { Done } from "./done.js";
import { MainAction } from "./main-action.js";
import { messages } from "./messages.js";
import type { SwitchSource } from "./state.js";
import { useStyles, type Theme } from "./styles.js";

const STAGES = {
  preparing: "stage_preparing",
  leaving: "stage_leaving",
  checking: "stage_checking",
  starting: "stage_starting",
  returning: "stage_returning",
  reopening: "stage_reopening",
} as const;
type MovingStage = keyof typeof STAGES;
const HINTS = {
  preparing: "hint_preparing",
  leaving: "hint_leaving",
  checking: "hint_checking",
  starting: "hint_starting",
  returning: "hint_returning",
  reopening: "hint_returning",
} as const;

export function createSwitchScreen({ useSwitch }: SwitchSource) {
  return function SwitchScreen({ theme, layout: { compact } }: PluginSurfaceProps) {
    const state = useSwitch();
    if (!state) return <Loading />;
    switch (state.stage) {
      case "idle":
        return <Begin problem={state.problem} theme={theme} compact={compact} />;
      case "asking":
        return <Asking state={state} />;
      case "done":
        return <Done state={state} theme={theme} compact={compact} />;
      default:
        return <Moving state={state} stage={state.stage} theme={theme} />;
    }
  };
}

function useProblemWords(): (problem: Problem) => string {
  const { t, locale } = useTranslation(messages);
  const size = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "gigabyte",
    maximumFractionDigits: 1,
  });
  return ({ kind, room }) => {
    if (!room) return t(`problem_${kind}`);
    const { disk, needed, free } = room;
    return t("problem_no_room", {
      disk,
      needed: size.format(needed / 1e9),
      free: size.format(free / 1e9),
    });
  };
}

interface Look {
  theme: Theme;
  compact: boolean;
}

function Begin({ problem, ...look }: Look & { problem: Problem | null }) {
  const { t } = useTranslation(messages);
  const problemWords = useProblemWords();
  const lookAt = useRpc(lookAtSwitch);
  // It starts a1pa's own command: once per visit.
  const { data, isFetching, refetch } = useQuery({
    queryKey: ["switch"],
    queryFn: () => lookAt({}),
    staleTime: 60_000,
    retry: false,
  });
  const onRetry = useCallback(() => void refetch(), [refetch]);
  if (!data && isFetching) return <Loading />;
  if (data && "plan" in data) return <Ready plan={data.plan} problem={problem} {...look} />;
  const found = data?.problem ?? { kind: "failed", detail: "" };
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        <SettingsAction
          label={problemWords(found)}
          hint={found.detail || undefined}
          actionLabel={t("retry")}
          disabled={isFetching}
          onPress={onRetry}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

function Ready({ plan, problem, ...look }: Look & { plan: SwitchPlan; problem: Problem | null }) {
  const { t } = useTranslation(messages);
  const problemWords = useProblemWords();
  const act = useAct();
  const start = useRpc(startSwitch);
  const [withFiles, setWithFiles] = useState(true);
  const { files, chats, projects, accounts, timers } = plan;
  const onStart = useCallback(
    () => void act(() => start({ files: withFiles ? files.map(({ folder }) => folder) : [] })),
    [act, files, start, withFiles],
  );
  const held = [
    t("chats", { count: chats }),
    t("projects", { count: projects }),
    t("accounts", { count: accounts }),
    ...(timers > 0 ? [t("timers", { count: timers })] : []),
  ];
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        <MainAction
          {...look}
          label={held.join(", ")}
          hint={t("startHint")}
          actionLabel={t("start")}
          onPress={onStart}
        />
        {files.length > 0 ? (
          <SettingsSwitch
            label={t("files", { count: files.length })}
            hint={t("filesHint", { names: files.map(({ name }) => name).join(", ") })}
            value={withFiles}
            onValueChange={setWithFiles}
          />
        ) : null}
        {problem ? (
          <SettingsRow
            label={t("stoppedLastTime", { problem: problemWords(problem) })}
            hint={[t("a1paAsBefore"), problem.detail].filter(Boolean).join(" ")}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/** What an agent left running stops with a1pa: the one thing that is the user's to say. */
function Asking({ state: { working } }: { state: SwitchState }) {
  const { t, locale } = useTranslation(messages);
  const act = useAct();
  const now = useRpc(switchNow);
  const rest = useRpc(switchAtRest);
  const cancel = useRpc(cancelSwitch);
  const onNow = useCallback(() => void act(() => now({})), [act, now]);
  const onRest = useCallback(() => void act(() => rest({})), [act, rest]);
  const onCancel = useCallback(() => void act(() => cancel({})), [act, cancel]);
  const time = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }),
    [locale],
  );
  const left = working?.left_running ?? [];
  return (
    <>
      <SettingsSection title={t("askTitle")}>
        <SettingsCard>
          <SettingsAction
            label={t("askNow")}
            hint={t("askNowHint")}
            actionLabel={t("askNowAction")}
            onPress={onNow}
          />
          <SettingsAction
            label={t("askRest")}
            hint={t("askRestHint")}
            actionLabel={t("askRestAction")}
            onPress={onRest}
          />
          <SettingsAction
            label={t("askCancel")}
            hint={t("askCancelHint")}
            actionLabel={t("cancel")}
            onPress={onCancel}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("leftRunning")}>
        <SettingsCard>
          {left.map(({ id, title, what, since }) => (
            <SettingsRow
              key={`${id}:${what}:${since}`}
              label={what}
              hint={t("leftSince", { title, time: time.format(since) })}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

function Moving({ state, stage, theme }: { state: SwitchState; stage: MovingStage; theme: Theme }) {
  const { t, locale } = useTranslation(messages);
  const problemWords = useProblemWords();
  const styles = useStyles(theme);
  const act = useAct();
  const now = useRpc(switchNow);
  const cancel = useRpc(cancelSwitch);
  const onNow = useCallback(() => void act(() => now({})), [act, now]);
  const onCancel = useCallback(() => void act(() => cancel({})), [act, cancel]);
  const { done, total, working, problem } = state;
  const isMovingBack = stage === "returning";
  const canCancel = stage === "preparing" || stage === "leaving";
  const share = total === 0 ? 0 : done / total;
  const fill = useMemo(() => [styles.fill, { width: `${share * 100}%` as const }], [share, styles]);
  const number = new Intl.NumberFormat(locale);
  const turns = stage === "leaving" ? (working?.turns ?? []) : [];
  const hint =
    total > 0
      ? t("progress", { done: number.format(done), total: number.format(total) })
      : t(HINTS[stage]);
  return (
    <SettingsSection title={t(isMovingBack ? "backTitle" : "title")}>
      <SettingsCard>
        {canCancel ? (
          <SettingsAction
            label={t(STAGES[stage])}
            hint={hint}
            actionLabel={t("cancel")}
            onPress={onCancel}
          />
        ) : (
          <SettingsRow label={t(STAGES[stage])} hint={hint} />
        )}
        {total > 0 ? (
          <View style={styles.progress}>
            <View style={styles.track}>
              <View style={fill} />
            </View>
          </View>
        ) : null}
        {turns.length > 0 ? (
          <SettingsAction
            label={t("turnsEnding", { count: turns.length })}
            hint={turns.map(({ title }) => title).join(", ")}
            actionLabel={t("askNowAction")}
            onPress={onNow}
          />
        ) : null}
        {problem ? (
          <SettingsRow
            label={problemWords(problem)}
            hint={[problem.detail, t("retrying")].filter(Boolean).join(". ")}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
