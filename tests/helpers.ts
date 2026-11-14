import { PGlite } from "@electric-sql/pglite";
import { type Db, setDbForTests } from "../lib/db";

process.env.WHOOP_CLIENT_ID = "test-client-id";
process.env.WHOOP_CLIENT_SECRET = "test-client-secret-value";
process.env.APP_URL = "https://hub.example.com";
process.env.APP_TIMEZONE = "Europe/London";

/** Fresh in-memory Postgres for each test file. */
export async function useMemoryDb(): Promise<PGlite> {
  const pg = new PGlite();
  const db: Db = {
    async query(text, params = []) {
      const res = await pg.query(text, params as any[]);
      return res.rows as any[];
    },
    async batch(stmts) {
      await pg.transaction(async (tx) => {
        for (const s of stmts) await tx.query(s.text, (s.params ?? []) as any[]);
      });
    },
  };
  setDbForTests(db);
  return pg;
}
