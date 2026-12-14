import { createRequire } from "node:module";
import { existsSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The newest agy request that produced output, from the conversation's `gen_metadata` table. */
export type AgyUsage = { input: number; output: number; cacheRead: number; genSec?: number };

/**
 * spec agy_tokens / agy_speed. Rows are undocumented protobuf; field numbers as agy-hud decodes them:
 * 1 { 4 { 2 input, 3 output, 5 cache read }, 12 generation Duration { 1 seconds, 2 nanos } }.
 * A missing database throws ENOENT (callers' `optional()` treats that as absent); no row with output is
 * undefined; a database that cannot be opened or decoded throws (spec agy_side_file).
 */
export function readAgyUsage(dbPath: string, beforeClose = () => {}, _load?: (id: string) => any): AgyUsage | undefined {
  // Taken for every read: a missing file throws ENOENT here, before SQLite could report it another way;
  // only an immutable read compares it afterwards.
  const before = stamp(dbPath);
  // agy keeps its databases in WAL mode. While agy has one open, -wal and -shm exist and hold the newest
  // rows, so read through them. Otherwise a plain read-only open would create both files and leave them
  // behind; immutable=1 reads the database file alone and writes nothing.
  const wal = existsSync(`${dbPath}-wal`), shm = existsSync(`${dbPath}-shm`);
  // A -wal without its -shm may hold rows an immutable read would miss: refuse rather than show older ones.
  if (wal && !shm) throw new Error(`${dbPath}-wal without -shm`);
  const live = wal && shm;
  const url = pathToFileURL(dbPath);
  if (!live) url.searchParams.set("immutable", "1");
  const db = new (loadSqlite().DatabaseSync)(url, { readOnly: true });
  try {
    for (const row of db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx DESC").iterate()) {
      const usage = decodeRow(row.data, row.idx);
      if (usage.output > 0) return usage;
    }
    return undefined;
  } finally {
    beforeClose(); // test seam: lets a test change the file during a read
    db.close();
    // An immutable read assumes nothing writes the file; if agy did meanwhile, the rows may be torn.
    if (!live && stamp(dbPath) !== before) throw new Error("gen_metadata changed while it was read");
  }
}

const stamp = (path: string) => {
  const st = statSync(path);
  return `${st.size}:${st.mtimeMs}`;
};

/** node:sqlite, loaded on first use so a Node without it loses only this segment. */
// test seam: `load` stands in for require, so a test can check the real load is filtered
export const loadSqlite = (load: (id: string) => any = createRequire(import.meta.url)) =>
  withoutSqliteWarning(() => load("node:sqlite"));

/** Runs `load` with Node 22's "SQLite is an experimental feature" warning dropped; any other warning prints. */
export function withoutSqliteWarning<T>(load: () => T): T {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (!String(warning).includes("SQLite is an experimental feature")) (emit as Function).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return load();
  } finally {
    process.emitWarning = emit;
  }
}

type Field = { f: number; varint?: number; bytes?: Uint8Array };

function fields(b: Uint8Array, idx: unknown): Field[] {
  const bad = () => new Error(`unreadable gen_metadata row ${idx}`);
  const out: Field[] = [];
  let i = 0;
  const varint = () => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      if (i >= b.length || scale > 2 ** 63) throw bad();
      const x = b[i++];
      n += (x & 127) * scale;
      if (!(x & 128)) {
        if (n > Number.MAX_SAFE_INTEGER) throw bad(); // past 2^53 the value is no longer exact
        return n;
      }
    }
  };
  while (i < b.length) {
    const key = varint();
    const f = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) out.push({ f, varint: varint() });
    else if (wire === 2) {
      const n = varint();
      if (i + n > b.length) throw bad();
      out.push({ f, bytes: b.subarray(i, i + n) });
      i += n;
    } else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else throw bad();
  }
  if (i !== b.length) throw bad();
  return out;
}

function decodeRow(data: unknown, idx: unknown): AgyUsage {
  if (!(data instanceof Uint8Array)) throw new Error(`unreadable gen_metadata row ${idx}`);
  const msg = (b: Uint8Array | undefined) => (b === undefined ? [] : fields(b, idx));
  const top = msg(data).find((x) => x.f === 1)?.bytes;
  const inner = msg(top);
  const usage = msg(inner.find((x) => x.f === 4)?.bytes);
  const n = (list: Field[], f: number) => list.find((x) => x.f === f)?.varint ?? 0; // proto3 leaves zeros out
  const gen = inner.find((x) => x.f === 12)?.bytes;
  const g = msg(gen);
  if (n(g, 2) >= 1e9) throw new Error(`unreadable gen_metadata row ${idx}`); // a Duration's nanos stay under a second
  return {
    input: n(usage, 2),
    output: n(usage, 3),
    cacheRead: n(usage, 5),
    genSec: gen === undefined ? undefined : n(g, 1) + n(g, 2) / 1e9,
  };
}
