import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata: what the user chose for this chat alone. */
export const CHAT_KEY = "alpa.skills";

/** Followed as its conditions say, in every task, only when a task calls for it, or never. */
export const modeSchema = z.enum(["auto", "always", "offered", "off"]);
export type Mode = z.infer<typeof modeSchema>;

const modes = z.record(z.string(), modeSchema).default({});
export type Modes = z.infer<typeof modes>;

export const chatChoicesSchema = z.object({
  modes,
  /** What this chat builds has not reached production yet. */
  unreleased: z.boolean().default(false),
});
export type ChatChoices = z.infer<typeof chatChoicesSchema>;

export const projectChoicesSchema = z.object({
  modes,
  /** Nothing of this project is in production yet. */
  development: z.boolean().default(false),
});
export type ProjectChoices = z.infer<typeof projectChoicesSchema>;

export const skillsSettings = defineSettings({
  id: "skills",
  scope: "host",
  version: 1,
  schema: z.object({
    modes,
    /** By project ID. */
    projects: z.record(z.string(), projectChoicesSchema).default({}),
  }),
});
export type SkillsChoices = z.infer<typeof skillsSettings.schema>;

/** The two skills of a hard cutover follow what is in production, never a mode. */
export const CUTOVER = "hardcutover";
export const CUTOVER_FEATURE = "hardcutover-feature";

/** Given whole with the session, listed for the agent to load, or neither. */
export const stateSchema = z.enum(["given", "listed", "absent"]);
export type State = z.infer<typeof stateSchema>;

export const skillViewSchema = z.object({
  name: z.string(),
  description: z.string(),
  origin: z.enum(["shipped", "changed", "own"]),
  tokens: z.number(),
  /** Null where no project or chat was named: it depends on them. */
  state: stateSchema.nullable(),
  /** The project's file that makes it apply. */
  because: z.string().nullable(),
});
export type SkillView = z.infer<typeof skillViewSchema>;

export const listSkills = defineRpc({
  name: "skills.list",
  input: z.object({ projectId: z.string().nullable(), agentId: z.string().nullable() }),
  output: z.object({
    skills: z.array(skillViewSchema),
    /** Where the user's own live. */
    folder: z.string(),
    /** What a session reads at its start; null without a project or a chat. */
    tokens: z.number().nullable(),
  }),
});

export const readSkill = defineRpc({
  name: "skills.read",
  input: z.object({ name: z.string() }),
  output: z.object({
    body: z.string(),
    /** The whole file, header included, as the editor shows it. */
    source: z.string(),
  }),
});

export const saveSkill = defineRpc({
  name: "skills.save",
  input: z.object({
    /** The skill being changed; null for a new one. */
    name: z.string().nullable(),
    source: z.string().max(200_000),
  }),
  output: z.object({ error: z.enum(["name", "taken", "empty"]).nullable() }),
});

/** Removes the user's file. A shipped skill of the same name comes back as it was. */
export const removeSkill = defineRpc({
  name: "skills.remove",
  input: z.object({ name: z.string() }),
  output: z.object({}),
});
