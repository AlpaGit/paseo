import { mkdir, open, rm, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { authorSchema, type Post } from "../../shared/rooms/contracts.js";
import { replaceFile } from "../write-file.js";

const lineSchema = z.object({ time: z.number(), author: authorSchema, text: z.string() });
type Line = z.infer<typeof lineSchema>;

const CHUNK_BYTES = 64 * 1024;
const NEWLINE = 10;

export interface Page {
  posts: Post[];
  /** Where the next page starts. */
  end: number;
  hasMore: boolean;
}

/** Null for what is no post: the start of a line a crash cut. */
function parsePost(text: string, at: number): Post | null {
  try {
    const line = lineSchema.safeParse(JSON.parse(text));
    return line.success ? { at, ...line.data } : null;
  } catch {
    return null;
  }
}

/**
 * What was said in each room: one file per room that only grows, one post per line. A post is known
 * by its place in the file, so reading on from a mark, or back from a post, reads just that part.
 */
export class RoomLog {
  /** Where each room's next post goes, known once it was written to or read here. */
  private readonly sizes = new Map<string, Promise<number>>();

  constructor(private readonly directory: string) {}

  append(roomId: string, line: Line): Promise<Post> {
    const at = this.size(roomId);
    const bytes = Buffer.from(`${JSON.stringify(line)}\n`);
    const written = at.then((start) => this.write(roomId, start, bytes));
    // A write that failed leaves the size to be read again from the file.
    this.sizes.set(roomId, written);
    written.catch(() => this.sizes.delete(roomId));
    return at.then(async (start) => {
      await written;
      return { at: start, ...line };
    });
  }

  /** Where the room's next post will be. */
  size(roomId: string): Promise<number> {
    let size = this.sizes.get(roomId);
    if (!size) {
      size = this.findEnd(roomId);
      this.sizes.set(roomId, size);
    }
    return size;
  }

  /** The posts from `start` on, as long as `take` wants the next one. */
  async readFrom(roomId: string, start: number, take: (post: Post) => boolean): Promise<Page> {
    const size = await this.size(roomId);
    const posts: Post[] = [];
    if (start >= size) return { posts, end: size, hasMore: false };
    const file = await open(this.file(roomId), "r");
    try {
      let at = start;
      let bytes: Buffer = Buffer.alloc(0);
      while (at + bytes.length < size) {
        const from = at + bytes.length;
        const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - from));
        await file.read(chunk, 0, chunk.length, from);
        bytes = Buffer.concat([bytes, chunk]);
        for (const line of linesIn(bytes, at)) {
          if (line.post && !take(line.post)) return { posts, end: line.at, hasMore: true };
          if (line.post) posts.push(line.post);
          bytes = bytes.subarray(line.end - at);
          at = line.end;
        }
      }
    } finally {
      await file.close();
    }
    return { posts, end: size, hasMore: false };
  }

  /** The last posts before `end`, `count` at most, oldest first. `hasMore` tells of older ones. */
  async readBefore(roomId: string, end: number, count: number): Promise<Page> {
    const limit = Math.min(end, await this.size(roomId));
    if (limit === 0) return { posts: [], end: 0, hasMore: false };
    const file = await open(this.file(roomId), "r");
    try {
      let start = limit;
      let bytes: Buffer = Buffer.alloc(0);
      let lines = 0;
      // One newline more than posts wanted: the one that ends the post before them.
      while (start > 0 && lines <= count) {
        const length = Math.min(CHUNK_BYTES, start);
        const chunk = Buffer.alloc(length);
        await file.read(chunk, 0, length, start - length);
        start -= length;
        for (const byte of chunk) if (byte === NEWLINE) lines++;
        bytes = Buffer.concat([chunk, bytes]);
      }
      const posts = postsIn(bytes, start);
      return { posts: posts.slice(-count), end: limit, hasMore: start > 0 || posts.length > count };
    } finally {
      await file.close();
    }
  }

  /**
   * Puts a whole log in place of the room's, if that one still ends at `before`: whoever posted
   * meanwhile keeps theirs. Null replaces what no room has any more.
   */
  async replace(roomId: string, log: { file: string; size: number }, before: number | null) {
    let isReplaced = false;
    const replaced = this.size(roomId).then(async (end) => {
      if (before !== null && end !== before) return end;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await replaceFile(log.file, this.file(roomId));
      isReplaced = true;
      return log.size;
    });
    this.sizes.set(roomId, replaced);
    replaced.catch(() => this.sizes.delete(roomId));
    await replaced;
    return isReplaced;
  }

  async remove(roomId: string): Promise<void> {
    await this.sizes.get(roomId)?.catch(() => undefined);
    this.sizes.delete(roomId);
    await rm(this.file(roomId), { force: true });
  }

  private file(roomId: string): string {
    return path.join(this.directory, `${roomId}.jsonl`);
  }

  private async write(roomId: string, start: number, bytes: Buffer): Promise<number> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = await open(this.file(roomId), start === 0 ? "w" : "r+", 0o600);
    try {
      await file.write(bytes, 0, bytes.length, start);
    } finally {
      await file.close();
    }
    return start + bytes.length;
  }

  /** The end of the last whole line: a crash can leave the start of one, which is written over. */
  private async findEnd(roomId: string): Promise<number> {
    let size: number;
    try {
      size = (await stat(this.file(roomId))).size;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
      throw error;
    }
    const file = await open(this.file(roomId), "r+");
    try {
      let end = size;
      while (end > 0) {
        const length = Math.min(CHUNK_BYTES, end);
        const chunk = Buffer.alloc(length);
        await file.read(chunk, 0, length, end - length);
        const last = chunk.lastIndexOf(NEWLINE);
        if (last !== -1) {
          end = end - length + last + 1;
          break;
        }
        end -= length;
      }
      if (end < size) await file.truncate(end);
      return end;
    } finally {
      await file.close();
    }
  }
}

interface LogLine {
  at: number;
  end: number;
  post: Post | null;
}

/** The whole lines of `bytes`, which start at `start` in the file. */
function linesIn(bytes: Buffer, start: number): LogLine[] {
  const lines: LogLine[] = [];
  let from = 0;
  for (;;) {
    const newline = bytes.indexOf(NEWLINE, from);
    if (newline === -1) return lines;
    const at = start + from;
    const post = parsePost(bytes.toString("utf8", from, newline), at);
    lines.push({ at, end: start + newline + 1, post });
    from = newline + 1;
  }
}

/** The posts of `bytes`, without the one cut at its start. */
function postsIn(bytes: Buffer, start: number): Post[] {
  const from = start === 0 ? 0 : bytes.indexOf(NEWLINE) + 1;
  return linesIn(bytes.subarray(from), start + from).flatMap(({ post }) => post ?? []);
}
