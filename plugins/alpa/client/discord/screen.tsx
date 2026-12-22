import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { discordSettings, discordStatus } from "../../shared/discord/contracts.js";
import { messages } from "./messages.js";
import { useAllowedChats, useRemoveAllowedChat } from "./queries.js";

const LINK_HINTS = {
  shared: "sharedHint",
  vencord: "vencordHint",
} as const;

type ReadySettings = Extract<
  ReturnType<typeof useSettings<typeof discordSettings.schema>>,
  { status: "ready" }
>;

export function DiscordScreen() {
  const { t } = useTranslation(messages);
  const settings = useSettings(discordSettings);
  const reset = useCallback(() => void settings.reset(), [settings]);
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready")
    return (
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsAction label={t("settingsInvalid")} actionLabel={t("reset")} onPress={reset} />
        </SettingsCard>
      </SettingsSection>
    );
  return <DiscordControls settings={settings} />;
}

function DiscordControls({ settings }: { settings: ReadySettings }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { values, saving } = settings;
  const save = useCallback(
    async (change: Partial<typeof values>) => {
      const saved = await settings.save({ ...settings.values, ...change }, settings.revision);
      if (!saved) toast.error(t("saveFailed"));
    },
    [settings, t, toast],
  );
  const setEnabled = useCallback((enabled: boolean) => void save({ enabled }), [save]);
  const setAsk = useCallback(
    (askBeforeSending: boolean) => void save({ askBeforeSending }),
    [save],
  );
  return (
    <>
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("enabled")}
            hint={t("enabledHint")}
            value={values.enabled}
            disabled={saving}
            onValueChange={setEnabled}
          />
          {values.enabled ? (
            <SettingsSwitch
              label={t("ask")}
              hint={t(values.askBeforeSending ? "askHint" : "askOffHint")}
              value={values.askBeforeSending}
              disabled={saving}
              onValueChange={setAsk}
            />
          ) : null}
          {values.enabled ? <Connection /> : null}
        </SettingsCard>
      </SettingsSection>
      {values.enabled && values.askBeforeSending ? <AllowedChats /> : null}
    </>
  );
}

function AllowedChats() {
  const { t } = useTranslation(messages);
  const { data } = useAllowedChats();
  if (!data || data.chats.length === 0) return null;
  return (
    <SettingsSection title={t("allowedTitle")}>
      <SettingsCard>
        {data.chats.map(({ agentId, title }) => (
          <AllowedChat key={agentId} agentId={agentId} title={title} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

function AllowedChat({ agentId, title }: { agentId: string; title: string }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const remove = useRemoveAllowedChat();
  const askAgain = useCallback(
    () => void remove(agentId).catch(() => toast.error(t("saveFailed"))),
    [agentId, remove, t, toast],
  );
  return <SettingsAction label={title} actionLabel={t("askAgain")} onPress={askAgain} />;
}

function Connection() {
  const { t } = useTranslation(messages);
  const getStatus = useRpc(discordStatus);
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ["discord.status"],
    queryFn: () => getStatus({}),
    // Asked each time the screen opens, never in the background.
    staleTime: 0,
    gcTime: 0,
  });
  const check = useCallback(() => void refetch(), [refetch]);
  const action = { actionLabel: t("check"), onPress: check, disabled: isFetching };
  if (isError) return <SettingsAction label={t("statusFailed")} {...action} />;
  if (!data) return <SettingsAction label={t("checking")} {...action} />;
  if (data.link)
    return <SettingsAction label={t("connected")} hint={t(LINK_HINTS[data.link])} {...action} />;
  return <SettingsAction label={t("closed")} hint={t("closedHint")} {...action} />;
}
