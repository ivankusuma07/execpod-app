import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

export function createDb(url: string, max = 10) {
  const sql = postgres(url, { max, idle_timeout: 30 });
  const db = drizzle(sql, { schema });
  return { db, sql };
}
export type Db = ReturnType<typeof createDb>["db"];
