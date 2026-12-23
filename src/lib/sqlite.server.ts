import type { DatabaseSync } from "node:sqlite";

export function transaction<T>(
  connection: DatabaseSync,
  work: (connection: DatabaseSync) => T,
  begin: "BEGIN" | "BEGIN IMMEDIATE" = "BEGIN IMMEDIATE",
): T {
  connection.exec(begin);
  try {
    const result = work(connection);
    if (result instanceof Promise) throw new Error("SQLite transactions must be synchronous.");
    connection.exec("COMMIT");
    return result;
  } catch (error) {
    if (connection.isTransaction) connection.exec("ROLLBACK");
    throw error;
  }
}
