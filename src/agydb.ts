import { createRequire } from "node:module";
import { statSync } from "node:fs";

/** The newest agy request that produced output, from the conversation's `gen_metadata` table. */
export type AgyUsage = { input: number; output: number; cacheRead: number; genSec?: number };

// ponytail: the newest few rows only; a turn ending in more zero-output rows than this shows payload totals
const NEWEST_ROWS = 8;

/**
 * spec agy_tokens / agy_speed. Rows are undocumented protobuf; field numbers as agy-hud decodes them:
 * 1 { 4 { 2 input, 3 output, 5 cache read }, 12 generation Duration { 1 seconds, 2 nanos } }.
 * A missing database is undefined; one that cannot be opened or decoded throws (spec agy_side_file).
 */
export function readAgyUsage(dbPath: string): AgyUsage | undefined {
  statSync(dbPath); // a missing file throws ENOENT, which callers treat as "no database"
  // node:sqlite is loaded here, not imported, so a Node without it loses only this segment
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT ${NEWEST_ROWS}`).all();
    for (const row of rows) {
      const usage = decodeRow(row.data, row.idx);
      if (usage.output > 0) return usage;
    }
    return undefined;
  } finally {
    db.close();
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
      if (i >= b.length || scale > 2 ** 49) throw bad();
      const x = b[i++];
      n += (x & 127) * scale;
      if (!(x & 128)) return n;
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
  return {
    input: n(usage, 2),
    output: n(usage, 3),
    cacheRead: n(usage, 5),
    genSec: gen === undefined ? undefined : n(g, 1) + n(g, 2) / 1e9,
  };
}
