import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sqlite from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import { readAgyUsage, withoutSqliteWarning } from "../src/agydb.ts";

// one gen_metadata row: 1 { 4 { 2 input 100, 3 output 50 }, 12 { 2 nanos 600_000_000 } }
const ROW = Uint8Array.from([10, 14, 34, 4, 16, 100, 24, 50, 98, 6, 16, 128, 140, 141, 158, 2]);

const closedDb = () => {
  const path = join(mkdtempSync(join(tmpdir(), "tally-hub-agydb-")), "c.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob)");
  db.prepare("INSERT INTO gen_metadata VALUES (0, ?)").run(ROW);
  db.close();
  return path;
};

test("agy_side_file: an immutable read throws when the file changes under it", () => {
  const path = closedDb();
  assert.deepEqual(readAgyUsage(path), { input: 100, output: 50, cacheRead: 0, genSec: 0.6 });
  const later = new Date(Date.now() + 60_000);
  assert.throws(() => readAgyUsage(path, () => utimesSync(path, later, later)), /gen_metadata changed while it was read/);
});

test("agy_side_file: loading node:sqlite drops only its experimental warning", () => {
  const seen: string[] = [];
  const emit = process.emitWarning;
  const spy = ((w: string | Error) => void seen.push(String(w))) as typeof process.emitWarning;
  process.emitWarning = spy;
  try {
    const out = withoutSqliteWarning(() => {
      process.emitWarning("SQLite is an experimental feature and might change at any time", "ExperimentalWarning");
      process.emitWarning("something else", "Warning");
      return 7;
    });
    assert.equal(out, 7);
    assert.deepEqual(seen, ["something else"]);
    assert.equal(process.emitWarning, spy); // restored afterwards
  } finally {
    process.emitWarning = emit;
  }
});

test("agy_side_file: readAgyUsage loads node:sqlite through the warning filter", () => {
  const seen: string[] = [];
  const emit = process.emitWarning;
  process.emitWarning = ((w: string | Error) => void seen.push(String(w))) as typeof process.emitWarning;
  const loads: string[] = [];
  try {
    const usage = readAgyUsage(closedDb(), undefined, (id) => {
      loads.push(id);
      process.emitWarning("SQLite is an experimental feature and might change at any time", "ExperimentalWarning");
      return sqlite;
    });
    assert.deepEqual(usage, { input: 100, output: 50, cacheRead: 0, genSec: 0.6 });
    assert.deepEqual(loads, ["node:sqlite"]);
    assert.deepEqual(seen, []);
  } finally {
    process.emitWarning = emit;
  }
});

test("agy_side_file: the database closes even when the beforeClose seam throws", () => {
  let closed = 0;
  class Tracked extends sqlite.DatabaseSync {
    close() {
      closed++;
      super.close();
    }
  }
  assert.throws(
    () => readAgyUsage(closedDb(), () => { throw new Error("boom"); }, () => ({ DatabaseSync: Tracked })),
    /boom/,
  );
  assert.equal(closed, 1);
});
