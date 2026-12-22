import { useRpc, type PluginHostProps } from "@getpaseo/plugin/client";
import {
  Loading,
  Markdown,
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { removeSkill, type Mode, type SkillView } from "../../shared/skills/contracts.js";
import type { Choices } from "./choices.js";
import { Editor } from "./editor.js";
import { useAct, useSkillText, type Scope } from "./queries.js";
import { useStyles } from "./styles.js";
import { cutoverSwitch, MODES, type Words } from "./words.js";

interface DetailProps extends Pick<PluginHostProps, "theme" | "layout"> {
  skill: SkillView;
  scope: Scope;
  choices: Choices;
  words: Words;
  onClose(): void;
}

/** One skill: when it is followed, what it says, and the user's own text for it. */
export function Detail({ skill, scope, choices, words, onClose, ...surface }: DetailProps) {
  const { name } = skill;
  const { t, number } = words;
  const styles = useStyles(surface.theme, surface.layout.compact);
  const { data, isError } = useSkillText(name);
  const [editing, setEditing] = useState(false);
  const edit = useCallback(() => setEditing(true), []);
  const stopEditing = useCallback(() => setEditing(false), []);
  const setOpen = useCallback((open: boolean) => (open ? undefined : onClose()), [onClose]);
  if (editing && data)
    return (
      <Modal title={name} open onOpenChange={setOpen}>
        <Modal.Content scrollable={false} contentContainerStyle={styles.editing}>
          <Editor
            name={name}
            source={data.source}
            words={words}
            onClose={stopEditing}
            {...surface}
          />
        </Modal.Content>
      </Modal>
    );
  return (
    <Modal title={name} open onOpenChange={setOpen}>
      <Modal.Content>
        <SettingsCard>
          <When skill={skill} scope={scope} choices={choices} words={words} />
          <SettingsAction
            label={t("text")}
            hint={t("textHint", { tokens: number(skill.tokens) })}
            actionLabel={t("edit")}
            disabled={!data}
            onPress={edit}
          />
          {skill.origin === "shipped" ? null : (
            <Remove skill={skill} words={words} onClose={onClose} />
          )}
        </SettingsCard>
        {isError ? <SettingsRow label={t("loadFailed")} /> : null}
        {data ? <Markdown>{data.body}</Markdown> : null}
        {data || isError ? null : <Loading />}
      </Modal.Content>
    </Modal>
  );
}

const INHERIT = "inherit";

function When({
  skill,
  scope,
  choices,
  words,
}: Pick<DetailProps, "skill" | "scope" | "choices" | "words">) {
  const { name } = skill;
  const { t } = words;
  const { above, modes, setMode, setUnreleased, unreleased } = choices;
  const cutover = cutoverSwitch(name, scope);
  const inherited = above?.[name] ?? "auto";
  const inherits = above !== null;
  const options = useMemo(
    () => [
      ...(inherits
        ? [{ value: INHERIT, label: t("inherit", { mode: t(inherited) }) } as const]
        : []),
      ...MODES.map((mode) => ({ value: mode, label: t(mode) })),
    ],
    [inherited, inherits, t],
  );
  const chosen: Mode | undefined = name in modes ? modes[name] : undefined;
  const value = chosen ?? (inherits ? INHERIT : "auto");
  const change = useCallback(
    (next: Mode | typeof INHERIT) => setMode(name, next === INHERIT ? null : next),
    [name, setMode],
  );
  if (cutover?.here)
    return (
      <SettingsSwitch
        label={t(cutover.label)}
        hint={t(cutover.hint)}
        value={unreleased}
        onValueChange={setUnreleased}
      />
    );
  if (cutover) return <SettingsRow label={t("when")} hint={t(`${cutover.elsewhere}Hint`)} />;
  const mode = value === INHERIT ? inherited : value;
  return (
    <SettingsSelect
      label={t("when")}
      hint={words.state(skill) ?? t(`${mode}Hint`)}
      value={value}
      options={options}
      onValueChange={change}
    />
  );
}

/** Takes the user's text away, asked twice: nothing brings it back. */
function Remove({ skill, words, onClose }: Pick<DetailProps, "skill" | "words" | "onClose">) {
  const { name, origin } = skill;
  const { t } = words;
  const act = useAct();
  const remove = useRpc(removeSkill);
  const [asked, setAsked] = useState(false);
  const ask = useCallback(() => setAsked(true), []);
  const confirm = useCallback(async () => {
    if (await act(() => remove({ name }))) onClose();
  }, [act, name, onClose, remove]);
  if (asked)
    return (
      <SettingsAction label={t("restoreConfirm")} actionLabel={t("confirm")} onPress={confirm} />
    );
  return (
    <SettingsAction
      label={t(origin === "changed" ? "changed" : "own")}
      actionLabel={t(origin === "changed" ? "original" : "remove")}
      onPress={ask}
    />
  );
}
