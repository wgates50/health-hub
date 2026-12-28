import { neon } from "@neondatabase/serverless";
import { databaseUrl } from "./config";

export type Row = Record<string, any>;
export type Stmt = { text: string; params?: unknown[] };

export interface Db {
  query<T extends Row = Row>(text: string, params?: unknown[]): Promise<T[]>;
  /** Runs statements in one transaction. */
  batch(stmts: Stmt[]): Promise<void>;
}

const SCHEMA: string[] = [
  `create table if not exists app_kv (
     k text primary key,
     v jsonb not null,
     updated_at timestamptz not null default now()
   )`,
  `create table if not exists oauth_clients (
     client_id text primary key,
     client_secret_hash text,
     client_name text,
     redirect_uris jsonb not null,
     kind text not null default 'dcr',
     created_at timestamptz not null default now()
   )`,
  `create table if not exists auth_requests (
     id text primary key,
     kind text not null,
     client_id text,
     redirect_uri text,
     client_state text,
     code_challenge text,
     scope text,
     resource text,
     created_at timestamptz not null default now()
   )`,
  `create table if not exists auth_codes (
     code_hash text primary key,
     client_id text not null,
     redirect_uri text not null,
     code_challenge text not null,
     scope text,
     resource text,
     expires_at timestamptz not null,
     used_at timestamptz
   )`,
  `create table if not exists auth_tokens (
     token_hash text primary key,
     kind text not null,
     client_id text not null,
     scope text,
     resource text,
     expires_at timestamptz not null,
     created_at timestamptz not null default now(),
     revoked_at timestamptz
   )`,
  `create table if not exists web_sessions (
     session_hash text primary key,
     expires_at timestamptz not null,
     created_at timestamptz not null default now()
   )`,
  `create table if not exists strong_sets (
     id bigserial primary key,
     workout_start timestamp not null,
     workout_name text,
     duration text,
     exercise text not null,
     set_order text,
     weight double precision,
     weight_unit text,
     reps double precision,
     distance double precision,
     distance_unit text,
     seconds double precision,
     rpe double precision,
     notes text,
     workout_notes text
   )`,
  `create index if not exists strong_sets_start_idx on strong_sets (workout_start)`,
  `create index if not exists strong_sets_exercise_idx on strong_sets (lower(exercise))`,
  `create table if not exists nutrition_daily (
     day date not null,
     source text not null,
     calories double precision,
     protein_g double precision,
     carbs_g double precision,
     fat_g double precision,
     fiber_g double precision,
     sugar_g double precision,
     sodium_mg double precision,
     water_ml double precision,
     updated_at timestamptz not null default now(),
     primary key (day, source)
   )`,
  `create table if not exists nutrition_entries (
     id bigserial primary key,
     day date not null,
     meal text,
     food text not null,
     calories double precision,
     protein_g double precision,
     carbs_g double precision,
     fat_g double precision
   )`,
  `create index if not exists nutrition_entries_day_idx on nutrition_entries (day)`,
  `create table if not exists health_metrics (
     metric text not null,
     day date not null,
     source text not null default '',
     qty double precision,
     units text,
     updated_at timestamptz not null default now(),
     primary key (metric, day, source)
   )`,
  `create table if not exists ingest_log (
     id bigserial primary key,
     source text not null,
     received_at timestamptz not null default now(),
     summary jsonb
   )`,
];

let instance: Promise<Db> | null = null;
let override: Db | null = null;

/** Tests can swap in an in-memory database. */
export function setDbForTests(db: Db | null) {
  override = db;
  instance = null;
}

export class DbNotConfiguredError extends Error {
  constructor() {
    super(
      "The database isn't connected yet. In Vercel, open the project → Storage → Create Database → Neon, connect it to this project, then redeploy.",
    );
  }
}

function neonDb(url: string): Db {
  const sql = neon(url);
  return {
    async query(text, params = []) {
      return (await sql.query(text, params as any[])) as any[];
    },
    async batch(stmts) {
      if (stmts.length === 0) return;
      await sql.transaction(stmts.map((s) => sql.query(s.text, (s.params ?? []) as any[])));
    },
  };
}

async function init(): Promise<Db> {
  const db = override ?? (() => {
    const url = databaseUrl();
    if (!url) throw new DbNotConfiguredError();
    return neonDb(url);
  })();
  await db.batch(SCHEMA.map((text) => ({ text })));
  return db;
}

export async function getDb(): Promise<Db> {
  if (!instance) {
    instance = init().catch((err) => {
      instance = null;
      throw err;
    });
  }
  return instance;
}

export async function kvGet<T = any>(key: string): Promise<T | undefined> {
  const db = await getDb();
  const rows = await db.query<{ v: T }>("select v from app_kv where k = $1", [key]);
  return rows[0]?.v;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await getDb();
  await db.query(
    `insert into app_kv (k, v, updated_at) values ($1, $2::jsonb, now())
     on conflict (k) do update set v = excluded.v, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}

export async function kvDelete(key: string): Promise<void> {
  const db = await getDb();
  await db.query("delete from app_kv where k = $1", [key]);
}

export async function logIngest(source: string, summary: unknown): Promise<void> {
  const db = await getDb();
  await db.query("insert into ingest_log (source, summary) values ($1, $2::jsonb)", [
    source,
    JSON.stringify(summary),
  ]);
  // Keep the log small.
  await db.query(
    `delete from ingest_log where id in (
       select id from ingest_log order by id desc offset 200
     )`,
  );
}
