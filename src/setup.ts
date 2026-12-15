import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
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
const sh = (s: string) => (/^[\w./:-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The statusLine command for Claude Code or agy; both run it through a shell. Run from Claude Code's plugin
 * cache (<cache>/<marketplace>/<plugin>/<version>/dist/tally-hub.js), it picks the newest installed version at
 * every redraw, so a plugin update needs no new setup, and fails when none is left; run from anywhere else,
 * it runs this bundle. The folders are listed by the shell's glob, not ls, so ls colour settings cannot leak in;
 * with no version left the glob stays literal, so node fails on that path rather than on one in the cwd.
 */
export function statusLineCommandFor(host: "claude" | "agy", bundle: string, node: string, platform: string): string {
  // spec setup_windows: Claude Code runs it through Git Bash on Windows, which takes C:/… paths
  const slash = (p: string) => (platform === "win32" ? p.replace(/\\/g, "/") : p);
  bundle = slash(bundle);
  node = slash(node);
  const cached = host === "claude" ? bundle.match(/^(.*\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\/dist\/tally-hub\.js$/) : null;
  if (!cached) return `${sh(node)} ${sh(bundle)}`;
  return (
    `d=$(printf '%s\\n' ${sh(cached[1])}/*/ | sort -V | tail -1); ` +
    `exec ${sh(node)} "\${d}dist/tally-hub.js"`
  );
}

const statusLineCommand = (host: "claude" | "agy") =>
  statusLineCommandFor(host, fileURLToPath(import.meta.url), process.execPath, process.platform);

/** spec setup_claude / setup_windows: whether a `node` the plugin's hooks can start is on this PATH. */
export function nodeOnPath(pathEnv: string, platform: string, isFile: (p: string) => boolean): boolean {
  const sep = platform === "win32" ? ";" : ":";
  const name = platform === "win32" ? "node.exe" : "node";
  const joinP = platform === "win32" ? win32.join : posix.join;
  return pathEnv.split(sep).some((d) => d !== "" && isFile(joinP(d, name)));
}

const ours = (command: unknown) => typeof command === "string" && command.includes("tally-hub.js");

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").replace(".", "-").slice(0, 19);

/**
 * The file (when it exists) and the folders that take its backup, temp file or creation must be writable;
 * checked for every file before any is written.
 */
function writable(file: string, fail: Fail): void {
  if (existsSync(file)) {
    try {
      accessSync(realpathSync(file), constants.W_OK);
    } catch {
      fail(`${file} is read-only; nothing was written`);
    }
  }
  // the backup goes next to the file as named, the temp file next to its target (they differ for a link)
  const dirs = existsSync(file) ? [dirname(file), dirname(realpathSync(file))] : [dirname(file)];
  for (let dir of dirs) {
    while (!existsSync(dir)) dir = dirname(dir);
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      fail(`${file} cannot be written: ${dir} is read-only; nothing was written`);
    }
  }
}

/**
 * spec setup_claude: whether the volume holding `dir` (an existing folder) ignores letter case, found by
 * looking up `dir` with its last name in the other case. A name without letters cannot tell; it counts as
 * case-sensitive, so two files are never merged (at worst one is handled twice).
 */
export function volumeIgnoresCase(dir: string, exists: (p: string) => boolean, real: (p: string) => string): boolean {
  const name = basename(dir);
  const other = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
  if (other === name) return false;
  const flipped = join(dirname(dir), other);
  return exists(flipped) && real(flipped) === real(dir);
}

/**
 * spec setup_claude: the key under which two settings paths are one file. `real` is realpathSync.native, which
 * returns the case on disk, so ~/.Claude on a case-insensitive volume is ~/.claude; the part that does not exist
 * yet has no case on disk and is compared without case only where the volume ignores case.
 */
export function settingsFileKey(f: string, platform: string, exists: (p: string) => boolean, real: (p: string) => string): string {
  let dir = resolve(dirname(f));
  while (!exists(dir) && dirname(dir) !== dir) dir = dirname(dir);
  const tail = resolve(f).slice(dir.length);
  const full = exists(f) ? real(f) : join(real(dir), volumeIgnoresCase(dir, exists, real) ? tail.toLowerCase() : tail);
  return settingsKey(full, platform);
}

/** spec setup_windows: the last step of settingsFileKey: Windows paths compare without case (links and spellings are settingsFileKey's). */
export function settingsKey(file: string, platform: string): string {
  return platform === "win32" ? file.toLowerCase() : file;
}

/** Backs up, then writes through a symlink to its target, keeping the file's mode; a read-only file is refused. */
function save(file: string, existed: boolean, next: string, fail: Fail): void {
  if (!existed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, next);
    return;
  }
  writable(file, fail);
  const target = realpathSync(file);
  const backup = `${file}.bak-tally-hub-${stamp()}`;
  copyFileSync(target, backup, constants.COPYFILE_EXCL); // never replace an earlier backup
  console.log(`backup: ${backup}`);
  replaceFile(target, next, process.platform);
}

/**
 * spec setup_windows: a temp file renamed over the target, so it is never half-written; on Windows the target
 * is rewritten in place instead, since a rename over a file another process holds open fails there (EPERM)
 * and Claude Code and Orca watch settings files. The backup is already taken.
 */
export function replaceFile(target: string, text: string, platform: string): void {
  if (platform === "win32") return writeFileSync(target, text);
  const mode = statSync(target).mode & 0o777;
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  chmodSync(tmp, mode);
  renameSync(tmp, target);
}

function configDir(variable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME", fallback: string, fail: Fail): string {
  const value = process.env[variable];
  if (value === "") fail(`${variable} is set but empty; set it to a folder or unset it`);
  return value ?? fallback;
}

/** spec setup_claude / setup_agy / setup_remove / setup_errors: the statusLine in a JSON settings file. */
type Plan = { file: string; existed: boolean; next?: string; notes: string[] };

/** Checks one settings file and works out its new text; writes nothing, so several files can be checked first. */
function planJson(host: "claude" | "agy", file: string, remove: boolean, fail: Fail): Plan {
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
  const none = (note: string): Plan => ({ file, existed, notes: [`${file}: ${note}`] });
  if (remove) {
    if (previous === undefined) return none("no statusLine to remove");
    if (!ours(previous)) return none(`the statusLine is not tally-hub's, left as is: ${previous}`);
    delete settings.statusLine;
  } else {
    const command = statusLineCommand(host);
    if (current?.type === "command" && previous === command) return none("already set, nothing changed");
    // other statusLine keys (padding, refreshInterval) stay
    const kept = typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
    settings.statusLine = { ...kept, type: "command", command };
  }
  writable(file, fail);
  return {
    file,
    existed,
    next: JSON.stringify(settings, null, 2) + "\n",
    notes: [
      `previous statusLine: ${previous ?? "none"}`,
      remove ? `${file}: statusLine removed` : `${file}: statusLine set to ${settings.statusLine.command}`,
    ],
  };
}

function applyPlans(plans: Plan[], fail: Fail): void {
  for (const plan of plans) {
    if (plan.next !== undefined) save(plan.file, plan.existed, plan.next, fail);
    for (const note of plan.notes) console.log(note);
  }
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
  if (host === "agy") return applyPlans([planJson(host, join(homedir(), ".gemini", "antigravity-cli", "settings.json"), remove, fail)], fail);
  if (!remove && !nodeOnPath(process.env.PATH ?? "", process.platform, (p) => existsSync(p))) {
    // spec setup_claude: the plugin's hooks start `node` from Claude Code's PATH
    console.log("warning: no node on PATH; the plugin's hooks need node on the PATH Claude Code starts with");
  }
  // spec setup_claude: with CLAUDE_CONFIG_DIR elsewhere (an Orca profile), ~/.claude/settings.json is written too:
  // Orca rebuilds its profiles from it, and installs its own status line there the first time it has none
  const home = join(homedir(), ".claude");
  const dirs = [configDir("CLAUDE_CONFIG_DIR", home, fail), home];
  // one settings file spelt two ways (a linked folder or file, a trailing slash, a relative path, letter case) is one file
  const key = (f: string) => settingsFileKey(f, process.platform, existsSync, (p) => realpathSync.native(p));
  const files = dirs.map((d) => join(d, "settings.json")).filter((f, i, all) => i === 0 || key(f) !== key(all[0]));
  // every file is checked before any is written, so a failure leaves none half-changed
  applyPlans(files.map((f) => planJson(host, f, remove, fail)), fail);
}





