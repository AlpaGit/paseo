import type { AppSettings } from "../../shared/switch/contracts.js";

/** Paseo's own, on this device: `packages/app/src/hooks/use-settings/keys.ts`. */
const KEY = "@paseo:app-settings";

interface Stored {
  theme?: string;
  language?: string;
  notificationPreferences?: { enabled?: boolean };
}

function readStored(storage: Storage): Stored {
  try {
    return (JSON.parse(storage.getItem(KEY) ?? "{}") as Stored | null) ?? {};
  } catch {
    return {};
  }
}

/** The settings with a1pa's where nothing was chosen here; null when that changes nothing. */
export function joinSettings(stored: Stored, a1pa: AppSettings): Stored | null {
  const added: Stored = {};
  if (a1pa.theme && a1pa.theme !== "auto" && (stored.theme ?? "auto") === "auto")
    added.theme = a1pa.theme;
  if (a1pa.language && (stored.language ?? "system") === "system") added.language = a1pa.language;
  return Object.keys(added).length > 0 ? { ...stored, ...added } : null;
}

/** Only a computer keeps them where a plugin reaches: a phone has its own look. Read at load. */
export function takeAppSettings(a1pa: AppSettings): void {
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  const next = joinSettings(readStored(storage), a1pa);
  if (!next) return;
  storage.setItem(KEY, JSON.stringify(next));
  (globalThis as { location?: { reload?(): void } }).location?.reload?.();
}
