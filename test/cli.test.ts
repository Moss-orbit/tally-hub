import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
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
  const r = run(payload(dir), { ...sandbox(), PATH: `${fakeBin}:${process.env.PATH}` });
  const elapsed = Date.now() - started;
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 │ ${basename(dir)}`);
  assert.ok(elapsed < 800, `took ${elapsed}ms`);
});

const fakeGit = (script: string) => {
  const bin = tmp();
  writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "git"), 0o755);
  return { ...sandbox(), PATH: `${bin}:${process.env.PATH}` };
};
const gitIn = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "ignore" });

test("icons: the CLI prints icons by default and none with --no-icons", () => {
  const dir = tmp();
  assert.equal(plain(run(payload(dir), sandbox(), []).stdout).trim(), `\uF4BC Opus 4.5 │ \uF07B ${basename(dir)}`);
  assert.equal(plain(run(payload(dir), sandbox(), ["--no-icons"]).stdout).trim(), `Opus 4.5 │ ${basename(dir)}`);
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
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 │ ${basename(dir)} │ main`);
  assert.equal(statSync(join(dir, ".git", "index")).mtimeMs, before);
});

test("no_git: a git that ignores SIGTERM is still cut off at the cap", () => {
  const dir = tmp();
  const started = Date.now();
  const r = run(payload(dir), fakeGit('trap "" TERM\nexec sleep 5'));
  const elapsed = Date.now() - started;
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 │ ${basename(dir)}`);
  assert.ok(elapsed < 800, `took ${elapsed}ms`);
});

test("git_safety: output over 1 MiB still yields the branch", () => {
  const dir = tmp();
  const env = fakeGit("printf '# branch.head big\\n'; head -c 2000000 /dev/zero | tr '\\0' 'x'; printf '\\n'");
  assert.equal(plain(run(payload(dir), env).stdout).trim(), `Opus 4.5 │ ${basename(dir)} │ big*`);
});

test("no_git: git missing from PATH omits the branch", () => {
  const dir = tmp();
  const r = run(payload(dir), { ...sandbox(), PATH: tmp() });
  assert.equal(r.status, 0);
  assert.equal(plain(r.stdout).trim(), `Opus 4.5 │ ${basename(dir)}`);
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
  assert.equal(plain(run(payload(dir)).stdout).trim(), `Opus 4.5 │ clone │ main`);
});

test("no_git: git runs in the payload's directory, never the host's", () => {
  const repo = tmp();
  gitIn(repo, "init", "-q", "-b", "fromcwd");
  const onlyCwd = JSON.stringify({ model: { display_name: "Opus 4.5" }, cwd: repo });
  assert.equal(plain(run(onlyCwd).stdout).trim(), `Opus 4.5 │ ${basename(repo)} │ fromcwd`);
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
    assert.equal(line(), `app │ ${state}`);
  }
  assert.equal(hook("Notification").status, 0);
  assert.equal(line(), "app │ Idle");
  const bad = hook("Stop", "../escape");
  assert.equal(bad.status, 1);
  assert.equal(existsSync(join(env.HOME!, ".cache", "escape")), false);
});

test("cc_plan: read from .claude.json in HOME or CLAUDE_CONFIG_DIR; a half-written file omits it", () => {
  const env = sandbox();
  const p = JSON.stringify({ model: { display_name: "Opus 4.5" } });
  writeFileSync(join(env.HOME!, ".claude.json"), JSON.stringify({ oauthAccount: { userRateLimitTier: "default_claude_max_5x" } }));
  assert.equal(plain(run(p, env).stdout).trim(), "Opus 4.5 | Max 5x");
  const configDir = tmp();
  writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ oauthAccount: { organizationType: "claude_pro" } }));
  assert.equal(plain(run(p, { ...env, CLAUDE_CONFIG_DIR: configDir }).stdout).trim(), "Opus 4.5 | Pro");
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
  assert.equal(plain(r.stdout).trim(), "TTFT 1.5s │ 100 tok/s");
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
  assert.equal(agy("../../../etc"), "");
});
