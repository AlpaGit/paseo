import { z } from "zod";
import { NEXT, UNPROVEN } from "./prompt.js";

export type Verdict =
  | { kind: "done" | "blocked" | "wait"; reason: string }
  | { kind: "continue"; reason: string; next: string }
  | { kind: "paused" };

const text = z.string().trim().catch("");
const replySchema = z.object({
  verdict: z.enum(["done", "continue", "blocked", "paused", "wait"]),
  reason: text,
  next_step: text,
});

/** Read from the first brace to the last: models wrap JSON in a sentence or a fence. */
export function readVerdict(reply: string): Verdict | null {
  let json: unknown;
  try {
    json = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
  const parsed = replySchema.safeParse(json);
  if (!parsed.success) return null;
  const { verdict, reason, next_step: next } = parsed.data;
  if (verdict === "paused") return { kind: "paused" };
  if (verdict !== "continue") return { kind: verdict, reason };
  return { kind: "continue", reason: reason || UNPROVEN, next: next || NEXT };
}
