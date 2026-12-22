import { openExternalUrl, useRpc, useSubscription, useTranslation } from "@getpaseo/plugin/client";
import {
  copyText,
  SettingsAction,
  SettingsInput,
  SettingsRow,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Text } from "react-native";
import {
  cancelLogin,
  followLogin,
  submitLoginCode,
  type AccountView,
  type LoginError,
  type LoginView,
} from "../../shared/accounts/contracts.js";
import { messages } from "./messages.js";
import { useStyles, type Theme } from "./styles.js";

const ERROR_KEYS = {
  cli_missing: "loginErrorCliMissing",
  no_page: "loginErrorNoPage",
  code_format: "loginErrorCodeFormat",
  code_refused: "loginErrorCodeRefused",
  device_code_off: "loginErrorDeviceCodeOff",
  ended: "loginErrorEnded",
  failed: "loginErrorFailed",
} as const satisfies Record<LoginError, string>;

export type LoginMethod = "browser" | "code";

/**
 * A sign-in under way. It runs on the host and waits there: leaving this screen, or a phone cutting
 * the connection while the browser is in front, changes nothing.
 */
export function Login({
  account,
  method,
  theme,
  onDone,
  onClose,
}: {
  account: AccountView;
  method: LoginMethod;
  theme: Theme;
  onDone(): void;
  onClose(): void;
}) {
  const { t } = useTranslation(messages);
  const cancel = useRpc(cancelLogin);
  const [view, setView] = useState<LoginView>({ state: "starting" });
  const accountId = account.id;
  const subscription = useSubscription(followLogin, { accountId, method }, (next) => {
    setView(next);
    if (next.state === "done") onDone();
  });
  const stop = useCallback(() => {
    void cancel({ accountId }).catch(() => undefined);
    onClose();
  }, [accountId, cancel, onClose]);

  if (view.state === "failed" || subscription.status === "error") {
    return (
      <SettingsAction
        label={t("signIn")}
        error={t(ERROR_KEYS[view.state === "failed" ? view.error : "failed"])}
        actionLabel={t("close")}
        onPress={onClose}
      />
    );
  }
  return (
    <>
      {view.state === "waiting" ? (
        <WaitingLogin account={account} view={view} theme={theme} />
      ) : null}
      <SettingsAction
        label={t(view.state === "waiting" ? "loginUnderWay" : "loginStarting")}
        actionLabel={t("cancel")}
        onPress={stop}
      />
    </>
  );
}

/** Claude Code also opens the page on its own computer; agy, asked for a code, does not. */
function pageHint(kind: AccountView["kind"], asksCode: boolean) {
  if (!asksCode) return "loginPageHint";
  return kind === "claude" ? "loginPageCodeHint" : "loginPagePasteHint";
}

function WaitingLogin({
  account,
  view,
  theme,
}: {
  account: AccountView;
  view: Extract<LoginView, { state: "waiting" }>;
  theme: Theme;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme);
  const toast = useToast();
  const open = useCallback(() => void openExternalUrl(view.url), [view.url]);
  const copy = useCallback(
    () => void copyText(view.url).then(() => toast.show(t("copied"))),
    [t, toast, view.url],
  );
  return (
    <>
      {view.code ? (
        <SettingsRow label={t("loginUserCode")}>
          <Text selectable style={styles.userCode}>
            {view.code}
          </Text>
        </SettingsRow>
      ) : null}
      <SettingsAction
        label={t("loginPage")}
        hint={t(pageHint(account.kind, view.asksCode))}
        actionLabel={t("open")}
        onPress={open}
      />
      <SettingsAction
        label={t("loginLink")}
        hint={t("loginLinkHint")}
        actionLabel={t("copy")}
        onPress={copy}
      />
      {view.asksCode ? <PasteCode accountId={account.id} /> : null}
    </>
  );
}

function PasteCode({ accountId }: { accountId: string }) {
  const { t } = useTranslation(messages);
  const submit = useRpc(submitLoginCode);
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<LoginError | null>(null);
  const send = useCallback(async () => {
    setSending(true);
    try {
      setError((await submit({ accountId, code })).error);
    } catch {
      setError("failed");
    } finally {
      setSending(false);
    }
  }, [accountId, code, submit]);
  const press = useCallback(() => void send(), [send]);
  return (
    <>
      <SettingsInput
        label={t("loginPaste")}
        placeholder={t("loginPastePlaceholder")}
        error={error ? t(ERROR_KEYS[error]) : null}
        onChangeText={setCode}
        disabled={sending}
        secureTextEntry
      />
      <SettingsAction
        label={t("loginFinish")}
        actionLabel={t("send")}
        disabled={sending || code.trim() === ""}
        onPress={press}
      />
    </>
  );
}
