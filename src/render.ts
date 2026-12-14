export type Git = { branch: string; dirty: boolean } | null;
export type Env = { now: Date; git: Git };

type Window = { usedPct: number; resetAt?: Date };
type Hud = {
  model?: string;
  plan?: string;
  state?: string;
  dir?: string;
  cost?: number;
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
  const usedPct = num(p.context_window?.used_percentage);
  if (usedPct === undefined) return undefined;
  return { usedPct, used: num(p.context_window?.total_input_tokens), size: num(p.context_window?.context_window_size) };
}

function fromClaude(p: Json): Hud {
  const ccWindow = (w: Json): Window | undefined => {
    const usedPct = num(w?.used_percentage);
    if (usedPct === undefined) return undefined;
    const reset = num(w?.resets_at);
    return { usedPct, resetAt: reset === undefined ? undefined : validDate(new Date(reset * 1000)) };
  };
  return {
    // "Opus 4.5 (1M context)" -> "Opus 4.5"
    model: str(p.model?.display_name)?.replace(/\s*\([^)]*context\)\s*$/i, ""),
    dir: workspaceDir(p),
    cost: num(p.cost?.total_cost_usd),
    context: contextOf(p),
    fiveHour: ccWindow(p.rate_limits?.five_hour),
    weekly: ccWindow(p.rate_limits?.seven_day),
  };
}

function fromAgy(p: Json): Hud {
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
    model: model?.replace(/^(Gemini|Claude) /, "").replace(/\((.*)\)/, "$1"),
    plan: str(p.plan_tier)?.replace(/^Google AI /, ""),
    state: state && state[0].toUpperCase() + state.slice(1),
    dir: workspaceDir(p),
    context: contextOf(p),
    fiveHour: agyWindow(p.quota?.[`${family}-5h`]),
    weekly: agyWindow(p.quota?.[`${family}-weekly`]),
  };
}

const basename = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

function tokens(n: number): string {
  if (Math.round(n / 1e3) >= 1e3) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (Math.round(n) >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

function bar(pct: number): string {
  const shown = Math.round(pct);
  const filled = Math.max(0, Math.min(10, Math.round(shown / 10)));
  const color = shown >= 90 ? 31 : shown >= 70 ? 33 : 32; // red / yellow / green
  return `\x1b[${color}m${"█".repeat(filled)}${"░".repeat(10 - filled)}\x1b[0m`;
}

function countdown(resetAt: Date, now: Date): string | undefined {
  const s = Math.floor((resetAt.getTime() - now.getTime()) / 1000);
  if (s <= 0) return undefined;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const pct = (n: number) => `${Math.round(n)}%`;

function windowText(w: Window, now: Date): string {
  const left = w.resetAt && countdown(w.resetAt, now);
  return `${bar(w.usedPct)} ${pct(w.usedPct)}${left ? ` (↻ ${left})` : ""}`;
}

export function render(payload: unknown, env: Env): string {
  const p = payload as Json;
  const hud = p.product === "antigravity" ? fromAgy(p) : fromClaude(p);

  const identity: string[] = [];
  const head = [hud.model, hud.plan].filter(Boolean).join(" | ");
  if (head) identity.push(head);
  if (hud.dir) identity.push(basename(hud.dir));
  if (env.git) identity.push(env.git.branch + (env.git.dirty ? "*" : ""));
  if (hud.state) identity.push(hud.state);
  if (hud.cost !== undefined) identity.push(`$${hud.cost.toFixed(2)}`);

  const usage: string[] = [];
  if (hud.context) {
    const { usedPct, used, size } = hud.context;
    const amounts = used !== undefined && size !== undefined ? ` (${tokens(used)}/${tokens(size)})` : "";
    usage.push(`Context ${bar(usedPct)} ${pct(usedPct)}${amounts}`);
  }
  const quota = [hud.fiveHour, hud.weekly].filter((w): w is Window => w !== undefined);
  if (quota.length) usage.push(`Usage ${quota.map((w) => windowText(w, env.now)).join(" | ")}`);

  return [identity.join(" │ "), usage.join(" │ ")].filter(Boolean).join("\n");
}
