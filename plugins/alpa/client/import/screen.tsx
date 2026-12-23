import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Loading, SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import {
  startImport,
  stopImport,
  undoImport,
  type FoundChat,
  type Look,
  type Run,
} from "../../shared/import/contracts.js";
import { Chats } from "./chats.js";
import { canWrite, Files } from "./files.js";
import { LeftOut } from "./left-out.js";
import { messages } from "./messages.js";
import { useAct, useLook, useLookAgain, useRun } from "./queries.js";
import { Rooms } from "./rooms.js";
import { useStyles, type Theme } from "./styles.js";
import { Timers } from "./timers.js";

export function ImportScreen({ theme }: PluginSurfaceProps) {
  const { data, isError } = useLook();
  const run = useRun();
  if (isError) return <Trouble look={null} />;
  if (!data || !run) return <Loading />;
  if (data.state !== "found") return <Trouble look={data} />;
  return <Found found={data.found} run={run} theme={theme} />;
}

function Trouble({ look }: { look: Exclude<Look, { state: "found" }> | null }) {
  const { t } = useTranslation(messages);
  const lookAgain = useLookAgain();
  const retry = useCallback(() => void lookAgain(), [lookAgain]);
  const state = look?.state ?? "failed";
  const hint = look?.state === "failed" ? look.message : undefined;
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        <SettingsAction
          label={t(state)}
          hint={state === "outdated" ? t("outdatedHint") : hint}
          actionLabel={t("retry")}
          onPress={retry}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

type FoundData = Extract<Look, { state: "found" }>["found"];

function isWaiting({ state }: FoundChat): boolean {
  return state === "new" || state === "grown";
}

function Found({ found, run, theme }: { found: FoundData; run: Run; theme: Theme }) {
  const { t } = useTranslation(messages);
  const [except, setExcept] = useState<ReadonlySet<string>>(new Set());
  const change = useCallback(
    (ids: readonly string[], wanted: boolean) =>
      setExcept((current) => {
        const next = new Set(current);
        for (const id of ids) {
          if (wanted) next.delete(id);
          else next.add(id);
        }
        return next;
      }),
    [],
  );
  const waiting = useMemo(
    () =>
      found.projects
        .flatMap(({ chats }) => chats)
        .filter((chat) => isWaiting(chat) && !except.has(chat.id)),
    [except, found],
  );
  // Each project's own choice; one whose file the user deleted is only written again if asked.
  const [chosen, setChosen] = useState<Readonly<Record<string, boolean>>>({});
  const choose = useCallback(
    (folder: string, wanted: boolean) => setChosen((current) => ({ ...current, [folder]: wanted })),
    [],
  );
  const files = useMemo(
    () =>
      new Set(
        found.files
          .filter((file) => canWrite(file) && (chosen[file.folder] ?? file.state === "new"))
          .map(({ folder }) => folder),
      ),
    [chosen, found],
  );
  const rooms = found.rooms.filter(({ state }) => state === "new" || state === "grown").length;
  const busy = run.phase !== "idle";
  return (
    <>
      <SettingsSection title={t("title")}>
        <SettingsCard>
          {busy ? (
            <Progress run={run} theme={theme} />
          ) : (
            <Start
              waiting={waiting}
              others={files.size + rooms}
              except={except}
              files={files}
              run={run}
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <Chats projects={found.projects} except={except} onChange={change} disabled={busy} />
      {found.timers.length > 0 ? <Timers timers={found.timers} /> : null}
      {found.files.length > 0 ? (
        <Files files={found.files} wanted={files} onChange={choose} disabled={busy} />
      ) : null}
      {found.rooms.length > 0 ? <Rooms rooms={found.rooms} /> : null}
      {found.left.length > 0 ? <LeftOut left={found.left} keptIn={found.keptIn} /> : null}
      {found.imported > 0 && !busy ? <Undo /> : null}
    </>
  );
}

function Start({
  waiting,
  others,
  except,
  files,
  run,
}: {
  waiting: readonly FoundChat[];
  /** How many files and rooms wait too. */
  others: number;
  except: ReadonlySet<string>;
  files: ReadonlySet<string>;
  run: Run;
}) {
  const { t } = useTranslation(messages);
  const act = useAct();
  const lookAgain = useLookAgain();
  const start = useRpc(startImport);
  const onStart = useCallback(
    () => void act(() => start({ except: [...except], files: [...files] })),
    [act, except, files, start],
  );
  const onGoOn = useCallback(
    () => void act(() => start({ except: null, files: [] })),
    [act, start],
  );
  const onLook = useCallback(() => void lookAgain(), [lookAgain]);
  if (run.interrupted) {
    return (
      <SettingsAction
        label={t("interrupted")}
        hint={run.error ? t("stoppedBy", { reason: run.error }) : t("interruptedHint")}
        actionLabel={t("goOn")}
        onPress={onGoOn}
      />
    );
  }
  if (waiting.length === 0 && others === 0) {
    return (
      <SettingsAction
        label={t("upToDate")}
        hint={t("upToDateHint")}
        actionLabel={t("look")}
        onPress={onLook}
      />
    );
  }
  if (waiting.length === 0) {
    return (
      <SettingsAction
        label={t("othersReady")}
        hint={t("othersReadyHint")}
        actionLabel={t("start")}
        onPress={onStart}
      />
    );
  }
  const children = waiting.reduce((sum, chat) => sum + chat.children, 0);
  return (
    <SettingsAction
      label={t("ready", { count: waiting.length })}
      hint={t("readyHint", { count: children })}
      actionLabel={t("start")}
      onPress={onStart}
    />
  );
}

function Progress({ run, theme }: { run: Run; theme: Theme }) {
  const { t, locale } = useTranslation(messages);
  const styles = useStyles(theme);
  const act = useAct();
  const stop = useRpc(stopImport);
  const onStop = useCallback(() => void act(() => stop({})), [act, stop]);
  const { phase, done, total, title } = run;
  const share = total === 0 ? 0 : done / total;
  const fill = useMemo(() => [styles.fill, { width: `${share * 100}%` as const }], [share, styles]);
  const number = new Intl.NumberFormat(locale);
  const label =
    total === 0
      ? t("preparing")
      : t("running", { done: number.format(done), total: number.format(total) });
  const words = [title, ...(run.messages > 0 ? [t("messages", { count: run.messages })] : [])];
  return (
    <View>
      <SettingsAction
        label={phase === "undoing" ? t("undoing") : label}
        hint={words.filter(Boolean).join(", ") || undefined}
        actionLabel={t(phase === "stopping" ? "stopping" : "stop")}
        disabled={phase !== "running"}
        onPress={onStop}
      />
      <View style={styles.progress}>
        <View style={styles.track}>
          <View style={fill} />
        </View>
      </View>
    </View>
  );
}

/** Asked twice, on the same button: there is no way back but another import. */
function Undo() {
  const { t } = useTranslation(messages);
  const act = useAct();
  const undo = useRpc(undoImport);
  const [asked, setAsked] = useState(false);
  const onPress = useCallback(() => {
    if (asked) void act(() => undo({}));
    else setAsked(true);
  }, [act, asked, undo]);
  return (
    <SettingsSection title={t("undo")}>
      <SettingsCard>
        <SettingsAction
          label={t("undoLabel")}
          hint={t("undoHint")}
          actionLabel={t(asked ? "undoConfirm" : "undoAction")}
          onPress={onPress}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
