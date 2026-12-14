// src/main.ts
import { closeSync, fstatSync, mkdirSync as mkdirSync2, openSync, readFileSync as readFileSync2, readSync, renameSync as renameSync2, statSync as statSync4, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join2 } from "node:path";

// src/git.ts
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";
function findOnPath(name, pathEnv, isFile2) {
  for (const entry of pathEnv.split(";")) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (!win32.isAbsolute(dir)) continue;
    const candidate = win32.join(dir, `${name}.exe`);
    if (isFile2(candidate)) return candidate;
  }
  return void 0;
}
var isFile = (p) => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
function readGit(cwd) {
  const git = process.platform === "win32" ? findOnPath("git", process.env.PATH ?? "", isFile) : "git";
  if (!git) return null;
  let out;
  try {
    out = execFileSync(git, ["status", "--porcelain=v2", "--branch"], {
      cwd,
      encoding: "utf8",
      timeout: 300,
      killSignal: "SIGKILL",
      // a git that ignores SIGTERM would otherwise hold the status line until it exits
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }
      // never refresh the index under a concurrent commit
    });
  } catch (e) {
    const err = e;
    if (err.code === "ENOENT" || err.code === "ETIMEDOUT") return null;
    if (err.code === void 0 && (typeof err.status === "number" && err.status !== 0 || err.signal)) return null;
    throw e;
  }
  const lines = out.split("\n").filter(Boolean);
  const head = lines.find((l) => l.startsWith("# branch.head "))?.slice("# branch.head ".length);
  if (!head) return null;
  return { branch: head, dirty: lines.some((l) => !l.startsWith("#")) };
}

// src/render.ts
var ICON = {
  model: "\uF4BC",
  plan: "\uF005",
  dir: "\uF07B",
  branch: "\uE725",
  state: "\uF0E7",
  cost: "\uF0D6",
  duration: "\uF252",
  fiveHour: "\uF017",
  weekly: "\uF073"
};
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
var str = (v) => typeof v === "string" && v !== "" ? v : void 0;
var validDate = (d) => Number.isNaN(d.getTime()) ? void 0 : d;
var workspaceDir = (p) => str(p?.workspace?.current_dir) ?? str(p?.cwd);
function contextOf(p) {
  const usedPct = num(p.context_window?.used_percentage);
  if (usedPct === void 0) return void 0;
  return { usedPct, used: num(p.context_window?.total_input_tokens), size: num(p.context_window?.context_window_size) };
}
var ORG_PLAN = {
  claude_pro: "Pro",
  claude_max: "Max",
  claude_team: "Team",
  claude_enterprise: "Enterprise"
};
function claudePlan(config) {
  const account = config?.oauthAccount;
  const org = str(account?.organizationType);
  const max = str(account?.userRateLimitTier)?.match(/max_(\d+x)/);
  if (max && org === "claude_max") return `Max ${max[1]}`;
  if (max && org === "claude_team") return "Team Premium";
  return org !== void 0 && Object.hasOwn(ORG_PLAN, org) ? ORG_PLAN[org] : void 0;
}
function claudeTokens(p) {
  const u = p.context_window?.current_usage;
  const fresh = num(u?.input_tokens);
  const created = num(u?.cache_creation_input_tokens);
  const read = num(u?.cache_read_input_tokens);
  const output = num(u?.output_tokens);
  if (fresh === void 0 || created === void 0 || read === void 0 || output === void 0) return void 0;
  const input = fresh + created + read;
  if (input + output === 0) return void 0;
  return { input, output, cachedPct: cachedPct(read, input) };
}
function transcriptSpeed(tail) {
  if (!tail) return void 0;
  const entries = [];
  for (const line of tail.split("\n")) {
    try {
      const e = JSON.parse(line);
      if ((e?.type === "user" || e?.type === "assistant") && !e.isSidechain && str(e.timestamp)) entries.push(e);
    } catch {
    }
  }
  const isResponse = (e) => e.type === "assistant" && !e.isApiErrorMessage && e.message?.model !== "<synthetic>";
  const last = [...entries].reverse().find((e) => isResponse(e) && str(e.message?.id));
  if (!last) return void 0;
  const id = last.message.id;
  const first = entries.findIndex((e) => e.type === "assistant" && e.message?.id === id);
  const start = entries.slice(0, first).reverse().find((e) => e.type === "user");
  if (!start) return void 0;
  const t0 = Date.parse(start.timestamp);
  const spanSec = (Date.parse(last.timestamp) - t0) / 1e3;
  if (!(Date.parse(entries[first].timestamp) >= t0)) return void 0;
  const output = num(last.message?.usage?.output_tokens);
  return speed(output, spanSec);
}
function fromClaude(p, env) {
  const ccWindow = (w) => {
    const usedPct = num(w?.used_percentage);
    if (usedPct === void 0) return void 0;
    const reset = num(w?.resets_at);
    return { usedPct, resetAt: reset === void 0 ? void 0 : validDate(new Date(reset * 1e3)) };
  };
  return {
    // "Opus 4.5 (1M context)" -> "Opus 4.5"
    model: str(p.model?.display_name)?.replace(/\s*\([^)]*context\)\s*$/i, ""),
    plan: claudePlan(env.claudeConfig),
    state: env.state,
    dir: workspaceDir(p),
    cost: num(p.cost?.total_cost_usd),
    durationSec: num(p.cost?.total_duration_ms) === void 0 ? void 0 : p.cost.total_duration_ms / 1e3,
    tokens: claudeTokens(p),
    tokPerSec: transcriptSpeed(env.transcriptTail),
    context: contextOf(p),
    fiveHour: ccWindow(p.rate_limits?.five_hour),
    weekly: ccWindow(p.rate_limits?.seven_day)
  };
}
function fromAgy(p, env) {
  const model = str(p.model?.display_name);
  const family = model && /claude|gpt|oss/i.test(model) ? "3p" : "gemini";
  const agyWindow = (w) => {
    const left = num(w?.remaining_fraction);
    if (left === void 0) return void 0;
    const reset = str(w?.reset_time);
    return { usedPct: (1 - left) * 100, resetAt: reset === void 0 ? void 0 : validDate(new Date(reset)) };
  };
  const state = str(p.agent_state)?.replace(/_/g, " ");
  return {
    // "Gemini 3.5 Flash (High)" -> "3.5 Flash High"
    model: model?.replace(/^(Gemini|Claude) /, "").replace(/\(([^)]*)\)/g, "$1"),
    plan: str(p.plan_tier)?.replace(/^Google AI /, ""),
    state: state && state[0].toUpperCase() + state.slice(1),
    dir: workspaceDir(p),
    durationSec: env.agyStartedAt && (env.now.getTime() - env.agyStartedAt.getTime()) / 1e3,
    // spec agy_tokens / agy_speed: the database's newest request when there is one, else the payload totals
    tokens: env.agyUsage ? agyRequestTokens(env.agyUsage) : agyTokens(p),
    tokPerSec: speed(env.agyUsage?.output, env.agyUsage?.genSec),
    context: contextOf(p),
    fiveHour: agyWindow(p.quota?.[`${family}-5h`]),
    weekly: agyWindow(p.quota?.[`${family}-weekly`])
  };
}
function agyRequestTokens(u) {
  const input = u.input + u.cacheRead;
  return { input, output: u.output, cachedPct: cachedPct(u.cacheRead, input) };
}
function agyTokens(p) {
  const input = num(p.context_window?.total_input_tokens);
  const output = num(p.context_window?.total_output_tokens);
  return input === void 0 || output === void 0 ? void 0 : { input, output };
}
var cachedPct = (read, input) => input > 0 ? read / input * 100 : void 0;
var speed = (output, sec) => output !== void 0 && sec !== void 0 && sec >= 0.5 ? output / sec : void 0;
var basename = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
function tokens(n) {
  if (Math.round(n / 1e3) >= 1e3) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (Math.round(n / 100) >= 100) return `${Math.round(n / 1e3)}k`;
  if (Math.round(n) >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}
var paint = (code, s) => `\x1B[${code}m${s}\x1B[0m`;
var SEP = ` ${paint(90, "\u2022")} `;
var LINE23 = 36;
var STATE_COLOR = { Working: 33, Tool: 36, Idle: 90 };
function meter(label, pct, rest) {
  const shown = Math.round(pct);
  const filled = Math.max(0, Math.min(10, Math.round(shown / 10)));
  const color = shown >= 90 ? 31 : shown >= 70 ? 33 : 32;
  const blocks = filled ? paint(color, "\u2588".repeat(filled)) : "";
  return paint(LINE23, `${label} `) + blocks + paint(LINE23, `${"\u2591".repeat(10 - filled)} ${shown}%${rest}`);
}
function span(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
function countdown(resetAt, now) {
  const s = (resetAt.getTime() - now.getTime()) / 1e3;
  return s < 1 ? void 0 : span(s);
}
function windowText(label, w, now) {
  const left = w.resetAt && countdown(w.resetAt, now);
  return meter(label, w.usedPct, left ? ` \u21BB ${left}` : "");
}
function render(payload, env) {
  const p = payload;
  const hud = p.product === "antigravity" ? fromAgy(p, env) : fromClaude(p, env);
  const icon = (glyph, text) => env.icons ? `${glyph} ${text}` : text;
  const identity = [];
  const head = [hud.model && paint("1;97", icon(ICON.model, hud.model)), hud.plan && paint(35, icon(ICON.plan, hud.plan))];
  if (head.some(Boolean)) identity.push(head.filter(Boolean).join("  "));
  if (hud.dir) identity.push(paint(34, icon(ICON.dir, basename(hud.dir))));
  if (env.git) identity.push(paint(env.git.dirty ? 33 : 32, icon(ICON.branch, env.git.branch + (env.git.dirty ? "*" : ""))));
  if (hud.state) {
    const text = icon(ICON.state, hud.state);
    identity.push(Object.hasOwn(STATE_COLOR, hud.state) ? paint(STATE_COLOR[hud.state], text) : text);
  }
  if (hud.cost !== void 0) identity.push(icon(ICON.cost, `$${hud.cost.toFixed(2)}`));
  if (hud.durationSec !== void 0) identity.push(paint(90, icon(ICON.duration, span(hud.durationSec))));
  const usage = [];
  if (hud.context) {
    const { usedPct, used, size } = hud.context;
    const amounts = used !== void 0 && size !== void 0 ? ` ${tokens(used)}/${tokens(size)}` : "";
    usage.push(meter("Context", usedPct, amounts));
  }
  if (hud.fiveHour) usage.push(windowText(env.icons ? ICON.fiveHour : "5h", hud.fiveHour, env.now));
  if (hud.weekly) usage.push(windowText(env.icons ? ICON.weekly : "Weekly", hud.weekly, env.now));
  const perf = [];
  if (hud.tokens) {
    const { input, output, cachedPct: cachedPct2 } = hud.tokens;
    const cached = cachedPct2 === void 0 ? "" : ` (${Math.floor(cachedPct2)}% cached)`;
    perf.push(paint(LINE23, `Tokens ${tokens(input + output)}  in ${tokens(input)}${cached}  out ${tokens(output)}`));
  }
  if (hud.tokPerSec !== void 0) perf.push(paint(LINE23, `${Math.round(hud.tokPerSec)} tok/s`));
  return [identity, usage, perf].map((line) => line.join(SEP)).filter(Boolean).join("\n");
}

// src/agydb.ts
import { createRequire } from "node:module";
import { existsSync, statSync as statSync2 } from "node:fs";
import { pathToFileURL } from "node:url";
function readAgyUsage(dbPath, beforeClose = () => {
}, load = createRequire(import.meta.url)) {
  const before = stamp(dbPath);
  const wal = existsSync(`${dbPath}-wal`), shm = existsSync(`${dbPath}-shm`);
  if (wal && !shm) throw new Error(`${dbPath}-wal without -shm`);
  const live = wal && shm;
  const url = pathToFileURL(dbPath);
  if (!live) url.searchParams.set("immutable", "1");
  const { DatabaseSync } = withoutSqliteWarning(() => load("node:sqlite"));
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    for (const row of db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx DESC").iterate()) {
      const usage = decodeRow(row.data, row.idx);
      if (usage.output > 0) return usage;
    }
    return void 0;
  } finally {
    try {
      beforeClose();
    } finally {
      db.close();
    }
    if (!live && stamp(dbPath) !== before) throw new Error("gen_metadata changed while it was read");
  }
}
var stamp = (path) => {
  const st = statSync2(path);
  return `${st.size}:${st.mtimeMs}`;
};
function withoutSqliteWarning(load) {
  const emit = process.emitWarning;
  process.emitWarning = ((warning, ...rest) => {
    if (!String(warning).includes("SQLite is an experimental feature")) emit.call(process, warning, ...rest);
  });
  try {
    return load();
  } finally {
    process.emitWarning = emit;
  }
}
var unreadable = (idx) => new Error(`unreadable gen_metadata row ${idx}`);
function fields(b, idx) {
  const bad = () => unreadable(idx);
  const out = [];
  let i = 0;
  const varint = () => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      if (i >= b.length || scale > 2 ** 63) throw bad();
      const x = b[i++];
      n += (x & 127) * scale;
      if (!(x & 128)) {
        if (n > Number.MAX_SAFE_INTEGER) throw bad();
        return n;
      }
    }
  };
  while (i < b.length) {
    const key = varint();
    const f = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) out.push({ f, varint: varint() });
    else if (wire === 2) {
      const n = varint();
      if (i + n > b.length) throw bad();
      out.push({ f, bytes: b.subarray(i, i + n) });
      i += n;
    } else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else throw bad();
  }
  if (i !== b.length) throw bad();
  return out;
}
function decodeRow(data, idx) {
  if (!(data instanceof Uint8Array)) throw unreadable(idx);
  const msg = (b) => b === void 0 ? [] : fields(b, idx);
  const top = msg(data).find((x) => x.f === 1)?.bytes;
  const inner = msg(top);
  const usage = msg(inner.find((x) => x.f === 4)?.bytes);
  const n = (list, f) => list.find((x) => x.f === f)?.varint ?? 0;
  const gen = inner.find((x) => x.f === 12)?.bytes;
  const g = msg(gen);
  if (n(g, 2) >= 1e9) throw unreadable(idx);
  return {
    input: n(usage, 2),
    output: n(usage, 3),
    cacheRead: n(usage, 5),
    genSec: gen === void 0 ? void 0 : n(g, 1) + n(g, 2) / 1e9
  };
}

// src/setup.ts
import { chmodSync, constants, copyFileSync, existsSync as existsSync2, mkdirSync, readFileSync, realpathSync, renameSync, statSync as statSync3, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
var CODEX_ITEMS = [
  "model-with-reasoning",
  "current-dir",
  "git-branch",
  "run-state",
  "estimated-thread-cost",
  "context-used",
  "five-hour-limit",
  "weekly-limit",
  "used-tokens"
];
var sh = (s) => /^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
function statusLineCommand(host) {
  const bundle = fileURLToPath(import.meta.url);
  const node = process.execPath;
  const cached = host === "claude" ? bundle.match(/^(.*\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\/dist\/tally-hub\.js$/) : null;
  if (!cached) return `${sh(node)} ${sh(bundle)}`;
  return `d=$(printf '%s\\n' ${sh(cached[1])}/*/ | sort -V | tail -1); [ -f "\${d}dist/tally-hub.js" ] && exec ${sh(node)} "\${d}dist/tally-hub.js"`;
}
var ours = (command) => typeof command === "string" && command.includes("tally-hub.js");
var stamp2 = () => (/* @__PURE__ */ new Date()).toISOString().replace(/[-:]/g, "").replace("T", "-").replace(".", "-").slice(0, 19);
function save(file, existed, next) {
  if (!existed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, next);
    return;
  }
  const target = realpathSync(file);
  const backup = `${file}.bak-tally-hub-${stamp2()}`;
  copyFileSync(target, backup, constants.COPYFILE_EXCL);
  console.log(`backup: ${backup}`);
  const mode = statSync3(target).mode & 511;
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, next);
  chmodSync(tmp, mode);
  renameSync(tmp, target);
}
function configDir(variable, fallback, fail2) {
  const value = process.env[variable];
  if (value === "") fail2(`${variable} is set but empty; set it to a folder or unset it`);
  return value ?? fallback;
}
function setupJson(host, remove, fail2) {
  const file = host === "claude" ? join(configDir("CLAUDE_CONFIG_DIR", join(homedir(), ".claude"), fail2), "settings.json") : join(homedir(), ".gemini", "antigravity-cli", "settings.json");
  const existed = existsSync2(file);
  let settings = {};
  if (existed) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      fail2(`${file} is not valid JSON (${e.message}); nothing was written`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) fail2(`${file} is not a JSON object; nothing was written`);
    settings = parsed;
  }
  const current = settings.statusLine;
  const previous = current?.command;
  if (remove) {
    if (previous === void 0) return void console.log(`${file}: no statusLine to remove`);
    if (!ours(previous)) return void console.log(`${file}: the statusLine is not tally-hub's, left as is: ${previous}`);
    delete settings.statusLine;
  } else {
    const command = statusLineCommand(host);
    if (current?.type === "command" && previous === command) return void console.log(`${file}: already set, nothing changed`);
    const kept = typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
    settings.statusLine = { ...kept, type: "command", command };
  }
  save(file, existed, JSON.stringify(settings, null, 2) + "\n");
  console.log(`previous statusLine: ${previous ?? "none"}`);
  console.log(remove ? `${file}: statusLine removed` : `${file}: statusLine set to ${settings.statusLine.command}`);
}
function setupCodex(remove, fail2) {
  const file = join(configDir("CODEX_HOME", join(homedir(), ".codex"), fail2), "config.toml");
  const existed = existsSync2(file);
  const text = existed ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  if (lines.some((l) => /^\s*tui\s*=/.test(l) || /^\s*tui\s*\./.test(l))) {
    fail2(`${file}: tui is written as an inline or dotted table; set [tui] status_line by hand, nothing was written`);
  }
  const header = lines.findIndex((l) => /^\s*\[\s*tui\s*\]\s*(#.*)?$/.test(l));
  let start = -1;
  let end = -1;
  if (header >= 0) {
    const next2 = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l));
    const stop = next2 < 0 ? lines.length : next2;
    start = lines.findIndex((l, i) => i > header && i < stop && /^\s*status_line\s*=/.test(l));
    if (start >= 0) {
      let depth = 0;
      for (end = start; end < stop; end++) {
        depth += (lines[end].match(/\[/g) ?? []).length - (lines[end].match(/\]/g) ?? []).length;
        if (depth <= 0) break;
      }
      if (end >= stop) fail2(`${file}: [tui] status_line has no closing bracket; nothing was written`);
    }
  }
  const current = start >= 0 ? lines.slice(start, end + 1).join("\n") : void 0;
  const items = current === void 0 ? void 0 : [...current.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const mine = items !== void 0 && items.join("\n") === CODEX_ITEMS.join("\n");
  const line = `status_line = [${CODEX_ITEMS.map((i) => `"${i}"`).join(", ")}]`;
  let next;
  if (remove) {
    if (current === void 0) return void console.log(`${file}: no [tui] status_line to remove`);
    if (!mine) return void console.log(`${file}: the [tui] status_line is not tally-hub's, left as is: ${current}`);
    next = [...lines.slice(0, start), ...lines.slice(end + 1)].join("\n");
  } else if (mine) {
    return void console.log(`${file}: already set, nothing changed`);
  } else if (start >= 0) {
    next = [...lines.slice(0, start), line, ...lines.slice(end + 1)].join("\n");
  } else if (header >= 0) {
    next = [...lines.slice(0, header + 1), line, ...lines.slice(header + 1)].join("\n");
  } else {
    const base = text === "" || text.endsWith("\n") ? text : `${text}
`;
    next = `${base}${base === "" ? "" : "\n"}[tui]
${line}
`;
  }
  save(file, existed, next);
  console.log(`previous [tui] status_line: ${current ?? "none"}`);
  console.log(remove ? `${file}: [tui] status_line removed` : `${file}: [tui] ${line}`);
}
function runSetup(args2, fail2) {
  const [host, ...flags] = args2;
  if (host !== "claude" && host !== "agy" && host !== "codex") fail2(`setup takes "claude", "agy" or "codex", got ${JSON.stringify(host)}`);
  const unknown = flags.find((f) => f !== "--remove");
  if (unknown !== void 0) fail2(`setup ${host}: unknown argument ${JSON.stringify(unknown)} (only --remove)`);
  const remove = flags.includes("--remove");
  if (host === "codex") return setupCodex(remove, fail2);
  if (host === "claude" && !remove && !(process.env.PATH ?? "").split(delimiter).some((d) => d !== "" && existsSync2(join(d, "node")))) {
    console.log("warning: no node on PATH; the plugin's hooks need node on the PATH Claude Code starts with");
  }
  setupJson(host, remove, fail2);
}

// src/hookstate.ts
var HOOK_STATE = {
  UserPromptSubmit: "Working",
  PreToolUse: "Tool",
  PostToolUse: "Working",
  PostToolUseFailure: "Working",
  Stop: "Idle",
  Interrupt: "Idle",
  // Stop does not fire when the user interrupts
  StopFailure: "Idle"
  // nor when the turn ends on an API error
};

// src/main.ts
var TRANSCRIPT_TAIL_BYTES = 256 * 1024;
var SAFE_ID = /^[A-Za-z0-9_-]+$/;
function fail(reason) {
  process.stderr.write(`tally-hub: ${reason}
`);
  process.exit(1);
}
function readStdinObject(what) {
  let payload;
  try {
    payload = JSON.parse(readFileSync2(0, "utf8"));
  } catch (e) {
    fail(`stdin is not a ${what}: ${e.message}`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    fail(`stdin is not a ${what}: expected a JSON object`);
  }
  return payload;
}
var isMissing = (e) => e.code === "ENOENT";
function optional(what, read) {
  try {
    return read();
  } catch (e) {
    if (isMissing(e)) return void 0;
    process.stderr.write(`tally-hub: skipping ${what}: ${e.message}
`);
    return void 0;
  }
}
var stateFile = (sessionId) => join2(process.env.XDG_CACHE_HOME || join2(homedir2(), ".cache"), "tally-hub", "state", sessionId);
function claudeConfig() {
  const path = join2(process.env.CLAUDE_CONFIG_DIR || homedir2(), ".claude.json");
  return optional(".claude.json", () => JSON.parse(readFileSync2(path, "utf8")));
}
function transcriptTail(path) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, size - length);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}
var agyDbPath = (conversationId) => join2(homedir2(), ".gemini", "antigravity-cli", "conversations", `${conversationId}.db`);
function agyStartedAt(conversationId) {
  const st = statSync4(agyDbPath(conversationId));
  return st.birthtimeMs > 0 ? st.birthtime : void 0;
}
function runHook() {
  const input = readStdinObject("hook payload");
  const event = input.hook_event_name;
  if (typeof event !== "string" || !Object.hasOwn(HOOK_STATE, event)) return;
  const state = HOOK_STATE[event];
  const id = input.session_id;
  if (typeof id !== "string" || !SAFE_ID.test(id)) fail(`hook: unusable session_id ${JSON.stringify(id)}`);
  const file = stateFile(id);
  mkdirSync2(join2(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync2(tmp, state);
  renameSync2(tmp, file);
}
function runStatusline(icons) {
  const p = readStdinObject("statusLine payload");
  const dir = workspaceDir(p);
  const id = (v) => typeof v === "string" && SAFE_ID.test(v) ? v : void 0;
  const isAgy = p.product === "antigravity";
  const sessionId = id(p.session_id);
  const conversationId = id(p.conversation_id);
  const out = render(p, {
    now: /* @__PURE__ */ new Date(),
    git: dir === void 0 ? null : readGit(dir),
    icons,
    claudeConfig: isAgy ? void 0 : claudeConfig(),
    state: !isAgy && sessionId ? optional("hook state", () => readFileSync2(stateFile(sessionId), "utf8").trim()) : void 0,
    agyStartedAt: isAgy && conversationId ? optional("agy conversation database", () => agyStartedAt(conversationId)) : void 0,
    agyUsage: isAgy && conversationId ? optional("agy conversation database", () => readAgyUsage(agyDbPath(conversationId))) : void 0,
    transcriptTail: !isAgy && typeof p.transcript_path === "string" ? optional("transcript", () => transcriptTail(p.transcript_path)) : void 0
  });
  process.stdout.write(out + "\n");
}
var args = process.argv.slice(2);
if (args[0] === "hook") runHook();
else if (args[0] === "setup") runSetup(args.slice(1), fail);
else runStatusline(!args.includes("--no-icons"));
