import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readGit } from "./git.ts";
import { render, workspaceDir } from "./render.ts";

type Json = any;

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const HOOK_STATE: Record<string, string> = {
  UserPromptSubmit: "Working",
  PreToolUse: "Tool",
  PostToolUse: "Working",
  Stop: "Idle",
};
const SAFE_ID = /^[A-Za-z0-9_-]+$/; // ids become file names

function fail(reason: string): never {
  process.stderr.write(`tally-hub: ${reason}\n`);
  process.exit(1);
}

function readStdinObject(): Json {
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch (e) {
    fail(`stdin is not a statusLine payload: ${(e as Error).message}`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    fail("stdin is not a statusLine payload: expected a JSON object");
  }
  return payload;
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw e;
  }
}

const stateFile = (sessionId: string) =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "tally-hub", "state", sessionId);

function claudeConfig(): unknown {
  const text = readIfExists(join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json"));
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // Claude Code rewrites this file often; a half-written copy just means no plan this frame
  }
}

function transcriptTail(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw e;
  }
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

function agyStartedAt(conversationId: string): Date | undefined {
  const db = join(homedir(), ".gemini", "antigravity-cli", "conversations", `${conversationId}.db`);
  const st = statSync(db, { throwIfNoEntry: false });
  // birthtime is 0 on file systems that do not record it
  return st && st.birthtimeMs > 0 ? st.birthtime : undefined;
}

function runHook(): void {
  const input = readStdinObject();
  const state = HOOK_STATE[input.hook_event_name];
  if (!state) return;
  const id = input.session_id;
  if (typeof id !== "string" || !SAFE_ID.test(id)) fail(`hook: unusable session_id ${JSON.stringify(id)}`);
  const file = stateFile(id);
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, state);
  renameSync(tmp, file); // concurrent hooks of one session: the last rename wins, no torn reads
}

function runStatusline(icons: boolean): void {
  const p = readStdinObject();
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
    state: !isAgy && sessionId ? readIfExists(stateFile(sessionId))?.trim() : undefined,
    agyStartedAt: isAgy && conversationId ? agyStartedAt(conversationId) : undefined,
    transcriptTail: !isAgy && typeof p.transcript_path === "string" ? transcriptTail(p.transcript_path) : undefined,
  });
  process.stdout.write(out + "\n");
}

const args = process.argv.slice(2);
if (args[0] === "hook") runHook();
else runStatusline(!args.includes("--no-icons"));
