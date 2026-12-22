const HEADS = { fr: "Fork : ", en: "Fork: " };
const NOTICES = {
  fr: "Cette session ne peut pas être copiée ici. Le fork part d'un extrait de la conversation.",
  en: "This session cannot be copied here. The fork starts from an excerpt of the chat.",
};

function language(locale: string): "fr" | "en" {
  return locale.startsWith("fr") ? "fr" : "en";
}

/** The fork's title. A fork of a fork says it once, whichever language named the first. */
export function forkTitle(source: string | null, locale: string): string | null {
  const bare = source?.replace(/^(?:Fork ?: *)+/u, "").trim();
  return bare ? HEADS[language(locale)] + bare : null;
}

export function excerptNotice(locale: string): string {
  return NOTICES[language(locale)];
}

/** What a fork reads first. Its copied context ends on its own call to `fork_chat`. */
export function forkTask(task: string): string {
  return [
    "You are now a fork of this chat, and its subagent: you know everything said so far. The original goes on separately with its own work, in the same directory, so leave alone the files it is changing. Do only the task below. When your turn ends, your last reply goes back to the original as your report.",
    task,
  ].join("\n\n");
}
