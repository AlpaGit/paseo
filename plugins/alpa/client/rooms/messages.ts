import { defineTranslations } from "@getpaseo/plugin/client";
import { en } from "./locales/en.js";
import { fr } from "./locales/fr.js";

export const messages = defineTranslations({ resources: { en, fr } });
