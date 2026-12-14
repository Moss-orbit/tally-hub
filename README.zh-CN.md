# tally-hub

[English](README.md) | 简体中文

给 **Claude Code** 和 **agy**（Antigravity CLI）用的 status line HUD。读取宿主通过 stdin 传给 status line 命令的
JSON，最多输出三行：

```
 Opus 5.5 |  Max 5x │  my-app │  main* │  Working │  $3.21 │  16m
Context █████░░░░░ 48% (192k/1M) │ Usage  ███░░░░░░░ 25% (↻ 4h 11m) |  ██░░░░░░░░ 16% (↻ 4d 22h)
Tokens 206k [in 205k (99% cached) · out 1.4k] │ TTFT 2.1s │ 86 tok/s
```

agy 下：

```
 3.5 Flash High |  Pro │  my-app │  main │  Idle │  42m
Context █░░░░░░░░░ 12% (125k/1M) │ Usage  ████████░░ 82% (↻ 1h 52m) |  █░░░░░░░░░ 13% (↻ 4d 21h)
Tokens 130k [in 125k · out 5k]
```

图标是 [Nerd Font](https://www.nerdfonts.com/) 字符。Ghostty、WezTerm、kitty 自带；其他终端需要把终端字体设成某个
Nerd Font。没有的话加 `--no-icons`：

```
Opus 5.5 | Max 5x │ my-app │ main* │ Working │ $3.21 │ 16m
Context █████░░░░░ 48% (192k/1M) │ Usage 5h ███░░░░░░░ 25% (↻ 4h 11m) | Weekly ██░░░░░░░░ 16% (↻ 4d 22h)
Tokens 206k [in 205k (99% cached) · out 1.4k] │ TTFT 2.1s │ 86 tok/s
```

## 显示什么

| 段 | Claude Code | agy |
|---|---|---|
| 模型 | `model.display_name`，去掉末尾的 `(… context)` | `model.display_name`，去掉 `Gemini ` / `Claude ` 前缀，拆掉括号 |
| 套餐 | `.claude.json` 的 `oauthAccount`：限额档位里有 `max_5x` / `max_20x` 时显示 `Max 5x` / `Max 20x`，否则显示 `Pro` / `Max` / `Team` / `Enterprise` | `plan_tier`（`Google AI Pro` → `Pro`） |
| 目录 | `workspace.current_dir`，没有时用 `cwd` | 同左 |
| 分支 | `git status`，有未提交改动时加 `*` | 同左 |
| 状态 | 由 `tally-hub hook` 写入（见下文）：`Working` / `Tool` / `Idle` | `agent_state`（`tool_use` → `Tool use`） |
| 费用 | `cost.total_cost_usd` | —（payload 里没有） |
| 时长 | `cost.total_duration_ms` | `~/.gemini/antigravity-cli/conversations/<conversation_id>.db` 创建至今的时间 |
| Context | `context_window.used_percentage`；括号里是 `total_input_tokens / context_window_size` | 同左 |
| Usage（5h / 周） | `rate_limits.five_hour` / `seven_day` | `quota.gemini-5h` / `gemini-weekly`；模型名含 claude、gpt 或 oss 的读 `3p-*` |
| Tokens | 最近一次请求的 `context_window.current_usage` | `total_input_tokens` / `total_output_tokens` |
| TTFT、速度 | 从 transcript 最后 256 KiB 估算 | — |

- 拿不到数据的段直接省略，不造数。
- Usage 一律显示**已用**百分比，agy 的 `remaining_fraction` 会换算。
- 进度条 10 格，按显示出来的整数百分比上色：低于 70% 绿，70% 起黄，90% 起红。
- Context 的百分比用宿主自己给的。Claude Code 从 2.1.336 起按自动压缩窗口计算，所以它可能比括号里的
  `已用 / 窗口` 更高。
- TTFT 是从请求（user 或 tool_result 条目）到最近一次回复第一个条目的时间。速度是这次回复的输出 token 数除以
  从请求到它最后一个条目的时间，包含 TTFT；不足 0.5 秒不显示速度。两者都是按 transcript 时间戳估算的。
- `↻` 倒计时和时长只在宿主重绘 status line 时更新。

### git

分支来自在 payload 目录里执行的 `git status --porcelain=v2 --branch`。它带 `GIT_OPTIONAL_LOCKS=0` 运行，不会和同时
进行的 commit 抢 `.git/index.lock`；超过 300 ms 直接结束进程。git 不存在、太慢或拒绝执行（不是仓库、仓库属于别的
用户）时不显示分支，其他错误会报到 stderr。在 Windows 上只从 `PATH` 里查找 git，工作区里的 `git.exe` 不会被执行。

## 安装

需要 Node 18 或更新版本。`dist/tally-hub.js` 是打好包的单文件，没有运行时依赖。

```sh
git clone <repo> ~/tally-hub
```

`node` 请写绝对路径：宿主启动命令时不一定加载你的 shell profile，nvm 装的 node 可能不在 `PATH` 里。

### Claude Code

`~/.claude/settings.json`：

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
    "Stop": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }]
  }
}
```

只有状态段需要这些 hooks。它们在 `$XDG_CACHE_HOME/tally-hub/state/`（默认 `~/.cache/tally-hub/state/`）下每个会话写
一个小文件。这些事件上已经有别的 hook 的话，把 tally-hub 这一项加在旁边即可。

### agy

`~/.gemini/antigravity-cli/settings.json`：

```json
{
  "statusLine": {
    "type": "command",
    "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js"
  }
}
```

agy 自己会报告状态，不需要 hooks。

### 试一下

```sh
echo '{"model":{"display_name":"Opus 4.5"},"cwd":"'"$PWD"'"}' | node dist/tally-hub.js
```

stdin 为空或不是 JSON 对象时，什么都不输出，原因写到 stderr，退出码 1。

## 开发

```sh
npm ci
npm test        # 类型检查 + 打包 + 全部测试
npm run build   # 只打包 dist/tally-hub.js
```

- `src/render.ts` 是纯函数 `render(payload, env)`。`src/main.ts` 读 stdin 和本地文件（`.claude.json`、hook 状态、
  transcript 尾部、agy 的会话数据库）。`src/git.ts` 负责调用 git。
- 测试用 `node:test`，直接运行 `.ts` 文件，需要 Node 22.18+（22.x）或 23.6+。
- 改了 `src/` 要把重新打包的 `dist/tally-hub.js` 一起提交。

## 还没做

- agy 的缓存率、TTFT 和速度（数据在 agy 的 SQLite 会话数据库里）
- 会话名，配置计数（CLAUDE.md、MCP 服务器、hooks）
- 按终端宽度截断，配置文件
