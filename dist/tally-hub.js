// src/main.ts
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// src/render.ts
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
var str = (v) => typeof v === "string" && v !== "" ? v : void 0;
function fromClaude(p) {
  const ccWindow = (w) => {
    const usedPct = num(w?.used_percentage);
    if (usedPct === void 0) return void 0;
    const reset = num(w?.resets_at);
    return { usedPct, resetAt: reset === void 0 ? void 0 : new Date(reset * 1e3) };
  };
  return {
    model: str(p.model?.display_name),
    dir: str(p.workspace?.current_dir) ?? str(p.cwd),
    cost: num(p.cost?.total_cost_usd),
    context: contextOf(p),
    fiveHour: ccWindow(p.rate_limits?.five_hour),
    weekly: ccWindow(p.rate_limits?.seven_day)
  };
}
function fromAgy(p) {
  const model = str(p.model?.display_name);
  const family = model && /^gemini/i.test(model) ? "gemini" : "3p";
  const agyWindow = (w) => {
    const left = num(w?.remaining_fraction);
    if (left === void 0) return void 0;
    const reset = str(w?.reset_time);
    return { usedPct: (1 - left) * 100, resetAt: reset === void 0 ? void 0 : new Date(reset) };
  };
  const state = str(p.agent_state);
  return {
    model,
    plan: str(p.plan_tier)?.replace(/^Google AI /, ""),
    state: state && state[0].toUpperCase() + state.slice(1),
    dir: str(p.workspace?.current_dir) ?? str(p.cwd),
    context: contextOf(p),
    fiveHour: agyWindow(p.quota?.[`${family}-5h`]),
    weekly: agyWindow(p.quota?.[`${family}-weekly`])
  };
}
var shortModel = (name) => name.replace(/^(Gemini|Claude) /, "").replace(/\((.*)\)/, "$1");
function contextOf(p) {
  const usedPct = num(p.context_window?.used_percentage);
  if (usedPct === void 0) return void 0;
  return { usedPct, size: num(p.context_window?.context_window_size) };
}
var basename = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
function tokens(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}
function bar(pct2) {
  const filled = Math.max(0, Math.min(10, Math.round(pct2 / 10)));
  const color = pct2 >= 90 ? 31 : pct2 >= 70 ? 33 : 32;
  return `\x1B[${color}m${"\u2588".repeat(filled)}${"\u2591".repeat(10 - filled)}\x1B[0m`;
}
function countdown(resetAt, now) {
  const s = Math.floor((resetAt.getTime() - now.getTime()) / 1e3);
  if (s <= 0) return void 0;
  const d = Math.floor(s / 86400);
  const h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
var pct = (n) => `${Math.round(n)}%`;
function windowText(w, now) {
  const left = w.resetAt && countdown(w.resetAt, now);
  return `${bar(w.usedPct)} ${pct(w.usedPct)}${left ? ` (\u21BB ${left})` : ""}`;
}
function render(payload2, env) {
  const p = payload2;
  const hud = p.product === "antigravity" ? fromAgy(p) : fromClaude(p);
  const identity = [];
  const head = [hud.model && shortModel(hud.model), hud.plan].filter(Boolean).join(" | ");
  if (head) identity.push(head);
  if (hud.dir) identity.push(basename(hud.dir));
  if (env.git) identity.push(env.git.branch + (env.git.dirty ? "*" : ""));
  if (hud.state) identity.push(hud.state);
  if (hud.cost !== void 0) identity.push(`$${hud.cost.toFixed(2)}`);
  const usage = [];
  if (hud.context) {
    const { usedPct, size } = hud.context;
    const amounts = size === void 0 ? "" : ` (${tokens(usedPct / 100 * size)}/${tokens(size)})`;
    usage.push(`Context ${bar(usedPct)} ${pct(usedPct)}${amounts}`);
  }
  const quota = [hud.fiveHour, hud.weekly].filter((w) => w !== void 0);
  if (quota.length) usage.push(`Usage ${quota.map((w) => windowText(w, env.now)).join(" | ")}`);
  return [identity.join(" \u2502 "), usage.join(" \u2502 ")].filter(Boolean).join("\n");
}

// src/main.ts
function readGit(cwd2) {
  let out;
  try {
    out = execFileSync("git", ["status", "--porcelain=v2", "--branch"], {
      cwd: cwd2,
      encoding: "utf8",
      timeout: 300,
      stdio: ["ignore", "pipe", "ignore"]
    });
  } catch {
    return null;
  }
  const lines = out.split("\n").filter(Boolean);
  const head = lines.find((l) => l.startsWith("# branch.head "))?.slice("# branch.head ".length);
  if (!head) return null;
  return { branch: head, dirty: lines.some((l) => !l.startsWith("#")) };
}
var input = readFileSync(0, "utf8");
function fail(reason) {
  process.stderr.write(`tally-hub: stdin is not a statusLine payload: ${reason}
`);
  process.exit(1);
}
var payload;
try {
  payload = JSON.parse(input);
} catch (e) {
  fail(e.message);
}
if (typeof payload !== "object" || payload === null || Array.isArray(payload)) fail("expected a JSON object");
var cwd = payload?.workspace?.current_dir ?? payload?.cwd ?? process.cwd();
process.stdout.write(render(payload, { now: /* @__PURE__ */ new Date(), git: readGit(cwd) }) + "\n");
