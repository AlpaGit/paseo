import { open } from "node:fs/promises";

/** The formats every app of Paseo draws, by how their files begin. */
const FORMATS: readonly [extension: string, start: RegExp][] = [
  ["png", /^\x89PNG\r\n/],
  ["jpg", /^\xff\xd8\xff/],
  ["gif", /^GIF8[79]a/],
  ["webp", /^RIFF[^]{4}WEBP/],
  ["bmp", /^BM/],
];
const HEAD = 12;

/** The extension an image goes by, whatever its file is named; null for anything else. */
export function imageFormat(head: Uint8Array): string | null {
  const start = Buffer.from(head.subarray(0, HEAD)).toString("latin1");
  return FORMATS.find(([, pattern]) => pattern.test(start))?.[0] ?? null;
}

/** Width and height, read in the header; null for a format whose header does not say it simply. */
export function dimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (imageFormat(data) === "png")
    return data.length < 24
      ? null
      : { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (imageFormat(data) !== "jpg") return null;
  // A JPEG is a list of segments; the one that starts the picture holds its size.
  let at = 2;
  while (at + 9 < data.length && data[at] === 0xff) {
    const marker = data[at + 1]!;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) };
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
}

/** Reads the first bytes only: a large file of another kind is never read whole. */
export async function formatOf(file: string): Promise<string | null> {
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD), 0, HEAD, 0);
    return imageFormat(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}
