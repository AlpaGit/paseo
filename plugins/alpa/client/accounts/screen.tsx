import { useTranslation } from "@getpaseo/plugin/client";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { View } from "react-native";
import type { AccountKind, AccountView } from "../../shared/accounts/contracts.js";
import { AccountControls } from "./account-controls.js";
import { AccountUsage } from "./account-usage.js";
import { AddAccount } from "./add-account.js";
import { accountName } from "./format.js";
import { Login, type LoginMethod } from "./login.js";
import { messages } from "./messages.js";
import { useAccounts, useRefreshAccounts } from "./queries.js";
import { useStyles, type Theme } from "./styles.js";
import { SwitchingSection } from "./switching-section.js";

export function AccountsScreen({ theme }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const { data, isError, refetch } = useAccounts({ asked: true });
  const retry = useCallback(() => void refetch(), [refetch]);
  if (isError) {
    return (
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsAction label={t("loadFailed")} actionLabel={t("retry")} onPress={retry} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (!data) return <Loading />;
  return (
    <>
      <AccountsSection kind="claude" accounts={data.accounts} theme={theme} />
      <AccountsSection kind="codex" accounts={data.accounts} theme={theme} />
      <AccountsSection kind="google" accounts={data.accounts} theme={theme} />
      <SwitchingSection />
    </>
  );
}

const TITLES = {
  claude: "claudeSection",
  codex: "codexSection",
  google: "googleSection",
} as const satisfies Record<AccountKind, string>;

interface OpenAccount {
  id: string;
  login: LoginMethod | null;
}

function AccountsSection({
  kind,
  accounts,
  theme,
}: {
  kind: AccountKind;
  accounts: readonly AccountView[];
  theme: Theme;
}) {
  const { t } = useTranslation(messages);
  /** The account whose controls show; one at a time keeps the list a list. */
  const [open, setOpen] = useState<OpenAccount | null>(null);
  const signInNew = useCallback((id: string) => setOpen({ id, login: "code" }), []);
  return (
    <SettingsSection title={t(TITLES[kind])}>
      <SettingsCard>
        {accounts
          .filter((account) => account.kind === kind)
          .map((account) => (
            <AccountItem
              key={account.id}
              account={account}
              twin={accounts.find(({ id }) => id === account.sameAs)}
              theme={theme}
              open={open?.id === account.id ? open : null}
              onOpen={setOpen}
            />
          ))}
        <AddAccount kind={kind} onAdded={signInNew} />
      </SettingsCard>
    </SettingsSection>
  );
}

function AccountItem({
  account,
  twin,
  theme,
  open,
  onOpen,
}: {
  account: AccountView;
  twin: AccountView | undefined;
  theme: Theme;
  open: OpenAccount | null;
  onOpen(open: OpenAccount | null): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const refresh = useRefreshAccounts();
  const toast = useToast();
  const { id } = account;
  const name = accountName(account, t("defaultName"));
  const toggle = useCallback(() => onOpen(open ? null : { id, login: null }), [id, onOpen, open]);
  const signIn = useCallback((login: LoginMethod) => onOpen({ id, login }), [id, onOpen]);
  const closeLogin = useCallback(() => onOpen({ id, login: null }), [id, onOpen]);
  const signedIn = useCallback(() => {
    onOpen(null);
    toast.show(t("loginDone", { name }));
    void refresh();
  }, [name, onOpen, refresh, t, toast]);
  const hint = [
    account.name === null ? null : account.email,
    account.plan,
    twin ? t("sameAs", { name: accountName(twin, t("defaultName")) }) : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View>
      <SettingsAction
        label={name}
        hint={hint || undefined}
        actionLabel={t(open ? "close" : "edit")}
        onPress={toggle}
      />
      <View style={styles.settingsUsage}>
        <AccountUsage account={account} theme={theme} />
      </View>
      {open?.login ? (
        <Login
          key={open.login}
          account={account}
          method={open.login}
          theme={theme}
          onClose={closeLogin}
          onDone={signedIn}
        />
      ) : null}
      {open && !open.login ? <AccountControls account={account} onSignIn={signIn} /> : null}
    </View>
  );
}
