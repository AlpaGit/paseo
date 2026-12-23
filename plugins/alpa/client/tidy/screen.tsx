import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import {
  DELETE_AFTER,
  lookAtTidy,
  restoreChat,
  tidySettings,
  type DeleteAfter,
  type Overview,
} from "../../shared/tidy/contracts.js";
import { formatSize } from "./format.js";
import { messages } from "./messages.js";

const OVERVIEW = ["tidy"];
const SHOWN = 6;

function useDates() {
  const { locale } = useTranslation(messages);
  return useMemo(() => {
    const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" });
    return (at: number) => day.format(at);
  }, [locale]);
}

export function TidyScreen() {
  const { t } = useTranslation(messages);
  const look = useRpc(lookAtTidy);
  const { data, isError, refetch } = useQuery({
    queryKey: OVERVIEW,
    queryFn: () => look({}),
    staleTime: 0,
    retry: false,
  });
  const onRetry = useCallback(() => void refetch(), [refetch]);
  return (
    <>
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsRow label={t("archiveAfter")} hint={t("rule")} />
          <Delay />
          {data?.coming ? <Coming {...data.coming} /> : null}
          {data?.last ? <Last last={data.last} total={data.total} /> : null}
          {isError ? (
            <SettingsAction label={t("loadFailed")} actionLabel={t("retry")} onPress={onRetry} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      {data ? <PutAway archived={data.archived} /> : null}
      {!data && !isError ? <Loading /> : null}
    </>
  );
}

function Delay() {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const client = useQueryClient();
  const settings = useSettings(tidySettings);
  const options = useMemo(
    () =>
      DELETE_AFTER.map((days) => ({
        label: days === 0 ? t("never") : t("days", { count: days }),
        value: String(days),
      })),
    [t],
  );
  const onChange = useCallback(
    async (value: string) => {
      if (settings.status !== "ready") return;
      const deleteAfterDays = Number(value) as DeleteAfter;
      if (!(await settings.save({ deleteAfterDays }, settings.revision))) toast.error(t("failed"));
      await client.invalidateQueries({ queryKey: OVERVIEW });
    },
    [client, settings, t, toast],
  );
  const onReset = useCallback(() => void settings.reset(), [settings]);
  if (settings.status === "loading") return null;
  if (settings.status !== "ready") {
    return (
      <SettingsAction label={t("settingsInvalid")} actionLabel={t("reset")} onPress={onReset} />
    );
  }
  return (
    <SettingsSelect
      label={t("deleteAfter")}
      hint={t("deleteAfterHint")}
      value={String(settings.values.deleteAfterDays)}
      options={options}
      disabled={settings.saving}
      onValueChange={onChange}
    />
  );
}

function Coming({ chats, at }: NonNullable<Overview["coming"]>) {
  const { t } = useTranslation(messages);
  const date = useDates();
  return (
    <SettingsRow label={t("coming", { count: chats })} hint={t("comingHint", { date: date(at) })} />
  );
}

function Last({ last, total }: { last: NonNullable<Overview["last"]>; total: Overview["total"] }) {
  const { t, locale } = useTranslation(messages);
  const date = useDates();
  const hint = [t("lastHint", { size: formatSize(last.bytes, locale) })];
  if (total.chats > last.chats) {
    hint.push(t("total", { count: total.chats, size: formatSize(total.bytes, locale) }));
  }
  return (
    <SettingsRow
      label={t("last", { count: last.chats, date: date(last.at) })}
      hint={hint.join(". ")}
    />
  );
}

function PutAway({ archived }: { archived: Overview["archived"] }) {
  const { t } = useTranslation(messages);
  const [all, setAll] = useState(false);
  const onMore = useCallback(() => setAll(true), []);
  const shown = all ? archived : archived.slice(0, SHOWN);
  const count = archived.length;
  return (
    <SettingsSection title={t("archived")}>
      <SettingsCard>
        {count === 0 ? <SettingsRow label={t("none")} /> : null}
        {shown.map((chat) => (
          <ChatRow key={chat.agentId} chat={chat} />
        ))}
        {shown.length < count ? (
          <SettingsAction
            label={t("others", { count: count - shown.length })}
            actionLabel={t("more")}
            onPress={onMore}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function ChatRow({ chat }: { chat: Overview["archived"][number] }) {
  const { t } = useTranslation(messages);
  const date = useDates();
  const toast = useToast();
  const client = useQueryClient();
  const restore = useRpc(restoreChat);
  const [busy, setBusy] = useState(false);
  const { agentId, title, archivedAt, deletesAt } = chat;
  const onRestore = useCallback(async () => {
    setBusy(true);
    try {
      await restore({ agentId });
      toast.show(t("restored"));
      await client.invalidateQueries({ queryKey: OVERVIEW });
    } catch (error) {
      console.warn("[tidy]", error);
      toast.error(t("failed"));
    } finally {
      setBusy(false);
    }
  }, [agentId, client, restore, t, toast]);
  const onPress = useCallback(() => void onRestore(), [onRestore]);
  const hint = [
    t("putAway", { date: date(archivedAt) }),
    ...(deletesAt === null ? [] : [t("deletes", { date: date(deletesAt) })]),
  ].join(", ");
  return (
    <SettingsAction
      label={title ?? t("untitled")}
      hint={hint}
      actionLabel={t("restore")}
      disabled={busy}
      onPress={onPress}
    />
  );
}
