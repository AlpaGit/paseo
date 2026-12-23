import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const IMAGES_ROW = { kind: "images", version: 1 } as const;

/** Images in the chat, shown by an agent or made for it. */
export const imagesRowSchema = z.object({
  /** The kept copies, by their full paths on the host. */
  files: z.array(z.string()).min(1),
  caption: z.string().nullable(),
  /** The account that made them, with its kind; null for images the agent had. */
  madeBy: z.string().nullable(),
});
export type ImagesRow = z.infer<typeof imagesRowSchema>;

/** The accounts whose CLI makes images. */
export const imageKindSchema = z.enum(["google", "codex"]);
export type ImageKind = z.infer<typeof imageKindSchema>;

export const imagesSettings = defineSettings({
  id: "images",
  scope: "host",
  version: 1,
  schema: z.object({
    /** The other kind makes an image only when none of these can. */
    first: imageKindSchema.default("google"),
  }),
});
