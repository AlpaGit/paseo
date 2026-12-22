import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const daemonStarted = defineRpc({
  name: "daemon.started",
  input: z.object({}),
  output: z.object({}),
});
