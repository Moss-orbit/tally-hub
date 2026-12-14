import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const BIN = join(import.meta.dirname, "..", "dist", "tally-hub.js");
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tally-hub-setup-")));
const sandbox = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: tmp(), CLAUDE_CONFIG_DIR: "" });
const setup = (env: NodeJS.ProcessEnv, args: string[], bin = BIN) =>
  spawnSync(process.execPath, [bin, "setup", ...args], { env, encoding: "utf8" });
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const backups = (dir: string) => readdirSync(dir).filter((f) => f.startsWith("settings.json.bak-tally-hub-"));
/** Runs a statusLine command the way the hosts do, through a shell, with a payload on stdin. */
const runStatusLine = (command: string, env: NodeJS.ProcessEnv) =>
  spawnSync("sh", ["-c", command], { env, input: JSON.stringify({ model: { display_name: "Opus 4.5" } }), encoding: "utf8" });
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").trim();

test("setup_claude: writes the statusLine into CLAUDE_CONFIG_DIR, keeps other keys, backs up, and is idempotent", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(file, JSON.stringify({ theme: "dark", statusLine: { type: "command", command: "old-hud" } }));
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 0, r.stderr);
  const d = json(file);
  assert.equal(d.theme, "dark");
  assert.equal(d.statusLine.type, "command");
  assert.match(r.stdout, /old-hud/);
  assert.equal(plain(runStatusLine(d.statusLine.command, env).stdout), "\uF4BC Opus 4.5"); // the default output carries icons
  assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 1);
  assert.equal(json(join(env.CLAUDE_CONFIG_DIR!, backups(env.CLAUDE_CONFIG_DIR!)[0])).statusLine.command, "old-hud");
  const again = setup(env, ["claude"]);
  assert.equal(again.status, 0);
  assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 1);
});

test("setup_claude: without CLAUDE_CONFIG_DIR it writes ~/.claude/settings.json, creating it", () => {
  const env = sandbox();
  assert.equal(setup(env, ["claude"]).status, 0);
  const d = json(join(env.HOME!, ".claude", "settings.json"));
  assert.deepEqual(Object.keys(d), ["statusLine"]);
  assert.equal(backups(join(env.HOME!, ".claude")).length, 0);
});

test("setup_claude: from the plugin cache, the statusLine runs the newest installed version", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const versions = join(env.CLAUDE_CONFIG_DIR!, "plugins", "cache", "tally-hub", "tally-hub");
  const v1 = join(versions, "0.9.0", "dist", "tally-hub.js");
  mkdirSync(dirname(v1), { recursive: true });
  copyFileSync(BIN, v1);
  assert.equal(setup(env, ["claude"], v1).status, 0);
  const command = json(join(env.CLAUDE_CONFIG_DIR!, "settings.json")).statusLine.command;
  assert.equal(plain(runStatusLine(command, env).stdout), "\uF4BC Opus 4.5"); // the default output carries icons
  const v2 = join(versions, "0.10.0", "dist", "tally-hub.js");
  mkdirSync(dirname(v2), { recursive: true });
  writeFileSync(v2, 'process.stdout.write("v0.10.0\\n");');
  assert.equal(runStatusLine(command, env).stdout.trim(), "v0.10.0");
});

test("setup_agy: writes the agy statusLine to run this bundle, keeping other keys", () => {
  const env = sandbox();
  const file = join(env.HOME!, ".gemini", "antigravity-cli", "settings.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ usageIndicators: ["context"] }));
  const r = setup(env, ["agy"]);
  assert.equal(r.status, 0, r.stderr);
  const d = json(file);
  assert.deepEqual(d.usageIndicators, ["context"]);
  assert.equal(plain(runStatusLine(d.statusLine.command, env).stdout), "\uF4BC Opus 4.5"); // the default output carries icons
  assert.equal(backups(dirname(file)).length, 1);
});

test("setup_remove: removes only a tally-hub statusLine", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  setup(env, ["claude"]);
  const r = setup(env, ["claude", "--remove"]);
  assert.equal(r.status, 0);
  assert.equal(json(file).statusLine, undefined);
  writeFileSync(file, JSON.stringify({ statusLine: { type: "command", command: "other-hud" } }));
  const foreign = setup(env, ["claude", "--remove"]);
  assert.equal(foreign.status, 0);
  assert.equal(json(file).statusLine.command, "other-hud");
  assert.match(foreign.stdout, /other-hud/);
});

test("setup_errors: unparseable settings are left alone and the setup fails", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(file, "{ not json");
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^tally-hub: .*settings\.json/);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 0);
  const unknown = setup(env, ["vscode"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /^tally-hub: setup .*claude.*agy/);
});

test("cc_hooks: the plugin's hooks.json runs the bundle for every event the hook handles", () => {
  const root = join(import.meta.dirname, "..");
  const hooks = json(join(root, "hooks", "hooks.json")).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ["Interrupt", "PostToolUse", "PostToolUseFailure", "PreToolUse", "Stop", "StopFailure", "UserPromptSubmit"]);
  for (const entries of Object.values(hooks) as any[]) {
    assert.deepEqual(entries.flatMap((e: any) => e.hooks.map((h: any) => h.command)), ['node "${CLAUDE_PLUGIN_ROOT}/dist/tally-hub.js" hook']);
  }
  const version = json(join(root, "package.json")).version;
  for (const manifest of [".claude-plugin/plugin.json", ".antigravity-plugin/plugin.json"]) assert.equal(json(join(root, manifest)).version, version, manifest);
  assert.equal(json(join(root, ".claude-plugin", "marketplace.json")).plugins[0].source, "./");
});
