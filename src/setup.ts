import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";

type Fail = (reason: string) => never;

/** spec setup_codex: Codex's built-in status line items closest to tally-hub's order (no plan or duration item). */
export const CODEX_ITEMS = [
  "model-with-reasoning",
  "current-dir",
  "git-branch",
  "run-state",
  "estimated-thread-cost",
  "context-used",
  "five-hour-limit",
  "weekly-limit",
  "used-tokens",
];

/** POSIX shell quoting; a plain path stays bare. */
const sh = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The statusLine command for Claude Code or agy; both run it through a shell. Run from Claude Code's plugin
 * cache (<cache>/<marketplace>/<plugin>/<version>/dist/tally-hub.js), it picks the newest installed version at
 * every redraw, so a plugin update needs no new setup, and fails when none is left; run from anywhere else,
 * it runs this bundle. The folders are listed by the shell's glob, not ls, so ls colour settings cannot leak in;
 * with no version left the glob stays literal, so node fails on that path rather than on one in the cwd.
 */
function statusLineCommand(host: "claude" | "agy"): string {
  const bundle = fileURLToPath(import.meta.url);
  const node = process.execPath;
  const cached = host === "claude" ? bundle.match(/^(.*\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\/dist\/tally-hub\.js$/) : null;
  if (!cached) return `${sh(node)} ${sh(bundle)}`;
  return (
    `d=$(printf '%s\\n' ${sh(cached[1])}/*/ | sort -V | tail -1); ` +
    `exec ${sh(node)} "\${d}dist/tally-hub.js"`
  );
}

const ours = (command: unknown) => typeof command === "string" && command.includes("tally-hub.js");

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").replace(".", "-").slice(0, 19);

/** Backs up, then writes through a symlink to its target, keeping the file's mode; a read-only file is refused. */
function save(file: string, existed: boolean, next: string, fail: Fail): void {
  if (!existed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, next);
    return;
  }
  const target = realpathSync(file);
  try {
    accessSync(target, constants.W_OK);
  } catch {
    fail(`${file} is read-only; nothing was written`);
  }
  const backup = `${file}.bak-tally-hub-${stamp()}`;
  copyFileSync(target, backup, constants.COPYFILE_EXCL); // never replace an earlier backup
  console.log(`backup: ${backup}`);
  const mode = statSync(target).mode & 0o777;
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, next);
  chmodSync(tmp, mode);
  renameSync(tmp, target);
}

function configDir(variable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME", fallback: string, fail: Fail): string {
  const value = process.env[variable];
  if (value === "") fail(`${variable} is set but empty; set it to a folder or unset it`);
  return value ?? fallback;
}

/** spec setup_claude / setup_agy / setup_remove / setup_errors: the statusLine in a JSON settings file. */
function setupJson(host: "claude" | "agy", remove: boolean, fail: Fail): void {
  const file =
    host === "claude"
      ? join(configDir("CLAUDE_CONFIG_DIR", join(homedir(), ".claude"), fail), "settings.json")
      : join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  const existed = existsSync(file);
  let settings: Record<string, any> = {};
  if (existed) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      fail(`${file} is not valid JSON (${(e as Error).message}); nothing was written`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) fail(`${file} is not a JSON object; nothing was written`);
    settings = parsed as Record<string, any>;
  }
  const current = settings.statusLine;
  const previous = current?.command;
  if (remove) {
    if (previous === undefined) return void console.log(`${file}: no statusLine to remove`);
    if (!ours(previous)) return void console.log(`${file}: the statusLine is not tally-hub's, left as is: ${previous}`);
    delete settings.statusLine;
  } else {
    const command = statusLineCommand(host);
    if (current?.type === "command" && previous === command) return void console.log(`${file}: already set, nothing changed`);
    // other statusLine keys (padding, refreshInterval) stay
    const kept = typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
    settings.statusLine = { ...kept, type: "command", command };
  }
  save(file, existed, JSON.stringify(settings, null, 2) + "\n", fail);
  console.log(`previous statusLine: ${previous ?? "none"}`);
  console.log(remove ? `${file}: statusLine removed` : `${file}: statusLine set to ${settings.statusLine.command}`);
}

/** Integers as BigInt, so a 64-bit integer Codex accepts is read exactly rather than refused. */
const toml = (text: string): Record<string, any> => parseToml(text, { integersAsBigInt: true });

/**
 * JSON with object keys sorted, so two parsed TOML documents compare by meaning, not key order. Dates arrive
 * as their toJSON() text; BigInts are spelled out.
 */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    typeof x === "bigint"
      ? `${x}n`
      : x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]]))
        : x,
  );

/**
 * spec setup_codex: `status_line` in config.toml's [tui] table. The edit is made line by line, so every other
 * byte stays, then checked with a TOML parser: the edited file must parse and differ from the original in
 * tui.status_line alone. Anything else (an odd layout the line edit misread) is refused, nothing written.
 */
function setupCodex(remove: boolean, fail: Fail): void {
  const file = join(configDir("CODEX_HOME", join(homedir(), ".codex"), fail), "config.toml");
  const existed = existsSync(file);
  const text = existed ? readFileSync(file, "utf8") : "";
  let before: Record<string, any>;
  try {
    before = toml(text);
  } catch (e) {
    fail(`${file} is not valid TOML (${(e as Error).message.split("\n")[0]}); nothing was written`);
  }
  const currentList: unknown = before.tui?.status_line;
  const mine = canon(currentList) === canon(CODEX_ITEMS); // canon, not join: items may be tables or hold newlines
  const shown = currentList === undefined ? "none" : canon(currentList); // canon: integers are BigInt
  if (remove && currentList === undefined) return void console.log(`${file}: no [tui] status_line to remove`);
  if (remove && !mine) return void console.log(`${file}: the [tui] status_line is not tally-hub's, left as is: ${shown}`);
  if (!remove && mine) return void console.log(`${file}: already set, nothing changed`);

  const lines = text.split("\n");
  const header = lines.findIndex((l) => /^\s*\[\s*tui\s*\]\s*(#.*)?$/.test(l));
  let start = -1;
  let end = -1;
  if (header >= 0) {
    const next = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l));
    const stop = next < 0 ? lines.length : next;
    start = lines.findIndex((l, i) => i > header && i < stop && /^\s*status_line\s*=/.test(l));
    if (start >= 0) end = lines.findIndex((l, i) => i >= start && l.replace(/#.*/, "").includes("]"));
  }
  const line = `status_line = [${CODEX_ITEMS.map((i) => `"${i}"`).join(", ")}]`;
  let next: string;
  if (start >= 0 && end >= 0) {
    next = [...lines.slice(0, start), ...(remove ? [] : [line]), ...lines.slice(end + 1)].join("\n");
  } else if (header >= 0) {
    next = [...lines.slice(0, header + 1), line, ...lines.slice(header + 1)].join("\n");
  } else {
    const base = text === "" || text.endsWith("\n") ? text : `${text}\n`;
    next = `${base}${base === "" ? "" : "\n"}[tui]\n${line}\n`;
  }

  // a second parse, not structuredClone: cloning turns smol-toml's dates into plain Dates that print differently
  const expected = toml(text);
  if (remove) delete expected.tui.status_line;
  else expected.tui = { ...(expected.tui ?? {}), status_line: CODEX_ITEMS };
  let after: unknown;
  try {
    after = toml(next);
  } catch {
    after = undefined;
  }
  if (after === undefined || canon(after) !== canon(expected)) {
    fail(`${file}: could not change [tui] status_line without breaking or changing anything else; set it by hand, nothing was written`);
  }
  save(file, existed, next, fail);
  console.log(`previous [tui] status_line: ${shown}`);
  console.log(remove ? `${file}: [tui] status_line removed` : `${file}: [tui] ${line}`);
}

/** spec setup_*: `tally-hub setup claude|agy|codex [--remove]`. */
export function runSetup(args: string[], fail: Fail): void {
  const [host, ...flags] = args;
  if (host !== "claude" && host !== "agy" && host !== "codex") fail(`setup takes "claude", "agy" or "codex", got ${JSON.stringify(host)}`);
  const unknown = flags.find((f) => f !== "--remove");
  if (unknown !== undefined) fail(`setup ${host}: unknown argument ${JSON.stringify(unknown)} (only --remove)`);
  const remove = flags.includes("--remove");
  if (host === "codex") return setupCodex(remove, fail);
  if (host === "claude" && !remove && !(process.env.PATH ?? "").split(delimiter).some((d) => d !== "" && existsSync(join(d, "node")))) {
    // spec setup_claude: the plugin's hooks start `node` from Claude Code's PATH
    console.log("warning: no node on PATH; the plugin's hooks need node on the PATH Claude Code starts with");
  }
  setupJson(host, remove, fail);
}

// stubs: replaced in the next commit
export function statusLineCommandFor(host: "claude" | "agy", bundle: string, node: string, _platform: string): string {
  return `${bundle}${host}${node}`;
}
export function nodeOnPath(_pathEnv: string, _platform: string, _isFile: (p: string) => boolean): boolean {
  return false;
}
