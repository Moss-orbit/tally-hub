import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOOK_STATE } from "../src/hookstate.ts";
import { nodeOnPath, replaceFile, settingsFileKey, settingsKey, statusLineCommandFor, volumeIgnoresCase } from "../src/setup.ts";

const BIN = join(import.meta.dirname, "..", "dist", "tally-hub.js");
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "tally-hub-setup-")));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const tmp = () => mkdtempSync(join(ROOT, "t-"));
// CLAUDE_CONFIG_DIR and CODEX_HOME stay unset unless a test sets them
const sandbox = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: tmp() });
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
  assert.match(unknown.stderr, /^tally-hub: setup .*claude.*agy.*codex/);
});

test("cc_hooks: the plugin's hooks.json runs the bundle for every event the hook handles", () => {
  const root = join(import.meta.dirname, "..");
  const hooks = json(join(root, "hooks", "hooks.json")).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), Object.keys(HOOK_STATE).sort()); // one rule: the events the hook handles
  for (const entries of Object.values(hooks) as any[]) {
    assert.deepEqual(entries.flatMap((e: any) => e.hooks.map((h: any) => h.command)), ['node "${CLAUDE_PLUGIN_ROOT}/dist/tally-hub.js" hook']);
  }
  const version = json(join(root, "package.json")).version;
  for (const manifest of [".claude-plugin/plugin.json", ".antigravity-plugin/plugin.json"]) assert.equal(json(join(root, manifest)).version, version, manifest);
  assert.equal(json(join(root, ".claude-plugin", "marketplace.json")).plugins[0].source, "./");
});

const CODEX_ITEMS = '["model-with-reasoning", "current-dir", "git-branch", "run-state", "estimated-thread-cost", "context-used", "five-hour-limit", "weekly-limit", "used-tokens"]';

test("setup_claude: two changes in a row keep two backups, the first holding the original", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(file, JSON.stringify({ statusLine: { type: "command", command: "orig-hud" } }));
  setup(env, ["claude"]);
  setup(env, ["claude", "--remove"]);
  const saved = backups(env.CLAUDE_CONFIG_DIR!).sort().map((b) => json(join(env.CLAUDE_CONFIG_DIR!, b)).statusLine.command);
  assert.equal(saved.length, 2);
  assert.equal(saved[0], "orig-hud");
});

test("setup_claude: a rerun leaves the file alone when only formatting or extra statusLine keys differ", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  setup(env, ["claude"]);
  const command = json(file).statusLine.command;
  const minified = JSON.stringify({ statusLine: { type: "command", command, padding: 0, refreshInterval: 5 } });
  writeFileSync(file, minified);
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 0);
  assert.equal(readFileSync(file, "utf8"), minified);
  assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 0);
});

test("setup_claude: a symlinked settings file is written through the link, keeping its mode", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const real = join(tmp(), "real-settings.json");
  writeFileSync(real, JSON.stringify({ theme: "dark" }));
  chmodSync(real, 0o600);
  const link = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  symlinkSync(real, link);
  assert.equal(setup(env, ["claude"]).status, 0);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(json(real).theme, "dark");
  assert.equal(typeof json(real).statusLine.command, "string");
  assert.equal(statSync(real).mode & 0o777, 0o600);
});

test("setup_claude: paths with spaces and quotes run, from the cache and from anywhere, with no node on PATH", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: join(tmp(), "App Support", "it's ü") };
  const bin = join(env.CLAUDE_CONFIG_DIR!, "plugins", "cache", "tally-hub", "tally-hub", "0.1.0", "dist", "tally-hub.js");
  mkdirSync(dirname(bin), { recursive: true });
  copyFileSync(BIN, bin);
  assert.equal(setup(env, ["claude"], bin).status, 0);
  const noNode = { ...env, PATH: "/usr/bin:/bin" }; // the command names node by its absolute path
  assert.equal(plain(runStatusLine(json(join(env.CLAUDE_CONFIG_DIR!, "settings.json")).statusLine.command, noNode).stdout), "\uF4BC Opus 4.5");
  const plainBin = join(tmp(), "my tools", "it's", "tally-hub.js");
  mkdirSync(dirname(plainBin), { recursive: true });
  copyFileSync(BIN, plainBin);
  const agyEnv = sandbox();
  assert.equal(setup(agyEnv, ["agy"], plainBin).status, 0);
  const agyCommand = json(join(agyEnv.HOME!, ".gemini", "antigravity-cli", "settings.json")).statusLine.command;
  assert.equal(plain(runStatusLine(agyCommand, { ...agyEnv, PATH: "/usr/bin:/bin" }).stdout), "\uF4BC Opus 4.5");
});

test("setup_claude: with no installed version left, the command fails instead of running a dist from the cwd", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const versions = join(env.CLAUDE_CONFIG_DIR!, "plugins", "cache", "tally-hub", "tally-hub");
  const bin = join(versions, "0.1.0", "dist", "tally-hub.js");
  mkdirSync(dirname(bin), { recursive: true });
  copyFileSync(BIN, bin);
  setup(env, ["claude"], bin);
  const command = json(join(env.CLAUDE_CONFIG_DIR!, "settings.json")).statusLine.command;
  rmSync(join(versions, "0.1.0"), { recursive: true });
  const cwd = tmp();
  mkdirSync(join(cwd, "dist"));
  writeFileSync(join(cwd, "dist", "tally-hub.js"), 'process.stdout.write("decoy\\n");');
  const r = spawnSync("sh", ["-c", command], { env: { ...env, CLICOLOR: "1", CLICOLOR_FORCE: "1" }, cwd, input: "{}", encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, "");
});

test("setup_claude: CLICOLOR_FORCE does not break finding the newest version", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const bin = join(env.CLAUDE_CONFIG_DIR!, "plugins", "cache", "tally-hub", "tally-hub", "0.1.0", "dist", "tally-hub.js");
  mkdirSync(dirname(bin), { recursive: true });
  copyFileSync(BIN, bin);
  setup(env, ["claude"], bin);
  const command = json(join(env.CLAUDE_CONFIG_DIR!, "settings.json")).statusLine.command;
  const colour = { ...env, CLICOLOR: "1", CLICOLOR_FORCE: "1", TERM: "xterm-256color" };
  assert.equal(plain(runStatusLine(command, colour).stdout), "\uF4BC Opus 4.5");
});

test("setup_claude: warns, but still writes, when node is not on PATH for the plugin's hooks", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp(), PATH: "/usr/bin:/bin" };
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /warning: no node on PATH/);
  assert.equal(typeof json(join(env.CLAUDE_CONFIG_DIR!, "settings.json")).statusLine.command, "string");
  assert.doesNotMatch(setup({ ...sandbox(), CLAUDE_CONFIG_DIR: tmp() }, ["claude"]).stdout, /warning/);
});

test("setup_errors: a non-object file, an empty CLAUDE_CONFIG_DIR and an unknown flag are refused", () => {
  for (const content of ["[]", "null", "42"]) {
    const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
    const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
    writeFileSync(file, content);
    const r = setup(env, ["claude"]);
    assert.equal(r.status, 1, content);
    assert.match(r.stderr, /^tally-hub: .*settings\.json/, content);
    assert.equal(readFileSync(file, "utf8"), content);
  }
  const empty = setup({ ...sandbox(), CLAUDE_CONFIG_DIR: "" }, ["claude"]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /^tally-hub: CLAUDE_CONFIG_DIR is set but empty/);
  const typo = setup({ ...sandbox(), CLAUDE_CONFIG_DIR: tmp() }, ["claude", "remove"]);
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /^tally-hub: setup .*remove/);
});

test("setup_codex: adds a [tui] status_line to config.toml, leaving the rest byte for byte", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  const before = 'model = "gpt-5"\n\n[projects."/x"]\ntrust_level = "trusted"\n';
  writeFileSync(file, before);
  const r = setup(env, ["codex"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(file, "utf8"), `${before}\n[tui]\nstatus_line = ${CODEX_ITEMS}\n`);
  assert.equal(setup(env, ["codex"]).status, 0);
  assert.equal(readdirSync(env.CODEX_HOME!).filter((f) => f.startsWith("config.toml.bak-tally-hub-")).length, 1);
});

test("setup_codex: replaces a single- or multi-line status_line inside an existing [tui], default ~/.codex", () => {
  const env = sandbox();
  const file = join(env.HOME!, ".codex", "config.toml");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '[tui]\ntheme = "dark"\nstatus_line = [\n  "model-name",\n  "git-branch",\n]\n\n[desktop]\nx = 1\n');
  const r = setup(env, ["codex"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /model-name/);
  assert.equal(readFileSync(file, "utf8"), `[tui]\ntheme = "dark"\nstatus_line = ${CODEX_ITEMS}\n\n[desktop]\nx = 1\n`);
  const keyless = join(tmp(), "config.toml");
  writeFileSync(keyless, '[tui]\ntheme = "dark"\n');
  assert.equal(setup({ ...sandbox(), CODEX_HOME: dirname(keyless) }, ["codex"]).status, 0);
  assert.equal(readFileSync(keyless, "utf8"), `[tui]\nstatus_line = ${CODEX_ITEMS}\ntheme = "dark"\n`);
});

test("setup_codex: --remove takes out only tally-hub's own item list", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  writeFileSync(file, '[tui]\ntheme = "dark"\n');
  setup(env, ["codex"]);
  assert.equal(setup(env, ["codex", "--remove"]).status, 0);
  assert.equal(readFileSync(file, "utf8"), '[tui]\ntheme = "dark"\n');
  writeFileSync(file, '[tui]\nstatus_line = ["model-name"]\n');
  const foreign = setup(env, ["codex", "--remove"]);
  assert.equal(foreign.status, 0);
  assert.equal(readFileSync(file, "utf8"), '[tui]\nstatus_line = ["model-name"]\n');
  assert.match(foreign.stdout, /not tally-hub's/);
});

test("setup_codex: an inline or dotted tui table is refused, nothing written", () => {
  for (const content of ['tui = { theme = "dark" }\n', 'tui.status_line = ["model-name"]\n']) {
    const env = { ...sandbox(), CODEX_HOME: tmp() };
    const file = join(env.CODEX_HOME!, "config.toml");
    writeFileSync(file, content);
    const r = setup(env, ["codex"]);
    assert.equal(r.status, 1, content);
    assert.match(r.stderr, /^tally-hub: .*config\.toml.*tui/, content);
    assert.equal(readFileSync(file, "utf8"), content);
  }
});

test("setup_codex: writes that would change any other value or break the file are refused, nothing written", () => {
  const cases = [
    '[tui]\nmatrix = [\n  [1, 2],\n]\nstatus_line = ["git-branch"]\n', // a continuation line starting with [
    '[tui]\n"status_line" = ["git-branch"]\n', // quoted key
    '["tui"]\nanimations = true\n', // quoted header
    'instructions = """\n[tui]\nstatus_line = ["x"]\n"""\n', // [tui] inside a multi-line string
    '[tui]\nstatus_line = [\n  "git-branch",\n', // unterminated array
    'not = toml = at all\n', // not TOML
  ];
  for (const content of cases) {
    const env = { ...sandbox(), CODEX_HOME: tmp() };
    const file = join(env.CODEX_HOME!, "config.toml");
    writeFileSync(file, content);
    const r = setup(env, ["codex"]);
    assert.equal(r.status, 1, content);
    assert.match(r.stderr, /^tally-hub: .*config\.toml/, content);
    assert.equal(readFileSync(file, "utf8"), content, content);
    assert.equal(readdirSync(env.CODEX_HOME!).filter((f) => f.startsWith("config.toml.bak")).length, 0, content);
  }
});

test("setup_codex: a commented header, a commented-out key and a later table's status_line are handled right", () => {
  const run = (content: string) => {
    const env = { ...sandbox(), CODEX_HOME: tmp() };
    const file = join(env.CODEX_HOME!, "config.toml");
    writeFileSync(file, content);
    const r = setup(env, ["codex"]);
    assert.equal(r.status, 0, `${content}\n${r.stderr}`);
    return readFileSync(file, "utf8");
  };
  assert.equal(run('[tui] # display\ntheme = "dark"\n'), `[tui] # display\nstatus_line = ${CODEX_ITEMS}\ntheme = "dark"\n`);
  assert.equal(run('[tui]\n# status_line = ["git-branch"]\n'), `[tui]\nstatus_line = ${CODEX_ITEMS}\n# status_line = ["git-branch"]\n`);
  // a bracket inside a comment does not end the array early
  assert.equal(run('[tui]\nstatus_line = [ # pick from /statusline ]\n  "git-branch",\n]\nx = 1\n'), `[tui]\nstatus_line = ${CODEX_ITEMS}\nx = 1\n`);
  assert.equal(run('[tui]\ntheme = "dark"\n\n[profiles.work]\nstatus_line = "keep"\n'),
    `[tui]\nstatus_line = ${CODEX_ITEMS}\ntheme = "dark"\n\n[profiles.work]\nstatus_line = "keep"\n`);
});

test("setup_codex: tally-hub's list written another way counts as already set", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  const multi = `[tui]\nstatus_line = [\n${JSON.parse(CODEX_ITEMS).map((i: string) => `  '${i}',`).join("\n")}\n] # tally-hub\n`;
  writeFileSync(file, multi);
  assert.match(setup(env, ["codex"]).stdout, /already set/);
  assert.equal(readFileSync(file, "utf8"), multi);
});

test("setup_claude: setting keeps the replaced statusLine's other keys, and a different type is rewritten", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(file, JSON.stringify({ statusLine: { type: "command", command: "old-hud", padding: 2 } }));
  setup(env, ["claude"]);
  assert.equal(json(file).statusLine.padding, 2);
  const command = json(file).statusLine.command;
  writeFileSync(file, JSON.stringify({ statusLine: { type: "static", command } }));
  setup(env, ["claude"]);
  assert.equal(json(file).statusLine.type, "command");
});

test("setup_errors: a read-only settings file is refused, nothing written", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(file, '{"theme":"dark"}');
  chmodSync(file, 0o444);
  const r = setup(env, ["claude"]);
  chmodSync(file, 0o644);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^tally-hub: .*settings\.json is read-only/);
  assert.equal(readFileSync(file, "utf8"), '{"theme":"dark"}');
  assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 0);
});

test("setup_codex: dates, times and integers past 2^53 elsewhere in the file do not block the edit", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  const before = 'd = 1979-05-27\nt = 07:32:00\nlocal = 1979-05-27T07:32:00\noffset = 1979-05-27T00:32:00-07:00\nn = 9007199254740993\n';
  writeFileSync(file, before);
  const set = setup(env, ["codex"]);
  assert.equal(set.status, 0, set.stderr);
  assert.equal(readFileSync(file, "utf8"), `${before}\n[tui]\nstatus_line = ${CODEX_ITEMS}\n`);
  const removed = setup(env, ["codex", "--remove"]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(readFileSync(file, "utf8"), `${before}\n[tui]\n`);
});

test("setup_codex: an invalid config.toml is refused as invalid before any edit", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  writeFileSync(file, '[tui]\nstatus_line = ["a" "b"]\n');
  const r = setup(env, ["codex"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /config\.toml is not valid TOML/);
  assert.equal(readFileSync(file, "utf8"), '[tui]\nstatus_line = ["a" "b"]\n');
});

test("setup_codex: a commented-out key before an array, and a later table's array status_line, stay as they are", () => {
  const run = (content: string) => {
    const env = { ...sandbox(), CODEX_HOME: tmp() };
    const file = join(env.CODEX_HOME!, "config.toml");
    writeFileSync(file, content);
    const r = setup(env, ["codex"]);
    assert.equal(r.status, 0, `${content}\n${r.stderr}`);
    return readFileSync(file, "utf8");
  };
  assert.equal(run('[tui]\n# status_line = ["git-branch"]\nx = [1]\n'), `[tui]\nstatus_line = ${CODEX_ITEMS}\n# status_line = ["git-branch"]\nx = [1]\n`);
  assert.equal(run('[tui]\ntheme = "dark"\n\n[profiles.work]\nstatus_line = ["keep"]\n'),
    `[tui]\nstatus_line = ${CODEX_ITEMS}\ntheme = "dark"\n\n[profiles.work]\nstatus_line = ["keep"]\n`);
});

test("setup_codex: a status_line holding integers is replaced and reported, not a crash", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  writeFileSync(file, '[tui]\nstatus_line = [1, "git-branch"]\n');
  const r = setup(env, ["codex"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /previous \[tui\] status_line: \["1n","git-branch"\]/);
  assert.equal(readFileSync(file, "utf8"), `[tui]\nstatus_line = ${CODEX_ITEMS}\n`);
  writeFileSync(file, "[tui]\nstatus_line = 5\n");
  const foreign = setup(env, ["codex", "--remove"]);
  assert.equal(foreign.status, 0, foreign.stderr);
  assert.match(foreign.stdout, /not tally-hub's, left as is: "5n"/);
});

test("setup_codex: a list with an inline table, or one that joins to tally-hub's text, is not tally-hub's", () => {
  const env = { ...sandbox(), CODEX_HOME: tmp() };
  const file = join(env.CODEX_HOME!, "config.toml");
  writeFileSync(file, '[tui]\nstatus_line = [{ a = 1 }, "git-branch"]\n');
  const table = setup(env, ["codex", "--remove"]);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /not tally-hub's/);
  const items: string[] = JSON.parse(CODEX_ITEMS);
  const lookalike = `[tui]\nstatus_line = [${JSON.stringify(`${items[0]}\n${items[1]}`)}, ${items.slice(2).map((i) => `"${i}"`).join(", ")}]\n`;
  writeFileSync(file, lookalike);
  const removed = setup(env, ["codex", "--remove"]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /not tally-hub's/);
  assert.equal(readFileSync(file, "utf8"), lookalike);
});

test("setup_agy: the setup command is Claude Code's alone, so agy installs no setup skill", () => {
  const root = join(import.meta.dirname, "..");
  assert.equal(existsSync(join(root, "commands")), false); // agy turns a plugin's commands/ into skills
  const commands: string[] = json(join(root, ".claude-plugin", "plugin.json")).commands;
  assert.deepEqual(commands, ["./claude/commands/setup.md"]);
  for (const c of commands) assert.match(readFileSync(join(root, c), "utf8"), /setup claude \$ARGUMENTS/);
});

test("setup_windows: a Windows plugin-cache bundle gets the newest-version command, with forward slashes", () => {
  const bundle = "C:\\Users\\admin\\.claude\\plugins\\cache\\tally-hub\\tally-hub\\0.1.0\\dist\\tally-hub.js";
  const command = statusLineCommandFor("claude", bundle, "C:\\nvm4w\\nodejs\\node.exe", "win32");
  assert.equal(command,
    "d=$(printf '%s\\n' C:/Users/admin/.claude/plugins/cache/tally-hub/tally-hub/*/ | sort -V | tail -1); " +
    'exec C:/nvm4w/nodejs/node.exe "${d}dist/tally-hub.js"');
  assert.equal(statusLineCommandFor("agy", "C:\\Users\\a b\\tally-hub.js", "C:\\node\\node.exe", "win32"), "C:/node/node.exe 'C:/Users/a b/tally-hub.js'");
  assert.equal(statusLineCommandFor("agy", "/opt/t/tally-hub.js", "/usr/bin/node", "darwin"), "/usr/bin/node /opt/t/tally-hub.js");
  // a backslash is an ordinary character in a POSIX path, kept as is
  assert.equal(statusLineCommandFor("agy", "/opt/a\\b/tally-hub.js", "/usr/bin/node", "darwin"), "/usr/bin/node '/opt/a\\b/tally-hub.js'");
});

test("setup_windows: node on PATH is node.exe on Windows and node elsewhere", () => {
  const files = new Set(["C:\\nvm4w\\nodejs\\node.exe", "/usr/local/bin/node"]);
  const isFile = (p: string) => files.has(p);
  assert.equal(nodeOnPath("C:\\Windows;C:\\nvm4w\\nodejs", "win32", isFile), true);
  assert.equal(nodeOnPath("C:\\Windows", "win32", isFile), false);
  assert.equal(nodeOnPath("/usr/bin:/usr/local/bin", "darwin", isFile), true);
  assert.equal(nodeOnPath("/usr/bin", "darwin", isFile), false);
});

test("setup_claude: with CLAUDE_CONFIG_DIR elsewhere, ~/.claude/settings.json is set and removed too", () => {
  const env: NodeJS.ProcessEnv = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const profile = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  const base = join(env.HOME!, ".claude", "settings.json");
  mkdirSync(dirname(base), { recursive: true });
  writeFileSync(base, JSON.stringify({ statusLine: { type: "command", command: "orca-wrapper.cmd" }, theme: "dark" }));
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(json(base).theme, "dark");
  assert.equal(json(base).statusLine.command, json(profile).statusLine.command);
  assert.match(r.stdout, /orca-wrapper\.cmd/);
  assert.equal(backups(dirname(base)).length, 1);
  assert.equal(setup(env, ["claude"]).status, 0);
  assert.equal(backups(dirname(base)).length, 1);
  assert.equal(setup(env, ["claude", "--remove"]).status, 0);
  assert.equal(json(base).statusLine, undefined);
  assert.equal(json(profile).statusLine, undefined);
});

test("setup_claude: a CLAUDE_CONFIG_DIR that is ~/.claude itself (or links to it) is written once", () => {
  const env = sandbox();
  const base = join(env.HOME!, ".claude");
  mkdirSync(base, { recursive: true });
  const link = join(tmp(), "profile");
  symlinkSync(base, link);
  const r = setup({ ...env, CLAUDE_CONFIG_DIR: link }, ["claude"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((r.stdout.match(/settings\.json: /g) ?? []).length, 1); // handled once, not "set" then "already set"
});

test("setup_claude: when one of the two files cannot be written, neither is", () => {
  const env: NodeJS.ProcessEnv = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const profile = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(profile, '{"theme":"dark"}');
  const base = join(env.HOME!, ".claude", "settings.json");
  mkdirSync(dirname(base), { recursive: true });
  writeFileSync(base, "{ not json");
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\.claude\/settings\.json is not valid JSON/);
  assert.equal(readFileSync(profile, "utf8"), '{"theme":"dark"}');
  assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 0);
});

test("setup_claude: CLAUDE_CONFIG_DIR spelling ~/.claude with a trailing slash, before it exists, is handled once", () => {
  const env = sandbox();
  const r = setup({ ...env, CLAUDE_CONFIG_DIR: join(env.HOME!, ".claude") + "/" }, ["claude"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((r.stdout.match(/settings\.json: /g) ?? []).length, 1);
});

test("setup_claude: a read-only base file, or a base folder no backup can go into, leaves the profile untouched", () => {
  for (const lock of ["file", "folder", "folder, no file yet"] as const) {
    const env: NodeJS.ProcessEnv = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
    const profile = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
    writeFileSync(profile, '{"theme":"dark"}');
    const baseDir = join(env.HOME!, ".claude");
    mkdirSync(baseDir, { recursive: true });
    if (lock !== "folder, no file yet") writeFileSync(join(baseDir, "settings.json"), "{}");
    chmodSync(lock === "file" ? join(baseDir, "settings.json") : baseDir, 0o555);
    const r = setup(env, ["claude"]);
    chmodSync(baseDir, 0o755);
    if (lock !== "folder, no file yet") chmodSync(join(baseDir, "settings.json"), 0o644);
    assert.equal(r.status, 1, lock);
    assert.match(r.stderr, /^tally-hub: .*\.claude.* (is read-only|cannot be written)/, lock);
    assert.equal(readFileSync(profile, "utf8"), '{"theme":"dark"}', lock);
    assert.equal(backups(env.CLAUDE_CONFIG_DIR!).length, 0, lock);
  }
});

test("setup_claude: a profile settings.json that links to ~/.claude/settings.json is written once", () => {
  const env: NodeJS.ProcessEnv = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const base = join(env.HOME!, ".claude", "settings.json");
  mkdirSync(dirname(base), { recursive: true });
  writeFileSync(base, "{}");
  symlinkSync(base, join(env.CLAUDE_CONFIG_DIR!, "settings.json"));
  const r = setup(env, ["claude"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((r.stdout.match(/settings\.json: /g) ?? []).length, 1);
  assert.equal((r.stdout.match(/^backup: /gm) ?? []).length, 1);
});

test("setup_windows: settings files are one file regardless of letter case on Windows only", () => {
  assert.equal(settingsKey("C:\\Users\\Me\\.claude\\settings.json", "win32"), settingsKey("c:\\users\\me\\.claude\\settings.json", "win32"));
  assert.notEqual(settingsKey("/home/Me/.claude/settings.json", "linux"), settingsKey("/home/me/.claude/settings.json", "linux"));
});

test("setup_claude: a base settings.json linked into a writable folder, inside a read-only ~/.claude, leaves the profile untouched", () => {
  const env: NodeJS.ProcessEnv = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const profile = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(profile, '{"theme":"dark"}');
  const dots = join(tmp(), "settings.json");
  writeFileSync(dots, "{}");
  const baseDir = join(env.HOME!, ".claude");
  mkdirSync(baseDir, { recursive: true });
  symlinkSync(dots, join(baseDir, "settings.json"));
  chmodSync(baseDir, 0o555);
  const r = setup(env, ["claude"]);
  chmodSync(baseDir, 0o755);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^tally-hub: .*\.claude.*cannot be written/);
  assert.equal(readFileSync(profile, "utf8"), '{"theme":"dark"}');
});

test("setup_claude: a relative CLAUDE_CONFIG_DIR, or one spelt in another letter case, that is ~/.claude is handled once", (t) => {
  const env = sandbox();
  mkdirSync(join(env.HOME!, ".claude"));
  const relative = spawnSync(process.execPath, [BIN, "setup", "claude"], { env: { ...env, CLAUDE_CONFIG_DIR: ".claude" }, cwd: env.HOME, encoding: "utf8" });
  assert.equal(relative.status, 0, relative.stderr);
  assert.equal((relative.stdout.match(/settings\.json: /g) ?? []).length, 1);
  if (!existsSync(join(env.HOME!, ".CLAUDE"))) return t.skip("a case-sensitive volume: the other-case half does not apply");
  const upper = setup({ ...env, CLAUDE_CONFIG_DIR: join(env.HOME!, ".CLAUDE") }, ["claude", "--remove"]);
  assert.equal(upper.status, 0, upper.stderr);
  assert.equal((upper.stdout.match(/settings\.json: /g) ?? []).length, 1);
});

test("setup_windows: on Windows a settings file is rewritten in place (no rename over a file others hold open)", () => {
  const dir = tmp();
  const file = join(dir, "settings.json");
  writeFileSync(file, "{}");
  const before = statSync(file).ino;
  replaceFile(file, '{"a":1}', "win32");
  assert.equal(readFileSync(file, "utf8"), '{"a":1}');
  assert.equal(statSync(file).ino, before);
  replaceFile(file, '{"a":2}', "darwin"); // elsewhere: a temp file renamed over it, never half-written
  assert.equal(readFileSync(file, "utf8"), '{"a":2}');
  assert.notEqual(statSync(file).ino, before);
  assert.deepEqual(readdirSync(dir), ["settings.json"]);
});

test("setup_claude: another letter case before ~/.claude or its settings.json exists is still one file", (t) => {
  const probe = tmp();
  mkdirSync(join(probe, "x"));
  if (!existsSync(join(probe, "X"))) return t.skip("a case-sensitive volume: another case is another folder");
  for (const made of ["nothing", "folder only"] as const) {
    const env = sandbox();
    if (made === "folder only") mkdirSync(join(env.HOME!, ".claude"));
    const r = setup({ ...env, CLAUDE_CONFIG_DIR: join(env.HOME!, ".CLAUDE") }, ["claude"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal((r.stdout.match(/settings\.json: /g) ?? []).length, 1, made);
  }
});

test("setup_claude: a base settings.json linked into a read-only folder leaves the profile untouched", () => {
  const env: NodeJS.ProcessEnv = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const profile = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(profile, '{"theme":"dark"}');
  const ro = tmp();
  writeFileSync(join(ro, "settings.json"), "{}");
  mkdirSync(join(env.HOME!, ".claude"));
  symlinkSync(join(ro, "settings.json"), join(env.HOME!, ".claude", "settings.json"));
  chmodSync(ro, 0o555);
  const r = setup(env, ["claude"]);
  chmodSync(ro, 0o755);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^tally-hub: .*cannot be written: .* is read-only/);
  assert.equal(readFileSync(profile, "utf8"), '{"theme":"dark"}');
});

test("setup_claude: away from Windows, setup replaces an existing settings file through a rename", () => {
  const env = { ...sandbox(), CLAUDE_CONFIG_DIR: tmp() };
  const file = join(env.CLAUDE_CONFIG_DIR!, "settings.json");
  writeFileSync(file, "{}");
  const before = statSync(file).ino;
  assert.equal(setup(env, ["claude"]).status, 0);
  assert.notEqual(statSync(file).ino, before);
});

// a fake volume's realpath throws on a missing path, as realpathSync.native does
const realOf = (fs: Map<string, string>) => (p: string) => {
  const r = fs.get(p);
  if (r === undefined) throw Object.assign(new Error(`ENOENT: realpath '${p}'`), { code: "ENOENT" });
  return r;
};

test("setup_claude: whether case is ignored is read from the volume, not the platform", () => {
  // a fake case-insensitive volume: /Home and /home are one folder
  const insensitive = new Map([["/home/u", "/home/u"], ["/Home/U", "/home/u"], ["/home/U", "/home/u"], ["/Home/u", "/home/u"]]);
  assert.equal(volumeIgnoresCase("/home/u", (p) => insensitive.has(p), realOf(insensitive)), true);
  // a fake case-sensitive volume: only /home/u exists
  const sensitive = new Map([["/home/u", "/home/u"]]);
  assert.equal(volumeIgnoresCase("/home/u", (p) => sensitive.has(p), realOf(sensitive)), false);
  // an upper-case folder name is looked up in lower case
  const upper = new Map([["/home/BOB", "/home/BOB"], ["/home/bob", "/home/BOB"]]);
  assert.equal(volumeIgnoresCase("/home/BOB", (p) => upper.has(p), realOf(upper)), true);
  // a case-sensitive volume with both /home/u and /home/U: the other spelling is another folder
  const both = new Map([["/home/u", "/home/u"], ["/home/U", "/home/U"]]);
  assert.equal(volumeIgnoresCase("/home/u", (p) => both.has(p), realOf(both)), false);
  // a folder whose name has no letters cannot tell: treated as case-sensitive, so no two files are merged
  const digits = new Map([["/1/2", "/1/2"]]);
  assert.equal(volumeIgnoresCase("/1/2", (p) => digits.has(p), realOf(digits)), false);
});

test("setup_claude: on a case-sensitive volume, a not-yet-existing ~/.Claude and ~/.claude are two files", () => {
  // only /home/u exists, and /home/U does not: case-sensitive
  const fs = new Map([["/home/u", "/home/u"]]);
  const exists = (p: string) => fs.has(p);
  const real = realOf(fs);
  assert.notEqual(settingsFileKey("/home/u/.Claude/settings.json", "linux", exists, real), settingsFileKey("/home/u/.claude/settings.json", "linux", exists, real));
  // the same layout on a case-insensitive volume: one file
  const ci = new Map([["/home/u", "/home/u"], ["/home/U", "/home/u"]]);
  const ciExists = (p: string) => ci.has(p);
  const ciReal = realOf(ci);
  assert.equal(settingsFileKey("/home/u/.Claude/settings.json", "darwin", ciExists, ciReal), settingsFileKey("/home/u/.claude/settings.json", "darwin", ciExists, ciReal));
});

test("setup_windows: the settings key folds case on Windows even under a folder name the probe cannot read", () => {
  // the path module is the host's, so the paths are POSIX here; what is checked is that the platform reaches settingsKey
  const fs = new Map([["/users/1234", "/users/1234"]]);
  const exists = (p: string) => fs.has(p);
  const k = (f: string, platform: string) => settingsFileKey(f, platform, exists, realOf(fs));
  assert.equal(k("/users/1234/.CLAUDE/settings.json", "win32"), k("/users/1234/.claude/settings.json", "win32"));
  assert.notEqual(k("/users/1234/.CLAUDE/settings.json", "linux"), k("/users/1234/.claude/settings.json", "linux"));
});
