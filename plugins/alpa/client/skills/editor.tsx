import { useRpc, type PluginHostProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import { saveSkill } from "../../shared/skills/contracts.js";
import { Button } from "../decisions/button.js";
import { useAct } from "./queries.js";
import { useStyles } from "./styles.js";
import type { Words } from "./words.js";

const ERRORS = { name: "errorName", taken: "errorTaken", empty: "errorEmpty" } as const;

/** The whole file of a skill as text. The input keeps the draft, so typing renders nothing here. */
export function Editor({
  name,
  source,
  words,
  onClose,
  theme,
  layout,
}: Pick<PluginHostProps, "theme" | "layout"> & {
  /** Null for a new skill. */
  name: string | null;
  source: string;
  words: Words;
  onClose(): void;
}) {
  const { t } = words;
  const { compact } = layout;
  const styles = useStyles(theme, compact);
  const act = useAct();
  const save = useRpc(saveSkill);
  const draft = useRef(source);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<keyof typeof ERRORS | null>(null);
  const change = useCallback((text: string) => {
    draft.current = text;
  }, []);
  const submit = useCallback(async () => {
    setSaving(true);
    let refused: typeof error = null;
    const done = await act(async () => {
      refused = (await save({ name, source: draft.current })).error;
    });
    setSaving(false);
    setError(refused);
    if (done && refused === null) onClose();
  }, [act, name, onClose, save]);
  return (
    <>
      <TextInput
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        accessibilityLabel={t("text")}
        defaultValue={source}
        onChangeText={change}
        style={styles.editor}
      />
      {error ? <Text style={styles.error}>{t(ERRORS[error])}</Text> : null}
      <View style={styles.footer}>
        <Button label={t("cancel")} theme={theme} compact={compact} onPress={onClose} />
        <Button
          primary
          label={t("save")}
          theme={theme}
          compact={compact}
          disabled={saving}
          onPress={submit}
        />
      </View>
    </>
  );
}
