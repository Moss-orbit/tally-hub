# tally-hub

English | [简体中文](README.zh-CN.md)

A status line HUD for **Claude Code** and **agy** (Antigravity CLI). It reads the JSON the host pipes to
the status line command and prints up to three lines:

```
 Opus 5.5   Team Premium •  my-app •  main* •  Working •  $3.21 •  16m
Context █████░░░░░ 48% 192k/1M •  ███░░░░░░░ 25% ↻ 4h 11m •  ██░░░░░░░░ 16% ↻ 4d 22h
Tokens 206k  in 205k (99% cached)  out 1.4k • 86 tok/s
```

Under agy:

```
 3.5 Flash High   Pro •  my-app •  main •  Idle •  42m
Context █░░░░░░░░░ 12% 125k/1M •  ████████░░ 82% ↻ 1h 52m •  █░░░░░░░░░ 13% ↻ 4d 21h
Tokens 191k  in 191k (98% cached)  out 205 • 299 tok/s
```

The icons are [Nerd Font](https://www.nerdfonts.com/) glyphs. Ghostty, WezTerm and kitty ship them; other
terminals need a Nerd Font set as the terminal font. Without one, add `--no-icons`:

```
Opus 5.5  Team Premium • my-app • main* • Working • $3.21 • 16m
Context █████░░░░░ 48% 192k/1M • 5h ███░░░░░░░ 25% ↻ 4h 11m • Weekly ██░░░░░░░░ 16% ↻ 4d 22h
Tokens 206k  in 205k (99% cached)  out 1.4k • 86 tok/s
```

## What it shows

| Segment | Claude Code | agy |
|---|---|---|
| Model | `model.display_name`, without a trailing `(… context)` | `model.display_name`, without the `Gemini ` / `Claude ` prefix, parentheses unwrapped |
| Plan | `.claude.json` → `oauthAccount`: a Max org on a `max_5x` / `max_20x` tier is `Max 5x` / `Max 20x`, a team org on one is `Team Premium`, else `Pro` / `Max` / `Team` / `Enterprise` | `plan_tier` (`Google AI Pro` → `Pro`) |
| Directory | `workspace.current_dir`, else `cwd` | same |
| Branch | `git status`; `*` when anything is uncommitted | same |
| State | written by the `tally-hub hook` hooks (see below): `Working` / `Tool` / `Idle` | `agent_state` (`tool_use` → `Tool use`) |
| Cost | `cost.total_cost_usd` | — (not in the payload) |
| Duration | `cost.total_duration_ms` | age of `~/.gemini/antigravity-cli/conversations/<conversation_id>.db` |
| Context | `context_window.used_percentage`, then `total_input_tokens / context_window_size` | same |
| Usage, 5h and weekly | `rate_limits.five_hour` / `seven_day` | `quota.gemini-5h` / `gemini-weekly`; models named claude, gpt or oss read `3p-*` |
| Tokens | `context_window.current_usage` of the latest request | the newest request with output in `gen_metadata` of the conversation database; without one, `total_input_tokens` / `total_output_tokens` |
| Speed | estimated from the last 256 KiB of the transcript | output over the recorded generation time of that request (none under 0.5 s) |

- A segment whose data is missing is left out. Nothing is invented.
- Usage shows the **used** percentage; agy's `remaining_fraction` is converted.
- Bars have 10 cells: green below 70%, yellow from 70%, red from 90% of the displayed whole percent.
- Colours: on the first line each segment has its own (model bold white, plan magenta, directory blue,
  branch green or yellow when dirty, state yellow / cyan / grey for Working / Tool / Idle, duration grey).
  The second and third lines are cyan; only the filled bar cells take the usage colour. Segments are
  separated by a grey `•`.
- The Context percentage is the host's own. Since Claude Code 2.1.336 it is measured against the
  auto-compact window, so it can run ahead of the `used/window` figures after it.
- Speed is the latest response's output tokens divided by the time from the request (the user or
  tool-result entry) to the response's last entry; spans under 0.5 s show no speed. It is an estimate:
  the transcript stamps each content block when it completes, so it cannot give the time to the first
  token, and the HUD shows no TTFT. Claude Code's own API-error notices are skipped.
- agy's `gen_metadata` is undocumented protobuf; its field numbers were taken from agy-hud and checked against
  local conversations. Reading it needs `node:sqlite` opened by URL (Node 22.15+); without it the agy
  Tokens line falls back to the payload totals and says why on stderr. A conversation agy does not hold
  open is read with SQLite's `immutable=1`, so the HUD does not create `-wal` or `-shm` files (unless agy
  closes the conversation in the instant between the check and the open); a `-wal` left
  without its `-shm` is refused (it may hold newer rows), with the same fallback.
- An optional local file (the transcript, `.claude.json`, the hook state, agy's conversation database)
  that is missing just leaves its segment out. One that exists but cannot be read (or, for `.claude.json`,
  parsed) also leaves its segment out and writes the reason to stderr; the rest of the status line still
  renders. Transcript lines that do not parse are skipped one by one, since the tail starts mid-line.
- `↻` countdowns and the duration only move when the host redraws the status line.

### git

The branch comes from `git status --porcelain=v2 --branch` in the payload's directory. It runs with
`GIT_OPTIONAL_LOCKS=0`, so it never takes `.git/index.lock` from a commit running at the same time, and it is
killed after 300 ms. A missing git, a slow one, a refusal (not a repository, dubious ownership) or a crash
leaves the branch out. Any other failure (for example a working directory that is a file) stops the HUD:
nothing is printed, the error goes to stderr and the exit code is 1. On Windows git is looked up on `PATH` only, so a
`git.exe` inside the workspace never runs.

## Install

Node 18 or newer. `dist/tally-hub.js` is a single bundled file with no runtime dependencies.

```sh
git clone <repo> ~/tally-hub
```

Use an absolute path to `node`: the host may start the command without your shell profile, so a node from
nvm may not be on `PATH`.

### Claude Code

`~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js"
  },
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "PreToolUse": [{ "matcher": "", "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "PostToolUse": [{ "matcher": "", "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "PostToolUseFailure": [{ "matcher": "", "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }]
  }
}
```

The hooks are only needed for the State segment. `Interrupt` needs Claude Code 2.1.335 or newer and
`StopFailure` 2.1.78 or newer. **On an older Claude Code, delete the entries it does not know:** before
2.1.101 one unknown hook event makes Claude Code ignore the whole settings file, the `statusLine` entry
included. Without them the state can stay on `Working` or `Tool` after Esc, a denied permission or an API
error until the next prompt. A Stop hook that keeps Claude going (such as `/goal`) fires no event when the
work resumes, so the state shows `Idle` until the next tool call. The hooks write one small file per session under
`$XDG_CACHE_HOME/tally-hub/state/` (default `~/.cache/tally-hub/state/`). If you already have hooks for these
events, add the tally-hub entry next to them.

### agy

`~/.gemini/antigravity-cli/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js"
  }
}
```

agy reports its own state, so it needs no hooks.

### Try it

```sh
echo '{"model":{"display_name":"Opus 4.5"},"cwd":"'"$PWD"'"}' | node dist/tally-hub.js
```

When stdin is empty or not a JSON object, nothing is printed, the reason goes to stderr, and the exit code
is 1.

## Development

```sh
npm ci
npm test        # type-check + bundle + all tests
npm run build   # bundle dist/tally-hub.js only
```

- `src/render.ts` is the pure function `render(payload, env)`. `src/main.ts` reads stdin and the local files
  (`.claude.json`, the hook state, the transcript tail, agy's conversation database). `src/git.ts` runs git.
- Tests use `node:test` and run the `.ts` files directly, which needs Node 22.18+ (22.x) or 23.6+.
- Commit the rebuilt `dist/tally-hub.js` with every change to `src/`.

## Not done yet

- TTFT. agy records it, Claude Code does not, so neither host shows it.
- Session name, config counts (CLAUDE.md, MCP servers, hooks)
- Cleaning up old hook state files (one small file per session)
- Truncating to the terminal width, a config file
