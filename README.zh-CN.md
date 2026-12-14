# tally-hub

[English](README.md) | 简体中文

给 **Claude Code** 和 **agy**（Antigravity CLI）用的 status line HUD。读取宿主通过 stdin 传给 status line 命令的
JSON，最多输出三行：

```
 Opus 5.5   Team Premium •  my-app •  main* •  Working •  $3.21 •  16m
Context █████░░░░░ 48% 192k/1M •  ███░░░░░░░ 25% ↻ 4h 11m •  ██░░░░░░░░ 16% ↻ 4d 22h
Tokens 206k  in 205k (99% cached)  out 1.4k • 86 tok/s
```

agy 下：

```
 3.5 Flash High   Pro •  my-app •  main •  Idle •  42m
Context █░░░░░░░░░ 12% 125k/1M •  ████████░░ 82% ↻ 1h 52m •  █░░░░░░░░░ 13% ↻ 4d 21h
Tokens 191k  in 191k (98% cached)  out 205 • 299 tok/s
```

图标是 [Nerd Font](https://www.nerdfonts.com/) 字符。Ghostty、WezTerm、kitty 自带；其他终端需要把终端字体设成某个
Nerd Font。没有的话加 `--no-icons`：

```
Opus 5.5  Team Premium • my-app • main* • Working • $3.21 • 16m
Context █████░░░░░ 48% 192k/1M • 5h ███░░░░░░░ 25% ↻ 4h 11m • Weekly ██░░░░░░░░ 16% ↻ 4d 22h
Tokens 206k  in 205k (99% cached)  out 1.4k • 86 tok/s
```

## 显示什么

| 段 | Claude Code | agy |
|---|---|---|
| 模型 | `model.display_name`，去掉末尾的 `(… context)` | `model.display_name`，去掉 `Gemini ` / `Claude ` 前缀，拆掉括号 |
| 套餐 | `.claude.json` 的 `oauthAccount`：Max 组织在 `max_5x` / `max_20x` 档位显示 `Max 5x` / `Max 20x`，Team 组织在这类档位显示 `Team Premium`，否则显示 `Pro` / `Max` / `Team` / `Enterprise` | `plan_tier`（`Google AI Pro` → `Pro`） |
| 目录 | `workspace.current_dir`，没有时用 `cwd` | 同左 |
| 分支 | `git status`，有未提交改动时加 `*` | 同左 |
| 状态 | 由 `tally-hub hook` 写入（见下文）：`Working` / `Tool` / `Idle` | `agent_state`（`tool_use` → `Tool use`） |
| 费用 | `cost.total_cost_usd` | —（payload 里没有） |
| 时长 | `cost.total_duration_ms` | `~/.gemini/antigravity-cli/conversations/<conversation_id>.db` 创建至今的时间 |
| Context | `context_window.used_percentage`，后面跟 `total_input_tokens / context_window_size` | 同左 |
| Usage（5h / 周） | `rate_limits.five_hour` / `seven_day` | `quota.gemini-5h` / `gemini-weekly`；模型名含 claude、gpt 或 oss 的读 `3p-*` |
| Tokens | 最近一次请求的 `context_window.current_usage` | 会话数据库 `gen_metadata` 里最近一次有输出的请求；没有时用 `total_input_tokens` / `total_output_tokens` |
| 速度 | 从 transcript 最后 256 KiB 估算 | 这次请求的输出 ÷ 它记录的生成耗时（不足 0.5 秒不显示） |

- 拿不到数据的段直接省略，不造数。
- Usage 一律显示**已用**百分比，agy 的 `remaining_fraction` 会换算。
- 进度条 10 格，按显示出来的整数百分比上色：低于 70% 绿，70% 起黄，90% 起红。
- 颜色：第 1 行每段各一种颜色（模型粗体亮白、套餐品红、目录蓝、分支绿色，有未提交改动时黄色，状态 Working 黄、
  Tool 青、Idle 灰，时长灰）。第 2、3 行是青色，只有进度条的实心格按用量变色。段与段之间用灰色的 `•` 分隔。
- Context 的百分比用宿主自己给的。Claude Code 从 2.1.336 起按自动压缩窗口计算，所以它可能比后面的
  `已用/窗口` 更高。
- 速度是最近一次回复的输出 token 数，除以从请求（user 或 tool_result 条目）到这次回复最后一个条目的时间；不足
  0.5 秒不显示。这是估算值：transcript 在每个内容块写完时才记时间，给不出首 token 的时间，所以 HUD 不显示 TTFT。
  Claude Code 自己写的 API 报错条目会被跳过。
- agy 的 `gen_metadata` 是没有公开格式的 protobuf，字段编号取自 agy-hud，并用本机会话核对过。读它需要 `node:sqlite`
  并用 URL 打开（Node 22.15 及以上）；没有时 agy 的 Tokens 行退回 payload 的总数，并在 stderr 写明原因。agy
  没在用的会话用 SQLite 的 `immutable=1` 只读打开，HUD 不会生成 `-wal` 或 `-shm` 文件（除非 agy 恰好在检查和打开之间关闭了会话）；只剩 `-wal` 而没有 `-shm`
  时不读（里面可能有更新的记录），同样退回总数。
- 可选的本地文件（transcript、`.claude.json`、hook 状态、agy 会话数据库）不存在时，只是省略对应的段。存在但读不了
  （`.claude.json` 还包括解析不了）时，同样省略那一段，并把原因写到 stderr；status line 其余部分照常显示。transcript
  里解析不了的行会逐行跳过，因为读到的末尾往往从半行开始。
- `↻` 倒计时和时长只在宿主重绘 status line 时更新。

### git

分支来自在 payload 目录里执行的 `git status --porcelain=v2 --branch`。它带 `GIT_OPTIONAL_LOCKS=0` 运行，不会和同时
进行的 commit 抢 `.git/index.lock`；超过 300 ms 直接结束进程。git 不存在、太慢或拒绝执行（不是仓库、仓库属于别的
用户）或崩溃时不显示分支。其他错误（比如工作目录其实是个文件）会让 HUD 停止：什么都不输出，错误写到 stderr，
退出码 1。在 Windows 上只从 `PATH` 里查找 git，工作区里的 `git.exe` 不会被执行。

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
    "PostToolUseFailure": [{ "matcher": "", "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "/absolute/path/to/node /Users/you/tally-hub/dist/tally-hub.js hook" }] }]
  }
}
```

只有状态段需要这些 hooks。`Interrupt` 需要 Claude Code 2.1.335 或更新版本，`StopFailure` 需要 2.1.78 或更新版本。
**旧版 Claude Code 请删掉它不认识的条目**：2.1.101 之前，只要有一个不认识的 hook 事件，Claude Code 就会忽略整个设置
文件，`statusLine` 也一起失效。没有这两项的话，按 Esc、拒绝权限或遇到 API 报错后，状态可能一直停在 `Working` 或 `Tool`，
直到下一次发送提示。会让 Claude 继续干活的 Stop hook（比如 `/goal`）在继续时不触发任何事件，所以状态会显示 `Idle`，
直到下一次调用工具。这些 hooks 在 `$XDG_CACHE_HOME/tally-hub/state/`（默认 `~/.cache/tally-hub/state/`）下每个会话写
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

- TTFT。agy 有记录，Claude Code 没有，所以两边都不显示。
- 会话名，配置计数（CLAUDE.md、MCP 服务器、hooks）
- 清理旧的 hook 状态文件（每个会话一个小文件）
- 按终端宽度截断，配置文件
