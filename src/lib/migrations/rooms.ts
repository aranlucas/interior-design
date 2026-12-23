import type { DatabaseSync } from "node:sqlite";
import type { Design, Room } from "../types";

// The application prepends rooms and designs. Explicit integer primary keys keep
// that order stable through VACUUM, including batches with identical timestamps.
export const roomTables = `
  CREATE TABLE IF NOT EXISTS studio_rooms (
    seq INTEGER PRIMARY KEY,
    owner TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_type(data, '$.designs') IS NULL),
    id TEXT AS (json_extract(data, '$.id')) NOT NULL,
    name TEXT AS (json_extract(data, '$.name')) NOT NULL,
    type TEXT AS (json_extract(data, '$.type')) NOT NULL,
    createdAt TEXT AS (json_extract(data, '$.createdAt')) NOT NULL,
    UNIQUE (owner, id)
  );
  CREATE INDEX IF NOT EXISTS studio_room_picker
    ON studio_rooms(owner, seq DESC, id, name, type, createdAt);
  CREATE TABLE IF NOT EXISTS studio_designs (
    seq INTEGER PRIMARY KEY,
    room_seq INTEGER NOT NULL REFERENCES studio_rooms(seq) ON DELETE CASCADE,
    data TEXT NOT NULL,
    id TEXT AS (json_extract(data, '$.id')) NOT NULL,
    UNIQUE (room_seq, id)
  );
  CREATE INDEX IF NOT EXISTS studio_history ON studio_designs(room_seq, seq DESC);
  CREATE INDEX IF NOT EXISTS studio_design_prompts
    ON studio_designs(room_seq, json_extract(data, '$.promptKey'))
    WHERE json_extract(data, '$.promptKey') IS NOT NULL;
`;

export function prependDesigns(db: DatabaseSync, roomSeq: number, designs: Design[]) {
  if (!designs.length) return;
  const insert = db.prepare("INSERT INTO studio_designs (room_seq, data) VALUES (?, ?)");
  for (let i = designs.length - 1; i >= 0; i--) insert.run(roomSeq, JSON.stringify(designs[i]));
}

export function insertRoom(db: DatabaseSync, owner: string, room: Room) {
  const { designs, ...details } = room;
  if (!Array.isArray(designs)) throw new Error("Invalid room design history.");
  const { lastInsertRowid } = db
    .prepare("INSERT INTO studio_rooms (owner, data) VALUES (?, ?)")
    .run(owner, JSON.stringify(details));
  prependDesigns(db, Number(lastInsertRowid), designs);
}

export function insertRooms(db: DatabaseSync, owner: string, rooms: Room[]) {
  if (!Array.isArray(rooms)) throw new Error("Invalid saved workspace.");
  for (let i = rooms.length - 1; i >= 0; i--) insertRoom(db, owner, rooms[i]);
}

// Called inside the owner's write transaction. Recheck the source after locking.
// Deleting it last makes conversion atomic, even for empty or later-deleted workspaces.
export function migrateRooms(db: DatabaseSync, owner: string) {
  const key = owner + "rooms.json";
  const source = db.prepare("SELECT CAST(data AS TEXT) AS json FROM objects WHERE key=?").get(key);
  if (!source) return;
  if (db.prepare("SELECT 1 FROM studio_rooms WHERE owner=? LIMIT 1").get(owner))
    throw new Error("Found both legacy and migrated rooms. Restore a consistent workspace backup.");
  insertRooms(db, owner, JSON.parse(source.json as string));
  db.prepare("DELETE FROM objects WHERE key=?").run(key);
}
