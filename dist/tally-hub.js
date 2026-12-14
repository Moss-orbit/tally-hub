// src/main.ts
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// src/render.ts
var ICON = {
  model: "\uF4BC",
  plan: "\uF005",
  dir: "\uF07B",
  branch: "\uE725",
  state: "\uF0E7",
  cost: "\uF0D6",
  duration: "\uF252",
  fiveHour: "\uF017",
  weekly: "\uF073"
};
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
var str = (v) => typeof v === "string" && v !== "" ? v : void 0;
var validDate = (d) => Number.isNaN(d.getTime()) ? void 0 : d;
var workspaceDir = (p) => str(p?.workspace?.current_dir) ?? str(p?.cwd);
function contextOf(p) {
  const usedPct = num(p.context_window?.used_percentage);
  if (usedPct === void 0) return void 0;
  return { usedPct, used: num(p.context_window?.total_input_tokens), size: num(p.context_window?.context_window_size) };
}
var ORG_PLAN = {
  claude_pro: "Pro",
  claude_max: "Max",
  claude_team: "Team",
  claude_enterprise: "Enterprise"
};
function claudePlan(config) {
  const account = config?.oauthAccount;
  const max = str(account?.userRateLimitTier)?.match(/max_(\d+x)/);
  if (max) return `Max ${max[1]}`;
  return ORG_PLAN[str(account?.organizationType) ?? ""];
}
function claudeTokens(p) {
  const u = p.context_window?.current_usage;
  const fresh = num(u?.input_tokens);
  const created = num(u?.cache_creation_input_tokens);
  const read = num(u?.cache_read_input_tokens);
  const output = num(u?.output_tokens);
  if (fresh === void 0 || created === void 0 || read === void 0 || output === void 0) return void 0;
  const input2 = fresh + created + read;
  return { input: input2, output, cachedPct: input2 > 0 ? read / input2 * 100 : void 0 };
}
function transcriptTiming(tail) {
  if (!tail) return void 0;
  const entries = [];
  for (const line of tail.split("\n")) {
    try {
      const e = JSON.parse(line);
      if ((e?.type === "user" || e?.type === "assistant") && !e.isSidechain && str(e.timestamp)) entries.push(e);
    } catch {
    }
  }
  const last = [...entries].reverse().find((e) => e.type === "assistant" && str(e.message?.id));
  if (!last) return void 0;
  const id = last.message.id;
  const first = entries.findIndex((e) => e.type === "assistant" && e.message?.id === id);
  const start = entries.slice(0, first).reverse().find((e) => e.type === "user");
  if (!start) return void 0;
  const t0 = Date.parse(start.timestamp);
  const ttftSec = (Date.parse(entries[first].timestamp) - t0) / 1e3;
  const spanSec = (Date.parse(last.timestamp) - t0) / 1e3;
  if (!Number.isFinite(ttftSec) || ttftSec < 0) return void 0;
  const output = num(last.message?.usage?.output_tokens);
  return { ttftSec, tokPerSec: output !== void 0 && spanSec >= 0.5 ? output / spanSec : void 0 };
}
function fromClaude(p, env) {
  const ccWindow = (w) => {
    const usedPct = num(w?.used_percentage);
    if (usedPct === void 0) return void 0;
    const reset = num(w?.resets_at);
    return { usedPct, resetAt: reset === void 0 ? void 0 : validDate(new Date(reset * 1e3)) };
  };
  return {
    // "Opus 4.5 (1M context)" -> "Opus 4.5"
    model: str(p.model?.display_name)?.replace(/\s*\([^)]*context\)\s*$/i, ""),
    plan: claudePlan(env.claudeConfig),
    state: env.state,
    dir: workspaceDir(p),
    cost: num(p.cost?.total_cost_usd),
    durationSec: num(p.cost?.total_duration_ms) === void 0 ? void 0 : p.cost.total_duration_ms / 1e3,
    tokens: claudeTokens(p),
    timing: transcriptTiming(env.transcriptTail),
    context: contextOf(p),
    fiveHour: ccWindow(p.rate_limits?.five_hour),
    weekly: ccWindow(p.rate_limits?.seven_day)
  };
}
function fromAgy(p, env) {
  const model = str(p.model?.display_name);
  const family = model && /claude|gpt|oss/i.test(model) ? "3p" : "gemini";
  const agyWindow = (w) => {
    const left = num(w?.remaining_fraction);
    if (left === void 0) return void 0;
    const reset = str(w?.reset_time);
    return { usedPct: (1 - left) * 100, resetAt: reset === void 0 ? void 0 : validDate(new Date(reset)) };
  };
  const state = str(p.agent_state)?.replace(/_/g, " ");
  return {
    // "Gemini 3.5 Flash (High)" -> "3.5 Flash High"
    model: model?.replace(/^(Gemini|Claude) /, "").replace(/\((.*)\)/, "$1"),
    plan: str(p.plan_tier)?.replace(/^Google AI /, ""),
    state: state && state[0].toUpperCase() + state.slice(1),
    dir: workspaceDir(p),
    durationSec: env.agyStartedAt && (env.now.getTime() - env.agyStartedAt.getTime()) / 1e3,
    tokens: agyTokens(p),
    context: contextOf(p),
    fiveHour: agyWindow(p.quota?.[`${family}-5h`]),
    weekly: agyWindow(p.quota?.[`${family}-weekly`])
  };
}
function agyTokens(p) {
  const input2 = num(p.context_window?.total_input_tokens);
  const output = num(p.context_window?.total_output_tokens);
  return input2 === void 0 || output === void 0 ? void 0 : { input: input2, output };
}
var basename = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
function tokens(n) {
  if (Math.round(n / 1e3) >= 1e3) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (Math.round(n) >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}
function bar(pct2) {
  const shown = Math.round(pct2);
  const filled = Math.max(0, Math.min(10, Math.round(shown / 10)));
  const color = shown >= 90 ? 31 : shown >= 70 ? 33 : 32;
  return `\x1B[${color}m${"\u2588".repeat(filled)}${"\u2591".repeat(10 - filled)}\x1B[0m`;
}
function span(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
function countdown(resetAt, now) {
  const s = (resetAt.getTime() - now.getTime()) / 1e3;
  return s < 1 ? void 0 : span(s);
}
var pct = (n) => `${Math.round(n)}%`;
function windowText(label, w, now) {
  const left = w.resetAt && countdown(w.resetAt, now);
  return `${label} ${bar(w.usedPct)} ${pct(w.usedPct)}${left ? ` (\u21BB ${left})` : ""}`;
}
function render(payload2, env) {
  const p = payload2;
  const hud = p.product === "antigravity" ? fromAgy(p, env) : fromClaude(p, env);
  const icon = (glyph, text) => env.icons ? `${glyph} ${text}` : text;
  const identity = [];
  const head = [hud.model && icon(ICON.model, hud.model), hud.plan && icon(ICON.plan, hud.plan)].filter(Boolean).join(" | ");
  if (head) identity.push(head);
  if (hud.dir) identity.push(icon(ICON.dir, basename(hud.dir)));
  if (env.git) identity.push(icon(ICON.branch, env.git.branch + (env.git.dirty ? "*" : "")));
  if (hud.state) identity.push(icon(ICON.state, hud.state));
  if (hud.cost !== void 0) identity.push(icon(ICON.cost, `$${hud.cost.toFixed(2)}`));
  if (hud.durationSec !== void 0) identity.push(icon(ICON.duration, span(hud.durationSec)));
  const usage = [];
  if (hud.context) {
    const { usedPct, used, size } = hud.context;
    const amounts = used !== void 0 && size !== void 0 ? ` (${tokens(used)}/${tokens(size)})` : "";
    usage.push(`Context ${bar(usedPct)} ${pct(usedPct)}${amounts}`);
  }
  const windows = [];
  if (hud.fiveHour) windows.push(windowText(env.icons ? ICON.fiveHour : "5h", hud.fiveHour, env.now));
  if (hud.weekly) windows.push(windowText(env.icons ? ICON.weekly : "Weekly", hud.weekly, env.now));
  if (windows.length) usage.push(`Usage ${windows.join(" | ")}`);
  const perf = [];
  if (hud.tokens) {
    const { input: input2, output, cachedPct } = hud.tokens;
    const cached = cachedPct === void 0 ? "" : ` (${pct(cachedPct)} cached)`;
    perf.push(`Tokens ${tokens(input2 + output)} [in ${tokens(input2)}${cached} \xB7 out ${tokens(output)}]`);
  }
  if (hud.timing) {
    perf.push(`TTFT ${hud.timing.ttftSec.toFixed(1)}s`);
    if (hud.timing.tokPerSec !== void 0) perf.push(`${Math.round(hud.timing.tokPerSec)} tok/s`);
  }
  return [identity, usage, perf].map((line) => line.join(" \u2502 ")).filter(Boolean).join("\n");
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
process.stdout.write(render(payload, { now: /* @__PURE__ */ new Date(), git: readGit(cwd), icons: true }) + "\n");
