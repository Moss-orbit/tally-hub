import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";

const BIN = new URL("../dist/tally-hub.js", import.meta.url).pathname;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tally-hub-")));

function run(input: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [BIN], { input, env, encoding: "utf8" });
}
const payload = (dir: string) => JSON.stringify({ model: { display_name: "Opus 4.5" }, workspace: { current_dir: dir } });

test("bad_stdin: empty or non-JSON input exits 1 with a reason on stderr", () => {
  for (const input of ["", "not json", "null", "[]"]) {
    const r = run(input);
    assert.equal(r.status, 1, `status for ${JSON.stringify(input)}`);
    assert.equal(r.stdout, "");
    assert.notEqual(r.stderr.trim(), "");
  }
});

test("no_git: a directory outside git renders without a branch", () => {
  const dir = tmp();
  const r = run(payload(dir));
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 │ ${basename(dir)}`);
});

test("git: branch comes from the workspace dir, untracked files mark it dirty", () => {
  const dir = tmp();
  execFileSync("git", ["init", "-q", "-b", "feat"], { cwd: dir });
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 │ ${basename(dir)} │ feat`);
  writeFileSync(join(dir, "x.txt"), "x");
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 │ ${basename(dir)} │ feat*`);
});

test("no_git: a git that hangs is cut off and the branch is omitted", () => {
  const dir = tmp();
  const fakeBin = tmp();
  writeFileSync(join(fakeBin, "git"), "#!/bin/sh\nexec sleep 5\n");
  chmodSync(join(fakeBin, "git"), 0o755);
  const started = Date.now();
  const r = run(payload(dir), { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` });
  const elapsed = Date.now() - started;
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 │ ${basename(dir)}`);
  assert.ok(elapsed < 1500, `took ${elapsed}ms`);
});
