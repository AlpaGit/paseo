const UNITS = ["byte", "kilobyte", "megabyte", "gigabyte"] as const;

/** Bytes as the reader's language writes them: "120 MB", "120 Mo". */
export function formatSize(bytes: number, locale: string): string {
  const step = bytes < 1 ? 0 : Math.min(Math.floor(Math.log10(bytes) / 3), UNITS.length - 1);
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: UNITS[step],
    unitDisplay: step === 0 ? "long" : "short",
    maximumFractionDigits: step > 2 ? 1 : 0,
  }).format(bytes / 1_000 ** step);
}
