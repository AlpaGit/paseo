import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsInput,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { removeAccount, updateAccount, type AccountView } from "../../shared/accounts/contracts.js";
import type { LoginMethod } from "./login.js";
import { messages } from "./messages.js";
import { useRefreshAccounts } from "./queries.js";

/** What the user can change about one account. */
export function AccountControls({
  account,
  onSignIn,
}: {
  account: AccountView;
  onSignIn(method: LoginMethod): void;
}) {
  const { t } = useTranslation(messages);
  const update = useRpc(updateAccount);
  const run = useAccountChange();
  const { id } = account;
  const setManualOnly = useCallback(
    (manualOnly: boolean) => run(() => update({ id, manualOnly })),
    [id, run, update],
  );
  const prefer = useCallback(() => run(() => update({ id, preferred: true })), [id, run, update]);
  return (
    <>
      <RenameAccount account={account} />
      <SignInActions account={account} onSignIn={onSignIn} />
      <SettingsSwitch
        label={t("manualOnly")}
        hint={t("manualOnlyHint")}
        value={account.manualOnly}
        onValueChange={setManualOnly}
      />
      {account.isPreferred ? null : (
        <SettingsAction
          label={t("prefer")}
          hint={t("preferHint")}
          actionLabel={t("preferAction")}
          onPress={prefer}
        />
      )}
      {account.isDefault ? null : <RemoveAccount id={id} isShared={account.isShared} />}
    </>
  );
}

/** Runs a change, reads the accounts again, and says when it failed. */
function useAccountChange(): (change: () => Promise<unknown>) => void {
  const refresh = useRefreshAccounts();
  const toast = useToast();
  return useCallback(
    (change) => {
      void change()
        .then(refresh)
        .catch((error: unknown) =>
          toast.error(error instanceof Error ? error.message : String(error)),
        );
    },
    [refresh, toast],
  );
}

function RenameAccount({ account }: { account: AccountView }) {
  const { t } = useTranslation(messages);
  const update = useRpc(updateAccount);
  const run = useAccountChange();
  const [name, setName] = useState(account.name ?? "");
  const save = useCallback(
    () => run(() => update({ id: account.id, name })),
    [account.id, name, run, update],
  );
  const changed = name.trim() !== "" && name.trim() !== account.name;
  return (
    <>
      <SettingsInput
        label={t("name")}
        initialValue={account.name ?? ""}
        placeholder={t("namePlaceholder")}
        onChangeText={setName}
      />
      {changed ? (
        <SettingsAction label={t("saveName")} actionLabel={t("save")} onPress={save} />
      ) : null}
    </>
  );
}

function SignInActions({
  account,
  onSignIn,
}: {
  account: AccountView;
  onSignIn(method: LoginMethod): void;
}) {
  const { t } = useTranslation(messages);
  const byCode = useCallback(() => onSignIn("code"), [onSignIn]);
  const byBrowser = useCallback(() => onSignIn("browser"), [onSignIn]);
  if (account.kind !== "claude") {
    return (
      <>
        <SettingsAction
          label={t("signInCode")}
          hint={t(account.isShared ? "signInSharedHint" : "signInCodeHint")}
          actionLabel={t("signIn")}
          onPress={byCode}
        />
        <SettingsAction
          label={t("signInBrowser")}
          hint={t("signInBrowserHint")}
          actionLabel={t("signIn")}
          onPress={byBrowser}
        />
      </>
    );
  }
  const signedIn = account.state !== "signed_out";
  return (
    <SettingsAction
      label={t(signedIn ? "signInAgain" : "signInClaude")}
      hint={signedIn ? t(account.isShared ? "signInSharedHint" : "signInAgainHint") : undefined}
      actionLabel={t("signIn")}
      onPress={byCode}
    />
  );
}

function RemoveAccount({ id, isShared }: { id: string; isShared: boolean }) {
  const { t } = useTranslation(messages);
  const remove = useRpc(removeAccount);
  const run = useAccountChange();
  const [confirming, setConfirming] = useState(false);
  /** Chats the host found at work on the account: the user is asked again, knowing it. */
  const [working, setWorking] = useState(0);
  const press = useCallback(() => {
    if (!confirming) return setConfirming(true);
    run(async () => {
      const outcome = await remove({ id, cutTurns: working > 0 });
      setWorking(outcome.working);
      if (outcome.isLoginHeld) throw new Error(t("removeLoginHeld"));
    });
  }, [confirming, id, remove, run, t, working]);
  const hint = t(isShared ? "removeSharedHint" : "removeHint");
  const confirm = t(working > 0 ? "removeAtWorkConfirm" : "removeConfirm");
  return (
    <SettingsAction
      label={t("removeAccount")}
      hint={working > 0 ? t("removeAtWorkHint", { count: working }) : hint}
      actionLabel={confirming ? confirm : t("remove")}
      onPress={press}
    />
  );
}
