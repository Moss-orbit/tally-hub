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
