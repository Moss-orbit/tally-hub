import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readGit } from "./git.ts";
import { render, workspaceDir } from "./render.ts";
import { readAgyUsage } from "./agydb.ts";
import { runSetup } from "./setup.ts";

type Json = any;

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const HOOK_STATE: Record<string, string> = {
  UserPromptSubmit: "Working",
  PreToolUse: "Tool",
  PostToolUse: "Working",
  PostToolUseFailure: "Working",
  Stop: "Idle",
  Interrupt: "Idle", // Stop does not fire when the user interrupts
  StopFailure: "Idle", // nor when the turn ends on an API error
};
const SAFE_ID = /^[A-Za-z0-9_-]+$/; // ids become file names

function fail(reason: string): never {
  process.stderr.write(`tally-hub: ${reason}\n`);
  process.exit(1);
}

function readStdinObject(what: string): Json {
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch (e) {
    fail(`stdin is not a ${what}: ${(e as Error).message}`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    fail(`stdin is not a ${what}: expected a JSON object`);
  }
  return payload;
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/**
 * spec side_files: an optional local file that is missing gives no segment; one that exists but
 * cannot be read or parsed gives no segment and a line on stderr. The status line itself survives.
 */
function optional<T>(what: string, read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch (e) {
    if (isMissing(e)) return undefined;
    process.stderr.write(`tally-hub: skipping ${what}: ${(e as Error).message}\n`);
    return undefined;
  }
}

const stateFile = (sessionId: string) =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "tally-hub", "state", sessionId);

function claudeConfig(): unknown {
  const path = join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json");
  return optional(".claude.json", () => JSON.parse(readFileSync(path, "utf8"))); // fs errors carry the path
}

function transcriptTail(path: string): string | undefined {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, size - length);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const agyDbPath = (conversationId: string) => join(homedir(), ".gemini", "antigravity-cli", "conversations", `${conversationId}.db`);

function agyStartedAt(conversationId: string): Date | undefined {
  const st = statSync(agyDbPath(conversationId));
  // birthtime is 0 on file systems that do not record it
  return st.birthtimeMs > 0 ? st.birthtime : undefined;
}

function runHook(): void {
  const input = readStdinObject("hook payload");
  const event = input.hook_event_name;
  if (typeof event !== "string" || !Object.hasOwn(HOOK_STATE, event)) return; // other events leave the state as is
  const state = HOOK_STATE[event];
  const id = input.session_id;
  if (typeof id !== "string" || !SAFE_ID.test(id)) fail(`hook: unusable session_id ${JSON.stringify(id)}`);
  const file = stateFile(id);
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, state);
  renameSync(tmp, file); // concurrent hooks of one session: the last rename wins, no torn reads
}

function runStatusline(icons: boolean): void {
  const p = readStdinObject("statusLine payload");
  const dir = workspaceDir(p);
  const id = (v: unknown) => (typeof v === "string" && SAFE_ID.test(v) ? v : undefined);
  const isAgy = p.product === "antigravity";
  const sessionId = id(p.session_id);
  const conversationId = id(p.conversation_id);
  const out = render(p, {
    now: new Date(),
    git: dir === undefined ? null : readGit(dir),
    icons,
    claudeConfig: isAgy ? undefined : claudeConfig(),
    state: !isAgy && sessionId ? optional("hook state", () => readFileSync(stateFile(sessionId), "utf8").trim()) : undefined,
    agyStartedAt: isAgy && conversationId ? optional("agy conversation database", () => agyStartedAt(conversationId)) : undefined,
    agyUsage: isAgy && conversationId ? optional("agy conversation database", () => readAgyUsage(agyDbPath(conversationId))) : undefined,
    transcriptTail:
      !isAgy && typeof p.transcript_path === "string" ? optional("transcript", () => transcriptTail(p.transcript_path)) : undefined,
  });
  process.stdout.write(out + "\n");
}

const args = process.argv.slice(2);
if (args[0] === "hook") runHook();
else if (args[0] === "setup") runSetup(args.slice(1), fail);
else runStatusline(!args.includes("--no-icons"));
