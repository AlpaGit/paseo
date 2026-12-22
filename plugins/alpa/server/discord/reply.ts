import { z } from "zod";
import { quoted } from "../history/quote.js";

/** What any bridge may send at most, and how long it may take. Discord itself can be slow. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const CALL_TIMEOUT_MS = 40_000;

export class DiscordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscordError";
  }
}

export const replySchema = z.object({
  ok: z.boolean(),
  text: z.string().nullish(),
  error: z.string().nullish(),
});
export type DiscordReply = z.output<typeof replySchema>;

export function replyText({ ok, text, error }: DiscordReply): string {
  if (!ok)
    throw new DiscordError(
      error ? `Discord refused.\n${quoted(error.slice(0, 500))}` : "Discord refused.",
    );
  return text ?? "";
}
