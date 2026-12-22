import { useTranslation } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import {
  CUTOVER,
  CUTOVER_FEATURE,
  type Mode,
  type SkillView,
} from "../../shared/skills/contracts.js";
import type { Choices } from "./choices.js";
import { en } from "./locales/en.js";
import { messages } from "./messages.js";
import type { Scope } from "./queries.js";

export const MODES = ["auto", "always", "offered", "off"] as const satisfies readonly Mode[];

type Key = keyof typeof en;

function aboutKey(name: string): Key | null {
  const key = `about_${name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())}`;
  return key in en ? (key as Key) : null;
}

/** A skill that follows what is in production has a switch, in one kind of scope only. */
export function cutoverSwitch(name: string, { projectId, agentId }: Scope) {
  if (name === CUTOVER) {
    const here = projectId !== null && agentId === null;
    return { here, label: "development", hint: "developmentHint", elsewhere: "byProject" } as const;
  }
  if (name === CUTOVER_FEATURE)
    return {
      here: agentId !== null,
      label: "unreleased",
      hint: "unreleasedHint",
      elsewhere: "byChat",
    } as const;
  return null;
}

export function useWords(scope: Scope) {
  const { t, locale } = useTranslation(messages);
  return useMemo(() => {
    const number = new Intl.NumberFormat(locale);
    return {
      t,
      number: (value: number) => number.format(value),
      /** What a skill is for: ours in the user's language, theirs as they wrote it. */
      about(skill: SkillView): string {
        const key = skill.origin === "own" ? null : aboutKey(skill.name);
        const about = key ? t(key) : skill.description;
        return skill.origin === "changed" ? t("changedAbout", { about }) : about;
      },
      state({ state, because }: SkillView): string | null {
        if (state === null) return null;
        if (state === "given" && because) return t("givenBecause", { file: because });
        return t(state);
      },
      /** What a row's button says: the choice in force. */
      choice({ name }: SkillView, choices: Choices): string {
        const cutover = cutoverSwitch(name, scope);
        if (cutover)
          return cutover.here ? t(choices.unreleased ? "on" : "off") : t(cutover.elsewhere);
        return t(choices.modes[name] ?? choices.above?.[name] ?? "auto");
      },
    };
  }, [locale, scope, t]);
}
export type Words = ReturnType<typeof useWords>;
