import { useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import type { FoundFile } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";

const STATES = {
  here: "fileHere",
  changed: "fileChanged",
  own: "fileOwn",
  removed: "fileRemoved",
  nothing: "fileNothing",
} as const;
const MISSING = {
  command: "missingCommand",
  health: "missingHealth",
  preview: "missingPreview",
  setting: "missingSetting",
  unreadable: "missingUnreadable",
} as const;

export function canWrite({ state, entries }: FoundFile): boolean {
  return entries.length > 0 && (state === "new" || state === "removed");
}

interface Choice {
  /** The projects that get their file, by folder. */
  wanted: ReadonlySet<string>;
  onChange(folder: string, wanted: boolean): void;
  disabled: boolean;
}

/** Each project's commands as they would be written, before a file is added to its repository. */
export function Files({ files, ...choice }: Choice & { files: readonly FoundFile[] }) {
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("files")}>
      <SettingsCard>
        <SettingsRow label="paseo.json" hint={t("filesHint")} />
        {files.map((file) => (
          <Project key={file.folder} file={file} {...choice} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

function Project({ file, wanted, onChange, disabled }: Choice & { file: FoundFile }) {
  const { t } = useTranslation(messages);
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  const { folder, name, state, entries, missing } = file;
  const setWanted = useCallback((value: boolean) => onChange(folder, value), [folder, onChange]);
  const hint = [
    state === "new" ? t("fileNew", { count: entries.length }) : t(STATES[state]),
    ...(missing.length > 0 ? [t("unsaid", { count: missing.length })] : []),
  ].join(". ");
  return (
    <>
      <SettingsAction
        label={name}
        hint={hint}
        actionLabel={t(open ? "close" : "open")}
        onPress={toggle}
      />
      {open && canWrite(file) ? (
        <SettingsSwitch
          label={t("fileWrite")}
          hint={folder}
          value={wanted.has(folder)}
          disabled={disabled}
          onValueChange={setWanted}
        />
      ) : null}
      {open
        ? entries.map(({ kind, name: script, command }) => (
            <SettingsRow
              key={`${kind}:${script ?? command}`}
              label={script ?? t(kind === "setup" ? "entrySetup" : "entryTeardown")}
              hint={command}
            />
          ))
        : null}
      {open
        ? missing.map(({ kind, detail }) => (
            <SettingsRow key={`${kind}:${detail}`} label={detail} hint={t(MISSING[kind])} />
          ))
        : null}
    </>
  );
}
