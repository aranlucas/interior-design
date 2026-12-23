import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { deleteDesign, updateRoom } from "./room-actions.server";
import {
  createRoom,
  db,
  deleteRoom,
  designById,
  load,
  mutateRoom,
  ownerPrefix,
  remove,
  roomById,
  rooms,
  roomSummaries,
  save,
  saveRooms,
} from "./storage.server";
import type { Room } from "./types";

const directory = mkdtempSync(join(tmpdir(), "roomform-rows-"));
beforeAll(() => {
  process.env.DATA_DIR = directory;
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function room(name: string): Room {
  return {
    id: crypto.randomUUID(),
    name,
    type: "Study",
    notes: "Keep the oak floor",
    style: "Minimalism",
    createdAt: "2026-01-01T00:00:00Z",
    assets: [],
    designs: ["First", "Second"].map((prompt) => ({
      id: crypto.randomUUID(),
      key: `${prompt}.png`,
      prompt,
      baseId: "",
      createdAt: "2026-01-01T00:00:00Z",
    })),
  };
}

it("imports a legacy workspace once, preserving order, nested data, media and ownership", async () => {
  const owner = "legacy";
  const key = ownerPrefix(owner) + "rooms.json";
  const first = room("窓 🪑");
  first.designs[1].starred = true;
  first.model = { width: 4, depth: 5, height: 3, walls: {} };
  const second = { ...room("Another study"), designs: first.designs };
  const original = [first, second];
  const media = ownerPrefix(owner) + first.id + "/photo.jpeg";
  await save(media, new Uint8Array([17, 45]), "image/jpeg");
  await save(key, JSON.stringify(original), "application/json");
  await save(ownerPrefix("other") + "rooms.json", JSON.stringify([first]), "application/json");

  expect(roomSummaries(owner).map((r) => r.name)).toEqual(["窓 🪑", "Another study"]);
  expect(await rooms(owner)).toEqual(original);
  expect(await load(key)).toBeNull();
  expect(await load(media)).toEqual(new Uint8Array([17, 45]));
  await updateRoom(owner, { roomId: first.id, designId: first.designs[0].id, starred: true });
  expect(roomById(owner, first.id)?.designs[0].starred).toBe(true);
  expect(roomById(owner, second.id)).toEqual(second);
  expect(roomById("other", first.id)).toEqual(first);
  await deleteRoom(owner, first.id);
  await deleteRoom(owner, second.id);
  expect(await rooms(owner)).toEqual([]);
  expect(roomById("other", first.id)).toEqual(first);
});

it("rolls a failed import back to the original bytes and allows a clean retry", async () => {
  const owner = "retry";
  const key = ownerPrefix(owner) + "rooms.json";
  const original = [room("One"), room("Two")];
  const bytes = new TextEncoder().encode(JSON.stringify(original));
  await save(key, bytes, "application/json");
  db().exec(`CREATE TEMP TRIGGER interrupt_import BEFORE DELETE ON objects
    WHEN OLD.key LIKE '%/rooms.json' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  try {
    await expect(rooms(owner)).rejects.toThrow("interrupted");
    expect(await load(key)).toEqual(bytes);
  } finally {
    db().exec("DROP TRIGGER interrupt_import");
  }
  expect(await rooms(owner)).toEqual(original);
  expect(await load(key)).toBeNull();
});

it("rejects duplicate legacy IDs without silently discarding either room", async () => {
  const owner = "duplicate";
  const key = ownerPrefix(owner) + "rooms.json";
  const a = room("First");
  const bytes = new TextEncoder().encode(JSON.stringify([a, { ...a, name: "Second" }]));
  await save(key, bytes, "application/json");
  await expect(rooms(owner)).rejects.toThrow();
  expect(await load(key)).toEqual(bytes);
  await save(key, JSON.stringify([a]), "application/json");
  expect(await rooms(owner)).toEqual([a]);
});

it("preserves both versions if an older server writes to a migrated workspace", async () => {
  const owner = "mixed-version";
  const key = ownerPrefix(owner) + "rooms.json";
  const current = room("Current room");
  await saveRooms(owner, [current]);
  const legacy = new TextEncoder().encode(JSON.stringify([room("Other room")]));
  await save(key, legacy, "application/json");
  await expect(rooms(owner)).rejects.toThrow(/legacy and migrated/);
  expect(await load(key)).toEqual(legacy);
  remove(key);
  expect(await rooms(owner)).toEqual([current]);
});

it("changes one record for an autosave or star and none for a repeated save", async () => {
  const owner = "targeted";
  const target = room("Study");
  const other = room("Guest room");
  await saveRooms(owner, [target, other]);
  // SQLite counts deletes and inserts too, catching an otherwise invisible
  // replacement of every sibling when the result looks identical.
  const changes = () => Number(db().prepare("SELECT total_changes() AS n").get()!.n);
  const initial = changes();
  const draft = { roomId: target.id, style: "Bohemian", notes: "Keep the window seat" };
  const saved = await updateRoom(owner, draft, "draft");
  expect(saved).toEqual({ notes: draft.notes, style: draft.style });
  expect(changes() - initial).toBe(1);
  await updateRoom(owner, draft, "draft");
  expect(changes() - initial).toBe(1);
  const star = { designId: target.designs[0].id, starred: true };
  expect(await updateRoom(owner, { roomId: target.id, ...star }, "change")).toEqual(star);
  expect(changes() - initial).toBe(2);
  expect(roomById(owner, target.id)).toMatchObject({ notes: draft.notes, style: draft.style });
  expect(designById(owner, target.id, star.designId)).toEqual({
    ...target.designs[0],
    starred: true,
  });
  expect(roomById(owner, other.id)).toEqual(other);
});

it("commits all variations in their original order or none of them", async () => {
  const owner = "variations";
  const existing = createRoom(owner, () => room("Old"));
  const next = createRoom(owner, () => room("New"));
  const [first, second] = room("Batch").designs;
  // A duplicate in the batch must roll back the entire transaction.
  await expect(
    mutateRoom(owner, existing.id, ({ prepend }) => prepend([first, first])),
  ).rejects.toThrow();
  expect(roomById(owner, existing.id)).toEqual(existing);
  await mutateRoom(owner, existing.id, ({ prepend }) => prepend([first, second]));
  expect(await rooms(owner)).toEqual([
    next,
    { ...existing, designs: [first, second, ...existing.designs] },
  ]);
});

it("restores the room, its designs and its media if deletion fails partway through", async () => {
  const owner = "failed-delete";
  const target = room("Study");
  const key = `${ownerPrefix(owner)}${target.id}/render.png`;
  target.designs[0].key = key;
  const image = new Uint8Array([4, 90, 255]);
  await saveRooms(owner, [target]);
  await save(key, image, "image/png");
  db().exec(`CREATE TEMP TRIGGER interrupt_delete BEFORE DELETE ON studio_designs
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  try {
    await expect(deleteRoom(owner, target.id)).rejects.toThrow("interrupted");
    expect(roomById(owner, target.id)).toEqual(target);
    expect(await load(key)).toEqual(image);
  } finally {
    db().exec("DROP TRIGGER interrupt_delete");
  }
  expect(await deleteRoom(owner, target.id)).toBe(true);
  expect(roomById(owner, target.id)).toBeUndefined();
  expect(await load(key)).toBeNull();
  expect(db().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("keeps a shared prompt until the last variation is deleted through a compact reply", async () => {
  const owner = "siblings";
  const target = room("Batch");
  const promptKey = `${ownerPrefix(owner)}${target.id}/shared-prompt.txt`;
  const [first, second] = target.designs;
  first.promptKey = second.promptKey = promptKey;
  await saveRooms(owner, [target]);
  await save(promptKey, "Keep the floor", "text/plain");
  expect(await deleteDesign(owner, target.id, first.id, true)).toEqual({
    deletedDesignId: first.id,
  });
  expect(await load(promptKey)).toBeTruthy();
  await deleteDesign(owner, target.id, second.id, true);
  expect(await load(promptKey)).toBeNull();
  expect(roomById(owner, target.id)?.designs).toEqual([]);
});
