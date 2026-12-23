import { stat, statfs } from "node:fs/promises";
import path from "node:path";

/** What stays free on a disk whatever is written: the computer and its other apps need it too. */
export const MARGIN = 2 * 1024 ** 3;

export interface Need {
  folder: string;
  bytes: number;
}

export interface Disk {
  /** The same for two folders of one disk. */
  id: string;
  name: string;
  free: number;
}

/** There is not enough room: nothing was written. */
export class NoRoomError extends Error {
  constructor(
    readonly disk: string,
    /** The margin included. */
    readonly needed: number,
    readonly free: number,
  ) {
    super(
      `not enough room on ${disk}: ${inGigabytes(needed)} GB needed, ${inGigabytes(free)} free`,
    );
  }
}

function inGigabytes(bytes: number): string {
  return (bytes / 1e9).toFixed(1);
}

/** The disk of a folder, which may not be there yet. */
async function readDisk(folder: string): Promise<Disk> {
  try {
    const [{ dev }, { bavail, bsize }] = await Promise.all([stat(folder), statfs(folder)]);
    const { root } = path.parse(path.resolve(folder));
    const name = root.replace(/(?<=:)[\\/]$/u, "");
    return { id: String(dev), name, free: bavail * bsize };
  } catch (error) {
    const parent = path.dirname(folder);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === folder) throw error;
    return readDisk(parent);
  }
}

/** Throws a `NoRoomError` unless each disk holds all that is to be written on it, and the margin. */
export async function requireRoom(needs: readonly Need[], read = readDisk): Promise<void> {
  const disks = new Map<string, { disk: Disk; needed: number }>();
  for (const { folder, bytes } of needs) {
    const disk = await read(folder);
    const known = disks.get(disk.id) ?? { disk, needed: MARGIN };
    disks.set(disk.id, { disk: known.disk, needed: known.needed + bytes });
  }
  for (const { disk, needed } of disks.values())
    if (disk.free < needed) throw new NoRoomError(disk.name, needed, disk.free);
}
