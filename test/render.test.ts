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
  const out = plain(render(ccPayload, { now: NOW, git: { branch: "main", dirty: false }, icons: false }));
  assert.equal(
    out,
    "Opus 4.5 • tally-hub • main • $0.42\n" +
      "Context █░░░░░░░░░ 12% 24k/200k • 5h ████████░░ 82% ↻ 1h 52m • Weekly █░░░░░░░░░ 13% ↻ 4d 21h",
  );
});

const iso = (sec: number) => new Date((nowSec + sec) * 1000).toISOString();
const agyPayload = (model: string) => ({
  product: "antigravity",
  model: { id: model, display_name: model },
  workspace: { current_dir: "/Users/x/proj/my-app", project_dir: "/Users/x/proj/my-app" },
  context_window: {
    used_percentage: 12.39,
    total_input_tokens: 125000,
    context_window_size: 1048576,
    current_usage: { input_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 120000, output_tokens: 300 },
  },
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
  const out = plain(render(agyPayload("Gemini 3.5 Flash (High)"), { now: NOW, git: { branch: "main", dirty: false }, icons: false }));
  assert.equal(
    out,
    "3.5 Flash High  Pro • my-app • main • Idle\n" +
      "Context █░░░░░░░░░ 12% 125k/1M • 5h ████████░░ 82% ↻ 1h 52m • Weekly █░░░░░░░░░ 13% ↻ 4d 21h",
  );
});

test("agy_bucket: a non-Gemini model reads the 3p quota buckets", () => {
  const out = plain(render(agyPayload("Claude Sonnet 4.6 (Thinking)"), { now: NOW, git: null, icons: false }));
  assert.equal(
    out,
    "Sonnet 4.6 Thinking  Pro • my-app • Idle\n" +
      "Context █░░░░░░░░░ 12% 125k/1M • 5h ░░░░░░░░░░ 0% ↻ 5h 0m • Weekly █████░░░░░ 50% ↻ 2d 0h",
  );
});

test("missing_fields: absent sections are omitted, nothing invented", () => {
  const out = plain(render({ model: { display_name: "Opus 4.5" }, cwd: "/Users/x/proj/tally-hub" }, { now: NOW, git: null, icons: false }));
  assert.equal(out, "Opus 4.5 • tally-hub");
  const noQuota = { ...ccPayload, rate_limits: null };
  assert.equal(
    plain(render(noQuota, { now: NOW, git: null, icons: false })),
    "Opus 4.5 • tally-hub • $0.42\nContext █░░░░░░░░░ 12% 24k/200k",
  );
});

test("dirty: a dirty worktree marks the branch with *", () => {
  const out = plain(render(ccPayload, { now: NOW, git: { branch: "main", dirty: true }, icons: false }));
  assert.match(out.split("\n")[0], / • main\* • /);
});

test("countdown: under an hour shows minutes; a past reset hides the countdown", () => {
  const p = {
    rate_limits: {
      five_hour: { used_percentage: 50, resets_at: nowSec + 52 * 60 + 30 },
      seven_day: { used_percentage: 50, resets_at: nowSec - 60 },
    },
  };
  assert.equal(plain(render(p, { now: NOW, git: null, icons: false })), "5h █████░░░░░ 50% ↻ 52m • Weekly █████░░░░░ 50%");
});

// spec bar_color + line23_color: cyan text, filled blocks in the usage colour, empty blocks cyan
const meterLine = (color: number, filled: number, shown: string) =>
  `\x1b[36mContext \x1b[0m` +
  (filled ? `\x1b[${color}m${"█".repeat(filled)}\x1b[0m` : "") +
  `\x1b[36m${"░".repeat(10 - filled)} ${shown}\x1b[0m`;

test("bar_color: green under 70, yellow 70-89, red from 90", () => {
  const ctx = (used: number) =>
    render({ context_window: { used_percentage: used } }, { now: NOW, git: null, icons: false });
  assert.equal(ctx(69), meterLine(32, 7, "69%"));
  assert.equal(ctx(70), meterLine(33, 7, "70%"));
  assert.equal(ctx(89), meterLine(33, 9, "89%"));
  assert.equal(ctx(90), meterLine(31, 9, "90%"));
});

const noGit = { now: NOW, git: null, icons: false };

test("cc_context: percent and amounts from total_input_tokens over context_window_size", () => {
  // used_percentage is measured against the auto-compact window, not context_window_size
  const p = { context_window: { used_percentage: 48, total_input_tokens: 192000, context_window_size: 1000000 } };
  assert.equal(plain(render(p, noGit)), "Context ██░░░░░░░░ 19% 192k/1M");
});

test("cc_context: no total or no window size falls back to the host percent", () => {
  const noTotal = { context_window: { used_percentage: 48, context_window_size: 1000000 } };
  assert.equal(plain(render(noTotal, noGit)), "Context █████░░░░░ 48%");
  const noSize = { context_window: { used_percentage: 48, total_input_tokens: 192000 } };
  assert.equal(plain(render(noSize, noGit)), "Context █████░░░░░ 48%");
});

test("cc_context: zero or negative window size and negative total fall back to the host percent", () => {
  const cw = (total: number, size: number) => ({ context_window: { used_percentage: 48, total_input_tokens: total, context_window_size: size } });
  assert.equal(plain(render(cw(192000, 0), noGit)), "Context █████░░░░░ 48% 192k/0");
  assert.equal(plain(render(cw(192000, -1000000), noGit)), "Context █████░░░░░ 48% 192k/-1000000");
  assert.equal(plain(render(cw(-192000, 1000000), noGit)), "Context █████░░░░░ 48% -192000/1M");
});

test("cc_context: zero total falls back to the host percent", () => {
  const p = { context_window: { used_percentage: 3, total_input_tokens: 0, context_window_size: 200000 } };
  assert.equal(plain(render(p, noGit)), "Context ░░░░░░░░░░ 3% 0/200k");
});

test("context: token amounts round up to the next unit", () => {
  const p = { context_window: { used_percentage: 1, total_input_tokens: 600, context_window_size: 999600 } };
  assert.equal(plain(render(p, noGit)), "Context ░░░░░░░░░░ 0% 600/1M");
});

test("agy_bucket: Orchestrator reads gemini, claude/gpt/oss names read 3p, case-insensitive", () => {
  const usage = (model: string) => plain(render(agyPayload(model), noGit)).split("\n")[1].split(" • ").slice(1).join(" • ");
  const gemini = "5h ████████░░ 82% ↻ 1h 52m • Weekly █░░░░░░░░░ 13% ↻ 4d 21h";
  const thirdParty = "5h ░░░░░░░░░░ 0% ↻ 5h 0m • Weekly █████░░░░░ 50% ↻ 2d 0h";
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
  assert.equal(ctx(69.6), meterLine(33, 7, "70%"));
  assert.equal(ctx(89.5), meterLine(31, 9, "90%"));
  assert.equal(ctx(105), meterLine(31, 10, "105%"));
  assert.equal(ctx(-10), meterLine(32, 0, "-10%")); // nothing filled, so no usage colour shows
});

test("countdown: a reset due now is hidden; a day boundary shows days", () => {
  const usage = (resets_at: number) =>
    plain(render({ rate_limits: { five_hour: { used_percentage: 50, resets_at } } }, noGit));
  assert.equal(usage(nowSec), "5h █████░░░░░ 50%");
  assert.equal(usage(nowSec + 30 * 3600), "5h █████░░░░░ 50% ↻ 1d 6h");
  assert.equal(usage(nowSec + 23 * 3600 + 59 * 60), "5h █████░░░░░ 50% ↻ 23h 59m");
});

test("missing_fields: unreadable or absent reset times and buckets are not invented", () => {
  const cc = (five_hour: object) => plain(render({ rate_limits: { five_hour } }, noGit));
  assert.equal(cc({ used_percentage: 50, resets_at: 1e20 }), "5h █████░░░░░ 50%");
  assert.equal(cc({ used_percentage: 50 }), "5h █████░░░░░ 50%");
  const agy = (quota: object) => plain(render({ product: "antigravity", model: { display_name: "Gemini 4" }, quota }, noGit));
  assert.equal(agy({ "gemini-5h": { remaining_fraction: 0.5, reset_time: "soon" } }), "4\n5h █████░░░░░ 50%");
  assert.equal(agy({ "gemini-5h": { reset_time: iso(60) }, "gemini-weekly": { remaining_fraction: 0.5 } }), "4\nWeekly █████░░░░░ 50%");
});

const fullCc = {
  ...ccPayload,
  cost: { total_cost_usd: 3.21, total_duration_ms: 16 * 60_000 },
  context_window: {
    used_percentage: 48,
    total_input_tokens: 96000,
    context_window_size: 200000,
    current_usage: { input_tokens: 1000, cache_creation_input_tokens: 3000, cache_read_input_tokens: 96000, output_tokens: 19000 },
  },
};
const maxConfig = { oauthAccount: { organizationType: "claude_team", userRateLimitTier: "default_claude_max_5x" } };
const tsAt = (sec: number) => new Date(NOW.getTime() - 60_000 + sec * 1000).toISOString();
const entry = (o: object) => JSON.stringify(o);
const transcript = [
  '{"type":"assistant","truncated', // the tail starts mid-line
  entry({ type: "user", timestamp: tsAt(0), message: { content: [{ type: "tool_result" }] } }),
  entry({ type: "assistant", timestamp: tsAt(2.1), message: { id: "msg_a", usage: { output_tokens: 860 } } }),
  entry({ type: "user", timestamp: tsAt(3), message: { content: [{ type: "tool_result" }] } }),
  entry({ type: "assistant", timestamp: tsAt(10), message: { id: "msg_a", usage: { output_tokens: 860 } } }),
  entry({ type: "assistant", isSidechain: true, timestamp: tsAt(11), message: { id: "msg_side", usage: { output_tokens: 5 } } }),
  entry({ type: "session-owner" }),
].join("\n");

test("cc_full + icons: every segment carries its Nerd Font icon by default", () => {
  const out = plain(
    render(fullCc, { now: NOW, git: { branch: "main", dirty: true }, icons: true, claudeConfig: maxConfig, state: "Working", transcriptTail: transcript }),
  );
  assert.equal(
    out,
    " Opus 4.5   Team Premium •  tally-hub •  main* •  Working •  $3.21 •  16m\n" +
      "Context █████░░░░░ 48% 96k/200k •  ████████░░ 82% ↻ 1h 52m •  █░░░░░░░░░ 13% ↻ 4d 21h\n" +
      "Tokens 119k  in 100k (96% cached)  out 19k • 86 tok/s",
  );
});

test("no_icons: no icon glyphs, windows labelled 5h and Weekly", () => {
  const out = render(fullCc, { now: NOW, git: null, icons: false, claudeConfig: maxConfig, state: "Working", transcriptTail: transcript });
  assert.doesNotMatch(out, /[-]/);
  assert.equal(
    plain(out),
    "Opus 4.5  Team Premium • tally-hub • Working • $3.21 • 16m\n" +
      "Context █████░░░░░ 48% 96k/200k • 5h ████████░░ 82% ↻ 1h 52m • Weekly █░░░░░░░░░ 13% ↻ 4d 21h\n" +
      "Tokens 119k  in 100k (96% cached)  out 19k • 86 tok/s",
  );
});

test("cc_plan: rate-limit tier wins, else organization type, else omitted", () => {
  const plan = (oauthAccount: object | undefined) =>
    plain(render({ model: { display_name: "Opus" } }, { ...noGit, claudeConfig: oauthAccount && { oauthAccount } })).split("\n")[0];
  assert.equal(plan({ organizationType: "claude_max", userRateLimitTier: "default_claude_max_20x" }), "Opus  Max 20x");
  assert.equal(plan({ organizationType: "claude_max", userRateLimitTier: "default_claude_max_5x" }), "Opus  Max 5x");
  assert.equal(plan({ organizationType: "claude_team", userRateLimitTier: "default_claude_max_5x" }), "Opus  Team Premium");
  assert.equal(plan({ organizationType: "constructor" }), "Opus");
  assert.equal(plan({ organizationType: "claude_pro", userRateLimitTier: "default_claude_max_5x" }), "Opus  Pro");
  assert.equal(plan({ userRateLimitTier: "default_claude_max_5x" }), "Opus");
  assert.equal(plan({ organizationType: "claude_team", userRateLimitTier: "default_raven" }), "Opus  Team");
  assert.equal(plan({ organizationType: "claude_pro" }), "Opus  Pro");
  assert.equal(plan({ organizationType: "claude_max" }), "Opus  Max");
  assert.equal(plan({ organizationType: "claude_enterprise" }), "Opus  Enterprise");
  assert.equal(plan({ organizationType: "something_new" }), "Opus");
  assert.equal(plan(undefined), "Opus");
});

test("cc_state: the hook-written state follows the branch", () => {
  const out = plain(render({ cwd: "/x/app" }, { now: NOW, git: { branch: "dev", dirty: false }, icons: false, state: "Tool" }));
  assert.equal(out, "app • dev • Tool");
});

test("duration: minutes, hours, days; agy counts from the conversation start", () => {
  const cc = (ms: number) => plain(render({ cost: { total_duration_ms: ms } }, noGit));
  assert.equal(cc(16 * 60_000), "16m");
  assert.equal(cc(65 * 60_000), "1h 5m");
  assert.equal(cc(30_000), "0m");
  const agyStartedAt = new Date(NOW.getTime() - (2 * 86400 + 3 * 3600) * 1000);
  assert.equal(plain(render({ product: "antigravity" }, { ...noGit, agyStartedAt })), "2d 3h");
});

test("cc_tokens: no current_usage, no Tokens segment", () => {
  const out = plain(render({ context_window: { used_percentage: 5, current_usage: null } }, noGit));
  assert.equal(out, "Context █░░░░░░░░░ 5%");
});

test("cc_speed: speed from the request start; spans under 0.5s show no speed; unreadable tails show nothing", () => {
  const timing = (tail: string) => plain(render({}, { ...noGit, transcriptTail: tail }));
  assert.equal(timing(transcript), "86 tok/s");
  const quick = [
    entry({ type: "user", timestamp: tsAt(0), message: { content: "hi" } }),
    entry({ type: "assistant", timestamp: tsAt(0.3), message: { id: "m", usage: { output_tokens: 3 } } }),
  ].join("\n");
  assert.equal(timing(quick), "");
  assert.equal(timing("not json\n{}"), "");
});

test("agy_tokens: totals only, no cache rate or timing", () => {
  const p = { product: "antigravity", context_window: { total_input_tokens: 125000, total_output_tokens: 5000 } };
  assert.equal(plain(render(p, { ...noGit, transcriptTail: transcript })), "Tokens 130k  in 125k  out 5k");
});

test("cc_tokens: under 10k keeps one decimal; the cache rate never rounds up to 100%", () => {
  const p = {
    context_window: { current_usage: { input_tokens: 4, cache_creation_input_tokens: 9, cache_read_input_tokens: 205035, output_tokens: 1363 } },
  };
  assert.equal(plain(render(p, noGit)), "Tokens 206k  in 205k (99% cached)  out 1.4k");
});

test("cc_speed: API error entries are not responses; a 0.5s span still shows speed", () => {
  const timing = (tail: string) => plain(render({}, { ...noGit, transcriptTail: tail }));
  const withError = [
    transcript,
    entry({ type: "user", timestamp: tsAt(20), message: { content: "again" } }),
    entry({ type: "assistant", isApiErrorMessage: true, timestamp: tsAt(21), message: { id: "e1", model: "<synthetic>", usage: { output_tokens: 0 } } }),
  ].join("\n");
  assert.equal(timing(withError), "86 tok/s");
  const halfSecond = [
    entry({ type: "user", timestamp: tsAt(0), message: { content: "hi" } }),
    entry({ type: "assistant", timestamp: tsAt(0.5), message: { id: "m", usage: { output_tokens: 10 } } }),
  ].join("\n");
  assert.equal(timing(halfSecond), "20 tok/s");
});

test("cc_speed: no request before the response, or a response stamped before it, shows nothing", () => {
  const timing = (tail: string) => plain(render({}, { ...noGit, transcriptTail: tail }));
  const noStart = entry({ type: "assistant", timestamp: tsAt(5), message: { id: "m", usage: { output_tokens: 10 } } });
  assert.equal(timing(noStart), "");
  const backwards = [
    entry({ type: "user", timestamp: tsAt(5), message: { content: "hi" } }),
    entry({ type: "assistant", timestamp: tsAt(1), message: { id: "m", usage: { output_tokens: 10 } } }),
  ].join("\n");
  assert.equal(timing(backwards), "");
});

test("model_name: every parenthesised group unwraps on its own", () => {
  const agy = { product: "antigravity", model: { display_name: "Gemini 3 Pro (High) (Preview)" } };
  assert.equal(plain(render(agy, noGit)), "3 Pro High Preview");
});

test("cc_tokens: an all-zero current_usage (after /compact) is empty", () => {
  const p = { context_window: { current_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } };
  assert.equal(plain(render(p, noGit)), "");
});

test("agy_bucket: claude, gpt or oss anywhere in the name, each on its own", () => {
  const usage = (model: string) => plain(render(agyPayload(model), noGit)).split("\n")[1].split(" • ").slice(1).join(" • ");
  const thirdParty = "5h ░░░░░░░░░░ 0% ↻ 5h 0m • Weekly █████░░░░░ 50% ↻ 2d 0h";
  for (const model of ["Anthropic Claude 4", "OpenAI GPT-5", "OSS 120B", "gpt 5 mini"]) assert.equal(usage(model), thirdParty, model);
});

test("cc_full: any product other than antigravity is Claude Code; agy never shows a cost", () => {
  assert.equal(plain(render({ product: "claude-code", cost: { total_cost_usd: 1 } }, noGit)), "$1.00");
  assert.equal(plain(render({ product: "antigravity", cost: { total_cost_usd: 1 } }, noGit)), "");
});

test("cc_speed: either error marker alone is enough to skip the entry", () => {
  const timing = (tail: string) => plain(render({}, { ...noGit, transcriptTail: tail }));
  const notice = (extra: object) => [
    transcript,
    entry({ type: "user", timestamp: tsAt(20), message: { content: "again" } }),
    entry({ type: "assistant", timestamp: tsAt(21), ...extra, message: { id: "e1", model: "x", usage: { output_tokens: 0 }, ...(extra as any).message } }),
  ].join("\n");
  assert.equal(timing(notice({ isApiErrorMessage: true })), "86 tok/s");
  assert.equal(timing(notice({ message: { id: "e2", model: "<synthetic>", usage: { output_tokens: 0 } } })), "86 tok/s");
});

test("cc_speed: a first block stamped before the request shows nothing, even over a long span", () => {
  const timing = (tail: string) => plain(render({}, { ...noGit, transcriptTail: tail }));
  const skewed = [
    entry({ type: "user", timestamp: tsAt(5), message: { content: "hi" } }),
    entry({ type: "assistant", timestamp: tsAt(1), message: { id: "m", usage: { output_tokens: 100 } } }),
    entry({ type: "assistant", timestamp: tsAt(9), message: { id: "m", usage: { output_tokens: 100 } } }),
  ].join("\n");
  assert.equal(timing(skewed), "");
});

test("cc_speed: an unparseable first stamp shows nothing; a first block at the request time still counts", () => {
  const timing = (tail: string) => plain(render({}, { ...noGit, transcriptTail: tail }));
  const reply = (first: string) => [
    entry({ type: "user", timestamp: tsAt(0), message: { content: "hi" } }),
    entry({ type: "assistant", timestamp: first, message: { id: "m", usage: { output_tokens: 100 } } }),
    entry({ type: "assistant", timestamp: tsAt(4), message: { id: "m", usage: { output_tokens: 100 } } }),
  ].join("\n");
  assert.equal(timing(reply("garbage")), "");
  assert.equal(timing(reply(tsAt(0))), "25 tok/s");
});

const ESC = (code: string | number, s: string) => `\x1b[${code}m${s}\x1b[0m`;
const DOT = ` ${ESC(90, "•")} `;

test("line1_colors: each identity segment has its own colour, separated by a grey bullet", () => {
  const p = {
    model: { display_name: "Opus 4.5" },
    workspace: { current_dir: "/x/app" },
    cost: { total_cost_usd: 3.21, total_duration_ms: 960_000 },
  };
  const config = { oauthAccount: { organizationType: "claude_pro" } };
  const line1 = (git: { branch: string; dirty: boolean } | null, state?: string) =>
    render(p, { now: NOW, git, icons: false, claudeConfig: config, state }).split("\n")[0];
  assert.equal(
    line1({ branch: "main", dirty: false }, "Working"),
    `${ESC("1;97", "Opus 4.5")}  ${ESC(35, "Pro")}${DOT}${ESC(34, "app")}${DOT}${ESC(32, "main")}${DOT}${ESC(33, "Working")}${DOT}$3.21${DOT}${ESC(90, "16m")}`,
  );
  assert.equal(line1({ branch: "main", dirty: true }).split(DOT)[2], ESC(33, "main*"));
  assert.equal(line1(null, "Tool").split(DOT)[2], ESC(36, "Tool"));
  assert.equal(line1(null, "Idle").split(DOT)[2], ESC(90, "Idle"));
  const agy = render({ product: "antigravity", agent_state: "tool_use" }, { now: NOW, git: null, icons: false });
  assert.equal(agy, "Tool use");
});

test("line1_colors: an icon takes its segment's colour", () => {
  const out = render({ workspace: { current_dir: "/x/app" } }, { now: NOW, git: null, icons: true });
  assert.equal(out, ESC(34, " app"));
});

test("line23_color: lines 2 and 3 are cyan, only the filled blocks take the usage colour", () => {
  const nowSec = NOW.getTime() / 1000;
  const p = {
    context_window: { used_percentage: 48, total_input_tokens: 96_000, context_window_size: 200_000,
      current_usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 99_000, output_tokens: 19_000 } },
    rate_limits: { five_hour: { used_percentage: 75, resets_at: nowSec + 3600 }, seven_day: { used_percentage: 100 } },
  };
  const [line2, line3] = render(p, { now: NOW, git: null, icons: false }).split("\n");
  assert.equal(
    line2,
    `${ESC(36, "Context ")}${ESC(32, "█████")}${ESC(36, "░░░░░ 48% 96k/200k")}${DOT}` +
      `${ESC(36, "5h ")}${ESC(33, "████████")}${ESC(36, "░░ 75% ↻ 1h 0m")}${DOT}` +
      `${ESC(36, "Weekly ")}${ESC(31, "██████████")}${ESC(36, " 100%")}`,
  );
  assert.equal(line3, ESC(36, "Tokens 119k  in 100k (99% cached)  out 19k"));
  const empty = render({ context_window: { used_percentage: 0 } }, { now: NOW, git: null, icons: false });
  assert.equal(empty, `${ESC(36, "Context ")}${ESC(36, "░░░░░░░░░░ 0%")}`);
});

test("line1_colors + icons: every identity icon takes its segment's colour", () => {
  const p = { model: { display_name: "Opus 4.5" }, workspace: { current_dir: "/x/app" }, cost: { total_cost_usd: 1, total_duration_ms: 60_000 } };
  const env = { now: NOW, git: { branch: "main", dirty: false }, icons: true, state: "Idle", claudeConfig: { oauthAccount: { organizationType: "claude_pro" } } };
  assert.equal(
    render(p, env),
    `${ESC("1;97", " Opus 4.5")}  ${ESC(35, " Pro")}${DOT}${ESC(34, " app")}${DOT}${ESC(32, " main")}${DOT}` +
      `${ESC(90, " Idle")}${DOT} $1.00${DOT}${ESC(90, " 1m")}`,
  );
});

test("layout + line23_color: line 3 joins Tokens and speed with a grey bullet, both cyan", () => {
  const p = { context_window: { current_usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 99_000, output_tokens: 19_000 } } };
  assert.equal(
    render(p, { ...noGit, transcriptTail: transcript }),
    `${ESC(36, "Tokens 119k  in 100k (99% cached)  out 19k")}${DOT}${ESC(36, "86 tok/s")}`,
  );
});

test("agy_tokens: the latest request from the conversation database brings the cache rate", () => {
  const p = { product: "antigravity", context_window: { total_input_tokens: 125000, total_output_tokens: 5000 } };
  const agyUsage = { input: 2842, output: 205, cacheRead: 187_891, genSec: 0.69 };
  assert.equal(plain(render(p, { ...noGit, agyUsage })), "Tokens 191k  in 191k (98% cached)  out 205 • 297 tok/s");
});

test("agy_speed: a generation under 0.5s, or none recorded, shows no speed", () => {
  const p = { product: "antigravity" };
  const usage = (genSec?: number) => plain(render(p, { ...noGit, agyUsage: { input: 100, output: 50, cacheRead: 900, genSec } }));
  assert.equal(usage(0.49), "Tokens 1.1k  in 1k (90% cached)  out 50");
  assert.equal(usage(undefined), "Tokens 1.1k  in 1k (90% cached)  out 50");
  assert.equal(usage(0.5), "Tokens 1.1k  in 1k (90% cached)  out 50 • 100 tok/s");
});

test("agy_tokens: a request with output but no input shows no cache rate", () => {
  const agyUsage = { input: 0, output: 5, cacheRead: 0 };
  assert.equal(plain(render({ product: "antigravity" }, { ...noGit, agyUsage })), "Tokens 5  in 0  out 5");
});

test("cc_speed: a response without an output count shows no speed", () => {
  const tail = [
    entry({ type: "user", timestamp: tsAt(0), message: { content: "hi" } }),
    entry({ type: "assistant", timestamp: tsAt(4), message: { id: "m", usage: {} } }),
  ].join("\n");
  assert.equal(plain(render({}, { ...noGit, transcriptTail: tail })), "");
});

test("agy_context: computes percent and amounts from current_usage and context_window_size", () => {
  const real = {
    product: "antigravity",
    context_window: {
      used_percentage: 112.5,
      total_input_tokens: 576000,
      context_window_size: 1048576,
      current_usage: { input_tokens: 2394, cache_creation_input_tokens: 0, cache_read_input_tokens: 127170, output_tokens: 300 },
    },
  };
  assert.equal(plain(render(real, noGit)), "Context █░░░░░░░░░ 12% 130k/1M");
  const withCacheCreate = {
    product: "antigravity",
    context_window: {
      used_percentage: 95,
      total_input_tokens: 190000,
      context_window_size: 200000,
      current_usage: { input_tokens: 10000, cache_creation_input_tokens: 50000, cache_read_input_tokens: 40000, output_tokens: 200 },
    },
  };
  assert.equal(plain(render(withCacheCreate, noGit)), "Context █████░░░░░ 50% 100k/200k");
  const fullCacheHit = {
    product: "antigravity",
    context_window: {
      used_percentage: 10,
      total_input_tokens: 100000,
      context_window_size: 1048576,
      current_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 100000, output_tokens: 50 },
    },
  };
  assert.equal(plain(render(fullCacheHit, noGit)), "Context █░░░░░░░░░ 10% 100k/1M");
  const coldCache = {
    product: "antigravity",
    context_window: {
      used_percentage: 50,
      total_input_tokens: 100000,
      context_window_size: 200000,
      current_usage: { input_tokens: 50000, cache_creation_input_tokens: 50000, cache_read_input_tokens: 0, output_tokens: 50 },
    },
  };
  assert.equal(plain(render(coldCache, noGit)), "Context █████░░░░░ 50% 100k/200k");
});

test("agy_context: omits Context when current_usage is absent, null, or incomplete", () => {
  const base = { used_percentage: 27, total_input_tokens: 136883, context_window_size: 1048576 };
  const cases = [
    base,
    { ...base, current_usage: null },
    { ...base, current_usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 } },
    { ...base, current_usage: { input_tokens: 1000, cache_read_input_tokens: 1000 } },
    { ...base, current_usage: { input_tokens: 1000, cache_creation_input_tokens: 0 } },
  ];
  for (const context_window of cases) {
    assert.equal(plain(render({ product: "antigravity", context_window }, noGit)), "", JSON.stringify(context_window));
  }
});

test("agy_context: omits Context when context_window_size is missing or non-positive, or any input count is negative", () => {
  const usage = { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 100000, output_tokens: 50 };
  const cases = [
    { used_percentage: 27, total_input_tokens: 136883, current_usage: usage },
    { used_percentage: 27, total_input_tokens: 136883, context_window_size: 0, current_usage: usage },
    { used_percentage: 27, total_input_tokens: 136883, context_window_size: -100, current_usage: usage },
    { used_percentage: 27, total_input_tokens: 136883, context_window_size: 1048576, current_usage: { ...usage, input_tokens: -1 } },
    { used_percentage: 27, total_input_tokens: 136883, context_window_size: 1048576, current_usage: { ...usage, cache_creation_input_tokens: -1 } },
    { used_percentage: 27, total_input_tokens: 136883, context_window_size: 1048576, current_usage: { ...usage, cache_read_input_tokens: -1 } },
  ];
  for (const context_window of cases) {
    assert.equal(plain(render({ product: "antigravity", context_window }, noGit)), "", JSON.stringify(context_window));
  }
});

test("agy_context: omits Context when all current_usage input tokens are zero", () => {
  const context_window = {
    used_percentage: 27,
    total_input_tokens: 136883,
    context_window_size: 1048576,
    current_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 },
  };
  assert.equal(plain(render({ product: "antigravity", context_window }, noGit)), "");
});
