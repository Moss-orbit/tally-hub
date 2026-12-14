import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { render, type Git } from "./render.ts";

function readGit(cwd: string): Git {
  let out: string;
  try {
    out = execFileSync("git", ["status", "--porcelain=v2", "--branch"], {
      cwd,
      encoding: "utf8",
      timeout: 300,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null; // not a repo, git missing, or too slow: the branch segment is omitted (spec: no_git)
  }
  const lines = out.split("\n").filter(Boolean);
  const head = lines.find((l) => l.startsWith("# branch.head "))?.slice("# branch.head ".length);
  if (!head) return null;
  return { branch: head, dirty: lines.some((l) => !l.startsWith("#")) };
}

const input = readFileSync(0, "utf8");
function fail(reason: string): never {
  process.stderr.write(`tally-hub: stdin is not a statusLine payload: ${reason}\n`);
  process.exit(1);
}
let payload: any;
try {
  payload = JSON.parse(input);
} catch (e) {
  fail((e as Error).message);
}
if (typeof payload !== "object" || payload === null || Array.isArray(payload)) fail("expected a JSON object");
const cwd = payload?.workspace?.current_dir ?? payload?.cwd ?? process.cwd();
process.stdout.write(render(payload, { now: new Date(), git: readGit(cwd), icons: true }) + "\n");
