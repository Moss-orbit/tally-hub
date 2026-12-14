import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";
import type { Git } from "./render.ts";

/**
 * Absolute path of `name`.exe in a Windows PATH. Windows process creation looks in the current
 * directory first, which is the user's workspace here, so a bare "git" could run a repo's git.exe.
 */
export function findOnPath(name: string, pathEnv: string, isFile: (p: string) => boolean): string | undefined {
  for (const entry of pathEnv.split(";")) {
    const dir = entry.replace(/^"(.*)"$/, "$1"); // installers may quote entries with spaces
    if (!win32.isAbsolute(dir)) continue; // an empty or relative entry means the workspace
    const candidate = win32.join(dir, `${name}.exe`);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

const isFile = (p: string) => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

export function readGit(cwd: string): Git {
  const git = process.platform === "win32" ? findOnPath("git", process.env.PATH ?? "", isFile) : "git";
  if (!git) return null;
  let out: string;
  try {
    out = execFileSync(git, ["status", "--porcelain=v2", "--branch"], {
      cwd,
      encoding: "utf8",
      timeout: 300,
      killSignal: "SIGKILL", // a git that ignores SIGTERM would otherwise hold the status line until it exits
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, // never refresh the index under a concurrent commit
    });
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { status?: number | null; signal?: string | null };
    // spec no_git / git_safety: git missing (or cwd gone), too slow, refusing (not a repo, dubious
    // ownership), or killed by a signal (a crash; Windows reports the same as an exit code). Node also
    // kills git itself on other errors (ENOBUFS past maxBuffer), so a signal counts only with no code.
    if (err.code === "ENOENT" || err.code === "ETIMEDOUT") return null;
    if (err.code === undefined && ((typeof err.status === "number" && err.status !== 0) || err.signal)) return null;
    throw e;
  }
  const lines = out.split("\n").filter(Boolean);
  const head = lines.find((l) => l.startsWith("# branch.head "))?.slice("# branch.head ".length);
  if (!head) return null;
  return { branch: head, dirty: lines.some((l) => !l.startsWith("#")) };
}
