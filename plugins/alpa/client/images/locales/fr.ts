import type { en } from "./en.js";

export const fr: Record<keyof typeof en, string> = {
  madeBy: "Faite avec le compte {{account}}",
  image: "Image {{position}} sur {{total}}",
  one: "Image",
  title: "Images",
  first: "Comptes qui font les images",
  firstHint:
    "Les autres prennent le relais quand aucun de ceux-ci ne peut : pas de connexion, limite atteinte ou panne.",
  google: "Google d'abord",
  codex: "ChatGPT d'abord",
  saveFailed: "Le réglage n'a pas pu être enregistré.",
  invalid: "Ces réglages sont illisibles.",
  reset: "Réinitialiser",
};
