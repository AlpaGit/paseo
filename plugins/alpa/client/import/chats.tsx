import { useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import type { FoundChat, FoundProject } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";

interface Choice {
  /** The chats left out, by id. */
  except: ReadonlySet<string>;
  onChange(ids: readonly string[], wanted: boolean): void;
  disabled: boolean;
}

function count(chats: readonly FoundChat[]): number {
  return chats.reduce((sum, { children }) => sum + children, 0);
}

/** The conversations of each project; one project open at a time keeps the page short. */
export function Chats({ projects, ...choice }: Choice & { projects: readonly FoundProject[] }) {
  const { t } = useTranslation(messages);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = useCallback(
    (key: string) => setOpen((current) => (current === key ? null : key)),
    [],
  );
  return (
    <SettingsSection title={t("choose")}>
      <SettingsCard>
        {projects.map((project) => (
          <Project
            key={project.folder ?? ""}
            project={project}
            open={open === (project.folder ?? "")}
            onToggle={toggle}
            {...choice}
          />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}

function Project({
  project,
  open,
  onToggle,
  except,
  onChange,
  disabled,
}: Choice & { project: FoundProject; open: boolean; onToggle(key: string): void }) {
  const { t } = useTranslation(messages);
  const { chats, folder } = project;
  const wanted = chats.filter(({ id }) => !except.has(id));
  const toggle = useCallback(() => onToggle(folder ?? ""), [folder, onToggle]);
  const ids = useMemo(() => chats.map(({ id }) => id), [chats]);
  const setAll = useCallback((value: boolean) => onChange(ids, value), [ids, onChange]);
  const children = count(wanted);
  const hint = [
    t("chats", { count: wanted.length }),
    ...(children > 0 ? [t("children", { count: children })] : []),
  ].join(", ");
  return (
    <>
      <SettingsAction
        label={project.name || t("noFolder")}
        hint={hint}
        actionLabel={t(open ? "close" : "open")}
        onPress={toggle}
      />
      {open ? (
        <>
          {chats.length > 1 ? (
            <SettingsSwitch
              label={t("wholeProject")}
              value={wanted.length > 0}
              disabled={disabled}
              onValueChange={setAll}
            />
          ) : null}
          {chats.map((chat) => (
            <Chat
              key={chat.id}
              chat={chat}
              wanted={!except.has(chat.id)}
              onChange={onChange}
              disabled={disabled}
            />
          ))}
        </>
      ) : null}
    </>
  );
}

const STATES = {
  new: null,
  here: "stateHere",
  grown: "stateGrown",
  continued: "stateContinued",
  removed: "stateRemoved",
} as const;
const CONTEXTS = {
  session: "contextSession",
  partial: "contextPartial",
  history: "contextHistory",
} as const;

function Chat({
  chat,
  wanted,
  onChange,
  disabled,
}: {
  chat: FoundChat;
  wanted: boolean;
  onChange: Choice["onChange"];
  disabled: boolean;
}) {
  const { t } = useTranslation(messages);
  const { id, state, children } = chat;
  const set = useCallback((value: boolean) => onChange([id], value), [id, onChange]);
  const stateKey = STATES[state];
  const settled = state === "continued" || state === "removed";
  const hint = [
    ...(stateKey ? [t(stateKey)] : []),
    ...(chat.archived ? [t("archived")] : []),
    ...(children > 0 ? [t("children", { count: children })] : []),
    ...(settled ? [] : [t(CONTEXTS[chat.context])]),
  ].join(". ");
  return (
    <SettingsSwitch
      label={chat.title}
      hint={hint}
      value={wanted && state !== "removed"}
      disabled={disabled || settled}
      onValueChange={set}
    />
  );
}
