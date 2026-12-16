# tally-hub

[English](README.md) | 简体中文

给 **Claude Code** 和 **agy**（Antigravity CLI）用的 status line HUD。读取宿主通过 stdin 传给 status line 命令的
JSON，最多输出三行：

```
 Opus 5.5   Team Premium •  my-app •  main* •  Working •  $3.21 •  16m
Context ██░░░░░░░░ 19% 192k/1M •  ███░░░░░░░ 25% ↻ 4h 11m •  ██░░░░░░░░ 16% ↻ 4d 22h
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
Context ██░░░░░░░░ 19% 192k/1M • 5h ███░░░░░░░ 25% ↻ 4h 11m • Weekly ██░░░░░░░░ 16% ↻ 4d 22h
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
| Context | `total_input_tokens` 除以 `context_window_size`；total 为 0 或缺失、或没有窗口大小时用 `used_percentage` | `context_window.current_usage`（`input_tokens + cache_creation_input_tokens + cache_read_input_tokens`）除以 `context_window_size` |
| Usage（5h / 周） | `rate_limits.five_hour` / `seven_day` | `quota.gemini-5h` / `gemini-weekly`；模型名含 claude、gpt 或 oss 的读 `3p-*` |
| Tokens | 最近一次请求的 `context_window.current_usage` | 会话数据库 `gen_metadata` 里最近一次有输出的请求；没有时用 `total_input_tokens` / `total_output_tokens` |
| 速度 | 从 transcript 最后 256 KiB 估算 | 这次请求的输出 ÷ 它记录的生成耗时（不足 0.5 秒不显示） |

- 拿不到数据的段直接省略，不造数。
- Usage 一律显示**已用**百分比，agy 的 `remaining_fraction` 会换算。
- 进度条 10 格，按显示出来的整数百分比上色：低于 70% 绿，70% 起黄，90% 起红。
- 颜色：第 1 行每段各一种颜色（模型粗体亮白、套餐品红、目录蓝、分支绿色，有未提交改动时黄色，状态 Working 黄、
  Tool 青、Idle 灰，时长灰）。第 2、3 行是青色，只有进度条的实心格按用量变色。段与段之间用灰色的 `•` 分隔。
- Context 按模型的整个窗口计算，百分比与后面的 `已用/窗口` 一致。宿主自己的 `used_percentage` 按自动压缩窗口
  计算（Claude Code 从 2.1.336 起），Claude Code 只在 total 为 0 或缺失、或没有窗口大小时才退回用它。agy 侧
  用 `current_usage` 除以 `context_window_size`，因为 agy 的
  `used_percentage` 按自动压缩阈值计算且 `total_input_tokens` 会高于最近一次请求的实际输入，
  导致百分比与 `已用/窗口` 不一致甚至超过 100%。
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

全部功能需要 Node 22.15 及以上（Node 18 及以上也能用，只是没有 agy 的缓存率和速度）。`dist/tally-hub.js`
是打包好的单个文件，没有运行时依赖，不需要构建。

### Claude Code

在 Claude Code 里执行：

```
/plugin marketplace add Moss-orbit/tally-hub
/plugin install tally-hub@tally-hub
/tally-hub:setup
```

插件自带状态段需要的 hooks；`/tally-hub:setup` 把 status line 指向它。setup 把 `statusLine` 写进
`$CLAUDE_CONFIG_DIR/settings.json`（没设时写 `~/.claude/settings.json`；`CLAUDE_CONFIG_DIR` 指向别处时，比如 Orca 的
profile，两份都写：Orca 会用 `~/.claude/settings.json` 重新生成各个 profile，并在第一次发现那里没有 statusLine 时装上它自己的），用运行它的那个 `node` 的绝对路径，
写之前先备份成 `settings.json.bak-tally-hub-<时间>`，并打印被替换的 status line。写入的命令每次重绘都运行
已安装的最新版本，所以插件升级后不用重新 setup。重复运行不会改动任何东西。

插件需要 Claude Code 2.1.335 或更新版本：它的 hooks 文件里有 `Interrupt` 事件，更旧的 Claude Code 会拒绝整个文件，
tally-hub 的 hook 一个都不会加载，状态段一直为空。这些 hook 从 Claude Code 启动时的 `PATH` 里找 `node`；setup 在那里
找不到 `node` 时会给出警告（比如 node 是 nvm 装的，而 Claude Code 不是从加载了 shell 配置的终端启动的）。会让 Claude 继续干活的
Stop hook（比如 `/goal`）在继续时不触发任何事件，所以状态会显示 `Idle`，直到下一次调用工具。这些 hooks 在
`$XDG_CACHE_HOME/tally-hub/state/`（默认 `~/.cache/tally-hub/state/`）下每个会话写一个小文件。

卸载：先 `/tally-hub:setup --remove`（只有 status line 是 tally-hub 的才会删），再 `/plugin uninstall tally-hub@tally-hub`。
remove 不会恢复 setup 当初替换掉的 status line（在 Orca 里就是 Orca 自己的那个，Orca 不会再装一次）：setup 当时打印过它，
也留了备份，可以从备份恢复。

### agy

```sh
git clone https://github.com/Moss-orbit/tally-hub
agy plugin install ./tally-hub
node ~/.gemini/config/plugins/tally-hub/dist/tally-hub.js setup agy
```

`setup agy` 用同样的方式把 `statusLine` 写进 `~/.gemini/antigravity-cli/settings.json`：`node` 用绝对路径，
先备份，打印被替换的 status line，重复运行不改动。agy 自己报告状态，不需要 hooks。在 clone 里 `git pull` 之后，
再执行一次 `agy plugin install ./tally-hub`。

卸载：先 `node ~/.gemini/config/plugins/tally-hub/dist/tally-hub.js setup agy --remove`，再 `agy plugin uninstall tally-hub`。

### Codex

Codex 的状态栏不能运行命令，只能显示它自带的条目。`setup codex` 按 tally-hub 的顺序挑了最接近的几项（模型、目录、
分支、状态、费用、Context、5h 和周额度、Tokens）：

```sh
node ~/.gemini/config/plugins/tally-hub/dist/tally-hub.js setup codex   # 也可以用任何一份 clone 里的 dist/tally-hub.js
```

它把 `status_line` 写进 `$CODEX_HOME/config.toml`（没设时写 `~/.codex/config.toml`）的 `[tui]` 表里，没有这张表就加上，
其他行一个不动；备份、打印和重复运行的规则和另外两个一样。`tui` 写成内联表（`tui = { … }`）或点号键
（`tui.status_line = …`）时拒绝修改。这些条目由 Codex 自己画，样式、颜色和进度条都是 Codex 的，不是 tally-hub 的；
Codex 没有套餐和时长条目，费用条目也只在企业工作区才显示。每次修改都会用 TOML 解析器（打包进 dist 的 smol-toml，见 THIRD_PARTY_NOTICES.md）检查：
改完的文件必须能解析，并且只有 `tui.status_line` 不同，否则什么都不写。`setup codex --remove` 只在内容和 tally-hub 那组完全一样时才删掉这一行。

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
