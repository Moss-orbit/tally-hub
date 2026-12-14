import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, chmodSync, realpathSync, mkdirSync, readFileSync, statSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";

const BIN = new URL("../dist/tally-hub.js", import.meta.url).pathname;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tally-hub-")));

// Every run gets its own HOME so the user's .claude.json, caches and agy data never leak in.
const sandbox = () => {
  const home = tmp();
  return { ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: "", CLAUDE_CONFIG_DIR: "" };
};
function run(input: string, env: NodeJS.ProcessEnv = sandbox(), args: string[] = ["--no-icons"], cwd?: string) {
  return spawnSync(process.execPath, [BIN, ...args], { input, env, encoding: "utf8", cwd });
}
const payload = (dir: string) => JSON.stringify({ model: { display_name: "Opus 4.5" }, workspace: { current_dir: dir } });

test("bad_stdin: empty or non-JSON input exits 1 with a reason on stderr", () => {
  for (const input of ["", "not json", "null", "[]", "5", '"text"', "true"]) {
    const r = run(input);
    assert.equal(r.status, 1, `status for ${JSON.stringify(input)}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^tally-hub: stdin is not a statusLine payload: \S/);
  }
});

test("no_git: a directory outside git renders without a branch", () => {
  const dir = tmp();
  const r = run(payload(dir));
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 • ${basename(dir)}`);
  assert.equal(r.stderr, ""); // side_files: missing optional files are silent
});

test("dirty: the branch comes from the workspace dir, untracked files mark it dirty", () => {
  const dir = tmp();
  execFileSync("git", ["init", "-q", "-b", "feat"], { cwd: dir });
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 • ${basename(dir)} • feat`);
  writeFileSync(join(dir, "x.txt"), "x");
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 • ${basename(dir)} • feat*`);
});

test("no_git: a git that hangs is cut off and the branch is omitted", () => {
  const dir = tmp();
  const fakeBin = tmp();
  writeFileSync(join(fakeBin, "git"), "#!/bin/sh\nexec sleep 5\n");
  chmodSync(join(fakeBin, "git"), 0o755);
  const started = Date.now();
  const r = run(payload(dir), { ...sandbox(), PATH: `${fakeBin}:${process.env.PATH}` });
  const elapsed = Date.now() - started;
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 • ${basename(dir)}`);
  assert.ok(elapsed < 800, `took ${elapsed}ms`);
});

const fakeGit = (script: string) => {
  const bin = tmp();
  writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "git"), 0o755);
  return { ...sandbox(), PATH: `${bin}:${process.env.PATH}` };
};
// macOS scans a new executable on its first run (~300 ms, the whole git budget): run it once first
// in tests where git must finish in time.
const warm = (env: NodeJS.ProcessEnv) => spawnSync("git", [], { env, timeout: 5000, stdio: "ignore" });
const gitIn = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "ignore" });

test("icons: the CLI prints icons by default and none with --no-icons", () => {
  const dir = tmp();
  assert.equal(plain(run(payload(dir), sandbox(), []).stdout).trim(), `\uF4BC Opus 4.5 • \uF07B ${basename(dir)}`);
  assert.equal(plain(run(payload(dir), sandbox(), ["--no-icons"]).stdout).trim(), `Opus 4.5 • ${basename(dir)}`);
});

test("git_safety: status takes no optional locks, so the index is never rewritten", () => {
  const dir = tmp();
  gitIn(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a");
  gitIn(dir, "add", "a.txt");
  gitIn(dir, "commit", "-qm", "a");
  const past = new Date(Date.now() - 60_000);
  utimesSync(join(dir, ".git", "index"), past, past);
  writeFileSync(join(dir, "a.txt"), "a"); // same content, newer mtime: a locking status would refresh the index
  const before = statSync(join(dir, ".git", "index")).mtimeMs;
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 • ${basename(dir)} • main`);
  assert.equal(statSync(join(dir, ".git", "index")).mtimeMs, before);
});

test("no_git: a git that ignores SIGTERM is still cut off at the cap", () => {
  const dir = tmp();
  const started = Date.now();
  const r = run(payload(dir), fakeGit('trap "" TERM\nexec sleep 5'));
  const elapsed = Date.now() - started;
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 • ${basename(dir)}`);
  assert.ok(elapsed < 800, `took ${elapsed}ms`);
});

test("git_safety: output over 1 MiB still yields the branch", () => {
  const dir = tmp();
  const big = join(tmp(), "status.txt");
  writeFileSync(big, "# branch.head big\n" + "x".repeat(2_000_000) + "\n");
  const env = fakeGit(`exec cat '${big}'`);
  warm(env);
  assert.equal(plain(run(payload(dir), env).stdout).trim(), `Opus 4.5 • ${basename(dir)} • big*`);
});

test("no_git: git missing from PATH omits the branch", () => {
  const dir = tmp();
  const r = run(payload(dir), { ...sandbox(), PATH: tmp() });
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 • ${basename(dir)}`);
});

test("git_safety: an unexpected git failure surfaces instead of hiding the branch", () => {
  const dir = tmp();
  const bin = tmp();
  writeFileSync(join(bin, "git"), "#!/bin/sh\n"); // not executable: EACCES
  chmodSync(join(bin, "git"), 0o644);
  const r = run(payload(dir), { ...sandbox(), PATH: bin }); // only that git: execvp skips it when a later one exists
  assert.equal(r.status, 1);
  assert.match(r.stderr, /EACCES/);
});

test("dirty: a clean clone with an upstream shows no *", () => {
  const origin = tmp();
  gitIn(origin, "init", "-q", "-b", "main");
  writeFileSync(join(origin, "a.txt"), "a");
  gitIn(origin, "add", "a.txt");
  gitIn(origin, "commit", "-qm", "a");
  const parent = tmp();
  gitIn(parent, "clone", "-q", origin, "clone");
  const dir = join(parent, "clone");
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 • clone • main`);
});

test("no_git: git runs in the payload's directory, never the host's", () => {
  const repo = tmp();
  gitIn(repo, "init", "-q", "-b", "fromcwd");
  const onlyCwd = JSON.stringify({ model: { display_name: "Opus 4.5" }, cwd: repo });
  assert.equal(plain(run(onlyCwd).stdout).trim(), `Opus 4.5 • ${basename(repo)} • fromcwd`);
  const noDir = JSON.stringify({ model: { display_name: "Opus 4.5" } });
  assert.equal(plain(run(noDir, sandbox(), ["--no-icons"], repo).stdout).trim(), "Opus 4.5");
});

test("cc_state: the hook writes the session's state and the status line shows it", () => {
  const env = sandbox();
  const hook = (event: string, session = "abc-123") =>
    spawnSync(process.execPath, [BIN, "hook"], { input: JSON.stringify({ session_id: session, hook_event_name: event }), env, encoding: "utf8" });
  const line = () => plain(run(JSON.stringify({ session_id: "abc-123", cwd: "/x/app" }), env).stdout).trim();
  assert.equal(line(), "app");
  for (const [event, state] of [["UserPromptSubmit", "Working"], ["PreToolUse", "Tool"], ["PostToolUse", "Working"], ["Stop", "Idle"]]) {
    assert.equal(hook(event).status, 0);
    assert.equal(line(), `app • ${state}`);
  }
  assert.equal(hook("Notification").status, 0);
  assert.equal(hook("constructor").status, 0); // an inherited key is not an event either
  assert.equal(line(), "app • Idle");
  for (const [event, state] of [["UserPromptSubmit", "Working"], ["Interrupt", "Idle"], ["PreToolUse", "Tool"], ["PostToolUseFailure", "Working"], ["StopFailure", "Idle"]]) {
    assert.equal(hook(event).status, 0);
    assert.equal(line(), `app • ${state}`, event);
  }
  hook("UserPromptSubmit");
  const notAName = spawnSync(process.execPath, [BIN, "hook"], { input: JSON.stringify({ session_id: "abc-123", hook_event_name: ["Stop"] }), env });
  assert.equal(notAName.status, 0);
  assert.equal(line(), "app • Working"); // only a string names an event
  const bad = hook("Stop", "../escape");
  assert.equal(bad.status, 1);
  assert.equal(existsSync(join(env.HOME!, ".cache", "tally-hub", "escape")), false);
});

test("cc_plan: read from .claude.json in HOME or CLAUDE_CONFIG_DIR; a half-written file omits it", () => {
  const env = sandbox();
  const p = JSON.stringify({ model: { display_name: "Opus 4.5" } });
  writeFileSync(join(env.HOME!, ".claude.json"), JSON.stringify({ oauthAccount: { organizationType: "claude_max", userRateLimitTier: "default_claude_max_5x" } }));
  assert.equal(plain(run(p, env).stdout).trim(), "Opus 4.5  Max 5x");
  const configDir = tmp();
  writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ oauthAccount: { organizationType: "claude_pro" } }));
  assert.equal(plain(run(p, { ...env, CLAUDE_CONFIG_DIR: configDir }).stdout).trim(), "Opus 4.5  Pro");
  writeFileSync(join(env.HOME!, ".claude.json"), '{"oauthAccount": {"userRateLim');
  const r = run(p, env);
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), "Opus 4.5");
});

test("cc_speed: timing comes from the end of a large transcript", () => {
  const dir = tmp();
  const now = Date.now();
  const at = (s: number) => new Date(now - 60_000 + s * 1000).toISOString();
  const pad = (JSON.stringify({ type: "progress", data: "x".repeat(1000) }) + "\n").repeat(400);
  const lines = [
    JSON.stringify({ type: "user", timestamp: at(0), message: { content: "go" } }),
    JSON.stringify({ type: "assistant", timestamp: at(1.5), message: { id: "m1", usage: { output_tokens: 300 } } }),
    JSON.stringify({ type: "assistant", timestamp: at(3), message: { id: "m1", usage: { output_tokens: 300 } } }),
  ].join("\n");
  writeFileSync(join(dir, "t.jsonl"), pad + lines + "\n");
  const r = run(JSON.stringify({ transcript_path: join(dir, "t.jsonl") }));
  assert.equal(plain(r.stdout).trim(), "100 tok/s");
  assert.equal(plain(run(JSON.stringify({ transcript_path: join(dir, "missing.jsonl") })).stdout).trim(), "");
});

test("duration: agy counts from its conversation database", () => {
  const env = sandbox();
  const conv = join(env.HOME!, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(conv, { recursive: true });
  writeFileSync(join(conv, "c0ffee.db"), "");
  const agy = (id: string) => plain(run(JSON.stringify({ product: "antigravity", conversation_id: id }), env).stdout).trim();
  assert.equal(agy("c0ffee"), "0m");
  assert.equal(agy("unknown"), "");
  // side_files: a conversation with no database yet is silent
  assert.equal(run(JSON.stringify({ product: "antigravity", conversation_id: "unknown" }), env).stderr, "");
  writeFileSync(join(env.HOME!, ".gemini", "antigravity-cli", "outside.db"), "");
  assert.equal(agy("../outside"), "");
});

test("cc_state: the state lives under XDG_CACHE_HOME when it is set", () => {
  const env = { ...sandbox(), XDG_CACHE_HOME: tmp() };
  spawnSync(process.execPath, [BIN, "hook"], { input: JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse" }), env });
  assert.equal(readFileSync(join(env.XDG_CACHE_HOME, "tally-hub", "state", "s1"), "utf8"), "Tool");
  assert.equal(existsSync(join(env.HOME!, ".cache")), false);
  assert.equal(plain(run(JSON.stringify({ session_id: "s1" }), env).stdout).trim(), "Tool");
});

test("bad_stdin: the hook names its own payload in the error", () => {
  const r = spawnSync(process.execPath, [BIN, "hook"], { input: "", env: sandbox(), encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^tally-hub: stdin is not a hook payload: \S/);
});

test("git_safety: a git killed by a signal omits the branch", () => {
  const dir = tmp();
  const env = fakeGit("kill -SEGV $$");
  warm(env);
  const r = run(payload(dir), env);
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 • ${basename(dir)}`);
});

test("side_files: unreadable or corrupt optional files drop their segment and say why on stderr", () => {
  const env = sandbox();
  const dir = tmp();
  writeFileSync(join(env.HOME!, ".claude.json"), JSON.stringify({ oauthAccount: { organizationType: "claude_pro" } }));
  chmodSync(join(env.HOME!, ".claude.json"), 0o000);
  const p = JSON.stringify({ model: { display_name: "Opus 4.5" }, transcript_path: dir, cost: { total_cost_usd: 1 } });
  const r = run(p, env);
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), "Opus 4.5 • $1.00");
  assert.match(r.stderr, /\.claude\.json.*EACCES/);
  assert.match(r.stderr, /transcript.*EISDIR/);
  chmodSync(join(env.HOME!, ".claude.json"), 0o644);
  writeFileSync(join(env.HOME!, ".claude.json"), '{"oauthAccount": {"organizationType');
  const torn = run(JSON.stringify({ model: { display_name: "Opus 4.5" } }), env);
  assert.equal(plain(torn.stdout).trim(), "Opus 4.5");
  assert.match(torn.stderr, /\.claude\.json.*JSON/);
  const conv = join(env.HOME!, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(conv, { recursive: true });
  chmodSync(conv, 0o000);
  const agy = run(JSON.stringify({ product: "antigravity", conversation_id: "c1", plan_tier: "Google AI Pro" }), env);
  chmodSync(conv, 0o755);
  assert.equal(agy.status, 0);
  assert.equal(plain(agy.stdout).trim(), "Pro");
  assert.match(agy.stderr, /conversation database.*EACCES/);
});

test("side_files: an unreadable hook state drops the state and says why", () => {
  const env = sandbox();
  mkdirSync(join(env.HOME!, ".cache", "tally-hub", "state", "s1"), { recursive: true });
  const r = run(JSON.stringify({ model: { display_name: "Opus 4.5" }, session_id: "s1" }), env);
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), "Opus 4.5");
  assert.match(r.stderr, /hook state.*EISDIR/);
});

test("git_safety: git output over the 32 MiB cap stops the HUD with the error", () => {
  const big = join(tmp(), "status.txt");
  writeFileSync(big, "# branch.head big\n" + "x".repeat(40_000_000) + "\n");
  const env = fakeGit(`exec cat '${big}'`);
  warm(env);
  const r = run(payload(tmp()), env);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /ENOBUFS/);
});

// gen_metadata rows encoded as agy writes them: fields 2 and 3 come before field 1, which holds usage
// (4: 2 input, 3 output, 5 cache read) and the generation time (12: a Duration of 1 seconds, 2 nanos).
// Like protobuf, a zero value is left out, so a Duration under a second has no seconds field.
const varint = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...varint(Math.floor(n / 128))]);
const field = (f: number, v: number | number[]): number[] =>
  typeof v === "number" ? (v === 0 ? [] : [...varint(f * 8), ...varint(v)]) : [...varint(f * 8 + 2), ...varint(v.length), ...v];
const genRaw = (usage: number[], gen: number[]) =>
  Uint8Array.from([...field(2, [8, 1]), ...field(3, [8, 2]), ...field(1, [...field(4, usage), ...field(12, gen)])]);
const genRow = (input: number, output: number, cacheRead: number, genSec: number) =>
  genRaw([...field(2, input), ...field(3, output), ...field(5, cacheRead)],
    [...field(1, Math.floor(genSec)), ...field(2, Math.round((genSec % 1) * 1e9))]);
const agyDb = (home: string, id: string, rows: Uint8Array[]) => {
  const conv = join(home, ".gemini", "antigravity-cli", "conversations");
  mkdirSync(conv, { recursive: true });
  const db = new DatabaseSync(join(conv, `${id}.db`));
  db.exec("PRAGMA journal_mode=WAL"); // as agy keeps them; closing removes -wal and -shm
  db.exec("CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0)");
  rows.forEach((data, idx) => db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(idx, data));
  db.close();
  return join(conv, `${id}.db`);
};
const agyRun = (env: NodeJS.ProcessEnv, id: string) =>
  run(JSON.stringify({ product: "antigravity", conversation_id: id, context_window: { total_input_tokens: 125000, total_output_tokens: 5000 } }), env);
const lastLine = (out: string) => plain(out).trim().split("\n").at(-1);

test("agy_tokens: cache rate and speed come from the newest row with output", () => {
  const env = sandbox();
  agyDb(env.HOME!, "c1", [genRow(11408, 330, 0, 0.61), genRow(2842, 205, 187_891, 0.69), genRow(9, 0, 190_000, 0)]);
  const r = agyRun(env, "c1");
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.equal(lastLine(r.stdout), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
});

test("agy_tokens: no usable row keeps the payload totals, silently", () => {
  const env = sandbox();
  agyDb(env.HOME!, "c2", [genRow(9, 0, 100, 0)]);
  const r = agyRun(env, "c2");
  assert.equal(r.stderr, "");
  assert.equal(lastLine(r.stdout), "Tokens 130k  in 125k  out 5k");
});

test("agy_side_file: an unreadable or corrupt database keeps the payload totals and says why", () => {
  const env = sandbox();
  const locked = agyDb(env.HOME!, "c3", [genRow(2842, 205, 187_891, 0.69)]);
  chmodSync(locked, 0o000);
  const r = agyRun(env, "c3");
  chmodSync(locked, 0o644);
  assert.equal(r.status, 0);
  assert.equal(lastLine(r.stdout), "Tokens 130k  in 125k  out 5k");
  assert.match(r.stderr, /agy conversation database/);
  agyDb(env.HOME!, "c4", [Uint8Array.from([10, 200])]); // field 1 claims 200 bytes it does not have
  const torn = agyRun(env, "c4");
  assert.equal(torn.status, 0);
  assert.equal(lastLine(torn.stdout), "Tokens 130k  in 125k  out 5k");
  assert.match(torn.stderr, /agy conversation database.*gen_metadata/);
});

test("agy_tokens: the newest row with output counts however many empty rows follow it", () => {
  const env = sandbox();
  agyDb(env.HOME!, "c5", [genRow(2842, 205, 187_891, 0.69), ...Array.from({ length: 9 }, () => genRow(9, 0, 100, 0))]);
  assert.equal(lastLine(agyRun(env, "c5").stdout), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
});

test("agy_side_file: reading a closed conversation leaves no -wal or -shm behind", () => {
  const env = sandbox();
  const db = agyDb(env.HOME!, "c6", [genRow(2842, 205, 187_891, 0.69)]);
  const sidecars = () => ["-wal", "-shm"].filter((x) => existsSync(db + x));
  assert.deepEqual(sidecars(), []);
  assert.equal(lastLine(agyRun(env, "c6").stdout), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
  assert.deepEqual(sidecars(), []);
});

test("agy_tokens: a conversation agy is writing is read through its WAL", () => {
  const env = sandbox();
  const path = agyDb(env.HOME!, "c7", []);
  const agy = new DatabaseSync(path); // stays open like agy, so -wal and -shm exist and hold the row
  agy.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, genRow(2842, 205, 187_891, 0.69));
  try {
    const r = agyRun(env, "c7");
    assert.equal(r.stderr, "");
    assert.equal(lastLine(r.stdout), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
  } finally {
    agy.close();
  }
});

test("agy_side_file: counts past 2^53 and nanos of a second or more are undecodable, not shown", () => {
  const env = sandbox();
  agyDb(env.HOME!, "c8", [genRaw([...field(2, 2 ** 54 + 1), ...field(3, 50)], [...field(2, 500_000_000)])]);
  const huge = agyRun(env, "c8");
  assert.equal(lastLine(huge.stdout), "Tokens 130k  in 125k  out 5k");
  assert.match(huge.stderr, /agy conversation database.*gen_metadata/);
  agyDb(env.HOME!, "c9", [genRaw([...field(2, 100), ...field(3, 50)], [...field(2, 3_000_000_000)])]);
  const nanos = agyRun(env, "c9");
  assert.equal(lastLine(nanos.stdout), "Tokens 130k  in 125k  out 5k");
  assert.match(nanos.stderr, /agy conversation database.*gen_metadata/);
});

test("agy_side_file: truncated fixed fields, unknown wire types and non-blob data are undecodable", () => {
  const env = sandbox();
  const usage = [...field(2, 100), ...field(3, 50)];
  const cases: [string, (Uint8Array | string | null)[]][] = [
    ["t1", [Uint8Array.from([...genRaw(usage, field(2, 600_000_000)), 9, 1, 2])]], // fixed64 with 2 of its 8 bytes
    ["t2", [Uint8Array.from([...genRaw(usage, field(2, 600_000_000)), 3 * 8 + 3])]], // wire type 3 (a group start)
    ["t3", ["not a blob"]],
  ];
  for (const [id, rows] of cases) {
    const conv = join(env.HOME!, ".gemini", "antigravity-cli", "conversations");
    mkdirSync(conv, { recursive: true });
    const db = new DatabaseSync(join(conv, `${id}.db`));
    db.exec("CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob)");
    rows.forEach((data, idx) => db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(idx, data));
    db.close();
    const r = agyRun(env, id);
    assert.equal(lastLine(r.stdout), "Tokens 130k  in 125k  out 5k", id);
    assert.match(r.stderr, /agy conversation database.*gen_metadata row 0/, id);
  }
});

test("agy_tokens: a fixed64 field is skipped whole, so the fields after it still decode", () => {
  const env = sandbox();
  const fixed64 = [1 * 8 + 1, 1, 2, 3, 4, 5, 6, 7, 8]; // field 1, wire type 1, eight bytes
  agyDb(env.HOME!, "f1", [genRaw([...fixed64, ...field(2, 2842), ...field(3, 205), ...field(5, 187_891)], field(2, 690_000_000))]);
  const r = agyRun(env, "f1");
  assert.equal(r.stderr, "");
  assert.equal(lastLine(r.stdout), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
});

test("agy_side_file: a -wal without its -shm is a half-cleaned state, not read", () => {
  const env = sandbox();
  const db = agyDb(env.HOME!, "w1", [genRow(2842, 205, 187_891, 0.69)]);
  writeFileSync(`${db}-wal`, "");
  const r = agyRun(env, "w1");
  assert.equal(lastLine(r.stdout), "Tokens 130k  in 125k  out 5k");
  assert.match(r.stderr, /agy conversation database.*-wal without -shm/);
});

test("agy_side_file: nanos of exactly one second are undecodable", () => {
  const env = sandbox();
  agyDb(env.HOME!, "n1", [genRaw([...field(2, 100), ...field(3, 50)], [...field(2, 1_000_000_000)])]);
  const r = agyRun(env, "n1");
  assert.equal(lastLine(r.stdout), "Tokens 130k  in 125k  out 5k");
  assert.match(r.stderr, /agy conversation database.*gen_metadata row 0/);
});

test("agy_side_file: a lone -shm still means a closed conversation, read without creating a -wal", () => {
  const env = sandbox();
  const db = agyDb(env.HOME!, "s1", [genRow(2842, 205, 187_891, 0.69)]);
  writeFileSync(`${db}-shm`, "");
  const r = agyRun(env, "s1");
  assert.equal(r.stderr, "");
  assert.equal(lastLine(r.stdout), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
  assert.equal(existsSync(`${db}-wal`), false);
});
