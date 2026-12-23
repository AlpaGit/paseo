import { readFile } from "node:fs/promises";
import {
  defineAgentTool,
  type AgentToolContext,
  type AgentToolDefinition,
} from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { IMAGES_ROW, type ImagesRow } from "../../shared/images/contracts.js";
import { dimensions } from "./format.js";
import { MOST_STARTS, type ImageMakers } from "./makers.js";
import { SIZES, type ImageRequest, type Size } from "./outcome.js";
import { parentsOf, type FindAgent } from "./parents.js";
import { findImage } from "./source.js";
import type { ImageStore } from "./store.js";

function refuse(text: string) {
  return { isError: true, text };
}

export async function showImages(
  paseo: AgentToolContext["paseo"],
  agentId: string,
  data: ImagesRow,
): Promise<void> {
  await paseo.agents
    .ref(agentId)
    .timeline.append({ type: "plugin", id: `images-${randomUUID()}`, ...IMAGES_ROW, data });
}

/** The pixels it really has: no account promises the ones that were asked. */
function sizeWords(asked: Size, bytes: Uint8Array): string {
  const real = dimensions(bytes);
  if (!real) return "";
  const size = `${real.width}x${real.height}`;
  return asked === "auto" || asked === size
    ? ` It is ${size} pixels.`
    : ` It is ${size} pixels, not ${asked}: the account chose them.`;
}

export function showImageTool(store: ImageStore, find: FindAgent): AgentToolDefinition {
  return defineAgentTool({
    name: "show_image",
    title: "Show images",
    description:
      "Show the user one or several images in the chat, such as screenshots you took to check your work: they see each one there and can open it large. Paseo keeps a copy, so the files may be deleted afterwards.",
    input: z.object({
      images: z
        .array(z.string().trim().min(1))
        .min(1)
        .max(100)
        .describe(
          "The images to show, in order: each a path to a PNG, JPEG, WebP, GIF or BMP file, absolute or relative to your working directory.",
        ),
      caption: z
        .string()
        .trim()
        .max(500)
        .optional()
        .describe("A short line shown under the images."),
    }),
    async execute({ images, caption }, context) {
      const { agent } = context;
      const files: string[] = [];
      const problems: string[] = [];
      const parents = await parentsOf(agent.parentAgentId, find);
      // One at a time: a dozen screenshots never fill the memory together.
      for (const named of images) {
        const found = await findImage(named, agent.cwd);
        const kept =
          "file" in found && (await store.keep(agent.id, await readFile(found.file), parents));
        if (kept && !files.includes(kept)) files.push(kept);
        if (!kept) problems.push("problem" in found ? found.problem : `${named} changed meanwhile`);
      }
      if (files.length === 0) return refuse(`Nothing was shown: ${problems.join("; ")}.`);
      await showImages(context.paseo, agent.id, { files, caption: caption || null, madeBy: null });
      const what = files.length === 1 ? "the image" : `${files.length} images`;
      return {
        text: [
          `Shown to the user in the chat: ${what}, kept at ${files.join(", ")}.`,
          ...(problems.length > 0 ? [`Not shown: ${problems.join("; ")}.`] : []),
        ].join(" "),
      };
    },
  });
}

export function generateImageTool(
  store: ImageStore,
  makers: ImageMakers,
  find: FindAgent,
): AgentToolDefinition {
  return defineAgentTool({
    name: "generate_image",
    title: "Make an image",
    description:
      "Make an image from a description, whatever model you are: Paseo has it made by an image model of the user's and keeps it. The image shows in the chat; you get where it is kept. Use it whenever the user asks for an image, a picture, a drawing or an illustration; a logo or an icon is better written as an SVG.",
    input: z.object({
      prompt: z
        .string()
        .trim()
        .min(1)
        .describe("What the image shows, in detail: subject, style, colors, text in it."),
      size: z
        .enum(SIZES)
        .optional()
        .describe(
          "Its shape, as a width and height in pixels. A Google account keeps the shape and picks the pixels. auto lets the model pick.",
        ),
      transparent: z
        .boolean()
        .optional()
        .describe(
          "Nothing behind the subject. Only a ChatGPT account of the user's can; without one, no image is made.",
        ),
      images: z
        .array(z.string().trim().min(1))
        .min(1)
        .max(MOST_STARTS)
        .optional()
        .describe(
          "Images to start from, to change one or to make one after them (several are combined): each one's path, as this tool's answer names it, or a PNG, JPEG or WebP file, absolute or relative to your working directory. Up to 3 on a Google account; more, or a GIF, need a ChatGPT account.",
        ),
    }),
    async execute({ prompt, size = "auto", images = [], transparent = false }, context) {
      const { agent, paseo, signal } = context;
      const start: ImageRequest["start"][number][] = [];
      for (const named of images) {
        const found = await findImage(named, agent.cwd);
        if ("problem" in found) return refuse(`No image was made: ${found.problem}.`);
        start.push(found);
      }
      const request = { prompt, size, start, transparent };
      const made = await makers.make(paseo, agent.metadata, request, signal);
      if ("problem" in made) return refuse(made.problem);
      const parents = await parentsOf(agent.parentAgentId, find);
      const file = await store.keep(agent.id, made.bytes, parents);
      if (!file) return refuse("The image that was made cannot be read. Tell the user.");
      await showImages(paseo, agent.id, { files: [file], caption: null, madeBy: made.account });
      return {
        text: `Made the image with the user's account "${made.account}" and showed it to the user in the chat.${sizeWords(size, made.bytes)} It is kept at ${file}.`,
      };
    },
  });
}
