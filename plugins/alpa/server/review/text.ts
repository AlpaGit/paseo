/** The start and the end of a text: what a command came to is at the end of its output. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = Math.floor(max / 3);
  return `${text.slice(0, max - end)}\n[... ${text.length - max} characters left out ...]\n${text.slice(-end)}`;
}
