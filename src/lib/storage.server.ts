import { ENV } from "varlock/env";
import { DatabaseSync } from "node:sqlite";
import { transaction } from "./sqlite.server";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import {
  insertRoom,
  insertRooms,
  migrateRooms,
  prependDesigns,
  roomTables,
} from "./migrations/rooms";
import type { Design, GenerationJob, Room, RoomFields, RoomSummary } from "./types";
export const ownerPrefix = (sub: string) =>
  `users/${createHash("sha256").update(sub).digest("hex")}/`;
let database: DatabaseSync | undefined;
export function db(): DatabaseSync {
  if (database) return database;
  const directory = ENV.DATA_DIR || ".data";
  mkdirSync(directory, { recursive: true });
  const connection = new DatabaseSync(resolve(directory, "roomform.sqlite"));
  try {
    connection.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    transaction(connection, initialize);
  } catch (error) {
    connection.close();
    throw error;
  }
  database = connection;
  return connection;
}

function initialize(connection: DatabaseSync) {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS objects (
      key TEXT PRIMARY KEY, data BLOB NOT NULL, content_type TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_leases (owner TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS generation_jobs (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, roomId TEXT NOT NULL, status TEXT NOT NULL,
      error TEXT, designId TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jobs_owner_created ON generation_jobs(owner, createdAt);
    CREATE INDEX IF NOT EXISTS jobs_running ON generation_jobs(owner) WHERE status='running';
    CREATE TABLE IF NOT EXISTS generation_usage (
      owner TEXT NOT NULL, createdAt INTEGER NOT NULL, model TEXT NOT NULL,
      outputTokens INTEGER, costUsd REAL
    );
    CREATE INDEX IF NOT EXISTS usage_owner_created ON generation_usage(owner, createdAt);
    CREATE TABLE IF NOT EXISTS roomform_sessions (
      id TEXT PRIMARY KEY, sub TEXT NOT NULL, name TEXT NOT NULL, email TEXT, expires INTEGER NOT NULL
    );
    ${roomTables}
  `);
  // This app runs one replica. A new connection belongs to a new server process.
  connection
    .prepare(
      "UPDATE generation_jobs SET status='failed', error=?, updatedAt=? WHERE status='running'",
    )
    .run("Generation interrupted by a server restart. Please try again.", new Date().toISOString());
  connection.exec("DELETE FROM generation_leases");
}

export async function save(key: string, data: Uint8Array | string, contentType: string) {
  writeObject(key, data, contentType);
}
export function writeObject(key: string, data: Uint8Array | string, contentType: string) {
  db()
    .prepare(
      "INSERT INTO objects (key,data,content_type) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,content_type=excluded.content_type",
    )
    // SQLite copies the bound bytes synchronously; avoid another full image copy here.
    .run(key, typeof data === "string" ? Buffer.from(data) : data, contentType);
}
export async function load(key: string): Promise<Uint8Array | null> {
  const row = db().prepare("SELECT data FROM objects WHERE key=?").get(key);
  return (row?.data as Uint8Array) || null;
}
// Read lengths without materializing SQLite blobs into the Node heap.
export function assertImageBudget(keys: string[], extraBytes = 0) {
  let total = extraBytes;
  const size = db().prepare("SELECT length(data) AS bytes FROM objects WHERE key=?");
  for (const key of keys) {
    const row = size.get(key);
    if (!row) throw new Error("A reference image is missing. Please upload it again.");
    total += Number(row.bytes);
  }
  if (total > 32_000_000)
    throw new Error(
      "These images exceed the 32 MB processing budget. Use fewer or smaller references.",
    );
}
export function remove(key: string) {
  db().prepare("DELETE FROM objects WHERE key=?").run(key);
}

// Use the same owner namespace as media. Only a legacy workspace needs a write
// lock on its first read. A normal read checks the objects primary key.
function workspace(sub: string) {
  const owner = ownerPrefix(sub);
  if (
    db()
      .prepare("SELECT 1 FROM objects WHERE key=?")
      .get(owner + "rooms.json")
  )
    transaction(db(), (connection) => migrateRooms(connection, owner));
  return owner;
}

type RoomRow = { seq: number; data: string };
function roomRow(owner: string, id: string) {
  return db()
    .prepare("SELECT seq, data FROM studio_rooms WHERE owner=? AND id=?")
    .get(owner, id) as RoomRow | undefined;
}

function readDesigns(seq: number): Design[] {
  const history = db().prepare(
    "SELECT data FROM studio_designs WHERE room_seq=? ORDER BY seq DESC",
  );
  // Avoid creating a named property for every design in this single-column result.
  history.setReturnArrays(true);
  return history.all(seq).map((row) => JSON.parse(row[0] as string));
}

function readRoom(row: RoomRow): Room {
  return { ...JSON.parse(row.data), designs: readDesigns(row.seq) };
}

export async function rooms(sub: string): Promise<Room[]> {
  const owner = workspace(sub);
  return transaction(
    db(),
    (connection) => {
      const rows = connection
        .prepare("SELECT seq, data FROM studio_rooms WHERE owner=? ORDER BY seq DESC")
        .all(owner) as RoomRow[];
      return rows.map(readRoom);
    },
    "BEGIN",
  );
}

export function roomSummaries(sub: string): RoomSummary[] {
  const owner = workspace(sub);
  return db()
    .prepare("SELECT id, name, type, createdAt FROM studio_rooms WHERE owner=? ORDER BY seq DESC")
    .all(owner) as RoomSummary[];
}

export function roomById(sub: string, id: string): Room | undefined {
  const owner = workspace(sub);
  // The room and its history must come from the same SQLite snapshot.
  return transaction(
    db(),
    () => {
      const row = roomRow(owner, id);
      return row && readRoom(row);
    },
    "BEGIN",
  );
}

export function roomFields(sub: string, id: string): RoomFields | undefined {
  const row = roomRow(workspace(sub), id);
  return row && JSON.parse(row.data);
}

export function designById(sub: string, roomId: string, id: string): Design | undefined {
  const owner = workspace(sub);
  const row = db()
    .prepare(`
    SELECT d.data FROM studio_designs d JOIN studio_rooms r ON r.seq=d.room_seq
    WHERE r.owner=? AND r.id=? AND d.id=?`)
    .get(owner, roomId, id);
  return row && JSON.parse(row.data as string);
}

// Explicit bulk replacement for importing a whole collection. Normal writes
// below never serialize another room or an unedited design.
export async function saveRooms(sub: string, data: Room[]) {
  const owner = workspace(sub);
  transaction(db(), (connection) => {
    connection.prepare("DELETE FROM studio_rooms WHERE owner=?").run(owner);
    insertRooms(connection, owner, data);
  });
}

export function createRoom(sub: string, create: (names: string[]) => Room): Room {
  const owner = workspace(sub);
  return transaction(db(), (connection) => {
    const names = connection
      .prepare("SELECT name FROM studio_rooms WHERE owner=?")
      .all(owner)
      .map((row) => row.name as string);
    const room = create(names);
    insertRoom(connection, owner, room);
    return room;
  });
}

function roomSeq(owner: string, id: string) {
  return db().prepare("SELECT seq FROM studio_rooms WHERE owner=? AND id=?").get(owner, id)?.seq as
    | number
    | undefined;
}

function roomEditor(seq: number) {
  // A design-only operation needs the room's identity, even when it never
  // touches the list of photos, reconstruction state or other room fields.
  let original: string;
  let fields: RoomFields | undefined;
  function details() {
    if (!fields) {
      original = db().prepare("SELECT data FROM studio_rooms WHERE seq=?").get(seq)!.data as string;
      fields = JSON.parse(original) as RoomFields;
    }
    return fields;
  }
  function saveFields(id: string) {
    if (!fields) return;
    if (fields.id !== id) throw new Error("Cannot change a room ID.");
    const data = JSON.stringify(fields);
    if (data !== original)
      db().prepare("UPDATE studio_rooms SET data=? WHERE seq=?").run(data, seq);
  }
  const record = {
    get room() {
      return details();
    },
    full: (): Room => ({ ...details(), designs: readDesigns(seq) }),
    prepend: (designs: Design[]) => prependDesigns(db(), seq, designs),
    editDesign(id: string, change: (design: Design) => void): Design {
      const current = db()
        .prepare("SELECT data FROM studio_designs WHERE room_seq=? AND id=?")
        .get(seq, id);
      if (!current) throw new Response("Design not found", { status: 404 });
      const design: Design = JSON.parse(current.data as string);
      change(design);
      if (design.id !== id) throw new Error("Cannot change a design ID.");
      const data = JSON.stringify(design);
      if (data !== current.data)
        db()
          .prepare("UPDATE studio_designs SET data=? WHERE room_seq=? AND id=?")
          .run(data, seq, id);
      return design;
    },
    removeDesign(id: string): Design {
      const removed = db()
        .prepare("DELETE FROM studio_designs WHERE room_seq=? AND id=? RETURNING data")
        .get(seq, id);
      if (!removed) throw new Response("Design not found", { status: 404 });
      return JSON.parse(removed.data as string);
    },
    usesPrompt(key: string) {
      return !!db()
        .prepare(
          "SELECT 1 FROM studio_designs WHERE room_seq=? AND json_extract(data, '$.promptKey')=? LIMIT 1",
        )
        .get(seq, key);
    },
  };
  return { record, saveFields };
}

export async function mutateRoom<T>(
  sub: string,
  id: string,
  edit: (record: ReturnType<typeof roomEditor>["record"]) => T,
): Promise<T> {
  const owner = workspace(sub);
  return transaction(db(), () => {
    const seq = roomSeq(owner, id);
    if (seq === undefined) throw new Response("Room not found", { status: 404 });
    const { record, saveFields } = roomEditor(seq);
    const result = edit(record);
    saveFields(id);
    return result;
  });
}
function hasRunningGeneration(sub: string) {
  return !!db()
    .prepare("SELECT 1 FROM generation_jobs WHERE owner=? AND status='running' LIMIT 1")
    .get(sub);
}
export function claimGeneration(sub: string, ttl = 300_000) {
  // A provider call can outlive its lease (including the layout pre-pass).
  // Only settlement or startup recovery may release an admitted running job.
  if (hasRunningGeneration(sub)) return false;
  const now = Date.now();
  return (
    db()
      .prepare(
        "INSERT INTO generation_leases (owner,expires) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET expires=excluded.expires WHERE generation_leases.expires < ?",
      )
      .run(sub, now + ttl, now).changes > 0
  );
}
export function releaseGeneration(sub: string) {
  db().prepare("DELETE FROM generation_leases WHERE owner=?").run(sub);
}
export async function deleteRoom(sub: string, roomId: string) {
  const owner = workspace(sub);
  return transaction(db(), (connection) => {
    const seq = roomSeq(owner, roomId);
    if (seq === undefined) return false;
    const lease = connection
      .prepare("SELECT expires FROM generation_leases WHERE owner=?")
      .get(sub);
    if (hasRunningGeneration(sub) || (lease && Number(lease.expires) > Date.now()))
      throw new Response("Wait for your design to finish before deleting a room.", { status: 409 });
    const root = `${owner}${roomId}`;
    // A binary range uses the primary-key index. '0' immediately follows '/' in SQLite.
    connection
      .prepare("DELETE FROM objects WHERE key >= ? AND key < ?")
      .run(`${root}/`, `${root}0`);
    connection.prepare("DELETE FROM studio_rooms WHERE seq=?").run(seq);
    return true;
  });
}
/**
 * Ledger of billed image calls, using the usage each design records. It is kept apart from
 * designs so deleting work, or a job failing after some calls, cannot hide spend from the cap.
 */
export function recordUsage(
  owner: string,
  usage: { model: string; outputTokens?: number; outputCostUsd?: number },
) {
  db()
    .prepare(
      "INSERT INTO generation_usage (owner,createdAt,model,outputTokens,costUsd) VALUES (?,?,?,?,?)",
    )
    .run(owner, Date.now(), usage.model, usage.outputTokens ?? null, usage.outputCostUsd ?? null);
}
/** Recorded image cost since `since` (ms); calls without a known price add nothing. */
export function spendSince(owner: string, since: number) {
  const row = db()
    .prepare(
      "SELECT COALESCE(SUM(costUsd),0) AS total FROM generation_usage WHERE owner=? AND createdAt>=?",
    )
    .get(owner, since);
  return Number(row?.total ?? 0);
}

// Job responses go straight to the browser. The owner is only a lookup key.
const jobFields = "id, roomId, status, error, designId, createdAt, updatedAt";

export function createJob(owner: string, roomId: string): GenerationJob {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  return db()
    .prepare(
      `INSERT INTO generation_jobs (id,owner,roomId,status,createdAt,updatedAt)
       VALUES (?,?,?,'running',?,?) RETURNING ${jobFields}`,
    )
    .get(id, owner, roomId, now, now) as GenerationJob;
}
export function finishJob(
  owner: string,
  id: string,
  result: { designId: string } | { error: string },
) {
  db()
    .prepare(
      "UPDATE generation_jobs SET status=?,error=?,designId=?,updatedAt=? WHERE owner=? AND id=? AND status='running'",
    )
    .run(
      "error" in result ? "failed" : "succeeded",
      "error" in result ? result.error : null,
      "designId" in result ? result.designId : null,
      new Date().toISOString(),
      owner,
      id,
    );
}
export function getJob(owner: string, id?: string): GenerationJob | undefined {
  const connection = db();
  const row = id
    ? connection
        .prepare(`SELECT ${jobFields} FROM generation_jobs WHERE owner=? AND id=?`)
        .get(owner, id)
    : connection
        .prepare(
          `SELECT ${jobFields} FROM generation_jobs WHERE owner=? ORDER BY createdAt DESC, rowid DESC LIMIT 1`,
        )
        .get(owner);
  return row as GenerationJob | undefined;
}
