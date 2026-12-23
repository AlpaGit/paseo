import type { en } from "./en.js";

export const fr: Record<keyof typeof en, string> = {
  title: "Accès",
  commandTitle: "Accès : ce que les nouveaux agents peuvent faire",
  full: "Accès complet par défaut",
  fullHint:
    "Les nouvelles conversations, les sous-agents et les tâches planifiées travaillent sans demander d'accord. Un mode choisi dans une conversation reste.",
  settingsInvalid: "Ces réglages sont illisibles.",
  reset: "Réinitialiser",
  saveFailed: "Enregistrement impossible. Réessayez.",
};
