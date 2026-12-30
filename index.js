import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const LEGACY_DATA_DIR = path.join(PLUGIN_DIR, 'data');
const DSH_HOME = String(process.env.DSH_HOME || '').trim() || path.join(os.homedir(), '.dsh');
const DATA_DIR = path.join(DSH_HOME, 'agent-hall');

try {
  if (fs.existsSync(LEGACY_DATA_DIR) && !fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(path.dirname(DATA_DIR), { recursive: true });
    fs.renameSync(LEGACY_DATA_DIR, DATA_DIR);
  }
} catch { /* cross-device or read-only: fresh dir used */ }

const STANDALONE_ROOT = path.join(DATA_DIR, 'rooms');
const BINDINGS_FILE = path.join(DATA_DIR, 'bindings.json');

export const name = 'agent-hall';
export const inject = ['tools', 'subagents', 'agents', 'webServer', 'systemPrompt'];

const TERMINAL_TOOLS = new Set([
  'pwsh', 'bash', 'shell', 'exec', 'cmd', 'powershell',
  'python', 'python3', 'node', 'ipython', 'code_interpreter',
  'terminal_open', 'terminal_read', 'terminal_send', 'terminal_signal', 'terminal_close', 'terminal_list',
  'cua_run_code', 'run_code', 'execute_code', 'run_script', 'exec_command',
]);
const WRITE_TOOLS = new Set(['edit', 'write', 'apply_patch', 'str_replace_editor']);
const AGENT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const RESERVED_SEAT_NAMES = new Set(['lead', 'boss']);
const SELF_TOOLS = new Set([
  'hall_say', 'hall_inbox', 'hall_roster', 'hall_config', 'hall_join', 'hall_assign', 'hall_inspect',
]);
const READ_ONLY_TOOL_NAMES = new Set([
  'read', 'glob', 'grep', 'web_search', 'web_fetch',
  'mem_read', 'wiki_list', 'wiki_get', 'wiki_search', 'todo_read',
  'list_agents', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource',
  'job_list', 'job_output', 'get_goal', 'cordis_inspect',
]);
const WRITE_TOOL_NAME_RE = /(?:^|_)(?:write|edit|patch|replace|create|delete|remove|move|rename|save|upload|update|put|post|set|commit|apply|push|append|insert)(?:_|$|:|\.)/i;
const TERMINAL_TOOL_NAME_RE = /(?:^|_)(?:execute|run|exec)(?:_|$|:|\.)/i;
const MUTATION_WORDS_RE = /write|edit|patch|replace|create|delete|remove|move|rename|save|upload|update|put|post|set|commit|apply|push|exec|run|mkdir|touch|chmod|insert|append|merge|publish|install|deploy|cancel|kill|stop/i;
const READ_TOOL_NAME_RE = /(?:^|_)(?:read|get|list|search|query|fetch|describe|inspect|find|glob|grep|stat|lookup)(?:_|$|:|\.)/i;
const SPEAKER_ROLES = new Set(['owner', 'lead']);
const VALID_ROLES = new Set(['user', 'lead', 'owner', 'system']);
const STR_ARR = { type: 'array', items: { type: 'string' } };
const HISTORY_TAIL = 200;
const LOG_KEEP = 5000;
// Built-in transient recovery policy for hall members (plugin-owned, ZERO profile/host config required).
// INVALID_TOOL_ARGUMENTS = model emitted malformed tool-call JSON (e.g. corrupted DSML tag inside an argument);
// host llm-retry normal mode never retries it, which would otherwise kill a hall member's turn immediately.
// Retry it in-place via agent/request-finish (bounded by HALL_FALLBACK_MAX_RETRIES). HTTP 400 INVALID_REQUEST
// (malformed request schema/params) remains non-retryable.
const HALL_TRANSIENT_CODES = new Set([
  'SERVER', 'RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'PI_AI_ERROR', 'EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS',
]);
const HALL_FALLBACK_MAX_RETRIES = 8;
// Fixed retry wait (ms): user-mandated 5s (never wait on huge upstream Retry-After like 20+ hours).
const HALL_RETRY_DELAY_MS = 5000;
const HALL_FALLBACK_RETRY_POLICY_KEY = 'agent-hall:transient-recovery-v1';
const MAX_TEXT = 20000;

/**
 * Permission templates — three well-defined roles (boss / leader / member).
 * Mapping between message `fromRole` and template name lives in ONE place
 * (`templateOfRole`) so callers never maintain two vocabularies by hand.
 */
const TEMPLATES = {
  boss: {
    key: 'boss', fromRole: 'user', label: 'boss（老板）',
    summary: '最高依据。只能在面板直接发言产生；优先级 0，可在面板开启/关闭自己归属的大厅。',
  },
  leader: {
    key: 'leader', fromRole: 'lead', label: 'leader（负责人）',
    summary: '大厅归属根会话（rootId）。负责开启本厅、分配普通成员席位、拍板方案与协调任务；只有 leader 能发全员广播；只能管理自己归属的厅。',
  },
  member: {
    key: 'member', fromRole: 'owner', label: '普通成员（执行者）',
    summary: '按分配的职责执行具体任务，按需与相关成员定向交流回复；禁止发全员广播（只能发给指定成员），受本厅职责写域 files 与终端规则约束。成员异常退出/超长截断由内置纯代码机器人自动提醒 leader。',
  },
};

function templateOfRole(fromRole) {
  if (fromRole === 'user') return 'boss';
  if (fromRole === 'lead') return 'leader';
  return 'member';
}

const COMMON_RULES = `
[交流大厅 · 通用使用说明]
1. 本项目的交流大厅已由 leader 或 boss 开启。这里是团队协作聊天室，所有大厅工具均按标准 JSON 对象传参（键名双引号，不使用 key=value 格式）。成员定向发言示例：{"hall":"hall-id","to":"对方成员名","kind":"chat","message":"内容"}（只有 leader 可发全员广播，普通成员禁止 to 传 "*" 或省略 to）。回复时 to 填对方名字（谁跟你说话回给谁，不必发给 lead），可同时带 reply_to 标明回应的消息编号整数。投递消息末尾的参考提示不要复制进你的 message 正文。
2. 角色（三种人，无管理员/审查员）：
   - 【boss】老板（最高依据，在面板发话）；
   - 【leader】负责人（席位名 lead，本厅归属根会话，负责开启大厅、分配普通成员席位、拍板方案与协调任务；只有 leader 能向全员发广播）；
   - 【普通成员】按分配的席位职责和 files 写域干活，与相关成员点对点定向沟通，禁止发全员广播。成员异常报错退出或超长截断时，大厅内置机器人会自动发消息提醒 leader，不需要专门的管理员成员。
3. 聊天与回话自由：不强制回执，没有回执锁；任何消息都可以直接干自己的工作，不必先回一句话再动手。hall_inbox 读记录、hall_roster 看名单、hall_join 报到、hall_say 定向发言。leader 可用 hall_assign 安排席位（如 {"seats":[{"name":"成员名","role":"owner","files":["src/a.java"]}]}，role 固定为 "owner"）、用 hall_config 开关本厅（如 {"hall":"大厅ID","enabled":true}）。
`.trim();

const PRIORITY_RULES = `
[交流大厅 · 消息优先级与回执规则]
1. 消息参考顺序：【boss】>【leader】>【其他成员】，具体安排以你的任务与当前上下文为准。
2. 收到【boss】或【leader】的明确指令，优先执行；做完后是否汇报、汇报给谁按沟通需要决定（向 leader 汇报结果可用 {"hall":"hall-id","to":"lead","reply_to":12,"kind":"report","message":"执行结果"}）。不强制回执，系统不会因未回执锁定你的任何工具。
3. 其他成员向你提问或与你对齐接口时，按需用 hall_say 回给对方（to 填对方名字，reply_to 填对方消息编号整数，例如 {"hall":"hall-id","to":"对方成员名","reply_to":12,"message":"你的回答"}）；纯“收到/明白”客套无需互回，禁止给全员发广播。
`.trim();

const sig = () => new AbortController().signal;

/** Format an error with its `cause` chain so host-wrapped errors (e.g. `subagent prompt failed`) expose the root cause. */
function formatDeliveryError(err) {
  const parts = [];
  let cur = err;
  for (let depth = 0; cur && depth < 5; depth++) {
    const msg = String(cur.message || cur).trim();
    if (msg && !parts.includes(msg)) parts.push(msg);
    cur = cur.cause;
  }
  return parts.join('（原因: ') + (parts.length > 1 ? '）'.repeat(parts.length - 1) : '');
}

function norm(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}
function lastSeg(name) {
  return String(name || '').split('/').pop();
}
/** Canonical pending-bucket key: lowercase seat name; leader is always `'lead'`. */
function ownerKey(name) {
  return norm(name);
}
/** Strip optional '@'/last segment and map legacy seat alias `lead(成员)` to `leader`. */
function legacySeatName(x) {
  const s = lastSeg(String(x || '').trim()).replace(/^@/, '');
  return s === 'lead(成员)' ? 'leader' : s;
}

function resolveRoomRelPath(rootDir, filePath) {
  const root = path.resolve(rootDir);
  const raw = String(filePath ?? '').trim();
  if (!raw) throw new Error('路径不能为空');
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  const rel = path.relative(root, abs);
  const relPosix = rel.replace(/\\/g, '/');
  if (path.isAbsolute(rel) || relPosix === '..' || relPosix.startsWith('../')) {
    throw new Error(`路径不在大厅目录内：${raw}`);
  }
  return relPosix ? norm(relPosix) : '.';
}

function matchesPathRule(relPath, rule) {
  const p = norm(relPath);
  const r = norm(rule).replace(/\/+$/, '');
  if (!r) return false;
  if (r === '.') return true;
  return p === r || p.startsWith(r + '/');
}

function resolveWritePath(cwd, filePath) {
  if (path.isAbsolute(filePath)) return path.resolve(filePath);
  // Never fall back to process.cwd() (under Electron it is C:\Windows\System32) to resolve a relative write target.
  if (!cwd) throw new Error(`无法解析相对路径「${filePath}」：会话工作目录未知，请使用绝对路径`);
  return path.resolve(cwd, filePath);
}

function extractWritePaths(args) {
  const out = [];
  const a = args || {};
  for (const k of ['file_path', 'filePath', 'path']) if (typeof a[k] === 'string') out.push(a[k]);
  for (const patchText of [a.input, a.patch]) {
    if (typeof patchText !== 'string') continue;
    for (const line of patchText.split(/\r?\n/)) {
      const m = line.match(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/) || line.match(/^\*\*\* Move to:\s*(.+)$/);
      if (m) out.push(m[1].trim());
    }
  }
  return out;
}

function isPathInside(base, abs) {
  const rel = path.relative(base, abs);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function resolveRealPath(absPath) {
  const resolved = path.resolve(absPath);
  let cursor = resolved;
  const tail = [];
  for (;;) {
    try {
      const realBase = fs.realpathSync(cursor);
      return tail.length ? path.join(realBase, ...tail.reverse()) : realBase;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolved;
      tail.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * Runtime input validator — validates ONLY keywords actually published to the
 * model (`type`, `properties`, `required`, `additionalProperties`, `items`, `enum`).
 * Numeric ranges are enforced explicitly in each tool's execute (plain business
 * checks matching the ranges written in the parameter `description`), so the
 * published schema and runtime validation NEVER disagree on hidden keywords.
 */
function validateToolValue(value, schema, label) {
  if (!schema || typeof schema !== 'object') return;
  if (value === undefined) return;
  if (schema.enum && !schema.enum.includes(value)) {
    throw new Error(`${label} 只能是 ${schema.enum.join(' / ')}（收到：${JSON.stringify(value)}）`);
  }
  const t = schema.type;
  if (t) {
    const typeOk = t === 'object' ? (value !== null && typeof value === 'object' && !Array.isArray(value))
      : t === 'array' ? Array.isArray(value)
        : t === 'integer' ? (typeof value === 'number' && Number.isInteger(value))
          : t === 'number' ? (typeof value === 'number' && Number.isFinite(value))
            : typeof value === t;
    if (!typeOk) throw new Error(`${label} 类型错误，应为 ${t}`);
  }
  if (t === 'object') {
    for (const req of schema.required || []) {
      if (value[req] === undefined) throw new Error(`${label} 缺少必填参数：${req}`);
    }
    if (schema.additionalProperties === false && schema.properties) {
      for (const k of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties, k)) throw new Error(`${label} 包含不支持的参数：${k}`);
      }
    }
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, k)) validateToolValue(v, schema.properties[k], `${label}.${k}`);
    }
  } else if (t === 'array' && schema.items) {
    for (let i = 0; i < value.length; i++) validateToolValue(value[i], schema.items, `${label}[${i}]`);
  }
}

const ACK_RE = (() => {
  const ACK = '(?:收到|明白|好的?|ok|确认|确认收到|已收到|已确认|了解|没问题|知悉|感谢|谢谢|收到啦|好嘞)';
  const PAD = '[\\s。.!！,，~～、\\uFE0F\\u200D\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{27BF}]*';
  return new RegExp(`^${ACK}(?:${PAD}${ACK})*${PAD}$`, 'iu');
})();

function isAckText(text) {
  const s = String(text || '').trim();
  if (s.length > 200 || /[?？]/.test(s)) return false;
  return ACK_RE.test(s);
}

function writeFileAtomicSync(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

function appendDurableLineSync(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, line, null, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return fallback; }
}

function quarantineFile(file) {
  if (!fs.existsSync(file)) return '';
  const backup = `${file}.corrupt-${Date.now()}.bak`;
  try { fs.copyFileSync(file, backup); return backup; } catch { return ''; }
}

function makeTool(options) {
  const { name: toolName, description, parameters = {}, output, execute } = options;
  const required = Object.entries(parameters).filter(([, s]) => s && s.required).map(([k]) => k);
  const properties = {};
  for (const [k, s] of Object.entries(parameters)) {
    if (!s) continue;
    const rest = { ...s };
    delete rest.required;
    properties[k] = rest;
  }
  const publishedSchema = { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
  return {
    name: toolName,
    description,
    parameters: publishedSchema,
    ...(output ? { output } : {}),
    async execute(args, exec) {
      const input = sanitizeHallToolArgs(toolName, args === undefined ? {} : args, parameters);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('工具参数必须是对象');
      validateToolValue(input, publishedSchema, '参数');
      return execute(input, exec);
    },
  };
}

/**
 * Clean DSML tag residue accidentally merged into parameter keys by an upstream DSML→JSON converter
 * (e.g. {"hall-c87bd077</｜DSML｜parameter>\n<｜DSML｜parameter name=": "report", "message": "..."}).
 * Pure function: only rewrites objects for hall_* tools when a key contains DSML marker residue;
 * extracts the `hall` value from before the tag, maps the swallowed next value (`kind`/`limit`) back
 * to its declared parameter, and drops the garbage key. Normal arguments are returned untouched.
 */
function sanitizeHallToolArgs(toolName, args, schemaProps) {
  if (!String(toolName).startsWith('hall_')) return args;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return args;
  const dirtyKeys = Object.keys(args).filter((k) => k.includes('DSML') || k.includes('</｜'));
  if (dirtyKeys.length === 0) return args;

  const out = { ...args };
  for (const dk of dirtyKeys) {
    const val = out[dk];
    delete out[dk];
    // 1. Extract clean prefix before tag marker (e.g. `hall-c87bd077</｜DSML｜...` -> `hall-c87bd077`)
    const prefix = dk.split(/<\/|<｜/)[0].trim();
    // Also handle case where model wrote `<...DSML...parameter name="hall"` style fragment: hall value is the clean prefix
    if (out.hall === undefined && prefix && prefix.length <= 120 && !/[\r\n"':=<>]/.test(prefix)) {
      out.hall = prefix;
    }
    // 2. Recover the swallowed next parameter value (`val`) for the declared slot that is still missing.
    //    Observed deterministic slot mapping: hall_say -> `kind` (enum string), hall_inbox -> `limit` (integer).
    if (val !== undefined) {
      const candidates = [];
      if (typeof val === 'string' && Array.isArray(schemaProps.kind?.enum) && schemaProps.kind.enum.includes(val)) candidates.push('kind');
      if (typeof val === 'number' && Number.isInteger(val) && val > 0 && schemaProps.limit && schemaProps.limit.type === 'integer') candidates.push('limit');
      for (const targetKey of candidates) {
        if (out[targetKey] === undefined) { out[targetKey] = val; break; }
      }
    }
  }
  return out;
}

function objOut(props, required, render) {
  return {
    schema: { type: 'object', properties: props, required, additionalProperties: false },
    render: (_args, value) => [{ type: 'text', text: render(value) }],
  };
}

export function apply(ctx, config = {}) {
  const ensureMap = (key) => {
    const existing = globalThis[key];
    if (existing instanceof Map) return existing;
    const fresh = new Map();
    globalThis[key] = fresh;
    return fresh;
  };
  const rooms = ensureMap('__agentHallRooms');
  // Single binding table: agentId -> { roomId, seatName, rootId } (persisted to bindings.json).
  // Member lists, seat keys, and hall lookups derive from `bindings` + `assignments`.
  const bindings = ensureMap('__agentHallBindings');
  const titles = ensureMap('__agentHallTitles');

  function serializeBindings(mapLike = bindings) {
    const byAgent = {};
    for (const [aid, b] of mapLike) {
      if (b && typeof b === 'object' && b.roomId) byAgent[aid] = { roomId: b.roomId, seatName: b.seatName || '', rootId: b.rootId || '' };
    }
    return JSON.stringify({ byAgent }, null, 2);
  }

  function saveBindings() {
    writeFileAtomicSync(BINDINGS_FILE, serializeBindings());
  }

  // Load bindings.json once. Legacy string values (`byAgent: { id: "roomId" }`) become object entries
  // and legacy `byName` entries (lacking agentId) are dropped; persist the canonical file if changed.
  (() => {
    if (!fs.existsSync(BINDINGS_FILE)) return;
    const raw = readJsonSafe(BINDINGS_FILE, null);
    if (!raw || typeof raw !== 'object') return;
    let migrated = false;
    bindings.clear();
    for (const [aid, val] of Object.entries(raw.byAgent || {})) {
      if (typeof val === 'string' && val) {
        bindings.set(aid, { roomId: val, seatName: '', rootId: '' });
        migrated = true;
      } else if (val && typeof val === 'object' && typeof val.roomId === 'string' && val.roomId) {
        bindings.set(aid, {
          roomId: val.roomId,
          seatName: typeof val.seatName === 'string' ? val.seatName : '',
          rootId: typeof val.rootId === 'string' ? val.rootId : '',
        });
      }
    }
    // Legacy `byName` entries lack agentId and are redundant once membership derives from bindings; drop them.
    if (raw.byName && typeof raw.byName === 'object' && Object.keys(raw.byName).length > 0) migrated = true;
    if (migrated) {
      try { saveBindings(); } catch { /* read-only fs: keep in-memory canonical */ }
    }
  })();

  function makeRoom(id, { rootId, dir, title, standalone = false, enabled = false } = {}) {
    const hallDir = standalone ? path.join(STANDALONE_ROOT, id) : path.join(DATA_DIR, id);
    fs.mkdirSync(hallDir, { recursive: true });
    // Keep `dir` as '' when unknown (never `path.resolve('')` which yields process.cwd() = System32 in Electron).
    // Any enabled hall resolves a real non-empty dir via `resolveHallDir` / `assertHallDir`.
    const rawDir = String(dir || config.dir || '').trim();
    return {
      id,
      rootId: rootId || (standalone ? null : id),
      standalone,
      enabled: Boolean(enabled),
      dir: rawDir ? path.resolve(rawDir) : '',
      title: title || '交流大厅',
      hallDir,
      logFile: path.join(hallDir, 'messages.jsonl'),
      settingsFile: path.join(hallDir, 'settings.json'),
      identityFile: path.join(hallDir, 'identity.json'),
      messages: [],
      nextSeq: 1,
      appended: 0,
      _ruleCache: undefined,
      assignments: new Map(), // normSeatName -> { name, role, duty, files }
      seatClearedBefore: {}, // normSeatName -> max cleared seq (persisted)
      outstanding: new Map(), // derived cache ONLY, always recomputed by rebuildOutstanding(room)
      subscribers: new Set(), // room SSE sinks
      denyMemberTerminal: config.denyMemberTerminal === true,
      enforceScopes: config.enforceScopes === true,
      ruleFile: config.ruleFile || '',
      rulesText: config.rulesText || '',
      settingsDamaged: false,
    };
  }

  /** Normalize a room object (possibly retained across HMR in globalThis) to the current field shape. */
  function ensureRoomShape(r) {
    const expectedHallDir = r.standalone ? path.join(STANDALONE_ROOT, r.id) : path.join(DATA_DIR, r.id);
    r.hallDir = expectedHallDir;
    r.settingsFile = path.join(expectedHallDir, 'settings.json');
    r.logFile = path.join(expectedHallDir, 'messages.jsonl');
    r.identityFile = path.join(expectedHallDir, 'identity.json');
    fs.mkdirSync(expectedHallDir, { recursive: true });
    if (!(r.assignments instanceof Map)) r.assignments = new Map();
    if (!(r.outstanding instanceof Map)) r.outstanding = new Map();
    if (!(r.subscribers instanceof Set)) r.subscribers = new Set();
    if (!r.seatClearedBefore || typeof r.seatClearedBefore !== 'object' || Array.isArray(r.seatClearedBefore)) r.seatClearedBefore = {};
    if (!Array.isArray(r.messages)) r.messages = [];
    if (!Number.isInteger(r.nextSeq) || r.nextSeq < 1) r.nextSeq = 1;
    if (typeof r.enabled !== 'boolean') r.enabled = false;
    // Drop legacy fields left on room objects from previous HMR versions.
    delete r.agents;
    delete r.msgQueues;
    delete r.pendingByName;
    delete r.msgBeforeCode; // receipt locks removed: chatroom members reply freely, never gated on replies
    delete r.permits;
    delete r.permitCounter;
    delete r.permitsDamaged;
    delete r.gateEnabled;
    delete r.gatedPrefixes;
  }

  function readIdentityFile(hallDir, fallbackId) {
    const data = readJsonSafe(path.join(hallDir, 'identity.json'), null);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return {
      id: String(data.id || fallbackId),
      rootId: typeof data.rootId === 'string' && data.rootId ? data.rootId : null,
      title: typeof data.title === 'string' ? data.title : fallbackId,
    };
  }

  /** Clean seat object persisted to settings.json (never stores derived `template`). */
  function serializeSeat(s) {
    return {
      name: s.name,
      role: 'owner',
      duty: typeof s.duty === 'string' ? s.duty : '',
      files: Array.isArray(s.files) ? [...s.files] : [],
    };
  }

  /** Serialize one draft snapshot to the settings JSON string (never reads live `room` mid-mutation). */
  function settingsToJson(room, draft) {
    return JSON.stringify({
      version: 2,
      enabled: draft.enabled === true,
      rootId: draft.rootId || undefined,
      standalone: room.standalone === true ? true : undefined,
      dir: draft.dir,
      customName: draft.title,
      denyMemberTerminal: draft.denyMemberTerminal,
      enforceScopes: draft.enforceScopes,
      ruleFile: draft.ruleFile,
      rulesText: draft.rulesText,
      seatClearedBefore: draft.seatClearedBefore || {},
      assignments: [...draft.assignments.values()].map(serializeSeat),
    }, null, 2);
  }

  /** Deep-clone all mutable fields of a room/binding snapshot so `mutate(draft)` NEVER touches live objects. */
  function cloneRoomDraft(room) {
    return {
      enabled: room.enabled === true,
      dir: room.dir,
      denyMemberTerminal: room.denyMemberTerminal,
      enforceScopes: room.enforceScopes,
      ruleFile: room.ruleFile,
      rulesText: room.rulesText,
      rootId: room.rootId || null,
      title: room.title,
      seatClearedBefore: { ...(room.seatClearedBefore || {}) },
      assignments: new Map([...room.assignments.entries()].map(([k, v]) => [k, serializeSeat(v)])),
      settingsDamaged: room.settingsDamaged,
    };
  }

  function applyRoomDraft(room, draft) {
    Object.assign(room, {
      enabled: draft.enabled, dir: draft.dir, rootId: draft.rootId, title: draft.title,
      denyMemberTerminal: draft.denyMemberTerminal,
      enforceScopes: draft.enforceScopes,
      ruleFile: draft.ruleFile, rulesText: draft.rulesText,
      seatClearedBefore: draft.seatClearedBefore, assignments: draft.assignments,
      settingsDamaged: draft.settingsDamaged,
    });
    rebuildOutstanding(room);
  }

  /**
   * THE single room-settings transaction (also covers bindings when passed via options).
   *
   * Model: DRAFT FIRST -> PERSIST -> SWAP IN MEMORY.
   * - `mutate(draft)` (and optional `mutateBindings(draftBindingsMap)`) run ONLY on isolated deep clones.
   *   A throw in `mutate` discards the draft: zero memory and zero disk side effects, no rollback needed.
   * - Disk writes run while live `room` and `bindings` are STILL UNTOUCHED. If any disk write throws,
   *   previous `bindings.json` content is restored (if changed); `settings.json` is renamed last.
   * - Only after all disk writes succeed do we swap `draft` onto `room` / `bindings` and emit ONE round of events.
   *
   * `saveBindings` is NEVER called inside `mutate`; bindings live in `draftBindings` until commit succeeds.
   */
  function commitSettings(room, mutate, { mutateBindings = null, quiet = false } = {}) {
    ensureRoomShape(room);
    const draft = cloneRoomDraft(room);
    const draftBindings = mutateBindings
      ? new Map([...bindings.entries()].map(([k, v]) => [k, { ...v }]))
      : null;

    // 1. Mutate isolated drafts in memory (throws -> nothing happened anywhere).
    mutate(draft);
    if (draftBindings) mutateBindings(draftBindings);
    enforceRoomInvariants(room, draft);

    // 2. Persist authoritative settings.json BEFORE touching live memory.
    //    Zero memory mutation until all writes succeed.
    if (draft.settingsDamaged) {
      throw new Error(`settings.json 损坏，拒绝覆盖：${room.settingsFile}（请调用 hall_config，参数 JSON：{"hall":"${room.id}","reset":true,"enabled":true}）`);
    }
    const bindingsBeforeText = draftBindings && fs.existsSync(BINDINGS_FILE) ? fs.readFileSync(BINDINGS_FILE, 'utf8') : null;
    const bindingsChanged = draftBindings && !(draftBindings.size === bindings.size &&
      [...draftBindings.entries()].every(([aid, b]) => {
        const o = bindings.get(aid);
        return o && o.roomId === b.roomId && o.seatName === b.seatName && o.rootId === b.rootId;
      }));

    try {
      if (bindingsChanged) {
        writeFileAtomicSync(BINDINGS_FILE, serializeBindings(draftBindings));
      }
      writeFileAtomicSync(room.settingsFile, settingsToJson(room, draft));
    } catch (err) {
      // settings.json is written LAST via atomic rename: if we reach catch it was never replaced.
      // Only bindings.json (written earlier, if changed) needs its previous text restored. Memory untouched.
      if (bindingsChanged) {
        try {
          if (bindingsBeforeText === null) { if (fs.existsSync(BINDINGS_FILE)) fs.unlinkSync(BINDINGS_FILE); }
          else writeFileAtomicSync(BINDINGS_FILE, bindingsBeforeText);
        } catch {}
      }
      throw err;
    }

    // 3. Swap memory atomically + derived caches + ONE unified event broadcast.
    applyRoomDraft(room, draft);
    if (draftBindings) {
      bindings.clear();
      for (const [k, v] of draftBindings) bindings.set(k, v);
    }
    pushEvent(room, 'roster', rosterOf(room));
    pushEvent(room, 'meta', metaOf(room));
    if (!quiet) notifyGlobalRoomsChangedFor(room);
    // Non-authoritative disaster-recovery backup (rootId/title for standalone rooms if settings.json ever
    // gets corrupted): written AFTER settings.json has already succeeded; failure only logs a warning.
    if (room.standalone) {
      try {
        writeFileAtomicSync(room.identityFile, JSON.stringify({
          id: room.id, rootId: room.rootId || null, title: room.title, standalone: true,
        }, null, 2));
      } catch (e) { ctx.logger.warn('[agent-hall] identity backup write skipped: ' + String(e?.message || e)); }
    }
  }

  /** Enforce cross-field invariants on a settings draft (dir required to enable). */
  function enforceRoomInvariants(_priorRoom, draft) {
    if (!draft.dir) draft.enabled = false;
  }

  /**
   * Canonical message shape stored in memory and on disk:
   * `fromRole` is ALWAYS one of VALID_ROLES, `kind` is a clean chat/question/... string,
   * `toNames` is ALWAYS an array of canonical bucket keys.
   */
  function canonicalMessage(m, fallbackHallId) {
    const role = VALID_ROLES.has(m.fromRole) ? m.fromRole
      : (m.kind === 'user' ? 'user' : (m.kind === 'system' ? 'system' : (m.from === 'lead' ? 'lead' : 'owner')));
    let kind = typeof m.kind === 'string' && m.kind ? m.kind : 'chat';
    if (kind === 'lead-order') kind = 'chat';
    let from = String(m.from || (role === 'user' ? 'boss' : role === 'system' ? '大厅系统' : ''));
    if (role === 'lead') from = 'lead';
    const out = {
      id: typeof m.id === 'string' && m.id ? m.id : randomUUID(),
      seq: m.seq,
      ts: typeof m.ts === 'number' ? m.ts : Date.now(),
      hallId: typeof m.hallId === 'string' && m.hallId ? m.hallId : fallbackHallId,
      from,
      fromRole: role,
      to: typeof m.to === 'string' && m.to.trim() ? m.to.trim() : '*',
      kind,
      text: String(m.text ?? ''),
      toNames: Array.isArray(m.toNames) ? [...new Set(m.toNames.map((n) => ownerKey(n)).filter(Boolean))] : null,
    };
    if (Number.isInteger(m.replyTo) && m.replyTo > 0) out.replyTo = m.replyTo;
    return out;
  }

  /** Single source for recipient-set (`toNames`) derivation of legacy rows lacking it. */
  function deriveCanonicalToNames(msg, assignmentsMap, speakerNames) {
    const names = new Set(['lead']);
    if (msg.to && msg.to !== '*') {
      names.clear();
      for (const part of msg.to.split(',').map((s) => s.trim()).filter(Boolean)) {
        const k = ownerKey(legacySeatName(part));
        if (k) names.add(k);
      }
      if (!names.size) names.add('lead');
    } else if (assignmentsMap) {
      for (const a of assignmentsMap.values()) names.add(ownerKey(a.name));
    } else if (speakerNames) {
      for (const k of speakerNames) names.add(k);
    }
    return [...names].filter(Boolean);
  }

  /** Pure normalization of one raw log record into a canonical message (zero IO side effects). */
  function canonicalizeLogRecord(rawM, fallbackHallId, assignmentsMap, speakerNames) {
    const m = { ...rawM };
    let dirty = false;
    if (m.fromRole === undefined || m.fromRole === null) { m.fromRole = m.kind === 'user' ? 'user' : (m.kind === 'system' ? 'system' : (m.kind === 'lead-order' || m.from === 'leader' ? 'lead' : 'owner')); dirty = true; }
    if (m.fromRole === 'lead' && m.from === 'leader') { m.from = 'lead'; dirty = true; }
    if (m.from === 'lead(成员)') { m.from = 'leader'; if (m.fromRole !== 'lead') m.fromRole = 'owner'; dirty = true; }
    if (m.kind === 'lead-order') { m.kind = 'chat'; dirty = true; }
    if (m.kind === 'verdict') { m.kind = 'chat'; dirty = true; }
    if (m.fromRole === 'reviewer') { m.fromRole = 'owner'; dirty = true; }
    if (m.fromRole === 'admin' && m.kind !== 'system') { m.fromRole = 'owner'; dirty = true; }
    if (m.permitId !== undefined) { delete m.permitId; dirty = true; }
    if (m.decision !== undefined) { delete m.decision; dirty = true; }
    if (m.to && String(m.to).includes('lead(成员)')) {
      m.to = String(m.to).split(',').map((p) => legacySeatName(p)).filter(Boolean).join(',') || '*';
      dirty = true;
    }
    const msg = canonicalMessage(m, fallbackHallId);
    if (!Array.isArray(msg.toNames)) {
      dirty = true;
      msg.toNames = deriveCanonicalToNames(msg, assignmentsMap, speakerNames);
    }
    return { msg, dirty };
  }

  /** Re-bake temporary `toNames` derived during `settingsDamaged` once settings are healthy again. */
  function rebakeProvisionalToNames(room) {
    const hasSeats = Boolean(room.assignments && room.assignments.size > 0);
    // Never narrow legacy `to:'*'` broadcasts to ['lead'] when `assignments` is still empty (e.g. immediately after
    // `reset: true` before `hall_assign` re-adds seats). Directed `to` rows are always re-baked precisely; broadcasts
    // keep their wide provisional speaker set until authoritative seats exist.
    const speakerNames = new Set(['lead']);
    for (const m of room.messages) if (m.fromRole === 'owner') speakerNames.add(ownerKey(m.from === 'lead(成员)' ? 'leader' : m.from));
    let changed = false;
    for (const m of room.messages) {
      if (m._toNamesProvisional || !Array.isArray(m.toNames)) {
        if (!hasSeats && m.to === '*') m.toNames = [...new Set(['lead', ...deriveCanonicalToNames(m, null, speakerNames)])];
        else m.toNames = deriveCanonicalToNames(m, room.assignments, null);
        if (m._toNamesProvisional) delete m._toNamesProvisional;
        changed = true;
      }
    }
    if (changed) {
      try {
        writeFileAtomicSync(room.logFile, room.messages.map((m) => JSON.stringify(m) + '\n').join(''));
      } catch (err) {
        ctx.logger.warn('[agent-hall] settings 修复后重烘焙 toNames 落盘失败（内存已更新）：' + String(err?.message || err));
      }
    }
  }

  function loadFromDisk(room) {
    ensureRoomShape(room);
    const next = { ...room };
    let nextSeatClearedBefore = {};
    let nextAssignments = new Map();
    let settingsDamagedNext = false;

    const settingsExists = fs.existsSync(room.settingsFile);
    const sObj = settingsExists ? readJsonSafe(room.settingsFile, null) : null;
    if (settingsExists) {
      const s = sObj;
      if (!s || typeof s !== 'object' || Array.isArray(s) ||
          (s.assignments !== undefined && !Array.isArray(s.assignments)) ||
          (s.dir !== undefined && typeof s.dir !== 'string')) {
        if (!room.settingsDamaged) quarantineFile(room.settingsFile);
        settingsDamagedNext = true;
        ctx.logger.warn(`[agent-hall] settings.json 无法解析或结构非法，保留原文件并拒绝覆盖（hall_config 显式修复）`);
        // Quarantined authoritative file is unusable: never keep stale enabled=true in memory.
        next.enabled = false;
      } else {
        next.enabled = s.enabled === true;
        next.dir = s.dir ? path.resolve(s.dir) : room.dir;
        if (s.rootId) {
          next.rootId = String(s.rootId);
        } else if (!room.standalone && room.id) {
          // Non-standalone conversation halls are owned by their root session id (`room.id`); never unowned.
          next.rootId = room.id;
        } else {
          // Standalone hall with healthy settings.json explicitly omitting rootId = deliberately unowned.
          next.rootId = null;
        }
        if (typeof s.customName === 'string' && s.customName.trim()) {
          next.title = s.customName;
        }
        next.denyMemberTerminal = s.denyMemberTerminal === true;
        next.enforceScopes = s.enforceScopes === true;
        next.ruleFile = typeof s.ruleFile === 'string' ? s.ruleFile : '';
        next.rulesText = typeof s.rulesText === 'string' ? s.rulesText : '';
        if (s.seatClearedBefore && typeof s.seatClearedBefore === 'object' && !Array.isArray(s.seatClearedBefore)) {
          for (const [k, v] of Object.entries(s.seatClearedBefore)) {
            if (Number.isInteger(v) && v > 0) nextSeatClearedBefore[ownerKey(k)] = v;
          }
        }
        const collected = new Map();
        for (const a of (Array.isArray(s.assignments) ? s.assignments : [])) {
          if (!a || typeof a.name !== 'string' || !a.name) continue;
          // Retired role: legacy `admin` seats are dropped (replaced by the built-in non-LLM status robot).
          if (a.role === 'admin') continue;
          const cleanFiles = [];
          for (const f of (Array.isArray(a.files) ? a.files : [])) {
            const rawF = String(f).trim().replace(/\\/g, '/');
            if (!rawF || path.posix.isAbsolute(rawF) || rawF === '..' || rawF.startsWith('../')) {
              ctx.logger.warn(`[agent-hall] 跳过席位 ${a.name} 的非法 files 条目：${String(f)}`);
              continue;
            }
            if (!next.dir) { cleanFiles.push(rawF); continue; }
            try {
              cleanFiles.push(resolveRoomRelPath(next.dir, rawF));
            } catch {
              ctx.logger.warn(`[agent-hall] 跳过席位 ${a.name} 越出大厅目录的 files 条目：${rawF}`);
            }
          }
          collected.set(norm(a.name), {
            name: a.name, role: 'owner',
            duty: typeof a.duty === 'string' ? a.duty : '',
            files: cleanFiles,
          });
        }
        nextAssignments = collected;
      }
    }

    if (!settingsExists) {
      // Disk is authority: if settings.json is absent (e.g. deleted externally), room must NOT stay enabled.
      next.enabled = false;
      // Disaster-recovery rootId fallback ONLY when settings.json itself is missing or unreadable/damaged:
      // a HEALTHY settings.json that deliberately omits rootId means an unowned room — never resurrect via identity.json.
      const identity = readIdentityFile(room.hallDir, room.id);
      if (identity?.rootId) next.rootId = identity.rootId;
    } else if (settingsDamagedNext && !next.rootId) {
      const identity = readIdentityFile(room.hallDir, room.id);
      if (identity?.rootId) next.rootId = identity.rootId;
    }

    // Read raw log, sort & dedupe by seq, then ONE-TIME canonicalize legacy records.
    const rawRecords = [];
    if (fs.existsSync(room.logFile)) {
      for (const line of fs.readFileSync(room.logFile, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (!m || !Number.isInteger(m.seq) || m.seq <= 0) continue;
        rawRecords.push(m);
      }
    }
    rawRecords.sort((a, b) => a.seq - b.seq);

    // Canonicalize each message ONCE at load; legacy shapes get explicit canonical `toNames`.
    let legacyDirty = false;
    const nextMessages = [];
    const seenSeqs = new Set();
    const speakerNames = new Set();
    for (const r of rawRecords) {
      // One-time legacy migration only (rewritten back to canonical log once settings are healthy).
      const role = r.fromRole || (r.kind === 'user' ? 'user' : (r.kind === 'system' ? 'system' : (r.kind === 'lead-order' ? 'lead' : 'owner')));
      if (role === 'owner') speakerNames.add(ownerKey(lastSeg(r.from === 'lead(成员)' ? 'leader' : r.from)));
    }
    for (const rawM of rawRecords) {
      if (seenSeqs.has(rawM.seq)) { legacyDirty = true; continue; }
      seenSeqs.add(rawM.seq);
      const { msg, dirty } = canonicalizeLogRecord(rawM, room.id, settingsDamagedNext ? null : nextAssignments, speakerNames);
      if (dirty) legacyDirty = true;
      if (settingsDamagedNext && !Array.isArray(rawM.toNames)) {
        // Settings are damaged so `assignments` is not authoritative: tag provisional `toNames` non-enumerably
        // so it is NEVER persisted and is re-baked on repair.
        Object.defineProperty(msg, '_toNamesProvisional', { value: true, enumerable: false, writable: true, configurable: true });
      }
      nextMessages.push(msg);
    }

    // Structural invariant: a hall with no concrete project dir is NEVER enabled.
    if (!next.dir) next.enabled = false;
    Object.assign(room, {
      enabled: next.enabled, dir: next.dir || '', rootId: next.rootId, title: next.title,
      denyMemberTerminal: next.denyMemberTerminal,
      enforceScopes: next.enforceScopes,
      ruleFile: next.ruleFile, rulesText: next.rulesText,
      settingsDamaged: settingsDamagedNext,
      assignments: nextAssignments, seatClearedBefore: nextSeatClearedBefore,
      messages: nextMessages,
    });
    room.nextSeq = nextMessages.reduce((mx, m) => Math.max(mx, m.seq), 0) + 1;

    // Persist the one-time migration back to messages.jsonl ONLY when settings are healthy:
    // while `settingsDamaged` is true, `assignments` is not authoritative so any temporary
    // recipient derivation is memory-only — once settings are repaired (`reset:true`), the
    // next load re-bakes `toNames` from authoritative `assignments` and persists then.
    if (legacyDirty && !settingsDamagedNext) {
      try {
        writeFileAtomicSync(room.logFile, nextMessages.map((m) => JSON.stringify(m) + '\n').join(''));
      } catch (err) {
        ctx.logger.warn('[agent-hall] 旧日志规范化落盘失败（内存已规范化）：' + String(err?.message || err));
      }
    }
    // One-time removal of retired settings fields (reviewer / admin / permits / gate) from settings.json on disk:
    if (sObj && typeof sObj === 'object' && !settingsDamagedNext && (
      sObj.permits !== undefined || sObj.permitCounter !== undefined || sObj.gateEnabled !== undefined ||
      sObj.gatedPrefixes !== undefined || sObj.reviewerName !== undefined || sObj.msgBeforeCode !== undefined ||
      (Array.isArray(sObj.assignments) && sObj.assignments.some((a) => a?.role === 'reviewer' || a?.role === 'admin'))
    )) {
      try { commitSettings(room, () => {}, { quiet: true }); } catch {}
    }
    rebuildOutstanding(room);
  }

  // ==================== 优先级与待回（唯一数据源 = messages.jsonl） ====================

  /** Pure priority from server-assigned `fromRole` ONLY (always canonical after load/add). */
  function priorityOf(m) {
    if (m.fromRole === 'user') return 0;
    if (m.fromRole === 'lead') return 1;
    return 2;
  }

  function isMemberSpeaker(m) {
    return Boolean(m && SPEAKER_ROLES.has(m.fromRole));
  }

  function needsReply(m) {
    if (m.kind === 'system' || m.kind === 'report') return false;
    if (Number.isInteger(m.replyTo) && m.replyTo > 0) return false;
    if (priorityOf(m) <= 1) return !isAckText(m.text);
    if (m.kind === 'question' || m.kind === 'proposal') return !isAckText(m.text);
    if (m.kind === 'chat' && m.to && m.to !== '*') return /[?？]|请确认|请回复|是否同意|怎么处理|怎么办/.test(m.text || '');
    return false;
  }

  /**
   * THE single reducer for pending obligations. Every message has canonical `toNames`
   * (an array of keys, possibly empty meaning nobody) and canonical `fromRole` — so
   * there are NO `m.to` fallback branches and NO `assignments` fallback branches here.
   */
  function computeOutstanding(room) {
    const outstanding = new Map();
    const repliedBy = new Map();
    for (const m of room.messages) {
      if (!Number.isInteger(m.replyTo) || m.replyTo <= 0 || !isMemberSpeaker(m)) continue;
      const key = ownerKey(m.from);
      if (!key) continue;
      if (!repliedBy.has(m.replyTo)) repliedBy.set(m.replyTo, new Set());
      repliedBy.get(m.replyTo).add(key);
    }
    const cleared = room.seatClearedBefore || {};
    for (const m of room.messages) {
      if (!needsReply(m)) continue;
      const keys = m.toNames;
      if (!Array.isArray(keys)) continue; // defensive guard: never crash on malformed legacy rows
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!key) continue;
        if (m.seq <= (cleared[key] || 0)) continue;
        if (isMemberSpeaker(m) && ownerKey(m.from) === key) continue;
        const rset = repliedBy.get(m.seq);
        if (rset && rset.has(key)) continue;
        let bucket = outstanding.get(key);
        if (!bucket) { bucket = new Map(); outstanding.set(key, bucket); }
        bucket.set(m.seq, m);
      }
    }
    return outstanding;
  }

  function rebuildOutstanding(room) {
    room.outstanding = computeOutstanding(room);
  }

  function findMessageBySeq(room, seq) {
    const arr = room.messages;
    let lo = 0;
    let hi = arr.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].seq === seq) return arr[mid];
      if (arr[mid].seq < seq) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }

  /**
   * Append + persist + push a message with canonical schema. `toNames` is ALWAYS an array.
   * `room.outstanding` is NEVER mutated by hand: EVERY append calls `rebuildOutstanding`
   * (the single pure reducer `computeOutstanding` over `room.messages`) so live and restart
   * state cannot diverge by construction. Bounded by LOG_KEEP (~5000 msgs -> ~ms per append).
   */
  function addMessage(room, msg) {
    const seq = room.nextSeq;
    const full = canonicalMessage({ ...msg, seq, ts: Date.now(), hallId: room.id }, room.id);
    if (!Array.isArray(msg.toNames)) full.toNames = [];
    // 1. Durable disk append first (fsync). No memory mutation on failure.
    appendDurableLineSync(room.logFile, JSON.stringify(full) + '\n');
    room.nextSeq = seq + 1;
    room.messages.push(full);
    room.appended = (room.appended || 0) + 1;
    rebuildOutstanding(room);

    // 2. Periodic compaction: keep latest LOG_KEEP + all outstanding + child replies to retained messages.
    if (room.appended >= 500) {
      room.appended = 0;
      if (room.messages.length > LOG_KEEP) {
        const keepBySeq = new Map(room.messages.slice(-LOG_KEEP).map((m) => [m.seq, m]));
        for (const bucket of room.outstanding.values()) {
          for (const [s, m] of bucket) if (!keepBySeq.has(s)) keepBySeq.set(s, m);
        }
        let grew = true;
        while (grew) {
          grew = false;
          for (const m of room.messages) {
            if (keepBySeq.has(m.seq)) continue;
            if (isMemberSpeaker(m) && Number.isInteger(m.replyTo) && keepBySeq.has(m.replyTo)) {
              keepBySeq.set(m.seq, m);
              grew = true;
            }
          }
        }
        // Compaction is best-effort maintenance: the new message was ALREADY appended & fsynced above.
        // If compaction fails, keep in-memory log intact and never report the message as failed (avoids retry duplicates).
        try {
          const kept = [...keepBySeq.values()].sort((a, b) => a.seq - b.seq);
          writeFileAtomicSync(room.logFile, kept.map((m) => JSON.stringify(m) + '\n').join(''));
          room.messages = kept;
          rebuildOutstanding(room);
        } catch (err) {
          ctx.logger.warn('[agent-hall] 日志压缩写盘失败（已跳过本次压缩，原消息与后续投递正常保留）：' + String(err?.message || err));
        }
      }
    }
    pushEvent(room, 'message', full);
    return full;
  }

  function sysNotice(room, text) {
    return addMessage(room, { from: '大厅系统', fromRole: 'system', to: '*', toNames: [], kind: 'system', text });
  }

  // ==================== 树归属与绑定（唯一派生函数） ====================

  function cwdOf(agent) {
    const wd = ctx.get('workingDirectory');
    if (wd && typeof wd.get === 'function' && agent?.session) {
      try { const got = wd.get(agent.session); if (got) return got; } catch { /* session not bound */ }
    }
    return agent?.session?.header?.cwd || config.dir || '';
  }

  /** Resolve a concrete, non-system project directory for a hall (never silently falls back to process.cwd()). */
  function resolveHallDir(explicitDir, rootAgent) {
    const direct = String(explicitDir || '').trim();
    if (direct) {
      if (path.isAbsolute(direct)) return path.resolve(direct);
      const base = rootAgent ? cwdOf(rootAgent) : '';
      if (!base) throw new Error(`相对目录「${direct}」无法解析：会话工作目录未知，请传绝对路径 dir`);
      return path.resolve(base, direct);
    }
    const fromAgent = rootAgent ? cwdOf(rootAgent) : '';
    if (fromAgent) return path.resolve(fromAgent);
    const wd = ctx.get('workingDirectory');
    const def = typeof wd?.defaultDirectory === 'string' ? wd.defaultDirectory
      : (typeof wd?.defaultDirectory === 'function' ? (() => { try { return wd.defaultDirectory(); } catch { return ''; } })() : '');
    if (def) return path.resolve(def);
    throw new Error('无法确定本对话的工作目录（session.cwd 与 workingDirectory 均不可用），请显式传绝对路径 dir 指定项目目录');
  }

  /** Assert a hall's own dir is concrete before enabling it (never enables a room with dir === ''). */
  function assertHallDir(room) {
    const d = String(room.dir || '').trim();
    if (!d) throw new Error(`大厅「${room.title}」缺少有效工作目录 dir（请显式传 dir 参数）`);
    return path.resolve(d);
  }

  /** Normalize a room's dir for comparison ONLY: empty stays '' (NEVER calls `path.resolve('')` -> process.cwd()). */
  function normDir(d) {
    const s = String(d || '').trim();
    return s ? path.resolve(s) : '';
  }

  /** Resolve a (possibly relative) `dir` argument against a known session cwd; reject unknown cwd + relative dir. */
  function resolveDirAgainst(sessionCwd, inputDir) {
    const raw = String(inputDir || '').trim();
    if (!raw) return '';
    if (path.isAbsolute(raw)) return path.resolve(raw);
    const base = String(sessionCwd || '').trim();
    if (!base) throw new Error(`相对目录「${raw}」无法解析：当前会话工作目录未知，请传绝对路径 dir`);
    return path.resolve(base, raw);
  }

  function rootOf(agent) {
    if (!agent) return undefined;
    try { return ctx.subagents.rootOf(agent) || agent; } catch { return agent; }
  }

  function isLeader(agent) {
    if (!agent) return false;
    const root = rootOf(agent);
    if (root && root !== agent) return false;
    return !(agent.session?.header?.origin === 'subagent' || agent.session?.header?.parentSession);
  }

  /** Leader of THIS room = root session whose id equals room.rootId (rootId === id for default halls too). */
  function isLeaderOf(room, agent) {
    return Boolean(room && agent && room.rootId && isLeader(agent) && agent.id === room.rootId);
  }

  function leaderFor(room) {
    return room?.rootId ? (ctx.agents.get(room.rootId) || undefined) : undefined;
  }

  function selfNameOf(agent) {
    if (!agent) return '';
    let self = '';
    try { self = ctx.subagents.namesOf(agent)?.self || ''; } catch { self = ''; }
    return lastSeg(self || agent.name || 'member');
  }

  /** Canonical seat name for a member inside a room (leader -> 'lead'; else binding.seatName; else selfNameOf). */
  function seatNameFor(room, agent) {
    if (!room || !agent) return '';
    if (isLeaderOf(room, agent)) return 'lead';
    const b = bindings.get(agent.id);
    if (b && b.roomId === room.id && b.seatName) return b.seatName;
    return selfNameOf(agent);
  }

  /** Canonical bucket key for an agent in `room` (derived from bindings / seatName). */
  function bucketKeyForAgent(room, agentId) {
    if (!room || !agentId) return '';
    if (room.rootId && room.rootId === agentId) return 'lead';
    const b = bindings.get(agentId);
    if (b && b.roomId === room.id && b.seatName) return ownerKey(b.seatName);
    const live = ctx.agents.get(agentId);
    return live ? ownerKey(selfNameOf(live)) : '';
  }

  /** Pure read-only query of messages counted in `room.outstanding` for this agent's bucket (not a read-state tracker). */
  function pendingList(room, agentId) {
    const key = bucketKeyForAgent(room, agentId);
    if (!key || !(room.outstanding instanceof Map)) return [];
    const bucket = room.outstanding.get(key);
    if (!bucket) return [];
    return [...bucket.values()].sort((a, b) => priorityOf(a) - priorityOf(b) || a.seq - b.seq);
  }

  /** Session-tree rootId ownership check (used by canEnter and write-scope directory protection, NOT room membership). */
  function belongsToRoomTree(room, agent) {
    if (!room || !agent || !room.rootId) return false;
    if (isLeaderOf(room, agent)) return true;
    const r = rootOf(agent);
    return Boolean(r && r.id === room.rootId);
  }

  /** Enabled hall id this agent is currently bound to ('' if unbound or hall disabled). */
  function currentBoundHallId(agent) {
    if (!agent) return '';
    const b = bindings.get(agent.id);
    if (!b || !b.roomId) return '';
    const r = rooms.get(b.roomId);
    return r && r.enabled ? r.id : '';
  }

  /**
   * Role for `agent` in `room`: 'lead' for the owning root session, 'owner' for all members.
   */
  function roleInRoom(room, agent) {
    if (!room || !agent || !room.enabled) return 'owner';
    if (isLeaderOf(room, agent)) return 'lead';
    return 'owner';
  }

  /**
   * THE single membership predicate (zero side effects): a non-leader session belongs to `room` iff it has an
   * explicit persisted `bindings` entry to `room.id` (written by `hall_join`) AND its bound seat still exists in
   * `room.assignments`. No "unbound seat-name guess" middle state: guards, delivery, roomOf and the robot ALL use
   * this one rule, so online/offline/restart behavior never diverges.
   */
  function isMemberOfHall(room, agentOrId) {
    if (!room || !room.enabled || !agentOrId) return false;
    const agentId = typeof agentOrId === 'string' ? agentOrId : agentOrId.id;
    if (!agentId || agentId === room.rootId) return false;
    const b = bindings.get(agentId);
    if (!b || b.roomId !== room.id || !b.seatName) return false;
    return room.assignments.has(ownerKey(b.seatName));
  }

  /** List enabled halls where `agent` satisfies isMemberOfHall (incl. its bound hall). */
  function memberHallsForAgent(agent) {
    if (!agent) return [];
    const rootId = rootOf(agent)?.id || agent.id;
    const out = [];
    for (const r of rooms.values()) {
      if (!r.enabled || (r.rootId && r.rootId !== rootId)) continue;
      if (isMemberOfHall(r, agent)) out.push(r);
    }
    return out;
  }

  /**
   * PURE query: which enabled hall does `agent` default to when `hall` param is omitted? Writes NOTHING.
   * Priority:
   *   1. Explicit `bindings` entry to an enabled hall in its root tree (never crosses to default hall if closed);
   *   2. Non-leader member: enabled halls where isMemberOfHall is true (bound halls) — if exactly one, return it;
   *      otherwise undefined;
   *   3. Leader / root session: its enabled default hall, or its sole owned enabled hall if no default hall exists.
   */
  function roomOf(agent) {
    if (!agent) return undefined;
    const rootId = rootOf(agent)?.id || agent.id;
    const b = bindings.get(agent.id);
    // Explicit binding is authoritative: never fall back to another hall if bound hall is closed or deleted.
    if (b?.roomId) {
      if (!rooms.has(b.roomId)) return undefined;
      const br = rooms.get(b.roomId);
      if (br.enabled && (!br.rootId || br.rootId === rootId)) return br;
      return undefined;
    }
    const mine = memberHallsForAgent(agent);
    if (mine.length === 1) return mine[0];
    // Leader fallback: default hall (id === rootId) if enabled; otherwise if leader owns exactly ONE other
    // enabled hall (e.g. only a standalone hall was opened via new_hall:true), return it so leader gets
    // systemPrompt injection and hall_say / hall_inbox / hall_roster without hall param work properly.
    // Multiple owned halls (no unambiguous default) -> undefined so caller must pass `hall` explicitly.
    if (isLeader(agent)) {
      const def = rooms.get(rootId);
      if (def && def.rootId === rootId && def.enabled) return def;
      const owned = [...rooms.values()].filter((r) => r.enabled && r.rootId === rootId && isLeaderOf(r, agent));
      if (owned.length === 1) return owned[0];
    }
    return undefined;
  }

  function findRoom(ref) {
    if (!ref) return undefined;
    const s = String(ref).trim();
    if (rooms.has(s)) return rooms.get(s);
    const low = s.toLowerCase();
    const idMatches = [...rooms.values()].filter((r) => r.id.toLowerCase() === low);
    if (idMatches.length === 1) return idMatches[0];
    const matches = [...rooms.values()].filter((r) => r.title.toLowerCase() === low);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw Object.assign(
        new Error(`大厅名称「${s}」有歧义，匹配到多个大厅（${matches.map((r) => `${r.title}[ID=${r.id}]`).join('、')}），请改用大厅 ID`),
        { status: 409 },
      );
    }
    return undefined;
  }

  function getExistingDefaultRoom(rootId) {
    const r = rootId ? rooms.get(rootId) : undefined;
    return r && !r.standalone && r.rootId === rootId ? r : undefined;
  }

  /** Default hall descriptor for a root id (shared by openRoom and /rooms candidate). */
  function defaultHallDescriptor(rootId, cwdFallback) {
    const def = getExistingDefaultRoom(rootId);
    const rootLive = ctx.agents.get(rootId);
    const cwd = (rootLive ? cwdOf(rootLive) : '') || (def ? def.dir : '') || cwdFallback || '';
    return {
      id: def ? def.id : rootId,
      title: def ? def.title : (titles.get(rootId) || path.basename(cwd || '') || '本对话大厅'),
      exists: Boolean(def),
      dir: cwd,
    };
  }

  function getRootRoomForSession(sessionId) {
    if (!sessionId) return undefined;
    const live = ctx.agents.get(sessionId);
    const rootId = live ? (rootOf(live)?.id || live.id) : sessionId;
    // Check this session's own binding first, then any binding belonging to the same root session tree.
    const boundId = live ? currentBoundHallId(live) : '';
    if (boundId && rooms.has(boundId)) {
      const r = rooms.get(boundId);
      if (r.enabled && r.rootId === rootId) return r;
    }
    const def = getExistingDefaultRoom(rootId);
    if (def) return def.enabled ? def : undefined;
    for (const r of rooms.values()) {
      if (r.enabled && r.rootId === rootId) return r;
    }
    return undefined;
  }

  /**
   * HTTP routes are the HUMAN BOSS PANEL (protected by host webServer `auth: 'required'` and same-origin write checks).
   * Team isolation applies to AI sessions/tools (`canEnter` / `belongsToRoomTree`), NEVER to the human boss:
   * the boss may view/subscribe/post to/toggle ANY enabled hall from ANY conversation's panel.
   * We only refuse if the supplied session id resolves to a live SUBAGENT (never allow AI subagents to spoof boss).
   */
  function isHumanPanelSessionAllowed(sessionId) {
    const sid = String(sessionId || '').trim();
    if (!sid) return false;
    const live = ctx.agents.get(sid);
    return live ? isLeader(live) : true;
  }

  function loadSessionTitle(rootId) {
    if (!rootId || titles.has(rootId)) return;
    const sq = ctx.get('sessionQuery');
    if (!sq || typeof sq.readTitle !== 'function') return;
    sq.readTitle(rootId, sig()).then((snap) => {
      const title = typeof snap === 'string' ? snap.trim() : String(snap?.title || '').trim();
      if (!title) return;
      titles.set(rootId, title);
      const room = rooms.get(rootId);
      if (room && !room.standalone) {
        commitSettings(room, (draft) => { draft.title = title; });
      }
    }).catch(() => {});
  }

  /**
   * THE ONE "open a hall" function used by every caller (default or standalone, tool / service / HTTP / creation).
   * Handles both first-time creation (when `target` is a rootId string or live root agent and no default hall exists yet)
   * and re-opening/updating an existing `room`. No duplicated dir logic in sibling functions.
   */
  function openRoom(target, { dir, title } = {}) {
    // Resolve or create the room object first (not persisted yet).
    let room = target;
    let createdDefault = false;
    if (!room || typeof room !== 'object' || !room.hallDir) {
      const rootAgent = typeof target === 'string' ? ctx.agents.get(target) : target;
      const rootId = typeof target === 'string' ? target : rootAgent?.id;
      if (!rootId) throw new Error('开启大厅需要根会话 id');
      room = getExistingDefaultRoom(rootId);
      if (!room) {
        const desc = defaultHallDescriptor(rootId, dir);
        const candidate = makeRoom(rootId, {
          rootId,
          dir: resolveHallDir(dir || desc.dir, rootAgent),
          title: title || desc.title,
          standalone: false,
          enabled: false,
        });
        // Load any historical log from disk first, then enable cleanly via the ONE transaction below.
        loadFromDisk(candidate);
        rooms.set(rootId, candidate);
        room = candidate;
        createdDefault = true;
      }
    }
    if (!room.rootId) throw new Error(`大厅「${room.title}」缺少归属 rootId（无主厅不能开启）`);
    const rootAgent = ctx.agents.get(room.rootId);
    const nextDir = dir ? resolveHallDir(dir, rootAgent) : assertHallDir(room);
    if (!room.enabled || nextDir !== normDir(room.dir) || createdDefault || (title && title !== room.title)) {
      commitSettings(room, (draft) => {
        draft.enabled = true;
        draft.dir = nextDir;
        if (title && !room.standalone) draft.title = title;
      });
    }
    // For non-standalone conversation halls, ensure title is refreshed from sessionQuery on open (no-op if cached).
    if (createdDefault || !room.standalone) loadSessionTitle(room.rootId);
    return room;
  }

  /** Bind `agentId -> { roomId, seatName, rootId }` on a DRAFT bindings Map (committed by `commitSettings`). */
  function bindAgentToSeatInDraft(draftBindings, agent, room, seatName) {
    // Same seat in same room has ONE current holder: drop other agentIds pointing to this room+seatName.
    for (const [otherId, otherB] of [...draftBindings.entries()]) {
      if (otherId !== agent.id && otherB.roomId === room.id && ownerKey(otherB.seatName) === ownerKey(seatName)) {
        draftBindings.delete(otherId);
      }
    }
    draftBindings.set(agent.id, { roomId: room.id, seatName, rootId: room.rootId || '' });
  }

  /** Validate standalone hall name uniqueness (ownership + no clash with conversation hall) and build unstored room. */
  function prepareStandaloneRoom(hallName, { dir, rootId, cwdFallback } = {}) {
    const cleanTitle = String(hallName || '').trim();
    if (!cleanTitle) throw new Error('大厅名字不能为空');
    if (!rootId) throw new Error('创建独立大厅必须指定归属根会话 rootId');
    const exist = [...rooms.values()].find((r) => r.standalone && r.title.toLowerCase() === cleanTitle.toLowerCase());
    if (exist) {
      if (!exist.rootId || exist.rootId !== rootId) {
        throw new Error(`已存在同名独立大厅「${cleanTitle}」(ID=${exist.id})，但它不属于当前根会话（归属=${exist.rootId || '无主'}），请换一个名称`);
      }
      return { room: exist, existed: true };
    }
    const collideConv = [...rooms.values()].find((r) => r.enabled && !r.standalone && r.title.toLowerCase() === cleanTitle.toLowerCase());
    if (collideConv) throw new Error(`已存在同名对话大厅「${cleanTitle}」，请为独立大厅换一个不冲突的名称`);
    const rootAgent = ctx.agents.get(rootId);
    // Never collide with an existing directory on disk (even orphaned dirs lacking settings.json).
    let id = '';
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidateId = 'hall-' + randomUUID().slice(0, 8);
      if (!rooms.has(candidateId) && !fs.existsSync(path.join(STANDALONE_ROOT, candidateId))) { id = candidateId; break; }
    }
    if (!id) throw new Error('无法分配不冲突的独立大厅目录 ID，请重试');
    const room = makeRoom(id, {
      rootId,
      dir: dir ? resolveDirAgainst(cwdFallback || cwdOf(rootAgent), dir) : resolveHallDir('', rootAgent),
      title: cleanTitle, standalone: true, enabled: false,
    });
    return { room, existed: false };
  }

  /** Single helper to register a brand-new standalone room atomically: commit FIRST, register in `rooms` on success. */
  function persistNewStandaloneRoom(room, mutate, opts = {}) {
    // Safety guard: only clean up the directory on failure if THIS call created it AND no authoritative
    // settings.json existed before. Never delete pre-existing directories or message history.
    const dirExistedBefore = fs.existsSync(room.hallDir);
    const hadAuthoritativeSettings = fs.existsSync(room.settingsFile);
    try {
      commitSettings(room, (draft) => {
        draft.enabled = true;
        mutate(draft);
      }, opts);
      rooms.set(room.id, room);
      return room;
    } catch (err) {
      if (!dirExistedBefore && !hadAuthoritativeSettings && room.hallDir) {
        try { fs.rmSync(room.hallDir, { recursive: true, force: true }); } catch {}
      }
      throw err;
    }
  }

  function createHall({ name: hallName, dir, ruleFile, rootId } = {}) {
    const prep = prepareStandaloneRoom(hallName, { dir, rootId });
    if (prep.existed) return openRoom(prep.room, { dir });
    const { room } = prep;
    persistNewStandaloneRoom(room, (draft) => {
      draft.ruleFile = ruleFile || '';
    });
    sysNotice(room, `交流大厅「${room.title}」已创建并开启`);
    return room;
  }

  // ==================== SSE 事件广播（厅内频道 + 全局房间列表频道） ====================

  /** Broadcast one named SSE event to every live subscriber of `room`; dead sockets are pruned immediately. */
  function pushEvent(room, ev, data) {
    const payload = ev === 'message' && data && Number.isInteger(data.seq)
      ? `id: ${data.seq}\nevent: message\ndata: ${JSON.stringify(data)}\n\n`
      : `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of [...room.subscribers]) {
      try {
        if (s.isOpen && !s.isOpen()) { room.subscribers.delete(s); continue; }
        s.enqueue(payload);
      } catch {
        room.subscribers.delete(s);
        try { s.close(); } catch {}
      }
    }
  }

  /** Global room-list listeners: Set of { rootId, notify, isOpen, cleanup }. */
  const globalListeners = new Set();
  function notifyGlobalRoomsChanged(_changedRootId = '') {
    for (const entry of [...globalListeners]) {
      try {
        if (entry.isOpen && !entry.isOpen()) { globalListeners.delete(entry); continue; }
        // Human boss panel sees ALL enabled halls across teams, so any hall list change refreshes every panel.
        entry.notify();
      } catch {
        globalListeners.delete(entry);
      }
    }
  }
  function notifyGlobalRoomsChangedFor(room) {
    notifyGlobalRoomsChanged(room?.rootId || '');
  }

  // ==================== 启动加载 ====================

  fs.mkdirSync(STANDALONE_ROOT, { recursive: true });
  for (const entry of fs.readdirSync(STANDALONE_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || rooms.has(entry.name)) continue;
    const dir = path.join(STANDALONE_ROOT, entry.name);
    if (!fs.existsSync(path.join(dir, 'settings.json')) && !fs.existsSync(path.join(dir, 'identity.json'))) continue;
    const identity = readIdentityFile(dir, entry.name);
    const room = makeRoom(entry.name, { rootId: identity?.rootId || null, title: identity?.title || entry.name, standalone: true, enabled: false });
    try {
      loadFromDisk(room);
      rooms.set(room.id, room);
    } catch (error) {
      ctx.logger.warn(`[agent-hall] 大厅 ${entry.name} 加载失败，已跳过：` + String(error?.message || error));
    }
  }
  if (fs.existsSync(DATA_DIR)) {
    for (const entry of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'rooms' || rooms.has(entry.name)) continue;
      if (!fs.existsSync(path.join(DATA_DIR, entry.name, 'settings.json'))) continue;
      const room = makeRoom(entry.name, { title: entry.name, standalone: false, enabled: false });
      try {
        loadFromDisk(room);
        rooms.set(room.id, room);
        if (room.enabled) loadSessionTitle(room.rootId || room.id);
      } catch (error) {
        ctx.logger.warn(`[agent-hall] 对话大厅 ${entry.name} 加载失败：${String(error?.message || error)}`);
      }
    }
  }
  for (const r of [...rooms.values()]) {
    ensureRoomShape(r);
    try { loadFromDisk(r); } catch (error) {
      ctx.logger.warn(`[agent-hall] 缓存房间 ${r.title} 对账失败：` + String(error?.message || error));
    }
    for (const oldCtrl of [...r.subscribers]) { try { oldCtrl.close?.(); } catch {} }
    r.subscribers = new Set();
  }
  for (const [id, r] of [...rooms.entries()]) {
    if (r.standalone && !fs.existsSync(path.join(STANDALONE_ROOT, id, 'settings.json')) && !fs.existsSync(path.join(STANDALONE_ROOT, id, 'identity.json'))) {
      rooms.delete(id);
    }
  }
  // ==================== 投递（唯一通道：持久 queue） ====================

  async function promptSession(sessionId, text, requestId) {
    const controller = ctx.get('sessionController');
    if (!controller || typeof controller.prompt !== 'function') throw new Error('宿主没有 sessionController，无法投递到根会话');
    await controller.prompt({
      requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }],
    }, sig());
    if (typeof controller.resumeQueue !== 'function') return true;
    try { await controller.resumeQueue({ sessionId }); return true; }
    catch (err) {
      ctx.logger.warn('[agent-hall] resumeQueue failed: ' + String(err?.message || err));
      return false;
    }
  }

  async function ensureTreeRootLive(room) {
    if (!room?.rootId || ctx.agents.get(room.rootId)) return;
    const controller = ctx.get('sessionController');
    if (controller && typeof controller.resolveAgent === 'function') {
      try {
        const res = await controller.resolveAgent(room.rootId);
        if (res && !res.error && (res.agent || ctx.agents.get(room.rootId))) return;
      } catch (err) { ctx.logger.warn('[agent-hall] resolveAgent(rootId) failed: ' + String(err?.message || err)); }
    }
    if (!ctx.agents.get(room.rootId)) {
      throw new Error(`大厅归属根会话 ${room.rootId} 当前不在线且未能恢复，无法唤醒其子代理`);
    }
  }

  // ==================== 大厅成员内生瞬态恢复（插件自带，不依赖宿主机 retryPolicy 配置） ====================
  // Host `llm-retry` in `normal` mode gives up when `providerRetryAfterMs > policy.maxDelayMs`
  // (e.g. upstream 503 `11134` asks for retry_after=20s while default maxDelayMs is 10s).
  // We hook the official `agent/request-finish` waterfall ONLY for agents belonging to an
  // enabled hall and ONLY when `next()` (built-in retry & other recovery listeners) declined.
  // Works out-of-the-box on any machine without editing `cordis.patch.yml`.
  const recoveryLifetime = new AbortController();
  const recoveryActive = new Set();
  const recoveryCounts = new Map(); // `${sessionId}:${turn}:${step}` -> { retry, retryId }

  function isHallProtectedAgent(agent) {
    if (!agent) return false;
    // Protect leader of an enabled hall, or explicitly bound members recognized by isMemberOfHall.
    if (isLeader(agent)) {
      const def = roomOf(agent);
      if (def && def.enabled) return true;
      for (const r of rooms.values()) if (r.enabled && isLeaderOf(r, agent)) return true;
      return false;
    }
    const room = roomOf(agent);
    if (!room || !room.enabled) return false;
    return isMemberOfHall(room, agent);
  }

  function isTransientRetryableFailure(failure) {
    if (!failure || !HALL_TRANSIENT_CODES.has(failure.code)) return false;
    // Extra guard: never retry billing/auth rejections even if a gateway mislabels them.
    const msg = String(failure.message || '').toLowerCase();
    if (failure.status === 401 || failure.status === 403) return false;
    if (/\b(?:14018)\b|credit_exhausted|credits exhausted|insufficient (?:quota|balance|credits)|额度已用尽|积分已耗尽/.test(msg)) return false;
    return true;
  }

  function cancellableRecoveryDelay(ms, signal) {
    if (signal.aborted || ms <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(true); }, ms);
      function onAbort() { clearTimeout(timer); resolve(false); }
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function trackRecovery(promise) {
    const tracked = promise.finally(() => recoveryActive.delete(tracked));
    recoveryActive.add(tracked);
    return tracked;
  }

  async function handleHallRequestFinish(payload, next) {
    // Always delegate first: built-in llm-retry (whether registered before or after us) and
    // other recovery plugins (compaction, image-offload) take priority when they handle it.
    let downstream;
    try {
      downstream = await next();
    } catch (err) {
      ctx.logger.warn('[agent-hall] downstream agent/request-finish listener threw: ' + String(err?.message || err));
      throw err;
    }
    if (downstream !== undefined) return downstream;

    const { agent, turn, step, reason, config, signal } = payload || {};
    if (!agent || !reason || reason.kind !== 'error' || (signal && signal.aborted)) return downstream;
    if (recoveryLifetime.signal.aborted || !isHallProtectedAgent(agent)) return downstream;
    const failure = reason.failure;
    if (!isTransientRetryableFailure(failure)) return downstream;

    const sessionId = agent.session?.id || agent.id;
    const stepKey = `${sessionId}:${turn}:${step}`;
    const prev = recoveryCounts.get(stepKey);
    const previousRetry = prev?.retry || 0;
    if (previousRetry >= HALL_FALLBACK_MAX_RETRIES) return downstream;
    const retry = previousRetry + 1;
    const retryId = prev?.retryId || randomUUID();
    recoveryCounts.set(stepKey, { retry, retryId });
    // Hard cap on map size as a belt-and-suspenders guard (normal cleanup happens on step/end & turn/end).
    if (recoveryCounts.size > 4096) {
      const firstKey = recoveryCounts.keys().next().value;
      if (firstKey !== undefined && firstKey !== stepKey) recoveryCounts.delete(firstKey);
    }

    const delayMs = HALL_RETRY_DELAY_MS;

    const provider = config?.provider || 'unknown';
    const fusedSignal = signal ? AbortSignal.any([signal, recoveryLifetime.signal]) : recoveryLifetime.signal;
    try {
      agent.session.append('llm/retry', {
        retryId, turn, step, provider, mode: 'normal',
        policyKey: HALL_FALLBACK_RETRY_POLICY_KEY, retry, maxRetries: HALL_FALLBACK_MAX_RETRIES, delayMs, failure,
      });
      const slept = await cancellableRecoveryDelay(delayMs, fusedSignal);
      if (!slept || fusedSignal.aborted) return;
      agent.session.append('llm/retry-started', { retryId, turn, step, retry });
      return { kind: 'retry' };
    } catch (err) {
      ctx.logger.warn('[agent-hall] transient recovery failed: ' + String(err?.message || err));
      return;
    }
  }

  if (typeof ctx.on === 'function') {
    const disposeRecoveryListener = ctx.on('agent/request-finish', (payload, next) => trackRecovery(handleHallRequestFinish(payload, next)));
    const disposeRecoveryReset = ctx.on('session/event', (session, event) => {
      // Official signature is `(session, event)` (verified in dsh-session source); tolerate alternate shapes.
      const sess = session && typeof session === 'object' && session.id !== undefined ? session : (session?.session || session)
      const sid = sess?.id || sess?.header?.id || session?.id || event?.session?.id
      const ev = event || session?.event || session
      if (!sid || !ev || typeof ev !== 'object') return;
      if (ev.type !== 'step/end' && ev.type !== 'turn/end') return;
      const prefix = `${sid}:`;
      for (const k of recoveryCounts.keys()) if (k.startsWith(prefix)) recoveryCounts.delete(k);
    });
    ctx.effect(() => async () => {
      try { disposeRecoveryListener?.(); } catch {}
      try { disposeRecoveryReset?.(); } catch {}
      recoveryLifetime.abort(new Error('agent-hall recovery disposed'));
      await Promise.allSettled([...recoveryActive]);
    }, 'agent-hall: drain transient recovery');
  }

  /**
   * THE single delivery function: `deliver(room, targetId, text, hallSeq?)`.
   * - Root leader (ordinary Session): `sessionController.prompt` queue + `resumeQueue`.
   * - Any subagent: `ctx.subagents.prompt({ requestId, childSessionId, delivery: 'queue', content })` after `ensureTreeRootLive`.
   * When `hallSeq` is provided, an identical undelivered (still-unconsumed in inbox) notification for the same
   * hall message is NOT pushed a second time; once consumed, read via hall_inbox, or replied to, it never re-fires.
   */
  async function deliver(room, targetId, text, hallSeq) {
    if (!targetId) throw new Error('投递目标 id 为空');
    const trackKey = Number.isInteger(hallSeq) && hallSeq > 0 ? `${targetId}\n${room.id}:${hallSeq}` : '';
    if (trackKey) {
      const prev = deliveredNotices.get(trackKey);
      if (deliveredNotices.size > MAX_TRACKED_NOTICES) {
        const oldest = deliveredNotices.keys().next().value;
        if (oldest !== undefined) deliveredNotices.delete(oldest);
      }
      const liveAgent = ctx.agents.get(targetId);
      if (prev && liveAgent && reconcileNoticeRecord(liveAgent, prev)) {
        return { mode: 'already-in-inbox' };
      }
    }
    const requestId = randomUUID();
    if (trackKey) deliveredNotices.set(trackKey, { requestId });
    let mode;
    if (targetId === room.rootId || (ctx.agents.get(targetId) && isLeaderOf(room, ctx.agents.get(targetId)))) {
      const woke = await promptSession(targetId, text, requestId);
      mode = woke ? 'leader-inbox' : 'leader-queued';
    } else {
      if (typeof ctx.subagents.prompt !== 'function') throw new Error('宿主没有 subagents.prompt，无法按 queue 队列向子代理投递');
      await ensureTreeRootLive(room);
      await ctx.subagents.prompt({
        requestId, childSessionId: targetId, delivery: 'queue', content: [{ type: 'text', text }],
      }, sig());
      mode = 'subagent-queue';
    }
    if (trackKey) {
      const liveAgent = ctx.agents.get(targetId);
      const rec = deliveredNotices.get(trackKey);
      if (liveAgent && rec) reconcileNoticeRecord(liveAgent, rec);
    }
    return { mode };
  }

  /**
   * Resolve `to` into `{ ids, names }` purely from `bindings` + `assignments` + session catalog.
   * Only seat names that actually belong to THIS hall (present in `assignments` or explicitly bound via `bindings`)
   * produce `toNames` buckets — never a typo dead bucket and never an unassigned sibling from the root tree.
   */
  async function resolveTargets(room, to, excludeAgentId) {
    const bucketNames = new Set();
    const idSet = new Set();
    const coveredSeats = new Set(); // seats that got at least one delivery recipient id

    // Strict per-hall scoping: ONLY sessions explicitly bound to THIS hall via isMemberOfHall (online OR offline/cold,
    // since bindings are persisted on disk) are delivery candidates. Zero name-guessing from root siblings.
    const holderCandidates = new Map(); // normSeatName -> [agentId]
    for (const [aid, b] of bindings.entries()) {
      if (b.roomId === room.id && b.seatName) {
        const k = ownerKey(b.seatName);
        if (!room.assignments.has(k)) continue;
        if (!holderCandidates.has(k)) holderCandidates.set(k, []);
        if (!holderCandidates.get(k).includes(aid)) holderCandidates.get(k).push(aid);
      }
    }

    const pickHolderId = (ids) => {
      const liveBound = ids.find((id) => bindings.get(id)?.roomId === room.id && ctx.agents.get(id));
      const liveAny = ids.find((id) => ctx.agents.get(id));
      const boundAny = ids.find((id) => bindings.get(id)?.roomId === room.id);
      return liveBound || liveAny || boundAny || ids[0];
    };
    const idsHasLiveHolder = (ids, excludeId) => (ids || []).some((id) => id !== excludeId && Boolean(ctx.agents.get(id)));
    // Resolve sender's own seat WITHOUT fabricating a fake agent object: check leader id, explicit binding, live selfName.
    const senderLive = excludeAgentId ? ctx.agents.get(excludeAgentId) : null;
    const senderBind = excludeAgentId ? bindings.get(excludeAgentId) : null;
    let senderSeatKey = '';
    if (excludeAgentId && excludeAgentId === room.rootId) senderSeatKey = 'lead';
    else if (senderBind?.roomId === room.id && senderBind.seatName) senderSeatKey = ownerKey(senderBind.seatName);
    else if (senderLive) senderSeatKey = ownerKey(selfNameOf(senderLive));

    if (to && to !== '*') {
      const parts = [...new Set(String(to).split(',').map((s) => ownerKey(lastSeg(s.trim()))).filter(Boolean))];
      const addressedSeats = [];
      for (const n of parts) {
        if (n === 'lead') {
          if (room.rootId && room.rootId !== excludeAgentId) idSet.add(room.rootId);
          bucketNames.add('lead');
          continue;
        }
        if (n !== senderSeatKey) addressedSeats.push(n);
        const ids = (holderCandidates.get(n) || []).filter((id) => id !== excludeAgentId);
        if (room.assignments.has(n)) bucketNames.add(n);
        if (ids.length) {
          const chosen = pickHolderId(ids);
          if (chosen) { idSet.add(chosen); coveredSeats.add(n); }
        }
      }
      const offlineSeats = addressedSeats.filter((k) => !coveredSeats.has(k) && !idsHasLiveHolder(holderCandidates.get(k) || [], excludeAgentId));
      return { ids: [...idSet], names: [...bucketNames], offlineSeats };
    }

    // Broadcast '*'
    if (room.rootId && room.rootId !== excludeAgentId) idSet.add(room.rootId);
    bucketNames.add('lead');
    const seatKeys = new Set([...room.assignments.keys(), ...holderCandidates.keys()]);
    for (const k of seatKeys) {
      if (!k || k === 'lead') continue;
      bucketNames.add(k);
      const liveHolder = (holderCandidates.get(k) || []).find((id) => id !== excludeAgentId && ctx.agents.get(id));
      if (liveHolder) { idSet.add(liveHolder); coveredSeats.add(k); continue; }
      // Offline seat with an explicit binding to this hall: wake its historical session (subagents.prompt resumes it).
      const boundOffline = (holderCandidates.get(k) || []).find((id) => id !== excludeAgentId && bindings.get(id)?.roomId === room.id);
      if (boundOffline) { idSet.add(boundOffline); coveredSeats.add(k); }
    }
    const offlineSeats = [...seatKeys].filter((k) => k && k !== 'lead' && k !== senderSeatKey && !coveredSeats.has(k) && !idsHasLiveHolder(holderCandidates.get(k) || [], excludeAgentId));
    return { ids: [...idSet], names: [...bucketNames], offlineSeats };
  }

  // ==================== 派生展示 ====================

  function relatedRoomsForAgent(agent) {
    if (!agent) return [];
    const out = new Map();
    const current = roomOf(agent);
    if (current && current.enabled) out.set(current.id, current);
    const rootId = rootOf(agent)?.id || '';
    for (const r of rooms.values()) {
      if (r.enabled && rootId && r.rootId === rootId) out.set(r.id, r);
    }
    return [...out.values()];
  }

  function pendingAcrossRooms(agent, roomFilter) {
    const merged = new Map();
    // Unread hints scope to halls this agent ACTUALLY belongs to per the single predicate isMemberOfHall
    // (or leader's current room), never unrelated standalone halls merely sharing the same root.
    const relevant = roomFilter || (() => {
      const set = new Map();
      const mine = roomOf(agent);
      if (mine?.enabled) set.set(mine.id, mine);
      for (const r of memberHallsForAgent(agent)) set.set(r.id, r);
      return [...set.values()];
    })();
    for (const r of relevant) {
      if (!r.enabled) continue;
      for (const m of pendingList(r, agent.id)) merged.set(`${r.id}:${m.seq}`, { msg: m, room: r });
    }
    return [...merged.values()].sort((a, b) => priorityOf(a.msg) - priorityOf(b.msg) || a.msg.seq - b.msg.seq);
  }

  // Agent-scoped memory-only record of hall messages already read via hall_inbox (drives non-locking hints only).
  const readMessagesByAgent = new Map(); // agentId -> Set(`${roomId}:${seq}`)
  function markHallMessagesRead(agentId, roomId, seqs) {
    if (!agentId) return;
    let set = readMessagesByAgent.get(agentId);
    if (!set) { set = new Set(); readMessagesByAgent.set(agentId, set); }
    for (const seq of seqs) set.add(`${roomId}:${seq}`);
  }

  // Track not-yet-consumed inbox notifications delivered by hall_say so already-read/replied ones
  // never re-appear in a later turn (fixes "stale inbox replay after already replied").
  // Key: `${targetId}\n${roomId}:${seq}` -> { requestId, messageId? }
  const deliveredNotices = new Map();
  const MAX_TRACKED_NOTICES = 20000;

  function liveInboxItems(agent) {
    if (!agent?.inbox) return [];
    const a = Array.isArray(agent.inbox.nextTurn) ? agent.inbox.nextTurn : [];
    const b = Array.isArray(agent.inbox.nextStep) ? agent.inbox.nextStep : [];
    return [...a, ...b];
  }

  function reconcileNoticeRecord(agent, rec) {
    if (!agent?.inbox || !rec) return false;
    const items = liveInboxItems(agent);
    const found = items.find((m) => (rec.messageId && m.id === rec.messageId) || (rec.requestId && m.source?.rpcId === rec.requestId));
    if (found) { rec.messageId = found.id; return true; }
    return false;
  }

  function withdrawDeliveredNotices(agent, roomId, seqs) {
    if (!agent?.inbox || !seqs.length) return;
    for (const seq of seqs) {
      const key = `${agent.id}\n${roomId}:${seq}`;
      const rec = deliveredNotices.get(key);
      if (!rec) continue;
      const pending = reconcileNoticeRecord(agent, rec);
      if (pending && rec.messageId && typeof agent.inbox.remove === 'function') {
        try { agent.inbox.remove(rec.messageId); } catch {}
      }
      deliveredNotices.delete(key);
    }
  }

  function pendingNotice(agentId) {
    const agent = ctx.agents.get(agentId);
    if (!agent) return '';
    const items = pendingAcrossRooms(agent);
    if (!items.length) return '';
    const readSet = readMessagesByAgent.get(agentId);
    const unread = items.filter((x) => !readSet?.has(`${x.room.id}:${x.msg.seq}`));
    if (!unread.length) return '';
    const urg = unread.filter((x) => priorityOf(x.msg) <= 1);
    const oth = unread.filter((x) => priorityOf(x.msg) > 1);
    let s = '';
    if (urg.length) {
      s += '\n\n[提示：大厅里有未读/未回应的重要发言（仅供参考，可直接干活；本次会话内用 hall_inbox 读过后此处不再提示，不强制回复，回复谁由你决定）]\n'
        + urg.map((x) => {
          const replyTarget = x.msg.fromRole === 'user' ? 'lead' : x.msg.from;
          return `  #${x.msg.seq}（来自 ${x.msg.fromRole === 'user' ? 'boss' : 'leader'}「${x.msg.from}」 · 大厅「${x.room.title}」，如需回复示例 JSON：{"hall":"${x.room.id}","to":"${replyTarget}","reply_to":${x.msg.seq},"message":"你的回答"}）：${String(x.msg.text).slice(0, 240)}`;
        }).join('\n');
    }
    if (oth.length) {
      s += '\n\n[提示：还有未读/未回应的成员发言（仅供参考；如需回应示例 JSON 见下，不强制回执）：]\n'
        + oth.map((x) => `  #${x.msg.seq}（来自 ${x.msg.from} · 大厅「${x.room.title}」，如需回复 JSON：{"hall":"${x.room.id}","to":"${x.msg.from}","reply_to":${x.msg.seq},"message":"你的回答"}）：${String(x.msg.text).slice(0, 140)}`).join('\n');
    }
    return s;
  }

  function metaOf(room) {
    return { roomId: room.id, title: room.title, enabled: room.enabled === true };
  }

  function rosterOf(room) {
    const bySeat = new Map();
    // Roster reflects authoritative seats in `assignments` ONLY (stale bindings to removed seats never show up).
    const seatNames = new Set(room.assignments.keys());
    for (const key of seatNames) {
      if (!key || key === 'lead') continue;
      const asg = room.assignments.get(key);
      // Find live bound holder of this seat (pure-binding membership: only bound session ids can hold it).
      let liveHolderId = '';
      for (const [aid, b] of bindings) {
        if (b.roomId === room.id && ownerKey(b.seatName) === key && ctx.agents.get(aid)) { liveHolderId = aid; break; }
      }
      const displayName = asg?.name || bindings.get(liveHolderId)?.seatName || key;
      bySeat.set(key, {
        id: liveHolderId || `seat:${displayName}`,
        name: displayName,
        status: liveHolderId ? 'online' : 'inactive',
        role: asg?.role || 'owner',
        duty: asg?.duty || '',
        files: Array.isArray(asg?.files) ? asg.files : [],
        pendingCount: room.outstanding?.get?.(key)?.size || 0,
      });
    }
    return [...bySeat.values()];
  }

  function cleanSeatName(rawName) {
    const clean = lastSeg(String(rawName || '').trim());
    if (!clean || clean === '*' || clean.includes('/') || clean.includes('\\')) throw new Error(`成员 name 不合法：${rawName}`);
    if (RESERVED_SEAT_NAMES.has(norm(clean))) throw new Error(`成员名「${clean}」是保留名（lead / boss 为系统身份，不能作为普通席位）`);
    if (!AGENT_NAME_RE.test(clean)) throw new Error(`成员名「${clean}」不符合 DSH 子代理命名规则（1-32 位小写字母/数字/连字符，以字母开头）`);
    return clean;
  }

  function normaliseSeatRole(spec) {
    const { role } = spec || {};
    if (role !== undefined && role !== 'owner') throw new Error(`席位角色只能是 owner（普通成员）${role === 'admin' ? '（角色 admin 已取消，由内置机器人负责异常报警）' : ''}（收到：${role}）`);
    return 'owner';
  }

  function buildAssignedSeat(room, spec, prior) {
    const clean = cleanSeatName(spec?.name);
    const prev = prior || room.assignments.get(norm(clean));
    normaliseSeatRole(spec);
    const role = 'owner';
    const files = spec?.files;
    if (files !== undefined && (!Array.isArray(files) || files.some((f) => typeof f !== 'string'))) {
      throw new Error(`席位「${clean}」的 files 必须是字符串数组`);
    }
    return serializeSeat({
      name: clean,
      role,
      duty: spec?.duty === undefined ? (prev?.duty || '') : String(spec.duty).trim(),
      files: files === undefined ? (prev?.files || []) : files.map((f) => resolveRoomRelPath(room.dir, String(f).trim())),
    });
  }

  function idDisplayName(room, agentId) {
    if (room && agentId === room.rootId) return 'lead';
    const b = bindings.get(agentId);
    if (b && b.roomId === room?.id && b.seatName) return b.seatName;
    const live = ctx.agents.get(agentId);
    return live ? selfNameOf(live) : String(agentId || '').slice(0, 8);
  }

  // ==================== 守卫 ====================

  function classifyToolAction(exec) {
    const tname = String(exec.name || '').toLowerCase();
    const args = exec.arguments || {};
    if (SELF_TOOLS.has(tname)) return 'self';
    if (tname === 'str_replace_editor') return args.command === 'view' ? 'read' : 'write';
    if (TERMINAL_TOOLS.has(tname)) return 'terminal';
    if (WRITE_TOOLS.has(tname)) return 'write';
    if (WRITE_TOOL_NAME_RE.test(tname)) return 'write';
    if (TERMINAL_TOOL_NAME_RE.test(tname)) return 'terminal';
    if (READ_ONLY_TOOL_NAMES.has(tname)) return 'read';
    const def = exec.definition;
    if (def && typeof def.isConcurrencySafe === 'function') {
      try { if (def.isConcurrencySafe(args) === true) return 'read'; } catch { /* fall through */ }
    }
    if (!MUTATION_WORDS_RE.test(tname) && READ_TOOL_NAME_RE.test(tname)) return 'read';
    if (extractWritePaths(args).length > 0) return 'write';
    return 'other';
  }

  function ruleWriteScopeForRoom(room, agent, targetRealPaths, strictTeamOnly) {
    if (!room.dir) return { insideRel: [] };
    const baseReal = resolveRealPath(room.dir);
    const insideRel = [];
    const outsideAbs = [];
    for (const abs of targetRealPaths) {
      if (isPathInside(baseReal, abs)) insideRel.push(norm(path.relative(baseReal, abs).replace(/\\/g, '/') || '.'));
      else outsideAbs.push(abs);
    }
    const memberKey = belongsToRoomTree(room, agent) ? ownerKey(seatNameFor(room, agent)) : '';
    if (room.enforceScopes) {
      if (strictTeamOnly && outsideAbs.length > 0) {
        return { denial: { reason: `[职责写域限制] 大厅「${room.title}」开启了职责写域，不能写大厅目录之外的路径（如 ${outsideAbs[0]}）。`, info: { code: 'HALL_SCOPE_VIOLATION' } } };
      }
      if (insideRel.length) {
        const asg = memberKey ? room.assignments.get(memberKey) : undefined;
        if (!asg) {
          return { denial: { reason: `[职责写域限制] 你不是大厅「${room.title}」的执行席位成员，不能修改它的文件。`, info: { code: 'HALL_SCOPE_VIOLATION' } } };
        }
        if (!Array.isArray(asg.files) || asg.files.length === 0) {
          return { denial: { reason: `[职责写域限制] 你在「${room.title}」的席位尚未配置允许修改的 files 范围，请联系 leader 分配。`, info: { code: 'HALL_SCOPE_VIOLATION' } } };
        }
        const violations = insideRel.filter((r) => !asg.files.some((f) => matchesPathRule(r, f)));
        if (violations.length) {
          return { denial: { reason: `[职责写域限制] 你只能修改 [${asg.files.join('、')}]，越界文件：${violations.join('、')}。`, info: { code: 'HALL_SCOPE_VIOLATION' } } };
        }
      }
    }
    return { insideRel };
  }

  function buildGuardContext(exec) {
    const agent = exec.agent;
    if (!agent) return null;
    const action = classifyToolAction(exec);
    const related = relatedRoomsForAgent(agent);
    // Member-specific guard rules use isMemberOfHall — only explicitly bound members of a hall are constrained;
    // unassigned/unjoined outsiders are never gagged by halls they never joined;
    // cross-hall directory protection in ruleWriteScope still shields every enforceScopes hall directory from anyone.
    const memberRulesRooms = related.filter((r) => !isLeaderOf(r, agent) && isMemberOfHall(r, agent));
    return { exec, agent, action, related, memberRulesRooms };
  }

  // Pure rule table: EVERY rule returns `undefined` (pass), `{ skipAll: true }`, or `{ denial: { reason, info }, roomId? }`
  // — ZERO IO, ZERO sysNotice side effects (normal flow denials NEVER spam hall messages).
  const GUARD_RULES = [
    function ruleSelf(c) {
      if (c.action === 'self') return { skipAll: true };
      if (!c.related.length) return { skipAll: true };
    },
    function ruleTerminalBan(c) {
      if (c.action !== 'terminal') return;
      for (const r of c.memberRulesRooms) {
        if (r.denyMemberTerminal) return { denial: { reason: `[大厅终端限制] 大厅「${r.title}」禁止成员使用终端工具（${c.exec.name}）。`, info: { code: 'HALL_TERMINAL_FORBIDDEN' } } };
        if (r.enforceScopes) return { denial: { reason: `[大厅写保护] 大厅「${r.title}」启用了职责写域，成员不能使用终端工具绕过文件校验。`, info: { code: 'HALL_TERMINAL_FORBIDDEN' } } };
      }
    },
    function ruleWriteScope(c) {
      if (c.action !== 'write') return { skipAll: true };
      const { exec, agent, memberRulesRooms } = c;
      const rawPaths = extractWritePaths(exec.arguments);
      const protectedRooms = memberRulesRooms.filter((r) => r.enforceScopes);
      if (!rawPaths.length) {
        if (protectedRooms.length) return { denial: { reason: `[大厅写保护] 无法解析 ${exec.name} 的目标文件路径，职责写域拒绝放行。`, info: { code: 'HALL_WRITE_PATH_UNKNOWN' } } };
        return { skipAll: true };
      }
      if (exec.host !== undefined && exec.host !== null && exec.host !== '' && protectedRooms.length) {
        return { denial: { reason: '[大厅写保护] 远程执行宿主（exec.host）下的文件写入无法与本地大厅目录做 realpath 校验，职责写域拒绝放行。', info: { code: 'HALL_SCOPE_VIOLATION' } } };
      }
      const cwd = cwdOf(agent);
      let targetRealPaths;
      try { targetRealPaths = rawPaths.map((raw) => resolveRealPath(resolveWritePath(cwd, raw))); }
      catch (err) { return { denial: { reason: `[大厅写保护] 无法解析写入目标路径：${String(err?.message || err)}`, info: { code: 'HALL_WRITE_PATH_UNKNOWN' } } }; }

      const candidate = new Map();
      for (const r of memberRulesRooms) if (r.enforceScopes) candidate.set(r.id, { room: r, strictTeamOnly: true });
      for (const other of rooms.values()) {
        if (!other.enabled || candidate.has(other.id) || !other.enforceScopes) continue;
        if (!other.dir) continue;
        if (isLeaderOf(other, agent)) continue;
        const baseReal = resolveRealPath(other.dir || '');
        if (targetRealPaths.some((abs) => isPathInside(baseReal, abs))) candidate.set(other.id, { room: other, strictTeamOnly: false });
      }
      for (const { room: targetRoom, strictTeamOnly } of candidate.values()) {
        if (isLeaderOf(targetRoom, agent)) continue;
        const scopeRes = ruleWriteScopeForRoom(targetRoom, agent, targetRealPaths, strictTeamOnly);
        if (scopeRes?.denial) return { ...scopeRes, roomId: targetRoom.id };
      }
    },
  ];

  // In-memory only per-room denial counter for hall_inspect — NO chat messages, NO disk writes, NO timers.
  const guardDenialCounts = new Map(); // roomId -> total count since plugin load
  ctx.effect(() => ctx.tools.guard((exec) => {
    const c = buildGuardContext(exec);
    if (!c) return undefined;
    for (const rule of GUARD_RULES) {
      const res = rule(c);
      if (!res) continue;
      if (res.skipAll) return undefined;
      const denial = res.denial;
      const anchor = (res.roomId && rooms.get(res.roomId)) || c.related[0] || null;
      if (anchor) guardDenialCounts.set(anchor.id, (guardDenialCounts.get(anchor.id) || 0) + 1);
      return denial;
    }
    return undefined;
  }), 'agent-hall.guard');
  // ==================== 系统提示（仅对已开启大厅注入） ====================

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'agent-hall:rules',
    order: 95,
    // Disable host template interpolation of user/member-authored rules text.
    interpolate: false,
    text: (pctx) => {
      const agent = pctx?.agent;
      if (!agent) return '';
      const room = roomOf(agent);
      if (!room || !room.enabled) return '';
      const base = COMMON_RULES + '\n' + PRIORITY_RULES;
      let extra = room.rulesText || '';
      if (!extra && room.ruleFile) {
        const fp = path.isAbsolute(room.ruleFile) ? room.ruleFile : path.resolve(room.dir, room.ruleFile);
        try {
          const st = fs.statSync(fp);
          const cacheKey = `${st.mtimeMs}:${st.size}`;
          if (room._ruleCache && room._ruleCache.path === fp && room._ruleCache.stamp === cacheKey) extra = room._ruleCache.text;
          else {
            extra = fs.readFileSync(fp, 'utf8');
            room._ruleCache = { path: fp, stamp: cacheKey, text: extra };
          }
        } catch { room._ruleCache = undefined; }
      }
      const self = selfNameOf(agent);
      const myAsg = room.assignments.get(ownerKey(seatNameFor(room, agent)));
      const roleText = isLeaderOf(room, agent) ? 'leader' : '普通成员（禁全员广播）';
      const header = `\n（当前已开启大厅：${room.title} [ID=${room.id}]；你的角色模板：${roleText}；写域限制：${room.enforceScopes ? '开启' : '关闭'}；禁止成员终端：${room.denyMemberTerminal ? '开启' : '关闭'}）\n`;
      let org = '';
      if (myAsg) org += `\n[你的席位] 名字：${myAsg.name || self}；角色：成员；职责：${myAsg.duty || '未填写'}；写域：${myAsg.files.join('、') || '未分配'}\n`;
      const others = [...room.assignments.values()].filter((a) => norm(a.name) !== norm(self) && ownerKey(a.name) !== bucketKeyForAgent(room, agent.id));
      if (others.length) {
        org += `\n[本厅席位分工]\n${others.map((a) => `- ${a.name}：${a.duty || '未说明'}；负责=${a.files.join('、') || '未分配'}`).join('\n')}\n`;
      }
      return base + header + org + (extra ? `\n\n[本团队自定义规则]\n${extra}\n` : '') + pendingNotice(agent.id);
    },
  }), 'agent-hall.prompt');

  // ==================== 内置纯代码状态机器人（无 LLM、无定时器/轮询，替代旧管理员监视） ====================
  // Host `subagent/end` is the single authoritative lifecycle edge emitted when a child activation settles,
  // carrying { runId, id, parentSessionId, stopReason, lastAssistantMessage }.
  // Robot policy (user-mandated 2026-12-30):
  //   - Manages ONLY members explicitly bound to this hall via `hall_join` (`bindings` + seat in `assignments`,
  //     i.e. `isMemberOfHall`). Other subagents (unjoined candidates, external auditors, removed seats) are NEVER touched:
  //     no robot alerts AND their native host settlement notices pass through untouched to leader.
  //   - Only reports `error` and `max-tokens` for members of an enabled hall.
  //   - Writes one system notice into the hall log (visible in panel, kind='system' so nobody owes a reply)
  //     and wakes `leader` ONCE with a clean Chinese summary.
  //   - Native host `subagent-settled` notices coming from that hall's members to its leader are suppressed
  //     in `agent/inbox/inserted` (and pre-step fallback) so leader never gets duplicate English settlement notices.
  //   - `completed` / `aborted` / `refusal` produce ZERO notifications and ZERO LLM calls for leader.

  const reportedBotRuns = new Set();
  const MAX_BOT_RUN_CACHE = 10000;

  // Robot manages members via THE SAME isMemberOfHall predicate (resolved from persisted bindings on disk), so
  // robot alerts, native-notice suppression, delivery and guards can NEVER disagree about who is a member.
  function findEnabledHallForMemberSession(childId, _parentSessionId) {
    if (!childId) return null;
    const b = bindings.get(childId);
    if (!b || !b.roomId) return null;
    const r = rooms.get(b.roomId);
    if (r && isMemberOfHall(r, childId)) return { room: r, isMember: true };
    return null;
  }

  function isHallMemberSettlementForLeader(agent, message) {
    if (!agent || !message?.source || message.source.kind !== 'subagent-settled') return false;
    const senderId = message.source.senderSessionId;
    if (!senderId) return false;
    // Cover ALL enabled halls owned by this leader (both default hall AND standalone halls), so leader never
    // receives duplicate native English notices for members of ANY hall managed by the robot.
    for (const r of rooms.values()) {
      if (!r.enabled || !isLeaderOf(r, agent)) continue;
      if (senderId === r.rootId) continue;
      if (isMemberOfHall(r, senderId)) return true;
    }
    return false;
  }

  if (typeof ctx.on === 'function') {
    // Built-in robot: alert leader on error / max-tokens only.
    ctx.on('subagent/end', (info) => {
      if (!info || (info.stopReason !== 'error' && info.stopReason !== 'max-tokens')) return;
      const runKey = String(info.runId || `${info.id}:${Date.now()}`);
      if (reportedBotRuns.has(runKey)) return;
      const match = findEnabledHallForMemberSession(info.id, info.parentSessionId);
      if (!match || !match.isMember) return;
      const { room } = match;
      if (!room.rootId || !rooms.has(room.id) || room.enabled !== true) return;

      reportedBotRuns.add(runKey);
      if (reportedBotRuns.size > MAX_BOT_RUN_CACHE) {
        const oldest = reportedBotRuns.values().next().value;
        if (oldest !== undefined) reportedBotRuns.delete(oldest);
      }

      const bInfo = bindings.get(info.id);
      const memberName = (bInfo?.roomId === room.id && bInfo.seatName) ? bInfo.seatName : (idDisplayName(room, info.id) || String(info.id).slice(0, 12));
      const reasonText = info.stopReason === 'max-tokens' ? '超长截断（max-tokens，输出达到上限未完成）' : '报错失败（error）';
      let detail = '';
      if (Array.isArray(info.lastAssistantMessage) && info.lastAssistantMessage.length) {
        const lastText = info.lastAssistantMessage.map((b) => (b && b.type === 'text' ? String(b.text || '') : '')).join('').trim();
        if (lastText) detail = ` 最后输出摘要：${lastText.slice(0, 150)}${lastText.length > 150 ? '…' : ''}`;
      }
      const logText = `【机器人提醒】成员「${memberName}」${reasonText}退出。${detail}`.trim();
      // Persist in hall log as system notice (does not trigger member replies)
      addMessage(room, { from: '大厅机器人', fromRole: 'system', to: 'lead', kind: 'system', text: logText, toNames: ['lead'] });
      // Wake leader once with a clear robot alert (not a subagent-settled source, so not filtered below)
      const wakeJson = JSON.stringify({ hall: room.id, to: memberName, kind: 'chat', message: '你的后续任务指令' });
      const wakeText = `[大厅机器人 · 成员异常报警] ${logText}\n你可以用 hall_inbox 查看大厅上下文（参数示例：{"hall":"${room.id}","limit":10}），或在大厅给该成员发新任务唤醒它继续（hall_say 参数 JSON 示例：${wakeJson}）。`;
      deliver(room, room.rootId, wakeText).catch((err) => {
        ctx.logger.warn('[agent-hall] robot failed to notify leader: ' + String(err?.message || err));
      });
    });

    // Suppress native per-member settlement notices to hall leader (replaced by the robot's clean policy above).
    // Host `agentEvents(ctx, agent)` injects `{ ...payload, agent }` into every `agent/*` event (including
    // `agent/inbox/inserted` and `agent/pre-step`), and `agent.inbox.remove(id)` is the official API for
    // withdrawing an unconsumed inbox message (same pattern used by host `dsh-cua` and `dsh-goal-round-driver`).
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!agent || !isHallMemberSettlementForLeader(agent, message)) return;
      try { agent.inbox.remove(message.id); } catch {}
    });
    ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      const decision = await next();
      if (decision.kind === 'reject') return decision;
      if (!messages.some((m) => isHallMemberSettlementForLeader(agent, m))) return decision;
      const kept = decision.messages.filter((m) => !isHallMemberSettlementForLeader(agent, m));
      const substantive = kept.filter((m) => m.source?.kind !== 'runtime-context');
      if (substantive.length === 0) return { kind: 'reject' };
      return { ...decision, messages: kept };
    });
  }

  // ==================== 工具 ====================

  function requireIntRange(v, min, max, label) {
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${label} 必须是 ${min}–${max} 之间的整数（收到：${v}）`);
    return v;
  }

  ctx.effect(() => {
    const ds = [];
    const requireEnabledRoom = (room) => {
      if (!room) throw new Error('本对话尚未开启交流大厅（请由 leader 用 hall_assign 分配席位自动开启、或 hall_config 开启、或 boss 在面板点击「开启大厅」）');
      if (!room.enabled) throw new Error(`大厅「${room.title}」当前未开启。请调用 hall_config 开启后再使用，参数 JSON：{"hall":"${room.id}","enabled":true}`);
      return room;
    };
    const canEnter = (room, agent) => {
      if (!belongsToRoomTree(room, agent)) throw new Error(`大厅「${room.title}」属于另一个会话团队（归属根会话 ${room.rootId || '未知'}），你的会话树不在其 rootId 内，拒绝访问（归属越权保护）`);
    };

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_say',
      description: '在大厅发言并可靠投递唤醒对方（按 JSON 对象传参，子代理统一走 queue 持久队列）。to 传成员名（如 lead 或某成员名）定向发给对方——回复谁就 to 谁，不强制回给 lead；普通成员必须指定 to，禁止全员广播（to 传 "*" 或省略均报错）；只有 leader 可传 "*" 发全员。reply_to 可选传被回应的消息编号。',
      parameters: {
        hall: { type: 'string', description: '目标大厅 ID 或名称（建议传 ID）。' },
        to: { type: 'string', description: '接收人成员名（如 lead 或某成员名）；只有 leader 可传 "*" 发全员，普通成员必填成员名。' },
        kind: { type: 'string', enum: ['chat', 'question', 'proposal', 'report'], description: '消息类别，默认 chat。' },
        message: { type: 'string', required: true, description: '发言正文（不超过 20000 字符）。' },
        reply_to: { type: 'integer', description: '回复的消息编号 #seq（正整数，引用本厅已存在的消息编号即可，不强制要求未回）。' },
      },
      output: objOut({
        seq: { type: 'integer' }, deliveredTo: STR_ARR, remainingPending: { type: 'integer' },
        failed: STR_ARR, offlineSeats: STR_ARR,
      }, ['seq', 'deliveredTo', 'remainingPending'], (v) =>
        `大厅消息 #${v.seq} 已落盘发布，已投递: ${v.deliveredTo.join(', ') || '(无)'}` +
        (v.offlineSeats?.length ? `；离线席位（消息已记入大厅记录，成员上线后可见，当前未实时唤醒）: ${v.offlineSeats.join(', ')}` : '') +
        (v.failed?.length ? `；投递失败（消息已持久保存在大厅记录）：${v.failed.join('；')}` : '')),
      async execute(args, exec) {
        const sender = exec.agent;
        if (!sender) throw new Error('hall_say 需要 agent 上下文');
        const text = String(args.message || '').trim();
        if (!text) throw new Error('发言内容不能为空');
        if (text.length > MAX_TEXT) throw new Error(`单条消息不能超过 ${MAX_TEXT} 字符`);
        if (args.reply_to !== undefined) requireIntRange(args.reply_to, 1, Number.MAX_SAFE_INTEGER, 'reply_to');

        const room = requireEnabledRoom(args.hall ? findRoom(args.hall) : roomOf(sender));
        canEnter(room, sender);

        const fromRole = roleInRoom(room, sender);
        const fromName = fromRole === 'lead' ? 'lead' : seatNameFor(room, sender) || selfNameOf(sender);
        const isSenderLeader = isLeaderOf(room, sender) || fromRole === 'lead';
        const rawTo = args.to === undefined || args.to === null ? '' : String(args.to).trim();
        if (!isSenderLeader) {
          if (!rawTo) throw new Error('成员发言必须指定接收人 to（成员名，禁止全员广播）');
          if (rawTo.split(',').map((s) => s.trim()).includes('*')) {
            throw new Error('成员发言必须指定接收人 to（成员名，禁止全员广播）');
          }
        }
        const kind = args.kind || 'chat';
        if (args.reply_to !== undefined && !findMessageBySeq(room, args.reply_to)) {
          throw new Error(`被回复的消息 #${args.reply_to} 在本大厅「${room.title}」中不存在（reply_to 请填本厅已存在的消息编号）`);
        }

        const to = rawTo || '*';
        const resolved = await resolveTargets(room, to, sender.id);

        const msgToWrite = { from: fromName, fromRole, to, kind, text, toNames: resolved.names };
        if (args.reply_to !== undefined) msgToWrite.replyTo = args.reply_to;

        const full = addMessage(room, msgToWrite);
        const deliveredTo = [];
        const failed = [];
        const roleLabel = fromRole === 'lead' ? 'leader' : '成员';
        // If sender replied to specific message(s), those referenced messages are already addressed -> withdraw their pending inbox notices.
        if (args.reply_to !== undefined) withdrawDeliveredNotices(sender, room.id, [args.reply_to]);
        for (const tid of resolved.ids) {
          const who = idDisplayName(room, tid);
          try {
            const replyTag = needsReply(full) ? `\n[如需回复对方，调用 hall_say，参数 JSON：{"hall":"${room.id}","to":"${fromName}","reply_to":${full.seq},"kind":"chat","message":"你的回答"}（不强制回复，回复谁就把 to 填谁）]` : '';
            await deliver(room, tid, `[交流大厅 · ${room.title} · ${fromName} [${roleLabel}] · 消息 #${full.seq}] ${text}${replyTag}`, full.seq);
            deliveredTo.push(who);
          } catch (err) {
            failed.push(`${who}: ${formatDeliveryError(err)}`);
          }
        }
        const out = { seq: full.seq, deliveredTo, remainingPending: pendingAcrossRooms(sender).length };
        if (resolved.offlineSeats?.length) out.offlineSeats = resolved.offlineSeats;
        if (failed.length) out.failed = failed;
        return out;
      },
    })));

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_inbox',
      description: '读取大厅聊天记录（limit 返回最新 N 条 1-100，或 since_seq 游标增量拉取非负整数）。',
      parameters: {
        hall: { type: 'string', description: '大厅 ID 或名称（可选）。' },
        limit: { type: 'integer', description: '返回条数，范围 1-100，默认 20。' },
        since_seq: { type: 'integer', description: '非负整数游标（>=0），只返回序号大于该值的消息。' },
      },
      output: objOut({
        messages: { type: 'array', items: { type: 'object' } },
        hasMore: { type: 'boolean' },
        nextSinceSeq: { type: 'integer' },
      }, ['messages'], (v) => v.messages.map((m) => `#${m.seq} [${m.kind}](${m.fromRole}) ${m.from} → ${m.to}: ${m.text}`).join('\n') || '(暂无消息)'),
      async execute(args, exec) {
        const room = args.hall ? findRoom(args.hall) : roomOf(exec.agent);
        if (args.hall && !room) throw new Error(`找不到大厅：${args.hall}`);
        if (!room || !room.enabled) return { messages: [] };
        canEnter(room, exec.agent);
        const limit = args.limit === undefined ? 20 : requireIntRange(args.limit, 1, 100, 'limit');
        if (args.since_seq !== undefined && (typeof args.since_seq !== 'number' || !Number.isInteger(args.since_seq) || args.since_seq < 0)) {
          throw new Error(`since_seq 必须是非负整数（收到：${args.since_seq}）`);
        }
        const slim = (m) => ({
          seq: m.seq, from: m.from, fromRole: m.fromRole, to: m.to, kind: m.kind, text: m.text,
          ...(Number.isInteger(m.replyTo) ? { replyTo: m.replyTo } : {}),
        });
        if (args.since_seq !== undefined) {
          let lo = 0;
          let hi = room.messages.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (room.messages[mid].seq <= args.since_seq) lo = mid + 1;
            else hi = mid;
          }
          const page = room.messages.slice(lo, lo + limit);
          const outMsgs = page.map(slim);
          markHallMessagesRead(exec.agent?.id, room.id, outMsgs.map((m) => m.seq));
          withdrawDeliveredNotices(exec.agent, room.id, outMsgs.map((m) => m.seq));
          return { messages: outMsgs, hasMore: lo + limit < room.messages.length, nextSinceSeq: page.length ? page[page.length - 1].seq : args.since_seq };
        }
        const page = room.messages.slice(-limit);
        markHallMessagesRead(exec.agent?.id, room.id, page.map((m) => m.seq));
        withdrawDeliveredNotices(exec.agent, room.id, page.map((m) => m.seq));
        return { messages: page.map(slim) };
      },
    })));

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_roster',
      description: '查看大厅成员名单、席位职责与在线状态。',
      parameters: { hall: { type: 'string', description: '大厅 ID 或名称（可选）。' } },
      output: objOut({ members: { type: 'array', items: { type: 'object' } } }, ['members'],
        (v) => v.members.map((m) => `${m.name} [角色:${m.role}] (${m.status === 'online' ? '在线' : '离线'}, 待回 ${m.pendingCount})`).join('\n') || '(暂无成员)'),
      async execute(args, exec) {
        const room = args.hall ? findRoom(args.hall) : roomOf(exec.agent);
        if (args.hall && !room) throw new Error(`找不到大厅：${args.hall}`);
        if (!room || !room.enabled) return { members: [] };
        canEnter(room, exec.agent);
        return { members: rosterOf(room).map((m) => ({ name: m.name, role: m.role, status: m.status, pendingCount: m.pendingCount })) };
      },
    })));

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_inspect',
      description: '巡检大厅成员与消息健康状态：各席位在线状态、消息情况与最近守卫拦截计数。供 leader 与成员查看。',
      parameters: { hall: { type: 'string', description: '大厅 ID 或名称（可选）。' } },
      output: objOut({
        hallId: { type: 'string' }, hallTitle: { type: 'string' }, enabled: { type: 'boolean' },
        summary: { type: 'object' }, members: { type: 'array', items: { type: 'object' } }, anomalies: STR_ARR,
      }, ['hallId', 'hallTitle', 'enabled', 'summary', 'members', 'anomalies'],
        (v) => `大厅「${v.hallTitle}」巡检：${JSON.stringify(v.summary)}\n异常(${v.anomalies.length})：${v.anomalies.join('；') || '无'}\n成员：\n` +
          v.members.map((m) => `- ${m.name} [${m.role}] ${m.status} 未回消息数=${m.pendingCount} 其中boss/leader=${m.urgentPending}`).join('\n')),
      async execute(args, exec) {
        const room = requireEnabledRoom(args.hall ? findRoom(args.hall) : roomOf(exec.agent));
        canEnter(room, exec.agent);
        const now = Date.now();
        const anomalies = [];
        const members = rosterOf(room).map((m) => {
          const key = ownerKey(m.name);
          const urgentMap = room.outstanding.get(key) || new Map();
          const urgentItems = [...urgentMap.values()].filter((x) => priorityOf(x) <= 1);
          if (urgentItems.length) {
            const oldest = urgentItems[0];
            const ageMin = Math.round((now - (oldest.ts || now)) / 60000);
            anomalies.push(`成员 ${m.name} 有 ${urgentItems.length} 条 boss/leader 消息尚未用 reply_to 回应（最早 #${oldest.seq}，约 ${ageMin} 分钟前；仅供参考，不强制回执）`);
          } else if (m.pendingCount >= 3) {
            anomalies.push(`成员 ${m.name} 有 ${m.pendingCount} 条定向提问/提案尚未用 reply_to 回应（仅供参考）`);
          }
          if (m.status !== 'online' && m.pendingCount > 0) anomalies.push(`成员 ${m.name} 当前离线，有 ${m.pendingCount} 条消息记录为未回状态`);
          return { ...m, urgentPending: urgentItems.length };
        });
        const recentBlocks = guardDenialCounts.get(room.id) || 0;
        if (recentBlocks > 0) anomalies.push(`本次运行期间记录了 ${recentBlocks} 次守卫拦截（未写入聊天消息打扰成员）`);
        return {
          hallId: room.id, hallTitle: room.title, enabled: room.enabled,
          summary: {
            seatCount: members.length, onlineCount: members.filter((m) => m.status === 'online').length,
            totalOutstanding: [...room.outstanding.values()].reduce((acc, b) => acc + b.size, 0),
            messageCount: room.messages.length,
            lastSeq: room.messages.length ? room.messages[room.messages.length - 1].seq : 0,
          },
          members, anomalies,
        };
      },
    })));

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_config',
      description: '开启/关闭本厅，或配置大厅目录、职责写域开关、终端限制与自定义规则。只有本厅归属 leader 可调用。',
      parameters: {
        hall: { type: 'string', description: '大厅 ID 或名称（不填为本对话默认大厅）。' },
        enabled: { type: 'boolean', description: '开启（true）或关闭（false）本大厅。' },
        dir: { type: 'string', description: '代码根目录。' },
        rule_file: { type: 'string' }, deny_terminal: { type: 'boolean' },
        enforce_scopes: { type: 'boolean' }, rules_text: { type: 'string' }, reset: { type: 'boolean' },
      },
      output: objOut({ summary: { type: 'string' } }, ['summary'], (v) => v.summary),
      async execute(args, exec) {
        if (!isLeader(exec.agent)) throw new Error('只有对话根会话（leader）可以开启或配置大厅');
        let room = args.hall ? findRoom(args.hall) : (roomOf(exec.agent) || getExistingDefaultRoom(exec.agent.id));
        if (!room) {
          if (args.enabled === false) throw new Error(`大厅不存在，无需关闭：${args.hall || '(默认)'}`);
          if (args.hall && String(args.hall) !== exec.agent.id) {
            if (args.enabled !== true) throw new Error(`找不到大厅「${args.hall}」（如需新建并开启请显式传 enabled: true）`);
            room = createHall({ name: args.hall, dir: args.dir || cwdOf(exec.agent), rootId: exec.agent.id });
          } else room = openRoom(exec.agent, { dir: args.dir || cwdOf(exec.agent) });
        } else if (!isLeaderOf(room, exec.agent)) {
          throw new Error(`只有大厅「${room.title}」的归属 leader 可以修改或开启它`);
        }

        const wantEnable = args.enabled === true || room.enabled;
        const nextDirResolved = args.dir
          ? resolveDirAgainst(cwdOf(exec.agent), args.dir)
          : (wantEnable ? (room.dir ? path.resolve(room.dir) : resolveHallDir('', exec.agent)) : String(room.dir || ''));

        const hadSettingsDamaged = room.settingsDamaged;
        commitSettings(room, (draft) => {
          if (args.enabled === true && !nextDirResolved) throw new Error('开启大厅需要有效的 dir 目录');
          if (args.enabled !== undefined) draft.enabled = args.enabled;
          if (!nextDirResolved) draft.enabled = false;
          if (draft.settingsDamaged) {
            if (draft.assignments.size === 0 && args.reset !== true) throw new Error('settings.json 损坏且内存席位为空，请确认后传 reset: true 显式重置');
            draft.settingsDamaged = false;
          }
          draft.dir = nextDirResolved;
          if (draft.enabled && draft.dir) assertHallDir(draft);
          if (typeof args.deny_terminal === 'boolean') draft.denyMemberTerminal = args.deny_terminal;
          if (typeof args.enforce_scopes === 'boolean') draft.enforceScopes = args.enforce_scopes;
          if (args.rule_file !== undefined) draft.ruleFile = String(args.rule_file || '').trim();
          if (args.rules_text !== undefined) draft.rulesText = String(args.rules_text);
        });
        if (hadSettingsDamaged) {
          rebakeProvisionalToNames(room);
        }

        sysNotice(room, `${room.enabled ? '已开启/更新' : '已关闭'}大厅「${room.title}」配置`);
        return { summary: `大厅「${room.title}」(ID=${room.id}) 已更新并${room.enabled ? '开启' : '关闭'}：目录=${room.dir}，职责写域=${room.enforceScopes ? '开启' : '关闭'}，禁止成员终端=${room.denyMemberTerminal ? '是' : '否'}` };
      },
    })));

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_join',
      description: '成员报到接入已开启的大厅（严格派席制：必须由 leader 先用 hall_assign 分配同名席位才能报到，未分配席位会拒绝加入）。报到后角色与 files 写域保持 leader 配置不变，可选 duty 用于更新职责说明。本厅 leader 返回的 role 为 "lead"。',
      parameters: { hall: { type: 'string' }, duty: { type: 'string' } },
      output: objOut({
        hallId: { type: 'string' }, hallTitle: { type: 'string' }, name: { type: 'string' },
        role: { type: 'string' }, peers: STR_ARR,
      }, ['hallId', 'hallTitle', 'name', 'role', 'peers'],
        (v) => `已接入大厅「${v.hallTitle}」，席位名=${v.name}，角色=${v.role}。\n其他席位：\n${v.peers.join('\n') || '（暂无）'}`),
      async execute(args, exec) {
        const agent = exec.agent;
        if (!agent) throw new Error('hall_join 需要 agent 上下文');
        let targetRoom = args.hall ? findRoom(args.hall) : roomOf(agent);
        // Per-seat fallback when hall param omitted and default roomOf did not land on the hall holding this member's seat:
        // if exactly ONE enabled hall in this agent's root tree holds a seat for selfNameOf(agent) (and it isn't bound elsewhere), join THAT hall.
        const selfSeatName = selfNameOf(agent);
        if (!args.hall && (!targetRoom || !targetRoom.assignments.has(ownerKey(selfSeatName)))) {
          const rootId = rootOf(agent)?.id || agent.id;
          const b = bindings.get(agent.id);
          const holders = [...rooms.values()].filter((r) => r.enabled && r.rootId === rootId && r.assignments.has(ownerKey(selfSeatName)) && (!b?.roomId || b.roomId === r.id));
          if (holders.length === 1) targetRoom = holders[0];
        }
        const room = requireEnabledRoom(targetRoom);
        canEnter(room, agent);
        if (isLeaderOf(room, agent)) {
          return {
            hallId: room.id, hallTitle: room.title, name: 'lead', role: 'lead',
            peers: [...room.assignments.values()].map((a) => `${a.name} [${a.role}] 职责=${a.duty}`),
          };
        }
        const prevSeat = room.assignments.get(ownerKey(selfSeatName));
        if (!prevSeat) {
          const assignExample = JSON.stringify({ hall: room.id, seats: [{ name: selfSeatName, role: 'owner', files: ['src'] }] });
          throw new Error(`严格派席制：你尚未在大厅「${room.title}」中分配席位（成员名 "${selfSeatName}" 不在席位表中），不能自行报到加入。请让 leader 用 hall_assign 为你分配席位（参数 JSON 示例：${assignExample}）后再调用 hall_join。`);
        }
        const seat = serializeSeat(prevSeat);
        if (typeof args.duty === 'string' && args.duty.trim()) seat.duty = args.duty.trim();
        const name = seat.name;
        commitSettings(room, (draft) => {
          draft.assignments.set(norm(seat.name), seat);
        }, {
          mutateBindings: (draftBindings) => { bindAgentToSeatInDraft(draftBindings, agent, room, name); },
        });

        // Joining binds this agent to THIS hall in `bindings` and leaves every other hall's `assignments` untouched.
        // Once bound, isMemberOfHall recognizes it only as a member of THIS hall (never poached by同名 seats in other halls).
        sysNotice(room, `成员报到接入：${name} [${seat.role}]`);
        const readSet = readMessagesByAgent.get(agent.id);
        const unreadCount = pendingAcrossRooms(agent).filter((x) => !readSet?.has(`${x.room.id}:${x.msg.seq}`)).length;
        return {
          hallId: room.id, hallTitle: room.title, name, role: seat.role,
          peers: [
            ...[...room.assignments.values()].filter((a) => norm(a.name) !== norm(name)).map((a) => `${a.name} [${a.role}] 职责=${a.duty} 范围=${a.files.join('、') || '-'}`),
            ...(unreadCount > 0 ? [`[提示] 大厅里有 ${unreadCount} 条你还没读的成员发言，可用 hall_inbox 查看（不强制回执，不影响你正常干活）`] : []),
          ],
        };
      },
    })));

    ds.push(ctx.tools.register(makeTool({
      name: 'hall_assign',
      description: 'Leader 配置本团队大厅普通成员席位（默认开启目标大厅；传 enabled: false 可只配置席位而不开启已被关闭的大厅）。席位角色固定为 owner（普通成员），管理员角色已取消。',
      parameters: {
        hall: { type: 'string' }, new_hall: { type: 'boolean' }, dir: { type: 'string' },
        enabled: { type: 'boolean', description: '可选：显式指定大厅开关（true=开启，false=关闭）。不传则默认开启目标大厅。' },
        seats: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              name: { type: 'string', description: '成员名（必填）' },
              role: { type: 'string', enum: ['owner'], description: '可选，固定为 owner（普通成员）。' },
              duty: { type: 'string' }, files: STR_ARR,
            },
          },
        },
        remove_names: STR_ARR,
      },
      output: objOut({ hallId: { type: 'string' }, hallTitle: { type: 'string' }, count: { type: 'integer' }, enabled: { type: 'boolean' } }, ['hallId', 'hallTitle', 'count', 'enabled'],
        (v) => `${v.enabled ? '已开启大厅' : '已更新大厅席位（大厅当前保持关闭）'}「${v.hallTitle}」(ID=${v.hallId})，本次配置 ${v.count} 个席位`),
      async execute(args, exec) {
        if (!isLeader(exec.agent)) throw new Error('只有对话根会话（leader）可以开启大厅或分配席位');
        const seats = Array.isArray(args.seats) ? args.seats : [];
        const removeKeys = new Set((Array.isArray(args.remove_names) ? args.remove_names : []).map((n) => ownerKey(lastSeg(String(n || '').trim()))).filter(Boolean));
        for (const s of seats) {
          if (s && typeof s === 'object' && s.name) {
            const k = ownerKey(lastSeg(String(s.name).trim()));
            if (removeKeys.has(k)) throw new Error(`席位「${s.name}」不能同时出现在 seats 与 remove_names 中`);
          }
        }
        if (!seats.length && !removeKeys.size) throw new Error('请提供 seats（要安排的席位）或 remove_names（要移除的席位）');

        const sessionCwd = cwdOf(exec.agent);
        const resolvedHallDir = args.dir ? resolveDirAgainst(sessionCwd, args.dir) : undefined;

        let room;
        if (args.new_hall) {
          const hName = String(args.hall || '').trim();
          if (!hName) throw new Error('new_hall: true 时必须提供新大厅名称 hall');
          const prep = prepareStandaloneRoom(hName, { dir: resolvedHallDir || undefined, rootId: exec.agent.id, cwdFallback: sessionCwd });
          if (prep.existed) {
            throw new Error(`已存在同名独立大厅「${hName}」(ID=${prep.room.id})，new_hall: true 要求新建；如需往该厅添加/修改席位，请去掉 new_hall 并传 hall: "${prep.room.id}"`);
          }
          room = prep.room;
        } else if (args.hall) {
          room = findRoom(args.hall);
          if (!room) throw new Error(`找不到大厅「${args.hall}」（开启本团队默认厅请省略 hall；新建独立厅请传 new_hall: true）`);
          if (!isLeaderOf(room, exec.agent)) throw new Error(`大厅「${room.title}」不属于你（归属 rootId 不符），拒绝越权分配席位`);
        } else {
          room = getExistingDefaultRoom(exec.agent.id);
          if (room && room.rootId && room.rootId !== exec.agent.id) throw new Error(`大厅「${room.title}」归属其他根会话，不能越权修改`);
          // Do NOT openRoom / commitSettings before validating `seats` — invalid seats must leave disk untouched.
        }

        const targetHallDir = resolvedHallDir || (room && room.dir ? path.resolve(room.dir) : resolveHallDir('', exec.agent));
        const staged = new Map(room ? room.assignments : []);
        const prepared = [];
        for (const [i, s] of seats.entries()) {
          if (!s || typeof s !== 'object') throw new Error(`seats[${i}] 不是对象`);
          try {
            const entry = buildAssignedSeat({ dir: targetHallDir, assignments: staged }, s);
            prepared.push(entry);
            staged.set(norm(entry.name), entry);
          } catch (err) { throw new Error(`seats[${i}] 配置非法：${String(err?.message || err)}`); }
        }
        let createdDefaultNow = false;
        if (!room && !args.new_hall) {
          // Construct an unstored draft AFTER seat validation; commit atomically once below.
          room = makeRoom(exec.agent.id, {
            rootId: exec.agent.id,
            dir: targetHallDir,
            title: defaultHallDescriptor(exec.agent.id, targetHallDir).title,
            standalone: false,
            enabled: false,
          });
          // Restore ONLY historical log (messages + nextSeq) from messages.jsonl without touching settings.json
          // or inheriting stale assignments — pure read, zero disk side effects, dedupes seq.
          if (fs.existsSync(room.logFile)) {
            const bySeq = new Map();
            for (const line of fs.readFileSync(room.logFile, 'utf8').split(/\r?\n/)) {
              if (!line.trim()) continue;
              try {
                const raw = JSON.parse(line);
                if (!raw || !Number.isInteger(raw.seq) || raw.seq <= 0 || bySeq.has(raw.seq)) continue;
                // Reuse the shared pure normalizer (handles from='leader' / 'lead(成员)' and always derives array toNames).
                const { msg } = canonicalizeLogRecord(raw, room.id, staged, null);
                bySeq.set(raw.seq, msg);
              } catch { /* skip unreadable line */ }
            }
            const loaded = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
            room.messages = loaded;
            room.nextSeq = loaded.length ? loaded[loaded.length - 1].seq + 1 : 1;
            rebuildOutstanding(room);
          }
          createdDefaultNow = true;
        }
        const removedSeatsCleared = [];
        for (const k of removeKeys) {
          removedSeatsCleared.push(`${k}（${(room.outstanding.get(k)?.size || 0)} 条历史待回）`);
        }
        const mutateSeats = (draft) => {
          draft.enabled = args.enabled !== undefined ? args.enabled : true;
          draft.dir = targetHallDir;
          for (const entry of prepared) draft.assignments.set(norm(entry.name), entry);
          for (const k of removeKeys) draft.assignments.delete(k);
          const wm = { ...(draft.seatClearedBefore || {}) };
          for (const k of removeKeys) wm[k] = Math.max(wm[k] || 0, room.nextSeq - 1);
          draft.seatClearedBefore = wm;
        };
        const mutateRemoveBindings = removeKeys.size ? (draftBindings) => {
          for (const [aid, b] of [...draftBindings.entries()]) {
            if (b.roomId === room.id && removeKeys.has(ownerKey(b.seatName))) draftBindings.delete(aid);
          }
        } : null;
        if (!rooms.has(room.id)) {
          // Brand-new room (standalone or default): commit FIRST, register in `rooms` ONLY on success.
          // Failure cleans up only if the directory did not pre-exist (never deletes existing files).
          persistNewStandaloneRoom(room, mutateSeats, { mutateBindings: mutateRemoveBindings });
        } else {
          commitSettings(room, mutateSeats, { mutateBindings: mutateRemoveBindings });
        }
        if (createdDefaultNow) loadSessionTitle(exec.agent.id);

        sysNotice(room, `${room.enabled ? 'Leader 已开启大厅并配置席位' : 'Leader 已更新大厅席位（大厅当前保持关闭）'}：${prepared.map((s) => `${s.name}(${s.role})`).join('、') || '（仅移除席位）'}` +
          (removedSeatsCleared.length ? `；移除席位并清除其历史待回记录：${removedSeatsCleared.join('、')}（同名席位重新加入后不再追溯这些旧账）` : ''));
        return { hallId: room.id, hallTitle: room.title, count: prepared.length, enabled: Boolean(room.enabled) };
      },
    })));

    ctx.effect(() => () => ds.forEach((d) => d()), 'agent-hall.disposeTools');
  }, 'agent-hall.tools');

  // ==================== HTTP 路由 ====================

  const writeJson = (res, data, status = 200) => {
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };

  const readJson = (req, limit = 2 * 1024 * 1024) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (fn, val) => { if (settled) return; settled = true; fn(val); };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) { chunks.length = 0; settle(reject, Object.assign(new Error('请求体过大'), { status: 413 })); }
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      if (!chunks.length) return settle(resolve, {});
      try { settle(resolve, JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''))); }
      catch { settle(reject, new Error('请求体不是合法 JSON')); }
    });
    req.on('error', (e) => settle(reject, e));
    req.on('aborted', () => settle(reject, new Error('请求已中止')));
    req.on('close', () => { if (!req.readableEnded) settle(reject, new Error('请求已中止')); });
  });

  function rejectForeignWrite(req) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') return null;
    if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) return 'Content-Type must be application/json';
    const host = String(req.headers.host || '').split(',')[0].trim();
    if (!host) return 'Missing Host header';
    const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return 'Cross-site request rejected (Sec-Fetch-Site)';
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== '') {
      if (String(origin).trim().toLowerCase() === 'null') return 'Opaque Origin (null) is not allowed for writes';
      let originHost = '';
      try { originHost = new URL(origin).host; } catch { return 'Origin is not a valid URL'; }
      if (originHost !== host) return 'Origin does not match Host';
    }
    return null;
  }

  function roomsPayload(sessionId) {
    const current = getRootRoomForSession(sessionId);
    const live = sessionId ? ctx.agents.get(sessionId) : undefined;
    const rootId = live ? (rootOf(live)?.id || live.id) : (sessionId || '');
    const list = [];
    // Boss panel sees ALL enabled halls across every team; current team's hall is ordered first in the lobby.
    for (const r of rooms.values()) {
      if (r.enabled) list.push({ id: r.id, title: r.title, rootId: r.rootId || '', dir: r.dir || '', seatCount: r.assignments?.size || 0 });
    }
    list.sort((a, b) => {
      if (current && a.id === current.id) return -1;
      if (current && b.id === current.id) return 1;
      return 0;
    });
    let candidate = null;
    if (sessionId && !current && rootId) {
      candidate = defaultHallDescriptor(rootId);
    }
    return { rooms: list, currentRoomId: current?.id || '', candidate };
  }

  ctx.effect(() => {
    const server = ctx.get('webServer') || ctx.webServer;
    const disposers = [];
    const addRoute = (routePath, handler, { write = false } = {}) => {
      try {
        const wrapped = write
          ? async (req, res) => {
              const bad = rejectForeignWrite(req);
              if (bad) {
                res.writeHead(bad.startsWith('Content-Type') ? 400 : (bad.startsWith('Missing Host') ? 400 : 403), { 'content-type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: bad }));
                return;
              }
              return handler(req, res);
            }
          : handler;
        disposers.push(server.register({ kind: 'exact', path: routePath, auth: 'required', handler: wrapped }));
      } catch (err) {
        ctx.logger.error('[agent-hall] route register failed ' + routePath + ': ' + String(err?.message || err));
      }
    };

    addRoute('/api/agent-hall/rooms', async (req, res) => {
      try {
        const sessionId = new URL(req.url || '/', 'http://dsh.internal').searchParams.get('session');
        writeJson(res, roomsPayload(sessionId));
      } catch (err) { writeJson(res, { ok: false, error: String(err?.message || err) }, 500); }
    });

    // SSE stream for the hall LIST: notifies all connected boss panels when any enabled hall changes.
    addRoute('/api/agent-hall/events', async (req, res) => {
      const sessionId = new URL(req.url || '/', 'http://dsh.internal').searchParams.get('session') || '';
      const live = sessionId ? ctx.agents.get(sessionId) : undefined;
      const callerRootId = sessionId ? (live ? (rootOf(live)?.id || live.id) : sessionId) : '';

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      // Kernel-level TCP keepalive (OS stack probes idle sockets and fires `close` on dead peers) —
      // ZERO application `setTimeout`/`setInterval` timers, prunes half-open subscribers automatically.
      if (res.socket && typeof res.socket.setKeepAlive === 'function') {
        try { res.socket.setKeepAlive(true, 15000); } catch {}
      }

      const cleanup = () => {
        globalListeners.delete(entry);
        try { if (!res.writableEnded) res.end(); } catch {}
      };
      const entry = {
        rootId: callerRootId,
        cleanup,
        isOpen: () => !res.writableEnded && !res.destroyed,
        notify: () => {
          if (!entry.isOpen()) { cleanup(); return; }
          res.write(`event: rooms\ndata: ${JSON.stringify({ changed: true })}\n\n`, (err) => { if (err) cleanup(); });
        },
      };
      globalListeners.add(entry);
      req.on('close', cleanup); req.on('aborted', cleanup); res.on('close', cleanup);
      try { res.write(`event: rooms\ndata: ${JSON.stringify({ changed: true })}\n\n`); } catch { cleanup(); }
    });

    addRoute('/api/agent-hall/toggle', async (req, res) => {
      try {
        const body = await readJson(req);
        const enable = body.enabled !== false;
        const sessionId = String(body.session || '');
        const live = sessionId ? ctx.agents.get(sessionId) : undefined;
        const rootId = live ? (rootOf(live)?.id || live.id) : sessionId;
        if (live && !isLeader(live)) {
          return writeJson(res, { ok: false, error: '只有根会话（leader/boss 本人）可以开关大厅，子代理会话无权操作' }, 403);
        }

        if (body.room) {
          const room = findRoom(String(body.room));
          if (!room) return writeJson(res, { ok: false, error: '大厅不存在' }, 404);
          if (!room.rootId) return writeJson(res, { ok: false, error: `大厅「${room.title}」是无主厅（rootId 缺失），拒绝开启或关闭` }, 400);
          if (!isHumanPanelSessionAllowed(rootId)) {
            return writeJson(res, { ok: false, error: '开关大厅必须由 boss 面板操作，子代理会话无权开关' }, 403);
          }
          if (enable) {
            const reqDir = body.dir ? resolveDirAgainst(cwdOf(live || ctx.agents.get(room.rootId)), body.dir) : '';
            openRoom(room, { dir: reqDir || undefined });
          } else commitSettings(room, (draft) => { draft.enabled = false; });
          sysNotice(room, `boss 在面板${enable ? '开启' : '关闭'}了大厅「${room.title}」`);
          notifyGlobalRoomsChangedFor(room);
          return writeJson(res, { ok: true, room: { id: room.id, title: room.title }, enabled: room.enabled });
        }
        if (!rootId) return writeJson(res, { ok: false, error: '缺少 session 参数，无法确定要开启哪个对话的大厅' }, 400);
        if (enable) {
          const room = openRoom(rootId, { dir: body.dir });
          sysNotice(room, `boss 在面板开启了交流大厅「${room.title}」`);
          return writeJson(res, { ok: true, room: { id: room.id, title: room.title }, enabled: true });
        }
        const room = getExistingDefaultRoom(rootId);
        if (room && room.enabled) {
          commitSettings(room, (draft) => { draft.enabled = false; });
          sysNotice(room, `boss 在面板关闭了交流大厅「${room.title}」`);
        }
        notifyGlobalRoomsChanged(rootId);
        return writeJson(res, { ok: true, enabled: false });
      } catch (err) { writeJson(res, { ok: false, error: String(err?.message || err) }, 500); }
    }, { write: true });

    addRoute('/api/agent-hall/stream', async (req, res) => {
      const params = new URL(req.url || '/', 'http://dsh.internal').searchParams;
      const room = rooms.get(params.get('room'));
      if (!room || !room.enabled) return writeJson(res, { ok: false, error: '大厅不存在或未开启' }, 404);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      if (res.socket && typeof res.socket.setKeepAlive === 'function') {
        try { res.socket.setKeepAlive(true, 15000); } catch {}
      }

      const send = (ev, data) => {
        if (res.destroyed || res.writableEnded) return cleanup();
        try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch { cleanup(); }
      };
      const sendMessage = (m) => {
        if (res.destroyed || res.writableEnded) return cleanup();
        try { res.write(`id: ${m.seq}\nevent: message\ndata: ${JSON.stringify(m)}\n\n`); } catch { cleanup(); }
      };

      // Register subscriber BEFORE computing tail: handler has zero `await`, runs synchronously in Node.
      // Dead sockets are pruned on write error, `isOpen()` failure, and native close/aborted events.
      const sink = {
        isOpen: () => !res.writableEnded && !res.destroyed,
        enqueue: (chunk) => {
          if (!sink.isOpen()) throw new Error('socket closed');
          res.write(chunk, (err) => { if (err) cleanup(); });
        },
        close: () => { try { res.end(); } catch {} },
      };
      room.subscribers.add(sink);
      const cleanup = () => { room.subscribers.delete(sink); try { if (!res.writableEnded) res.end(); } catch {} };
      req.on('close', cleanup); req.on('aborted', cleanup); res.on('close', cleanup);

      // Replay logic (the ONLY gap-recovery mechanism needed alongside client gap-triggered fetch):
      //  - Reconnect with Last-Event-ID: server replays EVERY message with seq > lastEventId in order.
      //  - Otherwise: send bounded `history` tail.
      const lastEventId = Number(req.headers['last-event-id']);
      if (Number.isInteger(lastEventId) && lastEventId > 0) {
        for (const m of room.messages) if (m.seq > lastEventId) sendMessage(m);
      } else {
        send('history', room.messages.slice(-HISTORY_TAIL));
      }
      send('roster', rosterOf(room));
      send('meta', metaOf(room));
    });

    addRoute('/api/agent-hall/history', async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://dsh.internal');
        const room = rooms.get(url.searchParams.get('room'));
        if (!room) return writeJson(res, { ok: false, error: '大厅不存在' }, 404);
        if (!room.enabled) return writeJson(res, { ok: false, error: '大厅不存在或未开启' }, 404);
        const before = Number(url.searchParams.get('before'));
        const hasAfter = url.searchParams.has('after');
        const after = hasAfter ? Number(url.searchParams.get('after')) : NaN;
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 200, 1), 1000);
        if (Number.isInteger(after) && after >= 0) {
          let lo = 0, hi = room.messages.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (room.messages[mid].seq <= after) lo = mid + 1; else hi = mid;
          }
          const page = room.messages.slice(lo, lo + limit);
          // `floorSeq` = highest seq that may be missing due to compaction, i.e. (start of the
          // contiguous retained tail run) - 1. Compaction keeps `slice(-LOG_KEEP)` PLUS scattered
          // low-seq outstanding messages, so `messages[0].seq` can be a tiny isolated seq; using
          // the contiguous tail start guarantees `[floorSeq + 1, maxSeq]` has NO compaction holes.
          let tailStart = room.messages.length ? room.messages[room.messages.length - 1].seq : 0;
          for (let k = room.messages.length - 2; k >= 0 && room.messages[k].seq === room.messages[k + 1].seq - 1; k--) {
            tailStart = room.messages[k].seq;
          }
          const floorSeq = Math.max(0, tailStart - 1);
          return writeJson(res, { ok: true, messages: page, hasMore: lo + limit < room.messages.length, floorSeq });
        }
        const cutoff = Number.isInteger(before) && before > 0 ? before : Infinity;
        const out = [];
        let i = room.messages.length - 1;
        for (; i >= 0 && out.length < limit; i--) {
          if (room.messages[i].seq >= cutoff) continue;
          out.push(room.messages[i]);
        }
        out.reverse();
        const hasOlder = i >= 0 && room.messages.slice(0, i + 1).some((m) => m.seq < cutoff);
        writeJson(res, { ok: true, messages: out, hasMore: hasOlder });
      } catch (err) { writeJson(res, { ok: false, error: String(err?.message || err) }, 500); }
    });

    addRoute('/api/agent-hall/post', async (req, res) => {
      try {
        const body = await readJson(req);
        const text = String(body?.text || '').trim();
        if (!text) return writeJson(res, { ok: false, error: '消息不能为空' }, 400);
        if (text.length > MAX_TEXT) return writeJson(res, { ok: false, error: `消息不能超过 ${MAX_TEXT} 字符` }, 400);

        let room;
        if (body.room) {
          room = findRoom(String(body.room));
          if (!room || !room.enabled) return writeJson(res, { ok: false, error: '指定的大厅不存在或未开启，消息未发送' }, 404);
          if (!isHumanPanelSessionAllowed(body.session)) {
            return writeJson(res, { ok: false, error: '只有人类 boss 面板能以 boss 身份发言（子代理会话不得伪造 boss 指令）' }, 403);
          }
        } else {
          room = getRootRoomForSession(String(body.session || ''));
          if (!room || !room.enabled) return writeJson(res, { ok: false, error: '该对话尚未开启交流大厅，请先点击「开启大厅」' }, 404);
          if (!isHumanPanelSessionAllowed(body.session)) {
            return writeJson(res, { ok: false, error: '只有人类 boss 面板可以以 boss 身份发言（子代理会话不得伪造）' }, 403);
          }
        }

        // DECIDED PRODUCT POLICY (boss confirmed 2026-12-30, do NOT report as pending design decision):
        //  - `@` tokens preceded by [A-Za-z0-9_.-`] (emails, mid-word identifiers, inline-code ticks) are NOT mentions.
        //  - UPPERCASE-starting tokens (`@Override`, `@TODO`) are treated as Java annotations/tags and silently ignored.
        //  - Lowercase/Chinese `@token` not matching any seat in `knownNames`: if NO valid member was mentioned at all,
        //    reject with HTTP 400 so a typo never turns a private directed message into a broadcast.
        //  - Chinese tokens are matched by KNOWN SEAT PREFIX first (so `@张三你好` matches member `张三` if such a seat exists).
        const knownNames = new Set(['lead', ...room.assignments.keys()]);
        for (const b of bindings.values()) if (b.roomId === room.id && b.seatName) knownNames.add(ownerKey(b.seatName));

        const rawTokens = [];
        for (const m of text.matchAll(/(?<![A-Za-z0-9_.\-`])@([A-Za-z0-9][A-Za-z0-9-]{0,31})/g)) rawTokens.push(m[1]);
        // Match Chinese names against known member names via longest prefix (compatibility for hand-edited
        // settings.json seats with Chinese names — hall_assign itself only accepts AGENT_NAME_RE English names).
        for (const m of text.matchAll(/(?<![A-Za-z0-9_.\-`])@([一-龥]{1,12})/g)) {
          const rawCn = m[1];
          const knownCn = [...room.assignments.values()].map((a) => a.name).filter((n) => /^[一-龥]+$/.test(n)).sort((a, b) => b.length - a.length).find((n) => rawCn.startsWith(n));
          rawTokens.push(knownCn || rawCn);
        }

        const atSet = new Set();
        const unknownSet = new Set();
        for (const tok of rawTokens) {
          const key = ownerKey(tok);
          if (knownNames.has(key)) { atSet.add(key); continue; }
          if (/^[A-Z]/.test(tok)) continue;
          unknownSet.add(tok);
        }
        const atNames = [...atSet];
        const unknownMentions = [...unknownSet];
        if (unknownMentions.length > 0 && atNames.length === 0) {
          return writeJson(res, { ok: false, error: `消息中的 @ 名字均不是本厅成员（${unknownMentions.map((n) => '@' + n).join('、')}），已拒绝发送以防误发全厅`, unknownMentions }, 400);
        }

        const resolved = atNames.length ? await resolveTargets(room, atNames.join(','), undefined) : await resolveTargets(room, '*', undefined);
        const full = addMessage(room, {
          from: 'boss', fromRole: 'user', to: atNames.length ? atNames.join(',') : '*', kind: 'user', text, toNames: resolved.names,
        });

        const leader = leaderFor(room);
        const delivered = [];
        const channels = {};
        const failed = [];
        const msgToAgent = `【boss 在大厅面板的发言 · 大厅「${room.title}」消息 #${full.seq}】\nboss 原话如下。需要执行就执行；如需回复 boss 直接在本厅 hall_say 发消息（面板会展示给 boss），回复谁由你决定，不强制回给 lead 或任何人。\n\nboss 原话：\n${text}`;

        const stopIntent = /^\s*(?:请)?(?:立即)?(?:停止|停下|停手|先别动|立即中止)(?:[！!，,。\s：:]|$)/.test(text)
          && !/(?:不要|别|不用|勿|莫)\s*(?:停止|停下|停手|中止)/.test(text);

        for (const tid of resolved.ids) {
          const who = idDisplayName(room, tid);
          try {
            if (stopIntent && leader && tid !== leader.id) {
              const ta = ctx.agents.get(tid);
              if (ta && (ta.status === 'running' || ta.activity === 'running' || ta.status === 'busy')) {
                try { ctx.subagents.interrupt(tid, { kind: 'ancestor', agent: leader }); } catch {}
              }
            }
            const res2 = await deliver(room, tid, msgToAgent, full.seq);
            delivered.push(who);
            channels[who] = res2?.mode || 'queued';
          } catch (err) { failed.push(`${who}: ${formatDeliveryError(err)}`); }
        }
        return writeJson(res, { ok: true, seq: full.seq, delivered, failed, channels, ...(unknownMentions.length ? { unknownMentions } : {}) });
      } catch (err) {
        ctx.logger.error('[agent-hall] post error: ' + String(err?.stack || err));
        return writeJson(res, { ok: false, error: String(err?.message || err) }, err?.status || 500);
      }
    }, { write: true });

    return () => {
      for (const entry of [...globalListeners]) {
        try { entry.cleanup?.(); } catch {}
      }
      globalListeners.clear();
      for (const r of rooms.values()) {
        for (const s of [...(r.subscribers || [])]) { try { s.close(); } catch {} }
        r.subscribers?.clear?.();
      }
      for (const d of disposers) { try { d(); } catch {} }
    };
  }, 'agent-hall.http');

  // ==================== 宿主标准服务 ctx.agentHall ====================

  ctx.effect(() => {
    const serviceApi = {
      enableHall: async (rootId) => {
        if (!rootId) throw new Error('enableHall 需要 rootId');
        const room = openRoom(rootId);
        return { id: room.id, title: room.title, enabled: room.enabled };
      },
      disableHall: (hallRef) => {
        const room = findRoom(hallRef);
        if (!room) return { ok: false, error: '大厅不存在' };
        commitSettings(room, (draft) => { draft.enabled = false; });
        return { id: room.id, enabled: false };
      },
      templates: () => ({
        ...JSON.parse(JSON.stringify(TEMPLATES)),
        roleMap: Object.fromEntries(['user', 'lead', 'owner'].map((r) => [r, templateOfRole(r)])),
      }),
      createHall: async (opts) => {
        const o = opts || {};
        if (!o.rootId) throw new Error('createHall 必须显式传入归属根会话 rootId');
        const owner = ctx.agents.get(o.rootId);
        if (owner) {
          if (rootOf(owner)?.id !== owner.id) throw new Error('createHall 的 rootId 必须是对话根会话 id');
        } else {
          const sq = ctx.get('sessionQuery');
          if (!sq || typeof sq.readSession !== 'function') throw new Error(`rootId「${o.rootId}」不在线且无法校验根会话身份`);
          let header;
          try { header = (await sq.readSession(o.rootId))?.session; } catch { header = null; }
          if (!header || header.origin === 'subagent' || header.parentSession) throw new Error('createHall 的 rootId 必须是对话根会话 id');
        }
        const r = createHall({ ...o, rootId: o.rootId });
        return { id: r.id, title: r.title, dir: r.dir, enabled: r.enabled };
      },
      listHalls: () => [...rooms.values()].filter((r) => r.enabled).map((r) => ({ id: r.id, title: r.title, enabled: r.enabled })),
      getHall: (hallRef) => {
        const r = findRoom(hallRef);
        if (!r) return undefined;
        return {
          id: r.id, title: r.title, dir: r.dir, enabled: r.enabled,
          settings: {
            enabled: r.enabled, rootId: r.rootId || '', dir: r.dir, denyMemberTerminal: r.denyMemberTerminal,
            enforceScopes: r.enforceScopes, ruleFile: r.ruleFile,
          },
          roster: rosterOf(r),
        };
      },
      setSeats: (hallRef, seats, { rootId, enable = false } = {}) => {
        const r = findRoom(hallRef);
        if (!r) throw new Error('找不到大厅：' + hallRef);
        // `ctx.agentHall` is a trusted in-host plugin service: `rootId` optional, strictly checked when supplied.
        if (rootId && r.rootId !== rootId) throw new Error(`大厅「${r.title}」归属于 ${r.rootId || '(无主)'}，非归属 root 不能设置席位（越权保护）`);
        if (!Array.isArray(seats)) throw new Error('setSeats 的 seats 必须是数组');
        const preview = [];
        for (const [i, s] of seats.entries()) {
          try { preview.push(buildAssignedSeat(r, s || {})); }
          catch (err) { throw new Error(`seats[${i}] 配置非法：${String(err?.message || err)}`); }
        }
        commitSettings(r, (draft) => {
          if (enable) draft.enabled = true;
          for (const entry of preview) draft.assignments.set(norm(entry.name), entry);
        });
        return { id: r.id, count: preview.length, enabled: r.enabled };
      },
      setRules: (hallRef, opts = {}, { rootId } = {}) => {
        const r = findRoom(hallRef);
        if (!r) throw new Error('找不到大厅：' + hallRef);
        if (rootId && r.rootId !== rootId) throw new Error(`非归属 root 不能修改大厅「${r.title}」规则（大厅归属=${r.rootId || '(无主)'}）`);
        const nextDir = opts.dir ? resolveDirAgainst(cwdOf(ctx.agents.get(r.rootId)), opts.dir) : '';
        commitSettings(r, (draft) => {
          if (nextDir) draft.dir = nextDir;
          if (opts.ruleFile !== undefined) draft.ruleFile = String(opts.ruleFile || '');
          if (opts.rulesText !== undefined) draft.rulesText = String(opts.rulesText || '');
        });
        return metaOf(r);
      },
      say: async (hallRef, { from = '大厅系统', to = '*', kind = 'chat', message = '', replyTo } = {}) => {
        const r = findRoom(hallRef);
        if (!r || !r.enabled) throw new Error('找不到大厅或大厅未开启：' + hallRef);
        const text = String(message || '').trim();
        if (!text) throw new Error('发言内容不能为空');
        if (!['chat', 'question', 'proposal', 'report'].includes(kind)) throw new Error('serviceApi.say 只支持 chat/question/proposal/report');
        if (replyTo !== undefined && (!Number.isInteger(replyTo) || !findMessageBySeq(r, replyTo))) throw new Error('replyTo 必须是本厅已存在的消息编号');
        const resolved = await resolveTargets(r, to, undefined);
        const full = addMessage(r, { from, fromRole: 'system', to, kind, text, toNames: resolved.names, ...(replyTo ? { replyTo } : {}) });
        const delivered = [];
        const failed = [];
        const channels = {};
        for (const tid of resolved.ids) {
          const display = idDisplayName(r, tid);
          try {
            const out = await deliver(r, tid, `[交流大厅 · ${r.title} · ${from} [system] 消息 #${full.seq}] ${text}`, full.seq);
            delivered.push(display);
            channels[display] = out?.mode || 'queued';
          } catch (err) { failed.push(`${display}: ${formatDeliveryError(err)}`); }
        }
        return { seq: full.seq, delivered, channels, ...(failed.length ? { failed } : {}) };
      },
    };

    const cm = ctx.get('clientModules');
    if (cm && typeof cm.rebuilt === 'function') cm.rebuilt('@local/agent-hall');
    return ctx.reflect.provide('agentHall', serviceApi);
  }, 'agent-hall.service');
}
