export type Git = { branch: string; dirty: boolean } | null;
/** The newest agy request that produced output, from the conversation's `gen_metadata` table. */
export type AgyUsage = { input: number; output: number; cacheRead: number; genSec?: number };
export type Env = {
  now: Date;
  git: Git;
  icons: boolean;
  /** Parsed $CLAUDE_CONFIG_DIR/.claude.json, for the plan. */
  claudeConfig?: unknown;
  /** State written by `tally-hub hook` for this session. */
  state?: string;
  /** Creation time of the agy conversation database. */
  agyStartedAt?: Date;
  /** The newest agy request with output, from the conversation database. */
  agyUsage?: AgyUsage;
  /** The last bytes of the Claude Code transcript, for the output speed. */
  transcriptTail?: string;
};

const ICON = {
  model: "\uF4BC",
  plan: "\uF005",
  dir: "\uF07B",
  branch: "\uE725",
  state: "\uF0E7",
  cost: "\uF0D6",
  duration: "\uF252",
  fiveHour: "\uF017",
  weekly: "\uF073",
};

type Window = { usedPct: number; resetAt?: Date };
type Hud = {
  model?: string;
  plan?: string;
  state?: string;
  dir?: string;
  cost?: number;
  durationSec?: number;
  tokens?: { input: number; output: number; cachedPct?: number };
  tokPerSec?: number;
  context?: { usedPct: number; used?: number; size?: number };
  fiveHour?: Window;
  weekly?: Window;
};

type Json = any;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const validDate = (d: Date): Date | undefined => (Number.isNaN(d.getTime()) ? undefined : d);

/** The directory the payload is about; main.ts runs git in the same one. */
export const workspaceDir = (p: Json): string | undefined => str(p?.workspace?.current_dir) ?? str(p?.cwd);

function contextOf(p: Json): Hud["context"] {
  const used = num(p.context_window?.total_input_tokens);
  const size = num(p.context_window?.context_window_size);
  // used_percentage is measured against the auto-compact window when there is one, so it can disagree with used/size.
  if (used !== undefined && size !== undefined && used > 0 && size > 0) return { usedPct: (used / size) * 100, used, size };
  const usedPct = num(p.context_window?.used_percentage);
  if (usedPct === undefined) return undefined;
  return { usedPct, used, size };
}

const ORG_PLAN: Record<string, string> = {
  claude_pro: "Pro",
  claude_max: "Max",
  claude_team: "Team",
  claude_enterprise: "Enterprise",
};

function claudePlan(config: Json): string | undefined {
  const account = config?.oauthAccount;
  const org = str(account?.organizationType);
  const max = str(account?.userRateLimitTier)?.match(/max_(\d+x)/);
  // Claude Code's own naming: a team seat on a Max rate limit is Team Premium.
  if (max && org === "claude_max") return `Max ${max[1]}`;
  if (max && org === "claude_team") return "Team Premium";
  return org !== undefined && Object.hasOwn(ORG_PLAN, org) ? ORG_PLAN[org] : undefined;
}

function claudeTokens(p: Json): Hud["tokens"] {
  const u = p.context_window?.current_usage;
  const fresh = num(u?.input_tokens);
  const created = num(u?.cache_creation_input_tokens);
  const read = num(u?.cache_read_input_tokens);
  const output = num(u?.output_tokens);
  if (fresh === undefined || created === undefined || read === undefined || output === undefined) return undefined;
  const input = fresh + created + read;
  if (input + output === 0) return undefined; // all zeros right after /compact: the docs say treat as empty
  return { input, output, cachedPct: cachedPct(read, input) };
}

/**
 * Output speed of the latest response in a transcript tail. Each content block of a response is
 * its own entry, stamped when the block completes, so the first token's time is not recorded; the
 * request starts at the user / tool_result entry before the response's first entry.
 */
function transcriptSpeed(tail: string | undefined): number | undefined {
  if (!tail) return undefined;
  const entries: Json[] = [];
  for (const line of tail.split("\n")) {
    try {
      const e = JSON.parse(line);
      if ((e?.type === "user" || e?.type === "assistant") && !e.isSidechain && str(e.timestamp)) entries.push(e);
    } catch {
      // ponytail: the tail starts mid-line and the host may be appending; unparseable lines carry no timing.
    }
  }
  // Claude Code's own error notices (rate limits, API errors) are assistant entries too, not responses.
  const isResponse = (e: Json) => e.type === "assistant" && !e.isApiErrorMessage && e.message?.model !== "<synthetic>";
  const last = [...entries].reverse().find((e) => isResponse(e) && str(e.message?.id));
  if (!last) return undefined;
  const id = last.message.id;
  const first = entries.findIndex((e) => e.type === "assistant" && e.message?.id === id);
  const start = entries.slice(0, first).reverse().find((e) => e.type === "user");
  if (!start) return undefined;
  const t0 = Date.parse(start.timestamp);
  const spanSec = (Date.parse(last.timestamp) - t0) / 1000;
  if (!(Date.parse(entries[first].timestamp) >= t0)) return undefined; // unparseable or out-of-order stamps
  const output = num(last.message?.usage?.output_tokens);
  return speed(output, spanSec);
}

function fromClaude(p: Json, env: Env): Hud {
  const ccWindow = (w: Json): Window | undefined => {
    const usedPct = num(w?.used_percentage);
    if (usedPct === undefined) return undefined;
    const reset = num(w?.resets_at);
    return { usedPct, resetAt: reset === undefined ? undefined : validDate(new Date(reset * 1000)) };
  };
  return {
    // "Opus 4.5 (1M context)" -> "Opus 4.5"
    model: str(p.model?.display_name)?.replace(/\s*\([^)]*context\)\s*$/i, ""),
    plan: claudePlan(env.claudeConfig),
    state: env.state,
    dir: workspaceDir(p),
    cost: num(p.cost?.total_cost_usd),
    durationSec: num(p.cost?.total_duration_ms) === undefined ? undefined : p.cost.total_duration_ms / 1000,
    tokens: claudeTokens(p),
    tokPerSec: transcriptSpeed(env.transcriptTail),
    context: contextOf(p),
    fiveHour: ccWindow(p.rate_limits?.five_hour),
    weekly: ccWindow(p.rate_limits?.seven_day),
  };
}

function fromAgy(p: Json, env: Env): Hud {
  const model = str(p.model?.display_name);
  // Orchestrator models plan and execute on Gemini, so only named third-party models use the 3p buckets.
  const family = model && /claude|gpt|oss/i.test(model) ? "3p" : "gemini";
  const agyWindow = (w: Json): Window | undefined => {
    const left = num(w?.remaining_fraction);
    if (left === undefined) return undefined;
    const reset = str(w?.reset_time);
    return { usedPct: (1 - left) * 100, resetAt: reset === undefined ? undefined : validDate(new Date(reset)) };
  };
  const state = str(p.agent_state)?.replace(/_/g, " ");
  return {
    // "Gemini 3.5 Flash (High)" -> "3.5 Flash High"
    model: model?.replace(/^(Gemini|Claude) /, "").replace(/\(([^)]*)\)/g, "$1"),
    plan: str(p.plan_tier)?.replace(/^Google AI /, ""),
    state: state && state[0].toUpperCase() + state.slice(1),
    dir: workspaceDir(p),
    durationSec: env.agyStartedAt && (env.now.getTime() - env.agyStartedAt.getTime()) / 1000,
    // spec agy_tokens / agy_speed: the database's newest request when there is one, else the payload totals
    tokens: env.agyUsage ? agyRequestTokens(env.agyUsage) : agyTokens(p),
    tokPerSec: speed(env.agyUsage?.output, env.agyUsage?.genSec),
    context: agyContext(p),
    fiveHour: agyWindow(p.quota?.[`${family}-5h`]),
    weekly: agyWindow(p.quota?.[`${family}-weekly`]),
  };
}

function agyContext(p: Json): Hud["context"] {
  const u = p.context_window?.current_usage;
  const fresh = num(u?.input_tokens);
  const created = num(u?.cache_creation_input_tokens);
  const read = num(u?.cache_read_input_tokens);
  const size = num(p.context_window?.context_window_size);
  if (fresh === undefined || created === undefined || read === undefined || size === undefined) return undefined;
  if (fresh < 0 || created < 0 || read < 0 || size <= 0) return undefined;
  const used = fresh + created + read;
  if (used === 0) return undefined;
  return { usedPct: (used / size) * 100, used, size };
}

function agyRequestTokens(u: AgyUsage): Hud["tokens"] {
  const input = u.input + u.cacheRead;
  return { input, output: u.output, cachedPct: cachedPct(u.cacheRead, input) };
}

function agyTokens(p: Json): Hud["tokens"] {
  const input = num(p.context_window?.total_input_tokens);
  const output = num(p.context_window?.total_output_tokens);
  return input === undefined || output === undefined ? undefined : { input, output };
}

const cachedPct = (read: number, input: number) => (input > 0 ? (read / input) * 100 : undefined);
/** Output speed; a span under 0.5 s is too short to time. */
const speed = (output: number | undefined, sec: number | undefined) =>
  output !== undefined && sec !== undefined && sec >= 0.5 ? output / sec : undefined;

const basename = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

function tokens(n: number): string {
  if (Math.round(n / 1e3) >= 1e3) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (Math.round(n / 100) >= 100) return `${Math.round(n / 1e3)}k`;
  if (Math.round(n) >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

const paint = (code: string | number, s: string) => `\x1b[${code}m${s}\x1b[0m`;
const SEP = ` ${paint(90, "•")} `; // spec layout: a grey bullet between segments
const LINE23 = 36; // spec line23_color: lines 2 and 3 are cyan
const STATE_COLOR: Record<string, number> = { Working: 33, Tool: 36, Idle: 90 };

/** A usage segment: cyan text, only the filled blocks in green / yellow / red. */
function meter(label: string, pct: number, rest: string): string {
  const shown = Math.round(pct);
  const filled = Math.max(0, Math.min(10, Math.round(shown / 10)));
  const color = shown >= 90 ? 31 : shown >= 70 ? 33 : 32; // red / yellow / green
  const blocks = filled ? paint(color, "█".repeat(filled)) : "";
  return paint(LINE23, `${label} `) + blocks + paint(LINE23, `${"░".repeat(10 - filled)} ${shown}%${rest}`);
}

function span(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function countdown(resetAt: Date, now: Date): string | undefined {
  const s = (resetAt.getTime() - now.getTime()) / 1000;
  return s < 1 ? undefined : span(s);
}

function windowText(label: string, w: Window, now: Date): string {
  const left = w.resetAt && countdown(w.resetAt, now);
  return meter(label, w.usedPct, left ? ` ↻ ${left}` : "");
}

export function render(payload: unknown, env: Env): string {
  const p = payload as Json;
  const hud = p.product === "antigravity" ? fromAgy(p, env) : fromClaude(p, env);
  const icon = (glyph: string, text: string) => (env.icons ? `${glyph} ${text}` : text);

  // spec line1_colors: one colour per segment, icon included
  const identity: string[] = [];
  const head = [hud.model && paint("1;97", icon(ICON.model, hud.model)), hud.plan && paint(35, icon(ICON.plan, hud.plan))];
  if (head.some(Boolean)) identity.push(head.filter(Boolean).join("  "));
  if (hud.dir) identity.push(paint(34, icon(ICON.dir, basename(hud.dir))));
  if (env.git) identity.push(paint(env.git.dirty ? 33 : 32, icon(ICON.branch, env.git.branch + (env.git.dirty ? "*" : ""))));
  if (hud.state) {
    const text = icon(ICON.state, hud.state);
    identity.push(Object.hasOwn(STATE_COLOR, hud.state) ? paint(STATE_COLOR[hud.state], text) : text);
  }
  if (hud.cost !== undefined) identity.push(icon(ICON.cost, `$${hud.cost.toFixed(2)}`));
  if (hud.durationSec !== undefined) identity.push(paint(90, icon(ICON.duration, span(hud.durationSec))));

  const usage: string[] = [];
  if (hud.context) {
    const { usedPct, used, size } = hud.context;
    const amounts = used !== undefined && size !== undefined ? ` ${tokens(used)}/${tokens(size)}` : "";
    usage.push(meter("Context", usedPct, amounts));
  }
  if (hud.fiveHour) usage.push(windowText(env.icons ? ICON.fiveHour : "5h", hud.fiveHour, env.now));
  if (hud.weekly) usage.push(windowText(env.icons ? ICON.weekly : "Weekly", hud.weekly, env.now));

  const perf: string[] = [];
  if (hud.tokens) {
    const { input, output, cachedPct } = hud.tokens;
    const cached = cachedPct === undefined ? "" : ` (${Math.floor(cachedPct)}% cached)`; // 99.99% is not "100%"
    perf.push(paint(LINE23, `Tokens ${tokens(input + output)}  in ${tokens(input)}${cached}  out ${tokens(output)}`));
  }
  if (hud.tokPerSec !== undefined) perf.push(paint(LINE23, `${Math.round(hud.tokPerSec)} tok/s`));

  return [identity, usage, perf].map((line) => line.join(SEP)).filter(Boolean).join("\n");
}
