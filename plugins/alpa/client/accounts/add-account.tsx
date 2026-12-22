import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { addAccount, type AccountKind } from "../../shared/accounts/contracts.js";
import { messages } from "./messages.js";
import { useRefreshAccounts } from "./queries.js";

const LABELS = {
  claude: "addClaude",
  codex: "addCodex",
  google: "addGoogle",
} as const satisfies Record<AccountKind, string>;

/** Names a new account, then hands over to its sign-in. */
export function AddAccount({ kind, onAdded }: { kind: AccountKind; onAdded(id: string): void }) {
  const { t } = useTranslation(messages);
  const add = useRpc(addAccount);
  const refresh = useRefreshAccounts();
  const toast = useToast();
  /** Null until the user asks for an account. */
  const [name, setName] = useState<string | null>(null);
  const start = useCallback(() => setName(""), []);
  const cancel = useCallback(() => setName(null), []);
  const submit = useCallback(async () => {
    try {
      const { id } = await add({ kind, name: name ?? "" });
      await refresh();
      setName(null);
      onAdded(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [add, kind, name, onAdded, refresh, toast]);
  const press = useCallback(() => void submit(), [submit]);

  const label = t(LABELS[kind]);
  if (name === null) return <SettingsAction label={label} actionLabel={t("add")} onPress={start} />;
  return (
    <View>
      <SettingsAction label={label} actionLabel={t("cancel")} onPress={cancel} />
      <SettingsInput label={t("name")} placeholder={t("namePlaceholder")} onChangeText={setName} />
      <SettingsAction
        label={t("addNext")}
        actionLabel={t("addAndSignIn")}
        disabled={name.trim() === ""}
        onPress={press}
      />
    </View>
  );
}
