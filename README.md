# tally-hub

给 **Claude Code** 和 **agy**（Antigravity CLI）用的 statusLine HUD。读宿主通过 stdin 传来的 JSON，输出两行：

```
Opus 4.5 │ tally-hub │ main* │ $0.42
Context █░░░░░░░░░ 12% (24k/200k) │ Usage ████████░░ 82% (↻ 1h 52m) | █░░░░░░░░░ 13% (↻ 4d 21h)
```

agy 下第一行多出套餐和状态：

```
3.5 Flash High | Pro │ agy-hud │ main │ Idle
```

## 显示什么

| 段 | Claude Code 来源 | agy 来源 |
|---|---|---|
| 模型 | `model.display_name` | `model.display_name`（去掉 `Gemini ` / `Claude ` 前缀） |
| 套餐 | — | `plan_tier`（`Google AI Pro` → `Pro`） |
| 目录 | `workspace.current_dir` | `workspace.current_dir` |
| 分支 | `git status`，有未提交改动加 `*` | 同左 |
| 状态 | — | `agent_state` |
| 费用 | `cost.total_cost_usd` | — |
| Context | `context_window.used_percentage` / `context_window_size` | 同左 |
| Usage（5h / 周） | `rate_limits.five_hour` / `seven_day` | `quota.gemini-5h` / `gemini-weekly`；非 Gemini 模型读 `3p-*` |

- Usage 一律显示**已用** %，agy 的 `remaining_fraction` 会换算。
- 进度条 10 格：低于 70% 绿，70–89% 黄，90% 起红。
- payload 里没有的段直接省略，不造数。比如 API key 用户没有 `rate_limits`，就不显示 Usage。
- 不在 git 仓库里、没装 git，或 git 300ms 内没返回，就不显示分支。
- `↻` 倒计时只在宿主重绘 status line 时更新，空闲时会停在上次的值。

宿主判定：`product === "antigravity"` 是 agy，其他都按 Claude Code 处理。

## 安装

需要 Node 18+。`dist/tally-hub.js` 是打好包的单文件，没有运行时依赖。

```sh
git clone <repo> ~/tally-hub
```

**Claude Code**：`~/.claude/settings.json`

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /Users/you/tally-hub/dist/tally-hub.js"
  }
}
```

**agy**：`~/.gemini/antigravity-cli/settings.json`，写法同上。

`node` 用绝对路径更稳：宿主启动命令时不一定加载你的 shell profile，nvm 装的 node 可能不在 `PATH` 里。

手动试一下：

```sh
echo '{"model":{"display_name":"Opus 4.5"},"cwd":"'"$PWD"'"}' | node dist/tally-hub.js
```

stdin 为空或不是 JSON 对象时，什么都不输出，原因写到 stderr，退出码 1。

## 开发

```sh
npm ci
npm test        # typecheck + 打包 + 全部测试
npm run build   # 只打包 dist/tally-hub.js
```

- 源码在 `src/`：`render.ts` 是纯函数 `render(payload, { now, git })`，`main.ts` 负责读 stdin 和调用 git。
- 测试用 `node:test`，Node 22.18+ 可以直接跑 `.ts`。
- 改了 `src/` 要把重新打包的 `dist/tally-hub.js` 一起提交。

## 还没做

- 第三行 Tokens / TTFT / 速度
- 终端宽度截断、Nerd Font 图标、配置文件
- agy 额度的补偿探测：agy 刚结束一轮时，payload 里的额度可能滞后几分钟
