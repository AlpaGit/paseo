import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { i18n } from "@/i18n/i18next";
import type { ScheduleDerivedState } from "@/schedules/schedule-derivation";

interface RowWords {
  states: Record<ScheduleDerivedState, string>;
  /** `ago` is Paseo's own "4m ago", in English only. */
  created(at: string, ago: string): string;
  lastRun(at: string, ago: string): string;
  neverRun: string;
  nextRun(time: string): string;
  actions: string;
  openChat: string;
  edit: string;
  pause: string;
  pausing: string;
  resume: string;
  resuming: string;
  runNow: string;
  starting: string;
  remove: string;
  removing: string;
  removeMessage(title: string): string;
  removeConfirm: string;
  failed: string;
}

function english(noun: "heartbeat" | "schedule"): RowWords {
  return {
    states: {
      active: "Active",
      paused: "Paused",
      expired: "Expired",
      finished: "Finished",
      targetGone: "Target gone",
    },
    created: (_at, ago) => `Created ${ago}`,
    lastRun: (_at, ago) => `Last run ${ago}`,
    neverRun: "Never run",
    nextRun: (time) => `Next run ${time}`,
    actions: `${noun === "heartbeat" ? "Heartbeat" : "Schedule"} actions`,
    openChat: "Open chat",
    edit: `Edit ${noun}`,
    pause: `Pause ${noun}`,
    pausing: "Pausing...",
    resume: `Resume ${noun}`,
    resuming: "Resuming...",
    runNow: "Run now",
    starting: "Starting...",
    remove: `Delete ${noun}`,
    removing: "Deleting...",
    removeMessage: (title) => `Delete "${title}"? This cannot be undone.`,
    removeConfirm: "Delete",
    failed: "That did not work. Try again.",
  };
}

function frenchAgo(at: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(at)) / 60_000);
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} min`;
  if (minutes < 24 * 60) return `il y a ${Math.floor(minutes / 60)} h`;
  return `il y a ${Math.floor(minutes / (24 * 60))} j`;
}

function french(noun: "heartbeat" | "schedule"): RowWords {
  const [the, feminine] = noun === "heartbeat" ? ["le heartbeat", ""] : ["la planification", "e"];
  return {
    states: {
      active: noun === "heartbeat" ? "Actif" : "Active",
      paused: "En pause",
      expired: `Expiré${feminine}`,
      finished: `Terminé${feminine}`,
      targetGone: "Cible disparue",
    },
    created: (at) => `Créé${feminine} ${frenchAgo(at)}`,
    lastRun: (at) => `Dernier passage ${frenchAgo(at)}`,
    neverRun: "Aucun passage",
    nextRun: (time) => `Prochain passage ${time}`,
    actions: `Actions sur ${the}`,
    openChat: "Ouvrir la conversation",
    edit: `Modifier ${the}`,
    pause: `Suspendre ${the}`,
    pausing: "Suspension…",
    resume: `Reprendre ${the}`,
    resuming: "Reprise…",
    runNow: "Exécuter maintenant",
    starting: "Lancement…",
    remove: `Supprimer ${the}`,
    removing: "Suppression…",
    removeMessage: (title) => `Supprimer « ${title} » ? C'est définitif.`,
    removeConfirm: "Supprimer",
    failed: "L'action n'a pas abouti. Réessayez.",
  };
}

/** Our fork's words for a row of the Schedules screen, which Paseo has in English only. */
export function rowWords(schedule: ScheduleSummary): RowWords {
  const noun = schedule.target.type === "agent" ? "heartbeat" : "schedule";
  return i18n.resolvedLanguage === "fr" ? french(noun) : english(noun);
}
