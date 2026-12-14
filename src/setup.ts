import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** POSIX shell quoting; a plain path stays bare. */
const sh = (s: string) => (/^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The statusLine command for a host. Hosts run it through a shell. Run from Claude Code's plugin cache
 * (<cache>/<marketplace>/<plugin>/<version>/dist/tally-hub.js), it picks the newest installed version at
 * every redraw, so a plugin update needs no new setup; run from anywhere else, it runs this bundle.
 */
function statusLineCommand(host: "claude" | "agy"): string {
  const bundle = fileURLToPath(import.meta.url);
  const node = process.execPath;
  const cached = host === "claude" ? bundle.match(/^(.*\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\/dist\/tally-hub\.js$/) : null;
  if (!cached) return `${sh(node)} ${sh(bundle)}`;
  return `d=$(ls -d ${sh(cached[1])}/*/ | sort -V | tail -1) && exec ${sh(node)} "\${d}dist/tally-hub.js"`;
}

const ours = (command: unknown) => typeof command === "string" && command.includes("tally-hub.js");

const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

/** spec setup_claude / setup_agy / setup_remove / setup_errors: `tally-hub setup claude|agy [--remove]`. */
export function runSetup(args: string[], fail: (reason: string) => never): void {
  const [host, ...flags] = args;
  if (host !== "claude" && host !== "agy") fail(`setup takes "claude" or "agy", got ${JSON.stringify(host)}`);
  const remove = flags.includes("--remove");
  const file =
    host === "claude"
      ? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json")
      : join(homedir(), ".gemini", "antigravity-cli", "settings.json");

  let text: string | undefined;
  let settings: Record<string, any> = {};
  if (existsSync(file)) {
    text = readFileSync(file, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      fail(`${file} is not valid JSON (${(e as Error).message}); nothing was written`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) fail(`${file} is not a JSON object; nothing was written`);
    settings = parsed as Record<string, any>;
  }

  const previous = settings.statusLine?.command;
  if (remove) {
    if (previous === undefined) return void console.log(`${file}: no statusLine to remove`);
    if (!ours(previous)) return void console.log(`${file}: the statusLine is not tally-hub's, left as is: ${previous}`);
    delete settings.statusLine;
  } else {
    settings.statusLine = { type: "command", command: statusLineCommand(host) };
  }

  const next = JSON.stringify(settings, null, 2) + "\n";
  if (next === text) return void console.log(`${file}: already set, nothing changed`);
  if (text !== undefined) {
    const backup = `${file}.bak-tally-hub-${stamp()}`;
    copyFileSync(file, backup);
    console.log(`backup: ${backup}`);
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, next);
  renameSync(tmp, file);
  console.log(`previous statusLine: ${previous ?? "none"}`);
  console.log(remove ? `${file}: statusLine removed` : `${file}: statusLine set to ${settings.statusLine.command}`);
}
