import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const accessSettings = defineSettings({
  id: "access",
  scope: "host",
  version: 1,
  schema: z.object({
    /** New agents start in the mode of their provider that asks for nothing. */
    full: z.boolean().default(true),
  }),
});
