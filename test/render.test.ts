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
  context_window: { used_percentage: 12, context_window_size: 200000 },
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
  workspace: { current_dir: "/Users/x/proj/agy-hud", project_dir: "/Users/x/proj/agy-hud" },
  context_window: { used_percentage: 12.39, context_window_size: 1048576 },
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
    "3.5 Flash High | Pro │ agy-hud │ main │ Idle\n" +
      "Context █░░░░░░░░░ 12% (130k/1M) │ Usage ████████░░ 82% (↻ 1h 52m) | █░░░░░░░░░ 13% (↻ 4d 21h)",
  );
});

test("agy_bucket: a non-Gemini model reads the 3p quota buckets", () => {
  const out = plain(render(agyPayload("Claude Sonnet 4.6 (Thinking)"), { now: NOW, git: null }));
  assert.equal(
    out,
    "Sonnet 4.6 Thinking | Pro │ agy-hud │ Idle\n" +
      "Context █░░░░░░░░░ 12% (130k/1M) │ Usage ░░░░░░░░░░ 0% (↻ 5h 0m) | █████░░░░░ 50% (↻ 2d 0h)",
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
