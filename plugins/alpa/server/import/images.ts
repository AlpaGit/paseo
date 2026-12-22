import { constants } from "node:fs";
import { copyFile, mkdir, open } from "node:fs/promises";
import path from "node:path";
import type { Image } from "./timeline.js";

const SIGNATURES: readonly [mimeType: string, extension: string, bytes: string][] = [
  ["image/png", "png", "\x89PNG"],
  ["image/jpeg", "jpg", "\xff\xd8\xff"],
  ["image/gif", "gif", "GIF8"],
  ["image/webp", "webp", "RIFF"],
  ["image/bmp", "bmp", "BM"],
];

/** Begins the name of each of their folders, so an undone import finds them. */
export const IMAGE_FOLDER = "upload_a1pa-";

async function readHead(file: string): Promise<{ head: string; size: number } | null> {
  try {
    const handle = await open(file, "r");
    try {
      const head = Buffer.alloc(8);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      const { size } = await handle.stat();
      return { head: head.toString("latin1", 0, bytesRead), size };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The pictures of the user's messages, brought among Paseo's uploads: it shows none from elsewhere.
 * a1pa names a file by its content, so one sent twice is copied once.
 */
export class ImageCopies {
  private readonly made = new Map<string, Promise<Image | null>>();

  constructor(
    private readonly files: string,
    private readonly uploads: string,
  ) {}

  async copy(ids: readonly string[]): Promise<Image[]> {
    const images = await Promise.all(ids.map((id) => this.one(id)));
    return images.filter((image) => image !== null);
  }

  private one(id: string): Promise<Image | null> {
    let image = this.made.get(id);
    if (!image) {
      image = this.bring(id);
      this.made.set(id, image);
    }
    return image;
  }

  private async bring(id: string): Promise<Image | null> {
    const source = path.join(this.files, path.basename(id));
    const read = await readHead(source);
    const kind = read && SIGNATURES.find(([, , bytes]) => read.head.startsWith(bytes));
    if (!read || !kind) return null;
    const [mimeType, extension] = kind;
    const name = `${IMAGE_FOLDER}${id}`;
    const fileName = `image.${extension}`;
    const target = path.join(this.uploads, name, fileName);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target, constants.COPYFILE_EXCL).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    return { id: name, fileName, mimeType, size: read.size, path: target };
  }
}
