import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../src/render.ts";

const NOW = new Date("2026-12-14T00:00:00Z");
const nowSec = NOW.getTime() / 1000;
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

const ccPayload = {
  model: { id: "claude-opus-4-5", display_name: "Opus 4.5" },
  workspace: { current_dir: "/Users/x/proj/tally-hub" },
  cwd: "/Users/x/proj/tally-hub",
  context_window: { used_percentage: 12, total_input_tokens: 24000, context_window_size: 200000 },
  cost: { total_cost_usd: 0.4213 },
  rate_limits: {
    five_hour: { used_percentage: 82, resets_at: nowSec + 1 * 3600 + 52 * 60 },
    seven_day: { used_percentage: 13, resets_at: nowSec + 4 * 86400 + 21 * 3600 },
  },
};

test("cc_full: Claude Code payload renders identity and usage lines", () => {
  const out = plain(render(ccPayload, { now: NOW, git: { branch: "main", dirty: false } }));
  assert.equal(
    out,
    "Opus 4.5 │ tally-hub │ main │ $0.42\n" +
      "Context █░░░░░░░░░ 12% (24k/200k) │ Usage ████████░░ 82% (↻ 1h 52m) | █░░░░░░░░░ 13% (↻ 4d 21h)",
  );
});

const iso = (sec: number) => new Date((nowSec + sec) * 1000).toISOString();
const agyPayload = (model: string) => ({
  product: "antigravity",
  model: { id: model, display_name: model },
  workspace: { current_dir: "/Users/x/proj/my-app", project_dir: "/Users/x/proj/my-app" },
  context_window: { used_percentage: 12.39, total_input_tokens: 125000, context_window_size: 1048576 },
  plan_tier: "Google AI Pro",
  agent_state: "idle",
  quota: {
    "gemini-5h": { remaining_fraction: 0.18, reset_time: iso(1 * 3600 + 52 * 60) },
    "gemini-weekly": { remaining_fraction: 0.87, reset_time: iso(4 * 86400 + 21 * 3600) },
    "3p-5h": { remaining_fraction: 1, reset_time: iso(5 * 3600) },
    "3p-weekly": { remaining_fraction: 0.5, reset_time: iso(2 * 86400) },
  },
});

test("agy_full: agy payload adds plan and state, quota shown as used percent", () => {
  const out = plain(render(agyPayload("Gemini 3.5 Flash (High)"), { now: NOW, git: { branch: "main", dirty: false } }));
  assert.equal(
    out,
    "3.5 Flash High | Pro │ my-app │ main │ Idle\n" +
      "Context █░░░░░░░░░ 12% (125k/1M) │ Usage ████████░░ 82% (↻ 1h 52m) | █░░░░░░░░░ 13% (↻ 4d 21h)",
  );
});

test("agy_bucket: a non-Gemini model reads the 3p quota buckets", () => {
  const out = plain(render(agyPayload("Claude Sonnet 4.6 (Thinking)"), { now: NOW, git: null }));
  assert.equal(
    out,
    "Sonnet 4.6 Thinking | Pro │ my-app │ Idle\n" +
      "Context █░░░░░░░░░ 12% (125k/1M) │ Usage ░░░░░░░░░░ 0% (↻ 5h 0m) | █████░░░░░ 50% (↻ 2d 0h)",
  );
});

test("missing_fields: absent sections are omitted, nothing invented", () => {
  const out = plain(render({ model: { display_name: "Opus 4.5" }, cwd: "/Users/x/proj/tally-hub" }, { now: NOW, git: null }));
  assert.equal(out, "Opus 4.5 │ tally-hub");
  const noQuota = { ...ccPayload, rate_limits: null };
  assert.equal(
    plain(render(noQuota, { now: NOW, git: null })),
    "Opus 4.5 │ tally-hub │ $0.42\nContext █░░░░░░░░░ 12% (24k/200k)",
  );
});

test("dirty: a dirty worktree marks the branch with *", () => {
  const out = plain(render(ccPayload, { now: NOW, git: { branch: "main", dirty: true } }));
  assert.match(out.split("\n")[0], /│ main\* │/);
});

test("countdown: under an hour shows minutes; a past reset hides the countdown", () => {
  const p = {
    rate_limits: {
      five_hour: { used_percentage: 50, resets_at: nowSec + 52 * 60 + 30 },
      seven_day: { used_percentage: 50, resets_at: nowSec - 60 },
    },
  };
  assert.equal(plain(render(p, { now: NOW, git: null })), "Usage █████░░░░░ 50% (↻ 52m) | █████░░░░░ 50%");
});

test("bar_color: green under 70, yellow 70-89, red from 90", () => {
  const ctx = (used: number) =>
    render({ context_window: { used_percentage: used } }, { now: NOW, git: null });
  assert.equal(ctx(69), "Context \x1b[32m███████░░░\x1b[0m 69%");
  assert.equal(ctx(70), "Context \x1b[33m███████░░░\x1b[0m 70%");
  assert.equal(ctx(89), "Context \x1b[33m█████████░\x1b[0m 89%");
  assert.equal(ctx(90), "Context \x1b[31m█████████░\x1b[0m 90%");
});

const noGit = { now: NOW, git: null };

test("context: percent from the host, amounts from total_input_tokens", () => {
  const p = { context_window: { used_percentage: 48, total_input_tokens: 192000, context_window_size: 1000000 } };
  assert.equal(plain(render(p, noGit)), "Context █████░░░░░ 48% (192k/1M)");
  const noTotal = { context_window: { used_percentage: 48, context_window_size: 1000000 } };
  assert.equal(plain(render(noTotal, noGit)), "Context █████░░░░░ 48%");
});

test("context: token amounts round up to the next unit", () => {
  const p = { context_window: { used_percentage: 1, total_input_tokens: 600, context_window_size: 999600 } };
  assert.equal(plain(render(p, noGit)), "Context ░░░░░░░░░░ 1% (600/1M)");
});

test("agy_bucket: Orchestrator reads gemini, claude/gpt/oss names read 3p, case-insensitive", () => {
  const usage = (model: string) => plain(render(agyPayload(model), noGit)).split("\n")[1].split(" │ ")[1];
  const gemini = "Usage ████████░░ 82% (↻ 1h 52m) | █░░░░░░░░░ 13% (↻ 4d 21h)";
  const thirdParty = "Usage ░░░░░░░░░░ 0% (↻ 5h 0m) | █████░░░░░ 50% (↻ 2d 0h)";
  assert.equal(usage("Orchestrator (Argon)"), gemini);
  assert.equal(usage("gemini 4 neon"), gemini);
  assert.equal(usage("GPT-OSS 120B (Medium)"), thirdParty);
  assert.equal(usage("claude opus 4.5"), thirdParty);
});

test("model_name: Claude Code drops the context suffix, agy drops the vendor prefix", () => {
  assert.equal(plain(render({ model: { display_name: "Opus 4.5 (1M context)" } }, noGit)), "Opus 4.5");
  const agy = { product: "antigravity", model: { display_name: "Claude Opus 4.5 (Thinking)" } };
  assert.equal(plain(render(agy, noGit)), "Opus 4.5 Thinking");
});

test("agy_full: snake_case agent states read as words", () => {
  const p = { product: "antigravity", agent_state: "tool_use" };
  assert.equal(plain(render(p, noGit)), "Tool use");
});

test("bar_color: colour follows the displayed whole percent; out-of-range values clamp", () => {
  const ctx = (used: number) => render({ context_window: { used_percentage: used } }, noGit);
  assert.equal(ctx(69.6), "Context \x1b[33m███████░░░\x1b[0m 70%");
  assert.equal(ctx(89.5), "Context \x1b[31m█████████░\x1b[0m 90%");
  assert.equal(ctx(105), "Context \x1b[31m██████████\x1b[0m 105%");
  assert.equal(ctx(-10), "Context \x1b[32m░░░░░░░░░░\x1b[0m -10%");
});

test("countdown: a reset due now is hidden; a day boundary shows days", () => {
  const usage = (resets_at: number) =>
    plain(render({ rate_limits: { five_hour: { used_percentage: 50, resets_at } } }, noGit));
  assert.equal(usage(nowSec), "Usage █████░░░░░ 50%");
  assert.equal(usage(nowSec + 30 * 3600), "Usage █████░░░░░ 50% (↻ 1d 6h)");
  assert.equal(usage(nowSec + 23 * 3600 + 59 * 60), "Usage █████░░░░░ 50% (↻ 23h 59m)");
});

test("missing_fields: unreadable or absent reset times and buckets are not invented", () => {
  const cc = (five_hour: object) => plain(render({ rate_limits: { five_hour } }, noGit));
  assert.equal(cc({ used_percentage: 50, resets_at: 1e20 }), "Usage █████░░░░░ 50%");
  assert.equal(cc({ used_percentage: 50 }), "Usage █████░░░░░ 50%");
  const agy = (quota: object) => plain(render({ product: "antigravity", model: { display_name: "Gemini 4" }, quota }, noGit));
  assert.equal(agy({ "gemini-5h": { remaining_fraction: 0.5, reset_time: "soon" } }), "4\nUsage █████░░░░░ 50%");
  assert.equal(agy({ "gemini-5h": { reset_time: iso(60) }, "gemini-weekly": { remaining_fraction: 0.5 } }), "4\nUsage █████░░░░░ 50%");
});
