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
  const used = num(p.context_window?.total_input_tokens);
  const size = num(p.context_window?.context_window_size);
  if (used !== void 0 && size !== void 0 && used > 0 && size > 0) return { usedPct: used / size * 100, used, size };
  const usedPct = num(p.context_window?.used_percentage);
  if (usedPct === void 0) return void 0;
  return { usedPct, used, size };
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
    context: agyContext(p),
    fiveHour: agyWindow(p.quota?.[`${family}-5h`]),
    weekly: agyWindow(p.quota?.[`${family}-weekly`])
  };
}
function agyContext(p) {
  const u = p.context_window?.current_usage;
  const fresh = num(u?.input_tokens);
  const created = num(u?.cache_creation_input_tokens);
  const read = num(u?.cache_read_input_tokens);
  const size = num(p.context_window?.context_window_size);
  if (fresh === void 0 || created === void 0 || read === void 0 || size === void 0) return void 0;
  if (fresh < 0 || created < 0 || read < 0 || size <= 0) return void 0;
  const used = fresh + created + read;
  if (used === 0) return void 0;
  return { usedPct: used / size * 100, used, size };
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
import { accessSync, chmodSync, constants, copyFileSync, existsSync as existsSync2, mkdirSync, readFileSync, realpathSync, renameSync, statSync as statSync3, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename as basename2, dirname, join, posix, resolve, win32 as win322 } from "node:path";
import { fileURLToPath } from "node:url";

// node_modules/smol-toml/dist/error.js
function getLineColFromPtr(string, ptr) {
  let lines = string.slice(0, ptr).split(/\r?\n/);
  return [lines.length, lines.pop().length + 1];
}
function makeCodeBlock(string, line, column) {
  let lines = string.split(/\r?\n/);
  let codeblock = "";
  let numberLen = (Math.log10(line + 1) | 0) + 1;
  for (let i = line - 1; i <= line + 1; i++) {
    let l = lines[i - 1];
    if (!l)
      continue;
    codeblock += i.toString().padEnd(numberLen, " ");
    codeblock += ":  ";
    codeblock += l;
    codeblock += "\n";
    if (i === line) {
      codeblock += " ".repeat(numberLen + column + 2);
      codeblock += "^\n";
    }
  }
  return codeblock;
}
var TomlError = class _TomlError extends Error {
  line;
  column;
  codeblock;
  constructor(message, options) {
    const [line, column] = getLineColFromPtr(options.toml, options.ptr);
    const codeblock = makeCodeBlock(options.toml, line, column);
    super(`Invalid TOML document: ${message}

${codeblock}`, options);
    this.line = line;
    this.column = column;
    this.codeblock = codeblock;
  }
  /** @internal */
  static x(message, ctx, ptr) {
    throw new _TomlError(message, { toml: ctx.s, ptr: ptr ?? ctx.p });
  }
};

// node_modules/smol-toml/dist/primitive.js
function parseString(ctx) {
  let startPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p++);
  let first = c;
  let isLiteral = c === 39;
  let isMultiline = c === ctx.s.charCodeAt(ctx.p) && c === ctx.s.charCodeAt(ctx.p + 1);
  if (isMultiline) {
    if ((c = ctx.s.charCodeAt(ctx.p += 2)) === 10)
      ctx.p++;
    else if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)
      ctx.p += 2;
  }
  let parsed = "";
  let sliceStart = ctx.p;
  let state = 0;
  for (; ctx.p < ctx.s.length; ctx.p++) {
    c = ctx.s.charCodeAt(ctx.p);
    if (isMultiline && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)) {
      state = state && 3;
    } else if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in strings", ctx);
    } else if ((!state || state === 3) && c === first && (!isMultiline || ctx.s.charCodeAt(ctx.p + 1) === first && ctx.s.charCodeAt(ctx.p + 2) === first)) {
      if (isMultiline) {
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
        if (ctx.s.charCodeAt(ctx.p + 3) === first)
          ctx.p++;
      }
      if (!state) {
        let s = ctx.s.slice(sliceStart, ctx.p);
        parsed = parsed ? parsed + s : s;
      }
      ctx.p += isMultiline ? 3 : 1;
      return parsed;
    } else if (!state) {
      if (!isLiteral && c === 92) {
        parsed += ctx.s.slice(sliceStart, sliceStart = ctx.p);
        state = 1;
      }
    } else if (state === 1) {
      if (c === 120 || c === 117 || c === 85) {
        let errPtr = ctx.p++ - 1;
        let value = 0;
        let len = c === 120 ? 2 : c === 117 ? 4 : 8;
        for (let j = 0; j < len; j++, ctx.p++) {
          let hex = ctx.s.charCodeAt(ctx.p);
          let digit = (
            /* 0-9 */
            hex >= 48 && hex <= 57 ? hex - 48 : (
              /* A-F */
              hex >= 65 && hex <= 70 ? hex - 65 + 10 : (
                /* a-f */
                hex >= 97 && hex <= 102 ? hex - 97 + 10 : -1
              )
            )
          );
          if (digit < 0)
            TomlError.x("invalid non-hex character in unicode escape", ctx);
          value = value << 4 | digit;
        }
        if (value < 0 || value > 1114111 || value >= 55296 && value <= 57343) {
          TomlError.x("invalid unicode escape", ctx, errPtr);
        }
        parsed += String.fromCodePoint(value);
        sliceStart = ctx.p--;
        state = 0;
      } else if (isMultiline && (c === 32 || c === 9)) {
        state = 2;
      } else {
        if (c === 98)
          parsed += "\b";
        else if (c === 116)
          parsed += "	";
        else if (c === 110)
          parsed += "\n";
        else if (c === 102)
          parsed += "\f";
        else if (c === 114)
          parsed += "\r";
        else if (c === 101)
          parsed += "\x1B";
        else if (c === 34)
          parsed += '"';
        else if (c === 92)
          parsed += "\\";
        else
          TomlError.x("unrecognised escape sequence", ctx);
        sliceStart = ctx.p + 1;
        state = 0;
      }
    } else if (c !== 32 && c !== 9) {
      if (state === 2)
        TomlError.x("invalid escape: only line-ending whitespace may be escaped", ctx, sliceStart);
      state = !isLiteral && c === 92 ? 1 : 0;
      sliceStart = ctx.p;
    }
  }
  TomlError.x("unfinished string", ctx, startPtr);
}

// node_modules/smol-toml/dist/date.js
var DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})?[Tt ]?(?:(\d{2}):\d{2}(?::\d{2}(?:\.\d+)?)?)?(Z|z|[-+]\d{2}:\d{2})?$/i;
var TomlDate = class _TomlDate extends Date {
  #hasDate = false;
  #hasTime = false;
  #offset = null;
  constructor(date, fasttype, unsafeDelim) {
    let hasDate = true;
    let hasTime = true;
    let offset = "Z";
    let c;
    if (typeof date === "string") {
      if (fasttype)
        prep: {
          if (fasttype < 3) {
            if (+date.slice(11, 13) > 23) {
              date = "";
              break prep;
            }
            if (fasttype === 2) {
              offset = null;
              date += "Z";
            } else if ((c = date.charCodeAt(date.length - 1)) !== 90 && c !== 122) {
              offset = date.slice(date.length - 6);
            }
            if (unsafeDelim)
              date = date.slice(0, 10) + "T" + date.slice(11);
          } else if (fasttype === 4) {
            date = +date.slice(0, 2) > 23 ? "" : `0000-01-01T${date}Z`;
          }
          hasDate = fasttype !== 4;
          hasTime = fasttype !== 3;
        }
      else {
        let match = date.match(DATE_TIME_RE);
        if (match) {
          if (!match[1]) {
            hasDate = false;
            date = `0000-01-01T${date}`;
          }
          hasTime = !!match[2];
          hasTime && date[10] === " " && (date = date.replace(" ", "T"));
          if (match[2] && +match[2] > 23) {
            date = "";
          } else {
            offset = match[3] || null;
            if (!offset && hasTime)
              date += "Z";
          }
        } else {
          date = "";
        }
      }
    }
    super(date);
    if (!isNaN(this.getTime())) {
      this.#hasDate = hasDate;
      this.#hasTime = hasTime;
      this.#offset = offset;
    }
  }
  isDateTime() {
    return this.#hasDate && this.#hasTime;
  }
  isLocal() {
    return !this.#hasDate || !this.#hasTime || !this.#offset;
  }
  isDate() {
    return this.#hasDate && !this.#hasTime;
  }
  isTime() {
    return this.#hasTime && !this.#hasDate;
  }
  isValid() {
    return this.#hasDate || this.#hasTime;
  }
  toISOString() {
    let iso = super.toISOString();
    if (this.isDate())
      return iso.slice(0, 10);
    if (this.isTime())
      return iso.slice(11, 23);
    if (this.#offset === null)
      return iso.slice(0, -1);
    if (this.#offset === "Z" || this.#offset === "z")
      return iso;
    let offset = +this.#offset.slice(1, 3) * 60 + +this.#offset.slice(4, 6);
    offset = this.#offset[0] === "-" ? offset : -offset;
    let offsetDate = new Date(this.getTime() - offset * 6e4);
    return offsetDate.toISOString().slice(0, -1) + this.#offset;
  }
  static wrapAsOffsetDateTime(jsDate, offset = "Z") {
    let date = new _TomlDate(jsDate);
    date.#offset = offset;
    return date;
  }
  static wrapAsLocalDateTime(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#offset = null;
    return date;
  }
  static wrapAsLocalDate(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#hasTime = false;
    date.#offset = null;
    return date;
  }
  static wrapAsLocalTime(jsDate) {
    let date = new _TomlDate(jsDate);
    date.#hasDate = false;
    date.#offset = null;
    return date;
  }
};

// node_modules/smol-toml/dist/extract.js
function isDigit(char, base = 10) {
  return base === 16 ? char > 47 && char < 58 || char > 64 && char < 71 || char > 96 && char < 103 : char > 47 && char < 48 + base;
}
function isEndOfValue(char, delim) {
  return char === 32 || char === 9 || char === 10 || char === 13 || // Structure end or next value delimiter
  delim && (char === delim || char === 44) || // Comment
  char === 35;
}
function extractValue(ctx, end) {
  let errPtr = ctx.p;
  let c = ctx.s.charCodeAt(ctx.p);
  if (c === 91 || c === 123) {
    ctx.d-- || TomlError.x("document contains excessively nested structures. aborting.", ctx);
    let value = c === 91 ? parseArray(ctx) : parseInlineTable(ctx);
    ctx.d++;
    return value;
  }
  if (c === 34 || c === 39) {
    return parseString(ctx);
  }
  if (c === 116) {
    if (ctx.s.charCodeAt(++ctx.p) !== 114 || ctx.s.charCodeAt(++ctx.p) !== 117 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, true;
  }
  if (c === 102) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 108 || ctx.s.charCodeAt(++ctx.p) !== 115 || ctx.s.charCodeAt(++ctx.p) !== 101)
      TomlError.x("invalid value", ctx, errPtr);
    return ctx.p++, false;
  }
  if (c === 43 || c === 45) {
    return parseNumber(ctx, ctx.p, ctx.s.charCodeAt(++ctx.p), 44 - c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 4) === 45 && ctx.s.charCodeAt(ctx.p + 7) === 45) {
    return parseDate(ctx, c, end);
  }
  if (ctx.s.charCodeAt(ctx.p + 2) === 58) {
    return parseTime(ctx, c, end);
  }
  return parseNumber(ctx, ctx.p, c, 0, end);
}
function parseNumber(ctx, startPtr, startChr, sign, endChr) {
  let c = startChr;
  let state = 0;
  let hasUnderscores = false;
  if (c === 105) {
    if (ctx.s.charCodeAt(++ctx.p) !== 110 || ctx.s.charCodeAt(++ctx.p) !== 102)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, (sign || 1) / 0;
  }
  if (c === 110) {
    if (ctx.s.charCodeAt(++ctx.p) !== 97 || ctx.s.charCodeAt(++ctx.p) !== 110)
      TomlError.x("invalid value", ctx, startPtr);
    return ctx.p++, NaN;
  }
  if (c === 48) {
    if (++ctx.p >= ctx.s.length || isEndOfValue(c = ctx.s.charCodeAt(ctx.p), endChr))
      return ctx.bi === true ? 0n : 0;
    if (!sign) {
      if (c === 120)
        return parseIntegerBaseN(ctx, startPtr, 16, endChr);
      else if (c === 98)
        return parseIntegerBaseN(ctx, startPtr, 2, endChr);
      else if (c === 111)
        return parseIntegerBaseN(ctx, startPtr, 8, endChr);
    }
    if (c === 46)
      state = 2;
    else if (c === 101 || c === 69)
      state = 4;
    else
      TomlError.x("illegal leading zero", ctx, startPtr);
  } else if (!isDigit(c))
    TomlError.x("invalid value", ctx, startPtr);
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (!state)
      state = 1;
    if (c === 95) {
      if (!(state & 1))
        TomlError.x("illegal underscore", ctx);
      state += 11;
      hasUnderscores = true;
    } else if (state === 1 && c === 46)
      state = 2;
    else if ((state === 1 || state === 3) && (c === 101 || c === 69))
      state = 4;
    else if (state === 4 && (c === 43 || c === 45)) {
      state = 6;
    } else if (!isDigit(c))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (state > 9)
      state -= 11;
    else if (!(state & 1))
      state++;
  }
  if (!state) {
    let val = (startChr - 48) * (sign || 1);
    return ctx.bi === true ? BigInt(val) : val;
  }
  if (!(state & 1))
    TomlError.x("unfinished numeric value", ctx, startPtr);
  let str2 = ctx.s.slice(startPtr, ctx.p);
  if (hasUnderscores)
    str2 = str2.replaceAll("_", "");
  return state > 1 ? parseFloat(str2) : parseInteger(ctx, str2, 10, startPtr);
}
function parseIntegerBaseN(ctx, startPtr, base, endChr) {
  let c, underscore = 1;
  while (++ctx.p < ctx.s.length && (c = ctx.s.charCodeAt(ctx.p), !isEndOfValue(c, endChr))) {
    if (c === 95) {
      if (underscore & 1)
        TomlError.x("illegal underscore", ctx);
      underscore = 3;
    } else if (!isDigit(c, base))
      TomlError.x(`illegal character in numeric literal`, ctx);
    else if (underscore & 1)
      underscore--;
  }
  if (underscore & 1)
    TomlError.x("unfinished numeric value", ctx);
  let str2 = ctx.s.slice(startPtr + 2, ctx.p);
  if (underscore)
    str2 = str2.replaceAll("_", "");
  return parseInteger(ctx, str2, base, startPtr);
}
function parseInteger(ctx, str2, base, startPtr) {
  if (ctx.bi !== true)
    int: {
      let val = parseInt(str2, base);
      if (!Number.isSafeInteger(val)) {
        if (ctx.bi)
          break int;
        TomlError.x("integer value cannot be represented losslessly", ctx, startPtr);
      }
      return val;
    }
  return base === 10 ? BigInt(str2) : BigInt((base === 2 ? "0b" : base === 8 ? "0o" : "0x") + str2);
}
function parseDate(ctx, c, endChr) {
  let startPtr = ctx.p++, unsafeSeparator;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++)) || !isDigit(ctx.s.charCodeAt(ctx.p++))) {
    return parseNumber(ctx, ctx.p = startPtr, c, 0, endChr);
  }
  ctx.p += 5;
  if (!isDigit(ctx.s.charCodeAt(ctx.p++)))
    TomlError.x("invalid date-time: date part is malformed", ctx, startPtr);
  if (ctx.p >= ctx.s.length || ((c = ctx.s.charCodeAt(ctx.p)) !== 32 || (unsafeSeparator = true, !isDigit(ctx.s.charCodeAt(ctx.p + 1)))) && c !== 84 && c !== 116) {
    let t2 = ctx.s.slice(startPtr, ctx.p);
    return readDate(ctx, t2, 3, false, startPtr);
  }
  if (ctx.s.charCodeAt(ctx.p += 3) !== 58)
    TomlError.x("invalid date-time: time part is malformed", ctx, startPtr);
  if (ctx.s.charCodeAt(ctx.p += 3) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  if (c = ctx.s.charCodeAt(ctx.p)) {
    if (c === 90 || c === 122) {
      let t2 = ctx.s.slice(startPtr, ++ctx.p);
      return readDate(ctx, t2, 1, unsafeSeparator, startPtr, "[+00:00]");
    }
    if (c === 43 || c === 45) {
      let t2 = ctx.s.slice(startPtr, ctx.p += 6);
      return readDate(ctx, t2, 1, unsafeSeparator, startPtr, !ctx.ld && "[" + ctx.s.slice(ctx.p - 6, ctx.p) + "]");
    }
  }
  let t = ctx.s.slice(startPtr, ctx.p);
  return readDate(ctx, t, 2, unsafeSeparator, startPtr);
}
function parseTime(ctx, c, endChr) {
  let start = ctx.p;
  if (!isDigit(c) || !isDigit(ctx.s.charCodeAt(++ctx.p))) {
    return parseNumber(ctx, --ctx.p, c, 0, endChr);
  }
  if (ctx.s.charCodeAt(ctx.p += 4) === 58)
    ctx.p += 3;
  if (ctx.s.charCodeAt(ctx.p) === 46)
    while (isDigit(ctx.s.charCodeAt(++ctx.p)))
      ;
  let t = ctx.s.slice(start, ctx.p);
  return readDate(ctx, t, 4, false, start);
}
function readDate(ctx, str2, type, unsafeDelim, errPtr, temporalSuffix) {
  if (ctx.ld) {
    let date = new TomlDate(str2, type, unsafeDelim);
    if (!date.isValid())
      TomlError.x("invalid date", ctx, errPtr);
    return date;
  }
  try {
    if (temporalSuffix)
      str2 += temporalSuffix;
    switch (type) {
      case 1:
        return Temporal.ZonedDateTime.from(str2);
      case 2:
        return Temporal.PlainDateTime.from(str2);
      case 3:
        return Temporal.PlainDate.from(str2);
      case 4:
        return Temporal.PlainTime.from(str2);
    }
  } catch (e) {
    TomlError.x(e instanceof Error ? e.message : "" + e, ctx, errPtr);
  }
}

// node_modules/smol-toml/dist/util.js
function skipComment(ctx) {
  for (; ctx.p < ctx.s.length; ctx.p++) {
    let c = ctx.s.charCodeAt(ctx.p);
    if (c === 10)
      break;
    if (c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10) {
      ctx.p++;
      break;
    }
    if (c < 32 && c !== 9 || c === 127) {
      TomlError.x("control characters are not allowed in comments", ctx);
    }
  }
}
function skipVoid(ctx, banNewLines, banComments) {
  let c;
  while (ctx.p < ctx.s.length) {
    while (ctx.p < ctx.s.length && ((c = ctx.s.charCodeAt(ctx.p)) === 32 || c === 9 || !banNewLines && (c === 10 || c === 13 && ctx.s.charCodeAt(ctx.p + 1) === 10)))
      ctx.p++;
    if (banComments || c !== 35)
      break;
    skipComment(ctx);
  }
}

// node_modules/smol-toml/dist/struct.js
function parseKey(ctx, end = 61) {
  let startPtr;
  let state = 0;
  let parsed = [];
  let sliceStart;
  let c = ctx.s.charCodeAt(startPtr = ctx.p);
  do {
    if (c === end) {
      if (!state)
        TomlError.x("unexpected end of key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      return ctx.p++, parsed;
    } else if (c === 46) {
      if (!state)
        TomlError.x("illegal empty bare key", ctx);
      if (state === 1)
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
      state = 0;
    } else if (!state && (c === 34 || c === 39)) {
      if (c === ctx.s.charCodeAt(ctx.p + 1) && c === ctx.s.charCodeAt(ctx.p + 2))
        TomlError.x("illegal quoted key: multiline strings are not allowed", ctx);
      parsed.push(parseString(ctx));
      state = 2;
      ctx.p--;
    } else if (c === 32 || c === 9) {
      if (state === 1) {
        parsed.push(ctx.s.slice(sliceStart, ctx.p));
        state = 2;
      }
    } else if (state === 2 || c < 48 && c !== 45 || c > 57 && c < 65 || c > 90 && c < 97 && c !== 95 || c > 122) {
      TomlError.x("illegal character in key", ctx);
    } else if (!state) {
      state = 1;
      sliceStart = ctx.p;
    }
  } while (c = ctx.s.charCodeAt(++ctx.p));
  TomlError.x("incomplete key-value: cannot find end of key", ctx, startPtr);
}
function parseInlineTable(ctx) {
  let startPtr = ctx.p++;
  let res = /* @__PURE__ */ Object.create(null);
  let seen = /* @__PURE__ */ new Set();
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 125) {
      ctx.p++;
      return res;
    }
    let k;
    let t = res;
    let hasOwn = false;
    let errPtr = ctx.p;
    let key = parseKey(ctx);
    for (let i = 0; i < key.length; i++) {
      if (i)
        t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
      k = key[i];
      if ((hasOwn = Object.hasOwn(t, k)) && (typeof t[k] !== "object" || seen.has(t[k]))) {
        TomlError.x("trying to redefine an already defined value", ctx, errPtr);
      }
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor")) {
        t = ctx.uk !== 1 && TomlError.x("document contains an unsafe property", ctx, errPtr);
        break;
      }
      if (!hasOwn && unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
      }
    }
    if (hasOwn) {
      TomlError.x("trying to redefine an already defined value", ctx, errPtr);
    }
    skipVoid(ctx, true, true);
    let value = extractValue(
      ctx,
      125
      /* } */
    );
    if (t && typeof (t[k] = value) === "object")
      seen.add(value);
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 125) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished table", ctx, startPtr);
}
function parseArray(ctx) {
  let startPtr = ctx.p++;
  let res = [];
  let c;
  while (ctx.p < ctx.s.length) {
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p)) === 93) {
      ctx.p++;
      return res;
    }
    res.push(extractValue(
      ctx,
      93
      /* ] */
    ));
    skipVoid(ctx);
    if ((c = ctx.s.charCodeAt(ctx.p++)) === 93) {
      return res;
    }
    if (c !== 44)
      TomlError.x("expected comma or end of structure", ctx, ctx.p - 1);
  }
  TomlError.x("unfinished array", ctx, startPtr);
}

// node_modules/smol-toml/dist/parse.js
function peekTable(ctx, key, table, meta, type) {
  let t = table;
  let m = meta;
  let k;
  let hasOwn = false;
  let state;
  for (let i = 0; i < key.length; i++) {
    if (i) {
      t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
      m = (state = m[k]).c;
      if (type === 0 && (state.t === 1 || state.t === 2)) {
        return null;
      }
      if (state.t === 2) {
        let l = t.length - 1;
        t = t[l];
        m = m[l].c;
      }
    }
    k = key[i];
    if ((hasOwn = Object.hasOwn(t, k)) && m[k]?.t === 0 && m[k]?.d) {
      return null;
    }
    if (!hasOwn) {
      let unsafe = k === "__proto__";
      if (ctx.uk && (unsafe || k === "constructor"))
        return false;
      if (unsafe) {
        Object.defineProperty(t, k, { enumerable: true, configurable: true, writable: true });
        Object.defineProperty(m, k, { enumerable: true, configurable: true, writable: true });
      }
      m[k] = {
        t: i < key.length - 1 && type === 2 ? 3 : type,
        d: false,
        i: 0,
        c: /* @__PURE__ */ Object.create(null)
      };
    }
  }
  state = m[k];
  if (state.t !== type && !(type === 1 && state.t === 3)) {
    return null;
  }
  if (type === 2) {
    if (!state.d) {
      state.d = true;
      t[k] = [];
    }
    t[k].push(t = /* @__PURE__ */ Object.create(null));
    state.c[state.i++] = state = { t: 1, d: false, i: 0, c: /* @__PURE__ */ Object.create(null) };
  }
  if (state.d) {
    return null;
  }
  state.d = true;
  if (type === 1) {
    t = hasOwn ? t[k] : t[k] = /* @__PURE__ */ Object.create(null);
  } else if (type === 0 && hasOwn) {
    return null;
  }
  return [k, t, state.c];
}
function validateTablePeek(ctx, peek, ptr) {
  if (peek === null || ctx.uk === 2)
    TomlError.x(peek === null ? "trying to redefine an already defined table or value" : "document contains an unsafe property", ctx, ptr);
}
function parse(toml2, options = {}) {
  let ctx = {
    s: toml2,
    p: 0,
    d: options.maxDepth ?? 1e3,
    bi: options.integersAsBigInt ?? false,
    ld: options.useLegacyDate ?? true,
    uk: options.unsafeKeyBehaviour === "throw" ? 2 : options.unsafeKeyBehaviour === "drop" ? 1 : 0
  };
  let res = /* @__PURE__ */ Object.create(null);
  let meta = /* @__PURE__ */ Object.create(null);
  let tmp;
  let skipping = false;
  let tbl = res;
  let m = meta;
  if (toml2.charCodeAt(0) === 65279)
    ctx.p++;
  skipVoid(ctx);
  while (ctx.p < toml2.length) {
    if (toml2.charCodeAt(ctx.p) === 91) {
      let isTableArray = toml2.charCodeAt(++ctx.p) === 91;
      tmp = ctx.p += +isTableArray;
      skipping = false;
      let k = parseKey(
        ctx,
        93
        /* ] */
      );
      if (isTableArray) {
        if (toml2.charCodeAt(ctx.p) !== 93) {
          TomlError.x("expected end of table array declaration", ctx);
        }
        ctx.p++;
      }
      let p = peekTable(
        ctx,
        k,
        res,
        meta,
        isTableArray ? 2 : 1
        /* Type.EXPLICIT */
      );
      if (!p) {
        validateTablePeek(ctx, p, tmp);
        skipping = true;
      } else {
        m = p[2];
        tbl = p[1];
      }
    } else {
      tmp = ctx.p;
      let k = parseKey(ctx);
      let p = peekTable(
        ctx,
        k,
        tbl,
        m,
        0
        /* Type.DOTTED */
      );
      if (!p && !skipping)
        validateTablePeek(ctx, p, tmp);
      skipVoid(ctx, true, true);
      let v = extractValue(ctx, void 0);
      if (p && !skipping)
        p[1][p[0]] = v;
    }
    skipVoid(ctx, true);
    if (ctx.p < toml2.length && (tmp = toml2.charCodeAt(ctx.p)) !== 10 && (tmp !== 13 || toml2.charCodeAt(ctx.p + 1) !== 10)) {
      TomlError.x("each key-value declaration must be followed by an end-of-line", ctx);
    }
    skipVoid(ctx);
  }
  return res;
}

// node_modules/smol-toml/dist/stringify.js
var HAS_WELLFORMED = !!"".isWellFormed;

// src/setup.ts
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
var sh = (s) => /^[\w./:-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
function statusLineCommandFor(host, bundle, node, platform) {
  const slash = (p) => platform === "win32" ? p.replace(/\\/g, "/") : p;
  bundle = slash(bundle);
  node = slash(node);
  const cached = host === "claude" ? bundle.match(/^(.*\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\/dist\/tally-hub\.js$/) : null;
  if (!cached) return `${sh(node)} ${sh(bundle)}`;
  return `d=$(printf '%s\\n' ${sh(cached[1])}/*/ | sort -V | tail -1); exec ${sh(node)} "\${d}dist/tally-hub.js"`;
}
var statusLineCommand = (host) => statusLineCommandFor(host, fileURLToPath(import.meta.url), process.execPath, process.platform);
function nodeOnPath(pathEnv, platform, isFile2) {
  const sep = platform === "win32" ? ";" : ":";
  const name = platform === "win32" ? "node.exe" : "node";
  const joinP = platform === "win32" ? win322.join : posix.join;
  return pathEnv.split(sep).some((d) => d !== "" && isFile2(joinP(d, name)));
}
var ours = (command) => typeof command === "string" && command.includes("tally-hub.js");
var stamp2 = () => (/* @__PURE__ */ new Date()).toISOString().replace(/[-:]/g, "").replace("T", "-").replace(".", "-").slice(0, 19);
function writable(file, fail2) {
  if (existsSync2(file)) {
    try {
      accessSync(realpathSync(file), constants.W_OK);
    } catch {
      fail2(`${file} is read-only; nothing was written`);
    }
  }
  const dirs = existsSync2(file) ? [dirname(file), dirname(realpathSync(file))] : [dirname(file)];
  for (let dir of dirs) {
    while (!existsSync2(dir)) dir = dirname(dir);
    try {
      accessSync(dir, constants.W_OK);
    } catch {
      fail2(`${file} cannot be written: ${dir} is read-only; nothing was written`);
    }
  }
}
function volumeIgnoresCase(dir, exists, real) {
  const name = basename2(dir);
  const other = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
  if (other === name) return false;
  const flipped = join(dirname(dir), other);
  return exists(flipped) && real(flipped) === real(dir);
}
function settingsFileKey(f, platform, exists, real) {
  let dir = resolve(dirname(f));
  while (!exists(dir) && dirname(dir) !== dir) dir = dirname(dir);
  const tail = resolve(f).slice(dir.length);
  const full = exists(f) ? real(f) : join(real(dir), volumeIgnoresCase(dir, exists, real) ? tail.toLowerCase() : tail);
  return settingsKey(full, platform);
}
function settingsKey(file, platform) {
  return platform === "win32" ? file.toLowerCase() : file;
}
function save(file, existed, next, fail2) {
  if (!existed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, next);
    return;
  }
  writable(file, fail2);
  const target = realpathSync(file);
  const backup = `${file}.bak-tally-hub-${stamp2()}`;
  copyFileSync(target, backup, constants.COPYFILE_EXCL);
  console.log(`backup: ${backup}`);
  replaceFile(target, next, process.platform);
}
function replaceFile(target, text, platform) {
  if (platform === "win32") return writeFileSync(target, text);
  const mode = statSync3(target).mode & 511;
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  chmodSync(tmp, mode);
  renameSync(tmp, target);
}
function configDir(variable, fallback, fail2) {
  const value = process.env[variable];
  if (value === "") fail2(`${variable} is set but empty; set it to a folder or unset it`);
  return value ?? fallback;
}
function planJson(host, file, remove, fail2) {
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
  const none = (note) => ({ file, existed, notes: [`${file}: ${note}`] });
  if (remove) {
    if (previous === void 0) return none("no statusLine to remove");
    if (!ours(previous)) return none(`the statusLine is not tally-hub's, left as is: ${previous}`);
    delete settings.statusLine;
  } else {
    const command = statusLineCommand(host);
    if (current?.type === "command" && previous === command) return none("already set, nothing changed");
    const kept = typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
    settings.statusLine = { ...kept, type: "command", command };
  }
  writable(file, fail2);
  return {
    file,
    existed,
    next: JSON.stringify(settings, null, 2) + "\n",
    notes: [
      `previous statusLine: ${previous ?? "none"}`,
      remove ? `${file}: statusLine removed` : `${file}: statusLine set to ${settings.statusLine.command}`
    ]
  };
}
function applyPlans(plans, fail2) {
  for (const plan of plans) {
    if (plan.next !== void 0) save(plan.file, plan.existed, plan.next, fail2);
    for (const note of plan.notes) console.log(note);
  }
}
var toml = (text) => parse(text, { integersAsBigInt: true });
var canon = (v) => JSON.stringify(
  v,
  (_k, x) => typeof x === "bigint" ? `${x}n` : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x
);
function setupCodex(remove, fail2) {
  const file = join(configDir("CODEX_HOME", join(homedir(), ".codex"), fail2), "config.toml");
  const existed = existsSync2(file);
  const text = existed ? readFileSync(file, "utf8") : "";
  let before;
  try {
    before = toml(text);
  } catch (e) {
    fail2(`${file} is not valid TOML (${e.message.split("\n")[0]}); nothing was written`);
  }
  const currentList = before.tui?.status_line;
  const mine = canon(currentList) === canon(CODEX_ITEMS);
  const shown = currentList === void 0 ? "none" : canon(currentList);
  if (remove && currentList === void 0) return void console.log(`${file}: no [tui] status_line to remove`);
  if (remove && !mine) return void console.log(`${file}: the [tui] status_line is not tally-hub's, left as is: ${shown}`);
  if (!remove && mine) return void console.log(`${file}: already set, nothing changed`);
  const lines = text.split("\n");
  const header = lines.findIndex((l) => /^\s*\[\s*tui\s*\]\s*(#.*)?$/.test(l));
  let start = -1;
  let end = -1;
  if (header >= 0) {
    const next2 = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l));
    const stop = next2 < 0 ? lines.length : next2;
    start = lines.findIndex((l, i) => i > header && i < stop && /^\s*status_line\s*=/.test(l));
    if (start >= 0) end = lines.findIndex((l, i) => i >= start && l.replace(/#.*/, "").includes("]"));
  }
  const line = `status_line = [${CODEX_ITEMS.map((i) => `"${i}"`).join(", ")}]`;
  let next;
  if (start >= 0 && end >= 0) {
    next = [...lines.slice(0, start), ...remove ? [] : [line], ...lines.slice(end + 1)].join("\n");
  } else if (header >= 0) {
    next = [...lines.slice(0, header + 1), line, ...lines.slice(header + 1)].join("\n");
  } else {
    const base = text === "" || text.endsWith("\n") ? text : `${text}
`;
    next = `${base}${base === "" ? "" : "\n"}[tui]
${line}
`;
  }
  const expected = toml(text);
  if (remove) delete expected.tui.status_line;
  else expected.tui = { ...expected.tui ?? {}, status_line: CODEX_ITEMS };
  let after;
  try {
    after = toml(next);
  } catch {
    after = void 0;
  }
  if (after === void 0 || canon(after) !== canon(expected)) {
    fail2(`${file}: could not change [tui] status_line without breaking or changing anything else; set it by hand, nothing was written`);
  }
  save(file, existed, next, fail2);
  console.log(`previous [tui] status_line: ${shown}`);
  console.log(remove ? `${file}: [tui] status_line removed` : `${file}: [tui] ${line}`);
}
function runSetup(args2, fail2) {
  const [host, ...flags] = args2;
  if (host !== "claude" && host !== "agy" && host !== "codex") fail2(`setup takes "claude", "agy" or "codex", got ${JSON.stringify(host)}`);
  const unknown = flags.find((f) => f !== "--remove");
  if (unknown !== void 0) fail2(`setup ${host}: unknown argument ${JSON.stringify(unknown)} (only --remove)`);
  const remove = flags.includes("--remove");
  if (host === "codex") return setupCodex(remove, fail2);
  if (host === "agy") return applyPlans([planJson(host, join(homedir(), ".gemini", "antigravity-cli", "settings.json"), remove, fail2)], fail2);
  if (!remove && !nodeOnPath(process.env.PATH ?? "", process.platform, (p) => existsSync2(p))) {
    console.log("warning: no node on PATH; the plugin's hooks need node on the PATH Claude Code starts with");
  }
  const home = join(homedir(), ".claude");
  const dirs = [configDir("CLAUDE_CONFIG_DIR", home, fail2), home];
  const key = (f) => settingsFileKey(f, process.platform, existsSync2, (p) => realpathSync.native(p));
  const files = dirs.map((d) => join(d, "settings.json")).filter((f, i, all) => i === 0 || key(f) !== key(all[0]));
  applyPlans(files.map((f) => planJson(host, f, remove, fail2)), fail2);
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
/*! Bundled license information:

smol-toml/dist/error.js:
smol-toml/dist/primitive.js:
smol-toml/dist/date.js:
smol-toml/dist/extract.js:
smol-toml/dist/util.js:
smol-toml/dist/struct.js:
smol-toml/dist/parse.js:
smol-toml/dist/stringify.js:
smol-toml/dist/index.js:
  (*!
   * Copyright (c) Squirrel Chat et al., All rights reserved.
   * SPDX-License-Identifier: BSD-3-Clause
   *
   * Redistribution and use in source and binary forms, with or without
   * modification, are permitted provided that the following conditions are met:
   *
   * 1. Redistributions of source code must retain the above copyright notice, this
   *    list of conditions and the following disclaimer.
   * 2. Redistributions in binary form must reproduce the above copyright notice,
   *    this list of conditions and the following disclaimer in the
   *    documentation and/or other materials provided with the distribution.
   * 3. Neither the name of the copyright holder nor the names of its contributors
   *    may be used to endorse or promote products derived from this software without
   *    specific prior written permission.
   *
   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
   * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
   * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
   * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
   * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
   * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
   * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
   * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
   * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
   *)
*/
