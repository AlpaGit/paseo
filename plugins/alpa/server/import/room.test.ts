import { expect, test } from "vitest";
import { MARGIN, NoRoomError, requireRoom } from "./room.js";

const GB = 1e9;

test("what goes on one disk is added up, and the margin counted once", async () => {
  const read = async (folder: string) => ({
    id: folder.slice(0, 1),
    name: folder.slice(0, 3),
    free: MARGIN + 10 * GB,
  });
  const needs = [
    { folder: "C:/claude", bytes: 6 * GB },
    { folder: "D:/paseo", bytes: 10 * GB },
    { folder: "C:/agy", bytes: 4 * GB },
  ];
  await requireRoom(needs, read);
  const more = [...needs, { folder: "C:/codex", bytes: 1 }];
  await expect(requireRoom(more, read)).rejects.toEqual(
    new NoRoomError("C:/", MARGIN + 10 * GB + 1, MARGIN + 10 * GB),
  );
});
