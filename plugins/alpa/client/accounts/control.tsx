import { useComposer, useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  ACCOUNT_KEY,
  AGENT_KEY,
  switchAccount,
  type AccountView,
} from "../../shared/accounts/contracts.js";
import { accountKind, fallbackAccount } from "../../shared/accounts/names.js";
import { AccountUsage } from "./account-usage.js";
import { accountName } from "./format.js";
import { messages } from "./messages.js";
import { useAccounts, useAskForUsage, useRefreshAccounts } from "./queries.js";
import { useStyles, type Theme } from "./styles.js";

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function createAccountControl(openSettings: () => void) {
  /** The account the conversation runs on, and the way to another one. */
  return function AccountControl({ theme, layout }: PluginComposerItemProps) {
    const composer = useComposer();
    const { t } = useTranslation(messages);
    const styles = useStyles(theme, layout.compact);
    const kind = accountKind(composer.agent.provider);
    const agentId =
      composer.context === "agent" ? text(composer.agent.metadata[AGENT_KEY]) : undefined;
    const model = composer.agent.model ?? undefined;
    const { data } = useAccounts({ agentId, model, kind: kind ?? undefined });
    const askForUsage = useAskForUsage();
    const [open, setOpen] = useState(false);
    const move = useRpc(switchAccount);
    const refresh = useRefreshAccounts();
    const toast = useToast();

    const accounts = data?.accounts.filter((account) => account.kind === kind) ?? [];
    const chosen = text(composer.agent.metadata[ACCOUNT_KEY]);
    const current =
      accounts.find((account) => account.id === chosen) ??
      (kind ? fallbackAccount(accounts, kind) : undefined);
    const currentId = current?.id;

    const show = useCallback(() => {
      setOpen(true);
      askForUsage({ agentId, model, kind: kind ?? undefined });
    }, [agentId, askForUsage, kind, model]);
    const manage = useCallback(() => {
      setOpen(false);
      openSettings();
    }, []);
    const choose = useCallback(
      async (account: AccountView) => {
        setOpen(false);
        if (account.id === currentId) return;
        try {
          if (agentId) {
            const { applied } = await move({ agentId, accountId: account.id });
            const name = accountName(account, t("defaultName"));
            toast.show(t(applied === "after_turn" ? "afterTurn" : "movedNow", { name }));
          } else {
            await composer.setMetadata({ [ACCOUNT_KEY]: account.isDefault ? null : account.id });
          }
        } catch (error) {
          toast.error(error instanceof Error ? error.message : String(error));
        }
        await refresh();
      },
      [agentId, composer, currentId, move, refresh, t, toast],
    );

    if (!current) return null;
    return (
      <>
        <Trigger
          label={accountName(current, t("defaultName"))}
          compact={layout.compact}
          theme={theme}
          onPress={show}
        />
        <Modal title={t("choose")} open={open} onOpenChange={setOpen}>
          <Modal.Content contentContainerStyle={styles.dialog}>
            <Text style={styles.hint}>
              {t(composer.context === "agent" ? "chooseHintAgent" : "chooseHintDraft")}
            </Text>
            {accounts.map((account) => (
              <AccountOption
                key={account.id}
                account={account}
                model={composer.agent.model}
                selected={account.id === current.id}
                theme={theme}
                onChoose={choose}
              />
            ))}
            <Pressable accessibilityRole="button" onPress={manage} style={styles.manage}>
              <Text style={styles.muted}>{t("manage")}</Text>
            </Pressable>
          </Modal.Content>
        </Modal>
      </>
    );
  };
}

function useHover() {
  const [hovered, setHovered] = useState(false);
  const onHoverIn = useCallback(() => setHovered(true), []);
  const onHoverOut = useCallback(() => setHovered(false), []);
  return { hovered, onHoverIn, onHoverOut };
}

function AccountOption({
  account,
  model,
  selected,
  theme,
  onChoose,
}: {
  account: AccountView;
  model: string | null;
  selected: boolean;
  theme: Theme;
  onChoose(account: AccountView): Promise<void>;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const { hovered, ...hover } = useHover();
  const name = accountName(account, t("defaultName"));
  const disabled = account.state === "signed_out";
  const choose = useCallback(() => void onChoose(account), [account, onChoose]);
  const active = selected || hovered ? styles.optionActive : styles.option;
  return (
    <Pressable
      accessibilityRole="radio"
      aria-checked={selected}
      accessibilityLabel={name}
      disabled={disabled}
      onPress={choose}
      {...hover}
      style={disabled ? styles.optionDisabled : active}
    >
      <View style={styles.optionTitle}>
        <Text numberOfLines={1} style={styles.optionName}>
          {name}
        </Text>
        <Text numberOfLines={1} style={styles.optionPlan}>
          {account.plan ?? ""}
        </Text>
        {selected ? <Icon name="Check" size={16} color={theme.colors.foreground} /> : null}
      </View>
      <AccountUsage account={account} model={model} theme={theme} />
    </Pressable>
  );
}

/** Drawn like the composer's own pickers: a pill in the toolbar, a full row in a phone's sheet. */
function Trigger({
  label,
  compact,
  theme,
  onPress,
}: {
  label: string;
  compact: boolean;
  theme: Theme;
  onPress(): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const { hovered, ...hover } = useHover();
  const muted = theme.colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("account")}: ${label}`}
      onPress={onPress}
      {...hover}
      style={hovered ? styles.triggerHovered : styles.trigger}
    >
      <Icon name="CircleUser" size={compact ? 16 : 14} color={muted} />
      {compact ? <Text style={styles.triggerTitle}>{t("account")}</Text> : null}
      <Text numberOfLines={1} style={styles.triggerValue}>
        {label}
      </Text>
      <Icon name="ChevronDown" size={14} color={muted} />
    </Pressable>
  );
}
