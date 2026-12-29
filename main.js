'use strict';
// Canopy Agent Team — ห้องทำงานของ AI agent แบบ realtime (Claude Code + subagent + Codex)
// อ่านอย่างเดียว: ~/.claude/projects/**/*.jsonl, <session>/subagents/agent-*.jsonl (+ .meta.json),
// ~/.claude/sessions/<pid>.json (ชื่อ session), ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl,
// <vault>/.claude/agents/*.md + ~/.claude/agents/*.md (หัวไฟล์ custom agent: ชื่อเล่น / บทบาท / สี)
// + index ของ plugin Canopy AI Workflow Editor (ถ้าลงไว้, อ่านอย่างเดียว) เพื่อโชว์ workflow ที่ agent กำลังใช้
// ไม่ต่อ network, เขียนแค่ data.json ของ plugin เอง + .claude/agents/*.md เฉพาะตอนกด Save / Delete ในหน้าต่าง Manage custom agents
const { Plugin, PluginSettingTab, Setting, setIcon, ItemView, Menu, Notice, Modal } = require('obsidian');
const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULTS = {
  autoOpen: true,
  mode: 'popup',
  popupFullHeight: true,
  topPct: 30, // โหมดแบ่งบน / ล่าง: ช่อง Canopy Agent Team กี่ %
  showCodex: true,
  showOtherProjects: true,
  hideCommands: false,
  showFeed: true,
  paneFolded: false,
  autoReveal: true, // Claude เริ่มงานใหม่ ⇒ สลับแท็บมาโชว์ Canopy Agent Team (ไม่แย่ง focus)
  keepIdleLeads: 0, // session ที่ว่างแล้ว ค้างไว้ในกลุ่ม active กี่ตัว (0 = ย้ายลงกลุ่ม Idle ทันที, v0.12)
  activeMinutes: 10,
  inactiveMax: 8, // ตัวที่ทำเสร็จแล้ว (กลุ่ม Idle) โชว์จาง ๆ ท้ายห้องกี่ตัว (0 = ไม่โชว์)
  showWorkflows: true, // v0.17.0 มี plugin Canopy AI Workflow Editor ⇒ โชว์ workflow ที่ agent กำลังใช้ เป็นการ์ดห้อยใต้ agent
  win: { x: null, y: null, w: 500, h: 600, collapsed: false },
};

// ---------- helpers ----------
const SKINS = ['#F3D7C3', '#EBC6A9', '#DDB08F', '#C99572'];
const HAIRS = ['#2B2830', '#4B3527', '#6E4D37', '#8A4B32', '#3A3F55', '#B58A5A'];
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const pad = (n) => String(n).padStart(2, '0');
const hms = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const ago = (ms) => { const m = Math.floor(Math.max(0, ms) / 60000); if (m < 1) return 'just now'; if (m < 60) return m + 'm ago'; const h = Math.floor(m / 60); return h < 24 ? h + 'h ago' : Math.floor(h / 24) + 'd ago'; };
const elapsed = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}:${pad(m % 60)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`; };

function modelStyle(model, kind) {
  const m = String(model || '');
  if (kind === 'codex' || /gpt|codex|^o\d/i.test(m)) return { accent: '#139E7C', shirt: '#4B5466' };
  if (/opus/i.test(m)) return { accent: '#6A62E4', shirt: '#837DEA' };
  if (/sonnet/i.test(m)) return { accent: '#2A9789', shirt: '#55B2A6' };
  if (/haiku/i.test(m)) return { accent: '#C78A2A', shirt: '#DDAA58' };
  if (/fable/i.test(m)) return { accent: '#9C63D2', shirt: '#B28DDF' };
  return { accent: '#7A8194', shirt: '#A3A9B8' };
}
function prettyModel(m) {
  if (!m) return '';
  let s = String(m).replace(/^claude-/i, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
  s = s.replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1');
  if (/^gpt/i.test(s)) return s.replace(/^gpt/i, 'GPT');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function prettyRole(t) {
  if (!t) return 'Helper';
  if (t === 'general-purpose') return 'General';
  t = String(t).split(':').pop(); // agent จาก plugin = "<plugin>:<agent>"
  return t.split(/[-_ ]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// ---------- custom agent (.claude/agents/*.md) ----------
// frontmatter ที่อ่าน: name (id ที่ Claude เรียก), color (field มาตรฐานของ Claude Code),
// canopy-name (ชื่อเล่นที่โชว์), canopy-role (ป้ายบทบาท) — Tracker.scanAgentDefs() อัปเดต map นี้
const AGENT_DEFS = new Map();
const AGENT_COLORS = { red: '#D0564F', blue: '#3D7BD9', green: '#2E9E68', yellow: '#B8921C', purple: '#8A5CD1', orange: '#DB7430', pink: '#CF5A98', cyan: '#1C9BB0' };
function agentColor(c) {
  c = String(c || '').trim().toLowerCase();
  if (/^#[0-9a-f]{3,8}$/.test(c)) return c;
  return AGENT_COLORS[c] || '';
}
// ---- frontmatter แบบเบา (ไม่มี YAML lib): อ่าน key ชั้นบนสุด, เขียนกลับโดยไม่แตะ key ที่ไม่รู้จัก ----
// splitFm ⇒ { bom, eol, lines (บรรทัดใน frontmatter), gap (บรรทัดว่างหลัง --- ปิด), body } หรือ null
function splitFm(text) {
  text = String(text || '');
  const bom = text.charCodeAt(0) === 0xFEFF ? '﻿' : '';
  const t = bom ? text.slice(1) : text;
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(t);
  if (!m) return null;
  const rest = t.slice(m[0].length);
  const gap = /^(?:[ \t]*\r?\n)*/.exec(rest)[0];
  return { bom, eol: /\r\n/.test(t) ? '\r\n' : '\n', lines: m[1] ? m[1].split(/\r?\n/) : [], gap, body: rest.slice(gap.length) };
}
// แบ่งบรรทัดเป็นก้อนตาม key (บรรทัดย่อหน้า / list item ที่ตามมา = ของ key ก่อนหน้า)
function fmBlocks(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*)\s*:(?:\s|$)/.exec(lines[i]);
    if (kv) { out.push({ key: kv[1].toLowerCase(), start: i, end: i + 1 }); continue; }
    const last = out[out.length - 1];
    const cont = (l) => /^(\s+\S|-\s|-$)/.test(l);
    let j = i; while (j < lines.length && /^\s*$/.test(lines[j])) j++; // บรรทัดว่าง ⇒ ดูบรรทัดถัดไปที่มีของ
    if (last && last.key && last.end === i && (cont(lines[i]) || (j > i && j < lines.length && cont(lines[j])))) last.end = i + 1;
    else out.push({ key: null, start: i, end: i + 1 });
  }
  return out;
}
// ค่า scalar บรรทัดเดียว: "..." (มี escape), '...' ('' = '), plain (ตัด # comment)
function fmScalar(v) {
  v = String(v || '').trim();
  if (v[0] === '"') {
    let s = '';
    for (let i = 1; i < v.length; i++) {
      const c = v[i];
      if (c === '"') return s;
      if (c === '\\' && i + 1 < v.length) { const n = v[++i]; s += n === 'n' ? '\n' : n === 't' ? '\t' : n; } else s += c;
    }
    return s;
  }
  if (v[0] === "'") {
    let s = '';
    for (let i = 1; i < v.length; i++) {
      if (v[i] === "'") { if (v[i + 1] === "'") { s += "'"; i++; continue; } return s; }
      s += v[i];
    }
    return s;
  }
  return v.replace(/(^|\s+)#.*$/, '').trim();
}
function fmBlockValue(lines, b) {
  const first = lines[b.start].replace(/^[^:]*:/, '').trim();
  const rest = lines.slice(b.start + 1, b.end);
  if (/^[|>][+-]?\d*(\s+#.*)?$/.test(first)) { // block scalar
    const ls = rest.map((l) => l.trim());
    return first[0] === '|' ? ls.join('\n').trim() : ls.filter(Boolean).join(' ').trim();
  }
  if (!fmScalar(first) && rest.some((l) => /^\s*-\s/.test(l))) return rest.map((l) => fmScalar(l.replace(/^\s*-\s*/, ''))).filter(Boolean).join(', '); // list
  const fl = first.replace(/\s+#.*$/, '');
  if (fl[0] === '[' && fl.endsWith(']')) return fl.slice(1, -1).split(',').map((x) => fmScalar(x)).filter(Boolean).join(', ');
  return fmScalar(first + (rest.length ? ' ' + rest.map((l) => l.trim()).join(' ') : ''));
}
function readFm(text) {
  const sp = splitFm(text);
  if (!sp) return null;
  const f = {};
  for (const b of fmBlocks(sp.lines)) if (b.key && !(b.key in f)) f[b.key] = fmBlockValue(sp.lines, b);
  return { fields: f, body: sp.body, sp };
}
// เขียนค่าเป็น YAML: plain ถ้าปลอดภัย ไม่งั้น "..." แบบ escape
function yamlScalar(v) {
  v = String(v == null ? '' : v);
  const safe = v !== '' && v === v.trim() && !/[\r\n\t]/.test(v) && !/^[-?:,\[\]{}#&*!|>'"%@`]/.test(v) && !/: |:$| #/.test(v)
    && !/^(true|false|yes|no|on|off|null|~)$/i.test(v) && !/^[-+.]?\d/.test(v);
  return safe ? v : '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n').replace(/\t/g, '\\t') + '"';
}
function parseAgentDef(text) {
  const r = readFm(text);
  const f = r && r.fields;
  if (!f || !f.name) return null;
  return { id: f.name, nick: f['canopy-name'] || '', role: f['canopy-role'] || '', color: agentColor(f.color) };
}

// ---------- จัดการ custom agent (เพิ่ม / แก้ / ลบไฟล์ .claude/agents/*.md) ----------
// เขียนไฟล์เฉพาะตอนเจ้าของกด Save / Delete ในหน้าต่าง Manage custom agents เท่านั้น
const AGENT_KEYS = ['name', 'description', 'tools', 'model', 'color', 'canopy-name', 'canopy-role'];
const AGENT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const AGENT_MODELS = ['', 'inherit', 'sonnet', 'opus', 'haiku', 'fable'];
function agentFields(text) {
  const r = readFm(text);
  const f = (r && r.fields) || {};
  const o = {};
  for (const k of AGENT_KEYS) o[k] = f[k] || '';
  return { fields: o, body: r ? r.body : String(text || ''), ok: !!(r && f.name) };
}
// สร้างเนื้อไฟล์จากฟอร์ม, มีไฟล์เดิม ⇒ คง key อื่น / ลำดับ / บรรทัดที่ค่าไม่เปลี่ยนไว้ตามเดิม
function buildAgentFile(oldText, data) {
  const val = (k) => String(data[k] == null ? '' : data[k]).trim();
  const body = String(data.body == null ? '' : data.body).replace(/\s+$/, '');
  const sp = oldText != null ? splitFm(oldText) : null;
  if (!sp) {
    const lines = AGENT_KEYS.filter((k) => val(k)).map((k) => `${k}: ${yamlScalar(val(k))}`);
    return `---\n${lines.join('\n')}\n---\n\n${body}\n`;
  }
  const lines = sp.lines.slice();
  const blocks = fmBlocks(lines);
  const repl = new Map(); // start ⇒ { end, lines }
  const add = [];
  for (const k of AGENT_KEYS) {
    const v = val(k);
    const b = blocks.find((x) => x.key === k);
    if (b) {
      if (fmBlockValue(lines, b) === v) continue; // ค่าไม่เปลี่ยน ⇒ คงบรรทัดเดิม (รวม comment / รูปแบบ list)
      repl.set(b.start, { end: b.end, lines: v ? [`${lines[b.start].match(/^[A-Za-z][\w-]*/)[0]}: ${yamlScalar(v)}`] : [] });
    } else if (v) add.push(`${k}: ${yamlScalar(v)}`);
  }
  const out = [];
  for (let i = 0; i < lines.length;) {
    const r = repl.get(i);
    if (r) { out.push(...r.lines); i = r.end; } else out.push(lines[i++]);
  }
  out.push(...add);
  const e = sp.eol;
  const oldBody = sp.body.replace(/\s+$/, '');
  const bodyOut = body === oldBody ? sp.body : body.replace(/\r?\n/g, e) + e;
  // คงบรรทัดว่างหลัง --- แบบเดิม, ไฟล์เดิมไม่มี body เลย ⇒ เติม 1 บรรทัดว่างก่อน body ใหม่
  const gap = sp.gap || (!sp.body && bodyOut ? e : '');
  return `${sp.bom}---${e}${out.join(e)}${e}---${e}${gap}${bodyOut}`;
}
function validateAgent(data) {
  const name = String(data.name || '').trim();
  if (!name) return 'Name is required.';
  if (!AGENT_NAME_RE.test(name)) return 'Name: use lowercase letters, numbers and hyphens only (for example code-reviewer).';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/.test(name)) return `Name: "${name}" is reserved by Windows, pick another.`;
  if (!String(data.description || '').trim()) return 'Description is required: Claude reads it to decide when to use this agent.';
  const c = String(data.color || '').trim();
  if (c && !agentColor(c)) return 'Color: pick one of the listed colours or a hex code like #3D7BD9.';
  return '';
}
const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// โฟลเดอร์ที่จัดการได้: ของ vault (project) กับของ user (~/.claude/agents ใช้กับทุก project)
function agentScopes(plugin) {
  const out = [];
  const vault = plugin.app.vault.adapter.basePath || '';
  if (vault) out.push({ scope: 'project', label: 'This vault', hint: '.claude/agents', dir: path.join(vault, '.claude', 'agents') });
  out.push({ scope: 'user', label: 'All projects', hint: '~/.claude/agents', dir: path.join(plugin.tracker.home(), 'agents') });
  return out;
}
function listAgentFiles(scopes) {
  const out = [];
  for (const sc of scopes) {
    let ents; try { ents = fs.readdirSync(sc.dir); } catch (e) { continue; }
    for (const n of ents.filter((x) => x.toLowerCase().endsWith('.md')).sort()) {
      const file = path.join(sc.dir, n);
      let text = '';
      try { const st = fs.statSync(file); if (!st.isFile() || st.size > 512 * 1024) continue; text = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
      const r = agentFields(text);
      out.push({ scope: sc.scope, sc, file, fileName: n, text, fields: r.fields, body: r.body, ok: r.ok });
    }
  }
  // ชื่อซ้ำกัน: ของ vault ชนะของ user (ตามลำดับของ Claude Code)
  const proj = new Set(out.filter((x) => x.scope === 'project' && x.ok).map((x) => x.fields.name));
  for (const x of out) x.shadowed = x.scope === 'user' && x.ok && proj.has(x.fields.name);
  return out;
}
// บันทึก: oldFile = ไฟล์เดิม (แก้ไข) หรือ null (สร้างใหม่ / duplicate), เปลี่ยนชื่อ ⇒ ไฟล์ย้ายตามชื่อ
function saveAgentFile(sc, oldFile, oldText, data, all) {
  const err = validateAgent(data);
  if (err) throw new Error(err);
  const name = String(data.name).trim();
  const oldName = oldFile ? agentFields(oldText).fields.name : '';
  // ชื่อเดิม ⇒ เขียนทับไฟล์เดิม (ไม่ย้ายแม้ชื่อไฟล์ไม่ตรง name), เปลี่ยนชื่อ ⇒ ไฟล์ย้ายเป็น <name>.md
  const target = oldFile && name === oldName ? oldFile : path.join(sc.dir, name + '.md');
  const clash = (all || []).find((x) => x.sc.dir === sc.dir && x.ok && x.fields.name === name && !samePath(x.file, oldFile));
  if (clash) throw new Error(`An agent named "${name}" already exists in ${sc.hint} (${clash.fileName}).`);
  if (!samePath(target, oldFile) && fs.existsSync(target)) throw new Error(`${sc.hint}/${name}.md already exists.`);
  const text = buildAgentFile(oldFile ? oldText : null, data);
  fs.mkdirSync(sc.dir, { recursive: true });
  if (oldFile && !samePath(target, oldFile)) { fs.writeFileSync(target, text, 'utf8'); fs.unlinkSync(oldFile); }
  else if (oldFile && path.basename(oldFile) !== path.basename(target)) { fs.renameSync(oldFile, target); fs.writeFileSync(target, text, 'utf8'); } // ต่างแค่ตัวพิมพ์
  else if (!oldFile || text !== oldText) fs.writeFileSync(target, text, 'utf8');
  return target;
}
// ลบ = ย้ายไปถังขยะของเครื่อง (กู้คืนได้), ใช้ไม่ได้ ⇒ เปลี่ยนชื่อเป็น .md.deleted (Claude Code ไม่อ่าน)
async function trashAgentFile(file) {
  try {
    const sh = require('electron').shell;
    if (sh && sh.trashItem) { await sh.trashItem(file); return 'trash'; }
  } catch (e) { /* ไม่มี electron (เทสต์) หรือถังขยะใช้ไม่ได้ */ }
  let dst = file + '.deleted', i = 1;
  while (fs.existsSync(dst)) dst = `${file}.deleted${++i}`;
  fs.renameSync(file, dst);
  return dst;
}
// ป้ายของ subagent: custom (มีไฟล์ / isBuiltIn=false) ⇒ ★ ชื่อเล่น + บทบาท, จาก plugin ⇒ ชื่อ + ป้ายชื่อ plugin, ติดมากับ Claude ⇒ null
function agentBadge(type, builtIn) {
  if (!type) return null;
  const d = AGENT_DEFS.get(type);
  if (d) return { kind: 'custom', nick: d.nick || prettyRole(type), role: d.role || prettyRole(type), color: d.color };
  if (type.includes(':')) return { kind: 'plugin', nick: prettyRole(type), role: type.split(':')[0], color: '' };
  if (builtIn === false) return { kind: 'custom', nick: prettyRole(type), role: 'Custom', color: '' };
  return null;
}
function badgeOf(a) {
  if (!a || a.kind === 'main' || a.kind === 'codex') return null;
  if (a.demoBadge) return a.demoBadge;
  return agentBadge(a.role, a.builtIn);
}
function agentLabel(type) {
  const b = agentBadge(type);
  return b && b.kind === 'custom' ? `${b.nick} (${b.role})` : prettyRole(type);
}

// ---------- คำอธิบาย tool call สำหรับ balloon ----------
function describeTool(name, input, hide) {
  const i = input || {};
  const f = base(i.file_path || i.notebook_path || i.path || '');
  switch (name) {
    case 'Read': return { icon: 'book-open', text: `Reading ${f || 'a file'}` };
    case 'Write': return { icon: 'file-plus', text: `Writing ${f || 'a new file'}` };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { icon: 'pencil', text: `Editing ${f || 'a file'}` };
    case 'Bash': case 'PowerShell': {
      const cmd = String(i.command || '');
      const raw = cmd;
      if (i.description) return { icon: 'terminal', text: clip(i.description, 70), raw };
      return { icon: 'terminal', text: hide ? 'Running a command' : `Running ${clip(cmd, 56)}`, raw };
    }
    case 'Grep': return { icon: 'search', text: `Searching "${clip(i.pattern, 32)}"` };
    case 'Glob': return { icon: 'folder-search', text: `Finding ${clip(i.pattern, 36)}` };
    case 'WebSearch': return { icon: 'globe', text: `Web search: ${clip(i.query, 48)}` };
    case 'WebFetch': { let h = ''; try { h = new URL(i.url).host; } catch (e) { h = clip(i.url, 30); } return { icon: 'globe', text: `Opening ${h}` }; }
    case 'Agent': case 'Task': return { icon: 'users', text: `Delegating to ${agentLabel(i.subagent_type)}: ${clip(i.description, 40)}` };
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return { icon: 'list-checks', text: 'Updating the task list' };
    case 'Skill': return { icon: 'puzzle', text: `Using skill ${clip(i.skill, 30)}` };
    case 'AskUserQuestion': return { icon: 'help-circle', text: 'Asking you a question', wait: true };
    case 'ExitPlanMode': return { icon: 'help-circle', text: 'Waiting for plan approval', wait: true };
    case 'ToolSearch': return { icon: 'wrench', text: 'Loading more tools' };
    case 'Workflow': return { icon: 'users', text: 'Starting a multi-agent workflow' };
    case 'SendMessage': return { icon: 'message-square', text: 'Messaging another agent' };
    default:
      if (/^mcp__/.test(name)) { const parts = name.split('__'); return { icon: 'plug', text: `${clip(parts[1], 18)}: ${clip(parts.slice(2).join(' '), 30)}` }; }
      return { icon: 'wrench', text: `Using ${clip(name, 40)}` };
  }
}
function describeCodex(name, args, hide) {
  let a = args;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch (e) { /* custom tool: raw string */ } }
  const raw = typeof args === 'string' ? args : JSON.stringify(args || {});
  if (name === 'exec_command' || name === 'shell' || name === 'local_shell' || name === 'shell_command') {
    const cmd = a && (a.cmd || (Array.isArray(a.command) ? a.command.join(' ') : a.command));
    return { icon: 'terminal', text: hide ? 'Running a command' : `Running ${clip(cmd || name, 56)}` };
  }
  if (name === 'exec') {
    const m = /exec_command\(\{\s*cmd:\s*"((?:[^"\\]|\\.){1,120})/.exec(raw);
    return { icon: 'terminal', text: m && !hide ? `Running ${clip(m[1].replace(/\\"/g, '"'), 56)}` : 'Running a script' };
  }
  if (name === 'wait') return { icon: 'hourglass', text: 'Waiting for results' };
  if (name === 'apply_patch') { const m = /\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)/.exec(raw); return { icon: 'pencil', text: `Editing ${m ? base(m[1]) : 'a file'}` }; }
  if (name === 'view_image') return { icon: 'image', text: 'Viewing an image' };
  if (/search/i.test(name)) return { icon: 'globe', text: 'Web search' };
  return { icon: 'wrench', text: `Using ${clip(name, 40)}` };
}

// ---------- Tracker: อ่าน transcript แล้วสร้างสถานะ agent ----------
class Tracker {
  constructor(plugin) {
    this.p = plugin;
    // ตัวที่ทำเสร็จแล้ว (inactive): เก็บข้ามการเปิด-ปิดห้อง + บันทึกลง data.json
    this.inactive = new Map((plugin.settings.inactive || []).filter((h) => h && h.id && h.kind !== 'sub').map((h) => [h.id, h])); // v0.13.2: ล้าง subagent ที่ค้างจากรุ่นก่อน
    this.reset();
  }
  reset() {
    if (this.agents) for (const a of this.agents.values()) this.retire(a, Date.now()); // ล้างห้อง ⇒ ตัวที่นั่งอยู่ไปกลุ่ม inactive ก่อน (ถ้ายัง active สแกนรอบแรกจะดึงกลับเอง)
    this.files = new Map(); this.agents = new Map(); this.names = new Map(); this.titles = new Map(); this.titleCache = new Map(); this.titleScan = 0; this.titleFull = 0; this.titleOld = new Set(); this.feed = []; this.lastScan = 0; this.demo = null; }
  get s() { return this.p.settings; }
  home() { return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'); }

  tick() {
    const now = Date.now();
    if (now - this.lastScan > 3000) { this.lastScan = now; try { this.scan(now); } catch (e) { console.error('[Canopy] scan', e); } }
    for (const rec of this.files.values()) if (!rec.ignored) { try { this.pump(rec); } catch (e) { /* ไฟล์อาจถูกเขียนอยู่ */ } }
    if (this.demo) this.demoTick(now);
    this.linkCodex();
    this.sweep(now);
  }

  // ชื่อแท็บของ Claudian: <vault>/.claudian/sessions/conv-*.meta.json มี title + sessionId (Claude) / threadId (Codex)
  scanTitles(now) {
    if (now - this.titleScan < 10000) return;
    this.titleScan = now;
    const vault = this.p.app.vault.adapter.basePath || '';
    if (!vault) return;
    const dir = path.join(vault, '.claudian', 'sessions');
    let ents; try { ents = fs.readdirSync(dir); } catch (e) { return; }
    // ไล่ครบทุกไฟล์ทุก 2 นาที, รอบอื่นข้ามไฟล์ที่เก่าเกิน 24 ชม. ไปเลย (ไม่ต้อง stat ซ้ำเป็นพันไฟล์)
    const full = now - this.titleFull > 120000;
    if (full) { this.titleFull = now; this.titleOld.clear(); }
    for (const n of ents) {
      if (!n.endsWith('.meta.json') || this.titleOld.has(n)) continue;
      const f = path.join(dir, n);
      let st; try { st = fs.statSync(f); } catch (e) { continue; }
      if (now - st.mtimeMs > 86400000) { this.titleOld.add(n); continue; } // อ่านเฉพาะที่แตะภายใน 24 ชม.
      const c = this.titleCache.get(f);
      if (c && c.m === st.mtimeMs) continue;
      this.titleCache.set(f, { m: st.mtimeMs });
      // อ่านแค่หัวไฟล์ (ไฟล์เต็มอาจใหญ่หลาย MB)
      const buf = Buffer.alloc(Math.min(8192, st.size));
      try { const fd = fs.openSync(f, 'r'); try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); } } catch (e) { continue; }
      const head = buf.toString('utf8');
      const sid = /"sessionId"\s*:\s*"([^"]+)"/.exec(head);
      const tt = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head);
      if (sid && tt) { try { this.titles.set(sid[1], JSON.parse('"' + tt[1] + '"')); } catch (e) { /* skip */ } }
    }
  }
  titleOf(a) {
    if (!a) return '';
    if (a.kind === 'main') { const sid = a.id.slice(2); return this.titles.get(sid) || this.names.get(sid) || ''; }
    if (a.parent && this.agents.has(a.parent)) return this.titleOf(this.agents.get(a.parent));
    if (a.kind === 'codex') { const m = /([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl$/i.exec(a.id); return m ? (this.titles.get(m[1]) || '') : ''; }
    return '';
  }
  // custom agent: อ่านหัวไฟล์ .claude/agents/*.md ทุก 15 วิ (ของ vault ชนะของ user ตามลำดับของ Claude Code)
  scanAgentDefs(now) {
    if (now - (this.defScan || 0) < 15000) return;
    this.defScan = now;
    const vault = this.p.app.vault.adapter.basePath || '';
    const dirs = [path.join(this.home(), 'agents')];
    if (vault) dirs.push(path.join(vault, '.claude', 'agents'));
    if (!this.defCache) this.defCache = new Map();
    const next = new Map();
    for (const dir of dirs) {
      let ents; try { ents = fs.readdirSync(dir); } catch (e) { continue; }
      for (const n of ents) {
        if (!n.endsWith('.md')) continue;
        const f = path.join(dir, n);
        let st; try { st = fs.statSync(f); } catch (e) { continue; }
        let c = this.defCache.get(f);
        if (!c || c.m !== st.mtimeMs) {
          const buf = Buffer.alloc(Math.min(16384, st.size)); // frontmatter อยู่หัวไฟล์
          try { const fd = fs.openSync(f, 'r'); try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); } } catch (e) { continue; }
          c = { m: st.mtimeMs, def: parseAgentDef(buf.toString('utf8')) };
          this.defCache.set(f, c);
        }
        if (c.def) next.set(c.def.id, c.def);
      }
    }
    AGENT_DEFS.clear();
    for (const [k, v] of next) AGENT_DEFS.set(k, v);
  }
  scan(now) {
    this.scanTitles(now);
    this.scanAgentDefs(now);
    const win = this.s.activeMinutes * 60000;
    const proj = path.join(this.home(), 'projects');
    const vault = (this.p.app.vault.adapter.basePath || '').toLowerCase();
    let dirs = [];
    try { dirs = fs.readdirSync(proj, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (e) { dirs = []; }
    for (const d of dirs) {
      const dir = path.join(proj, d.name);
      let ents; try { ents = fs.readdirSync(dir); } catch (e) { continue; }
      for (const n of ents) {
        if (!n.endsWith('.jsonl') || n.startsWith('agent-')) continue;
        const file = path.join(dir, n);
        const sid = n.slice(0, -6);
        let st; try { st = fs.statSync(file); } catch (e) { continue; }
        const active = now - st.mtimeMs < win;
        if (active && !this.files.has(file)) this.addFile(file, 'main', { sid, st, vault });
        // subagent ของ session ที่ยัง active
        if (active || this.files.has(file)) {
          const sd = path.join(dir, sid, 'subagents');
          let subs; try { subs = fs.readdirSync(sd); } catch (e) { subs = []; }
          for (const s of subs) {
            if (!/^agent-.*\.jsonl$/.test(s)) continue;
            const sf = path.join(sd, s);
            const old = this.files.get(sf);
            if (old) {
              // ลุกไปแล้วแต่ไฟล์โตขึ้น (ทำงานต่อหลังงานเบื้องหลังเสร็จ / ถูกสั่งต่อ) ⇒ กลับมานั่ง
              if (old.dormant) { try { if (fs.statSync(sf).size > old.offset) { old.dormant = false; old.ignored = false; old.seen = false; } } catch (e) { /* skip */ } }
              continue;
            }
            this.addFile(sf, 'sub', { sid, mainFile: file, vault });
          }
        }
      }
    }
    if (this.s.showCodex) this.scanCodex(now, win);
    // ชื่อ session จาก ~/.claude/sessions/<pid>.json
    try {
      const sd = path.join(this.home(), 'sessions');
      for (const n of fs.readdirSync(sd)) {
        if (!/^\d+\.json$/.test(n)) continue;
        try { const j = JSON.parse(fs.readFileSync(path.join(sd, n), 'utf8')); if (j.sessionId && j.name) this.names.set(j.sessionId, j.name); } catch (e) { /* skip */ }
      }
    } catch (e) { /* no sessions dir */ }
  }

  scanCodex(now, win) {
    const root = path.join(os.homedir(), '.codex', 'sessions');
    for (const back of [0, 1]) {
      const d = new Date(now - back * 86400000);
      const dir = path.join(root, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
      let ents; try { ents = fs.readdirSync(dir); } catch (e) { continue; }
      for (const n of ents) {
        if (!/^rollout-.*\.jsonl$/.test(n)) continue;
        const file = path.join(dir, n);
        if (this.files.has(file)) continue;
        let st; try { st = fs.statSync(file); } catch (e) { continue; }
        if (now - st.mtimeMs < Math.min(win, 5 * 60000)) this.addFile(file, 'codex', { st });
      }
    }
  }

  addFile(file, kind, o) {
    let st = o.st; if (!st) { try { st = fs.statSync(file); } catch (e) { return; } }
    const rec = { file, kind, offset: 0, rest: Buffer.alloc(0), skipFirst: false, sid: o.sid, mainFile: o.mainFile };
    const now = Date.now();
    if (kind === 'sub') {
      const metaFile = file.replace(/\.jsonl$/, '.meta.json');
      try { rec.meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (e) { rec.meta = {}; }
      rec.metaFile = metaFile;
      // จบไปนานแล้ว ⇒ ไม่ต้องโชว์
      // finished ใน meta เชื่อไม่ได้ (หยุดรองานเบื้องหลังก็ขึ้น true) ⇒ อ่านท้ายไฟล์ตัดสินเอง ถ้าจบนานแล้ว sweep จะเอาออกทันที
      if (now - st.mtimeMs > 180000) { rec.ignored = true; rec.dormant = true; rec.offset = st.size; this.files.set(file, rec); return; }
      if (rec.mainFile && !this.files.has(rec.mainFile)) this.addFile(rec.mainFile, 'main', { sid: rec.sid, vault: o.vault });
    }
    const tailMax = kind === 'main' ? 384 * 1024 : 2 * 1024 * 1024;
    if (st.size > tailMax) { rec.offset = st.size - tailMax; rec.skipFirst = true; }
    rec.historic = true; // บรรทัดชุดแรกเป็นของเก่า ไม่ต้องลง feed
    this.files.set(file, rec);
    this.pump(rec);
    rec.historic = false;
  }

  pump(rec) {
    const st = fs.statSync(rec.file);
    if (st.size < rec.offset) { rec.offset = 0; rec.rest = Buffer.alloc(0); }
    if (st.size === rec.offset) return;
    const len = Math.min(st.size - rec.offset, 8 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(rec.file, 'r');
    try { fs.readSync(fd, buf, 0, len, rec.offset); } finally { fs.closeSync(fd); }
    rec.offset += len;
    const all = rec.rest.length ? Buffer.concat([rec.rest, buf]) : buf;
    const nl = all.lastIndexOf(10);
    if (nl < 0) { rec.rest = all; return; }
    rec.rest = Buffer.from(all.subarray(nl + 1));
    const lines = all.subarray(0, nl).toString('utf8').split('\n');
    if (rec.skipFirst) { lines.shift(); rec.skipFirst = false; }
    for (const l of lines) {
      if (!l || l.length < 2) continue;
      let j; try { j = JSON.parse(l); } catch (e) { continue; }
      if (rec.kind === 'codex') this.onCodex(rec, j);
      else { this.onClaude(rec, j); if (l.indexOf('<task-notification>') >= 0) this.onTaskNote(rec, j, l); }
    }
  }

  agentFor(rec, j) {
    let id;
    if (rec.kind === 'main') id = 'c:' + rec.sid;
    else if (rec.kind === 'sub') id = 's:' + base(rec.file).replace(/^agent-|\.jsonl$/g, '');
    else id = 'x:' + base(rec.file);
    let a = this.agents.get(id);
    if (a && a.leaving && (rec.kind === 'sub' || rec.kind === 'main') && !rec.historic) { a.leaving = 0; a.status = 'thinking'; a.doneAt = 0; a.version++; }
    if (!a) {
      const ts = (j && Date.parse(j.timestamp)) || Date.now();
      a = {
        id, kind: rec.kind, rec, name: 'Claude', role: '', desc: '', model: '', status: 'thinking',
        action: { icon: 'sparkles', text: 'Starting' }, actionAt: Date.now(), startTs: ts, lastTs: ts,
        pending: new Map(), parent: null, doneAt: 0, leaving: 0, cwd: '', seed: hash(id), version: 0,
      };
      if (rec.kind === 'sub') {
        const m = rec.meta || {};
        a.parent = 'c:' + rec.sid; a.name = prettyRole(m.agentType); a.role = m.agentType || '';
        a.desc = m.description || ''; a.model = m.model || ''; a.background = m.requestShape === 'background';
        a.builtIn = m.isBuiltIn; // false = custom agent (ป้าย ★)
      } else if (rec.kind === 'codex') { a.name = 'Codex'; }
      this.agents.set(id, a);
    }
    if (!a.leaving && this.inactive.has(id)) { this.inactive.delete(id); this.saveInactive(); }
    return a;
  }

  setAction(a, status, act, ts, rec) {
    if (a.status === 'done' || a.leaving) return;
    a.status = status;
    if (act && (act.text !== a.action.text || act.icon !== a.action.icon)) {
      a.action = act; a.actionAt = Date.now(); a.version++;
      if (status === 'working') a.lastWork = act;
      if (!rec || !rec.historic) {
        if (status === 'working' || status === 'waiting') {
          this.feed.unshift({ ts: ts || Date.now(), id: a.id, who: this.whoOf(a), text: act.text, icon: act.icon });
          if (this.feed.length > 40) this.feed.length = 40;
        }
      }
    }
  }

  // ชื่อในรายการล่าสุด: ใช้ชื่องาน (description) ของผู้ช่วย อ่านรู้เรื่องกว่าประเภท agent
  whoOf(a) {
    if (a.kind === 'main') return 'Claude';
    const b = badgeOf(a);
    if (b && b.kind === 'custom') return b.nick; // custom agent ⇒ ชื่อเล่น (Pandora, Athena, ...)
    return clip(a.desc || a.name || 'Helper', 20);
  }
  newTask(a) {
    const now = Date.now();
    if (now - (this.lastNewTask || 0) < 4000) return;
    this.lastNewTask = now;
    try { if (this.p.onNewTask) this.p.onNewTask(a); } catch (e) { console.warn('[Canopy] onNewTask', e); }
  }
  finish(a, ts, text) {
    if (a.status === 'done') return;
    const recent = Date.now() - (ts || Date.now()) < 30000;
    a.status = 'done'; a.action = { icon: 'check', text: text || 'Done, handing back' }; a.actionAt = Date.now(); a.version++;
    a.doneAt = recent ? Date.now() : Date.now() - 60000; // จบนานแล้ว ⇒ ให้ sweep เอาออกทันที
    if (recent) { this.feed.unshift({ ts: ts || Date.now(), id: a.id, who: this.whoOf(a), text: a.action.text, icon: 'check' }); if (this.feed.length > 40) this.feed.length = 40; }
  }

  onClaude(rec, j) {
    if (j.type !== 'assistant' && j.type !== 'user') return;
    const a = this.agentFor(rec, j);
    const ts = Date.parse(j.timestamp) || Date.now();
    if (j.cwd) a.cwd = j.cwd;
    a.lastTs = Math.max(a.lastTs, ts);
    const m = j.message || {};
    const hide = this.s.hideCommands;
    if (j.type === 'assistant') {
      if (m.model && m.model !== '<synthetic>') a.model = m.model;
      const blocks = Array.isArray(m.content) ? m.content : [];
      let sawTool = false;
      for (const b of blocks) {
        if (b.type === 'tool_use') {
          const act = describeTool(b.name, b.input, hide);
          a.pending.set(b.id, act);
          this.addRef(a, b.name, b.input, ts);
          // fork subagent: บรรทัดแรก ๆ ของ transcript เป็นสำเนาคำสั่ง Agent ของตัวหลักที่สร้าง fork นี้ (run_in_background) ⇒ ไม่ใช่งานเบื้องหลังของตัวเอง
          if (b.input && b.input.run_in_background === true && !(rec.meta && rec.meta.toolUseId === b.id)) this.addBg(a, b, ts);
          if (act.raw && /\bcodex(\.exe|\.cmd)?\s+(exec|e)\b/i.test(act.raw)) a.codexAt = Date.now();
          this.setAction(a, act.wait ? 'waiting' : 'working', act, ts, rec);
          sawTool = true;
        } else if (b.type === 'thinking' && !sawTool) {
          this.setAction(a, 'thinking', { icon: 'sparkles', text: 'Thinking' }, ts, rec);
        } else if (b.type === 'text' && b.text && !sawTool && m.stop_reason !== 'end_turn') {
          this.setAction(a, 'working', { icon: 'message-square', text: 'Writing the answer' }, ts, rec);
        }
      }
      if (m.stop_reason === 'end_turn' && !sawTool) {
        a.pending.clear();
        const nbg = this.bgCount(a);
        if (!nbg) this.clearRefs(a);
        if (a.kind === 'sub' && nbg > 0) this.setAction(a, 'waiting', { icon: 'hourglass', text: `Waiting on ${nbg} background job${nbg > 1 ? 's' : ''}` }, ts, rec);
        else if (a.kind === 'sub') this.finish(a, ts);
        else if (nbg > 0) this.setAction(a, 'waiting', { icon: 'hourglass', text: `Answered, ${nbg} background job${nbg > 1 ? 's' : ''} running` }, ts, rec);
        else this.setAction(a, 'waiting', { icon: 'message-square', text: 'Answered, waiting for you' }, ts, rec);
      }
    } else if (j.type === 'user') {
      const c = m.content;
      const txt = typeof c === 'string' ? c : (Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text || '').join(' ') : '');
      const cm = /<command-name>\/?([\w:.\-]+)<\/command-name>/.exec(txt);
      if (cm) this.addRef(a, 'Command', cm[1], ts);
      if (/^\s*\[SYSTEM NOTIFICATION|<task-notification>/.test(txt)) {
        // นับงานเบื้องหลังที่จบแล้วที่ onTaskNote (จับคู่ด้วย tool-use-id) ไม่ลบเลขที่นี่
        if (a.status === 'done' && !rec.historic) { a.status = 'thinking'; a.doneAt = 0; }
        this.setAction(a, 'thinking', { icon: 'bell', text: 'Background job done, reading result' }, ts, rec);
        return;
      }
      // กด Esc หยุดกลางคัน ⇒ ไม่ใช่งานใหม่
      if (/^\s*\[Request interrupted/.test(txt)) {
        a.pending.clear(); this.clearRefs(a);
        if (a.kind === 'sub') this.finish(a, ts, 'Stopped');
        else this.setAction(a, 'waiting', { icon: 'pause', text: 'Stopped, waiting for you' }, ts, rec);
        return;
      }
      if (Array.isArray(c)) {
        let had = false;
        for (const b of c) if (b && b.type === 'tool_result') { had = true; a.pending.delete(b.tool_use_id); }
        if (had) {
          if (a.pending.size === 0) this.setAction(a, 'thinking', { icon: 'sparkles', text: 'Reading results' }, ts, rec);
          else { const last = [...a.pending.values()].pop(); this.setAction(a, last.wait ? 'waiting' : 'working', last, ts, rec); }
        } else if (!j.isMeta && c.some((b) => b && b.type === 'text' && !/^<(command|local-command|system)/.test(b.text || ''))) {
          this.clearRefs(a);
          this.setAction(a, 'thinking', { icon: 'sparkles', text: a.kind === 'sub' ? 'Got the task, planning' : 'New task received' }, ts, rec); if (a.kind === 'main' && !rec.historic) this.newTask(a);
        }
      } else if (typeof c === 'string' && !j.isMeta && !/^<(command|local-command|system)/.test(c)) {
        this.clearRefs(a);
        this.setAction(a, 'thinking', { icon: 'sparkles', text: a.kind === 'sub' ? 'Got the task, planning' : 'New task received' }, ts, rec); if (a.kind === 'main' && !rec.historic) this.newTask(a);
      }
    }
  }

  // งานเบื้องหลัง (run_in_background): จำ tool_use id ไว้จนกว่าจะเจอ <task-notification> ที่มี id เดียวกัน (v0.15.1)
  // กันค้างตลอดไป: หมดอายุตาม timeout ของคำสั่ง (Bash default 30 นาที, สูงสุด 2 ชม.) + เผื่อ 2 นาที
  addBg(a, b, ts) {
    if (a.kind === 'main' && (b.name === 'Agent' || b.name === 'Task')) return; // subagent เบื้องหลังมีการ์ดของตัวเอง (hasKids) อยู่แล้ว
    if (!a.bgJobs) a.bgJobs = new Map();
    const t = Number(b.input && b.input.timeout);
    const shell = b.name === 'Bash' || b.name === 'PowerShell';
    const lim = shell ? Math.min(t > 0 ? t : 1800000, 7200000) : 7200000;
    a.bgJobs.set(b.id, (ts || Date.now()) + lim + 120000);
  }
  bgCount(a, now) {
    if (!a || !a.bgJobs) return 0;
    const t = now || Date.now();
    for (const [k, until] of a.bgJobs) if (t > until) a.bgJobs.delete(k);
    return a.bgJobs.size;
  }
  // <task-notification> มาได้หลายรูป (user, queue-operation, attachment queued_command) และบางงานไม่มีบรรทัด user เลย
  // ⇒ อ่าน tool-use-id จากบรรทัดดิบทุกชนิด แล้วลบงานนั้นออก
  onTaskNote(rec, j, line) {
    const id = rec.kind === 'main' ? 'c:' + rec.sid : 's:' + base(rec.file).replace(/^agent-|\.jsonl$/g, '');
    const a = this.agents.get(id);
    if (!a || !a.bgJobs || !a.bgJobs.size) return;
    const re = /<tool-use-id>\s*(toolu_[A-Za-z0-9_-]+)\s*<\/tool-use-id>/g;
    let m, hit = false;
    while ((m = re.exec(line))) if (a.bgJobs.delete(m[1])) hit = true;
    if (!hit) return;
    const ts = Date.parse(j.timestamp) || 0;
    if (ts) a.lastTs = Math.max(a.lastTs, ts);
    if (a.status === 'waiting' && a.pending.size === 0 && this.bgCount(a) === 0) {
      if (a.kind === 'main') this.setAction(a, 'waiting', { icon: 'bell', text: 'Background job done' }, ts, rec);
      else this.setAction(a, 'thinking', { icon: 'bell', text: 'Background job done, reading result' }, ts, rec);
    }
  }

  onCodex(rec, j) {
    const p = j.payload || {};
    const a = this.agentFor(rec, j);
    const ts = Date.parse(j.timestamp) || Date.now();
    a.lastTs = Math.max(a.lastTs, ts);
    const hide = this.s.hideCommands;
    if (j.type === 'session_meta' && p.cwd) a.cwd = p.cwd;
    if (j.type === 'turn_context') { if (p.cwd) a.cwd = p.cwd; if (p.model) a.model = p.model; }
    if (j.type === 'event_msg') {
      if (p.type === 'thread_settings_applied' && p.thread_settings && p.thread_settings.model) a.model = p.thread_settings.model;
      else if (p.type === 'task_started') { this.clearRefs(a); if (a.status === 'done') { a.status = 'thinking'; a.doneAt = 0; } this.setAction(a, 'thinking', { icon: 'play', text: 'Got the task, starting' }, ts, rec); }
      else if (p.type === 'task_complete') this.finish(a, ts, 'Done, handing back');
      else if (p.type === 'agent_reasoning') this.setAction(a, 'thinking', { icon: 'sparkles', text: 'Thinking' }, ts, rec);
    }
    if (j.type === 'response_item') {
      if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        this.addRef(a, 'codex', p.arguments != null ? p.arguments : (p.input != null ? p.input : p.action), ts);
        this.setAction(a, 'working', describeCodex(p.name || 'shell', p.arguments != null ? p.arguments : (p.input != null ? p.input : p.action), hide), ts, rec);
      } else if (/_output$/.test(p.type || '')) {
        this.setAction(a, 'thinking', { icon: 'sparkles', text: 'Reading results' }, ts, rec);
      } else if (p.type === 'reasoning') {
        this.setAction(a, 'thinking', { icon: 'sparkles', text: 'Thinking' }, ts, rec);
      } else if (p.type === 'message' && p.role === 'assistant') {
        this.setAction(a, 'working', { icon: 'message-square', text: 'Writing the summary' }, ts, rec);
      }
    }
  }

  // ---------- workflow (v0.17.0): ใช้ index ของ plugin Canopy AI Workflow Editor ถ้าลงไว้ ----------
  // agent "ใช้ workflow" = ในงาน (turn) นี้อ่านไฟล์ที่มี block canopy-workflow (Read / cat ผ่าน Bash / PowerShell / Codex)
  // หรือเรียก slash command / skill ที่ไฟล์ command มี flow, จำแค่ข้อความ ref ไว้ แล้วจับคู่ตอนวาด (index อาจมาทีหลังตอนเปิด Obsidian)
  addRef(a, name, input, ts) {
    let r = '';
    const i = input || {};
    if (name === 'Read' || name === 'NotebookRead') r = i.file_path || i.notebook_path || '';
    else if (name === 'Bash' || name === 'PowerShell') r = i.command || '';
    else if (name === 'Skill') r = i.skill ? 'cmd:' + String(i.skill).replace(/^\//, '') : '';
    else if (name === 'Command') r = 'cmd:' + String(input || '');
    else if (name === 'codex') r = typeof input === 'string' ? input : (() => { try { return JSON.stringify(input); } catch (e) { return ''; } })();
    if (!r) return;
    r = String(r).replace(/\\\\/g, '/').replace(/\\/g, '/').toLowerCase();
    if (!a.refs) a.refs = [];
    a.refs.push({ r, ts: ts || Date.now() });
    if (a.refs.length > 80) a.refs.shift();
    a.refsVer = (a.refsVer || 0) + 1;
  }
  clearRefs(a) { if (a.refs && a.refs.length) { a.refs = []; a.refsVer = (a.refsVer || 0) + 1; } }
  wfPlugin() { const ps = this.p.app.plugins && this.p.app.plugins.plugins; return (ps && ps['canopy-workflow-editor']) || null; }
  wfList() {
    if (this.s.showWorkflows === false) return null;
    const pl = this.wfPlugin();
    if (!pl) return null;
    if (!pl.index) {
      // ยังไม่ได้สแกน ⇒ ขอให้ plugin นั้นสแกน (อ่านอย่างเดียว) ไม่เกินนาทีละครั้ง
      if (typeof pl.scan === 'function' && Date.now() - (this.wfAsk || 0) > 60000) { this.wfAsk = Date.now(); try { pl.scan().catch(() => {}); } catch (e) { /* skip */ } }
      return null;
    }
    if (pl.index !== this.wfRef) {
      this.wfRef = pl.index; this.wfVer = (this.wfVer || 0) + 1;
      this.wfItems = (pl.index.items || []).filter((it) => it.group !== 'core').map((it) => ({
        path: it.path, key: String(it.path).toLowerCase(), title: it.title || base(it.path),
        cmd: it.group === 'commands' ? base(it.path).replace(/\.md$/i, '').toLowerCase() : '',
        flows: (it.flows || []).filter((f) => f.id && !f.error).map((f) => ({ id: f.id, name: f.name || f.id })),
      })).filter((x) => x.flows.length);
    }
    return this.wfItems;
  }
  flowsOf(a) {
    if (a.demoFlows) return a.demoFlows;
    if (!a.refs || !a.refs.length || a.leaving) return [];
    const list = this.wfList(); if (!list || !list.length) return [];
    const ck = a.refsVer + '|' + this.wfVer;
    if (a.wfCache && a.wfCache.k === ck) return a.wfCache.v;
    const hit = new Map();
    for (const { r, ts } of a.refs) {
      for (const it of list) {
        if (r.indexOf(it.key) < 0 && !(it.cmd && r === 'cmd:' + it.cmd)) continue;
        for (const f of it.flows) {
          const k = it.path + '#' + f.id, prev = hit.get(k);
          if (!prev) hit.set(k, { key: k, path: it.path, title: it.title, id: f.id, name: f.name, ts });
          else prev.ts = Math.max(prev.ts, ts);
        }
      }
    }
    const v = [...hit.values()].sort((x, y) => y.ts - x.ts).slice(0, 4);
    a.wfCache = { k: ck, v };
    return v;
  }

  // Codex ที่ Claude สั่งรันผ่าน Bash (codex exec) ⇒ ผูกเป็น helper ของ Claude ตัวนั้น
  linkCodex() {
    for (const a of this.agents.values()) {
      if (a.kind !== 'codex' || a.parent) continue;
      for (const m of this.agents.values()) {
        if (m.kind !== 'main' || m.leaving) continue;
        // สั่ง codex exec ค้างอยู่ หรือเพิ่งสั่งไปภายใน 15 นาที (กรณีรันแบบ background)
        const hit = [...m.pending.values()].some((x) => x.raw && /\bcodex(\.exe|\.cmd)?\s+(exec|e)\b/i.test(x.raw)) || (m.codexAt && Date.now() - m.codexAt < 15 * 60000);
        if (hit) { a.parent = m.id; a.linkedAt = Date.now(); break; }
      }
    }
  }

  sweep(now) {
    const win = this.s.activeMinutes * 60000;
    for (const a of this.agents.values()) {
      if (a.leaving) { if (now - a.leaving > 900) { this.retire(a, now); this.agents.delete(a.id); } continue; }
      // อัปเดต meta ของ subagent (finished)
      if (a.kind === 'sub' && a.status !== 'done' && a.rec.metaFile && now - (a.metaCheck || 0) > 2500) {
        a.metaCheck = now;
        try { const m = JSON.parse(fs.readFileSync(a.rec.metaFile, 'utf8')); if (m.finished && !(this.bgCount(a, now) > 0)) this.finish(a, now); } catch (e) { /* skip */ }
      }
      if (a.kind === 'sub') {
        if (a.status === 'done' && now - a.doneAt > 4200) a.leaving = now;
        else if (a.status !== 'done' && now - a.lastTs > 240000 && !(this.bgCount(a, now) > 0)) a.leaving = now;
      } else if (a.kind === 'codex') {
        if (a.status === 'done' && now - a.doneAt > 6000) a.leaving = now;
        else if (now - a.lastTs > 5 * 60000) a.leaving = now;
      } else if (a.kind === 'main') {
        // มีงานเบื้องหลัง (เช่น Bash run_in_background ที่ upload อยู่) ⇒ ยังนับว่า active เหมือนมีผู้ช่วย (v0.15.1)
        const hasKids = [...this.agents.values()].some((k) => k.parent === a.id && !k.leaving) || this.bgCount(a, now) > 0;
        if (!hasKids && now - a.lastTs > win) a.leaving = now;
      } else if (a.kind === 'demo') {
        if (a.status === 'done' && now - a.doneAt > 4200) a.leaving = now;
      }
    }
    // session ที่ว่างแล้ว (ตอบจบ ไม่มีผู้ช่วย เงียบเกิน 15 วิ) ⇒ เก็บไว้แค่ตัวที่จบล่าสุด
    const keep = Math.max(0, this.s.keepIdleLeads == null ? 0 : this.s.keepIdleLeads);
    const idle = [...this.agents.values()].filter((a) => {
      if (a.kind !== 'main' || a.leaving) return false;
      if ([...this.agents.values()].some((k) => k.parent === a.id && !k.leaving)) return false;
      if (this.bgCount(a, now) > 0) return false; // งานเบื้องหลังยังรันอยู่ ⇒ ยังไม่ว่าง
      const quiet = now - a.lastTs;
      if (a.status === 'waiting' || a.status === 'done') return a.pending.size === 0 && quiet > 5000; // ถามคำถาม / รออนุมัติ plan (tool ค้าง) ยังไม่นับว่าว่าง
      return a.pending.size === 0 && quiet > 180000; // ค้างกลางทาง (ปิดแท็บไปแล้ว)
    }).sort((x, y) => y.lastTs - x.lastTs);
    for (const a of idle.slice(keep)) a.leaving = now;
    // file record ที่ไม่มี agent แล้ว และเงียบนาน ⇒ เลิกติดตาม
    for (const [f, rec] of this.files) {
      if (rec.ignored) continue;
      if (rec.kind !== 'main') {
        const id = rec.kind === 'sub' ? 's:' + base(f).replace(/^agent-|\.jsonl$/g, '') : 'x:' + base(f);
        if (!this.agents.has(id) && rec.seen) { rec.ignored = true; rec.dormant = rec.kind === 'sub'; }
        if (this.agents.has(id)) rec.seen = true;
      }
    }
  }

  // ---------- inactive: ตัวที่ทำเสร็จแล้ว โชว์จาง ๆ ท้ายห้อง เรียงตัวที่ทำล่าสุดก่อน ----------
  inactiveMax() { const v = this.s.inactiveMax; return Math.max(0, v == null ? 8 : v); }
  retire(a, now) {
    if (!a || !a.id || /^demo/.test(a.kind) || a.id.startsWith('d:')) return;
    if (a.kind === 'sub' || a.parent) return; // กลุ่ม Idle โชว์แค่ agent หลัก, ผู้ช่วย (subagent / Codex ที่ Claude สั่ง) ไม่เก็บ (v0.13.2 เจ้าของสั่ง)
    if (!this.inactiveMax()) return;
    const w = a.lastWork || a.action || {};
    this.inactive.set(a.id, {
      id: a.id, kind: a.kind, name: a.name, desc: a.desc, model: a.model, seed: a.seed, hair: a.hair, cwd: a.cwd,
      title: this.titleOf(a), icon: w.icon || 'check', text: w.text || 'Done', startTs: a.startTs, lastTs: a.lastTs || now,
    });
    this.trimInactive();
    this.saveInactive();
  }
  trimInactive() {
    const keep = Math.max(this.inactiveMax(), 0);
    const list = [...this.inactive.values()].sort((x, y) => y.lastTs - x.lastTs);
    for (const h of list.slice(keep)) this.inactive.delete(h.id);
  }
  inactiveList() {
    const max = this.inactiveMax();
    if (!max) return [];
    return [...this.inactive.values()].filter((h) => !this.agents.has(h.id)).sort((x, y) => y.lastTs - x.lastTs).slice(0, max);
  }
  clearInactive() { this.inactive.clear(); this.saveInactive(); }
  saveInactive() {
    clearTimeout(this.saveInT);
    this.saveInT = setTimeout(() => { this.p.settings.inactive = [...this.inactive.values()]; this.p.saveSettings(); }, 2500);
  }

  // ---------- demo ----------
  startDemo() {
    const now = Date.now();
    const L = (o) => Object.assign({ kind: 'demo', pending: new Map(), status: 'thinking', action: { icon: 'sparkles', text: 'Thinking' }, actionAt: now, startTs: now, lastTs: now, doneAt: 0, leaving: 0, version: 0, cwd: '' }, o);
    const lead = L({ id: 'd:lead', name: 'Claude', model: 'claude-opus-5-5', desc: 'demo, ship a landing page', seed: 11 });
    this.agents.set(lead.id, lead);
    const helpers = [
      { id: 'd:h1', name: 'Explore', model: 'claude-haiku-5-5', desc: 'Find the existing components', at: 3, end: 20, steps: [['folder-search', 'Finding src/**/*.tsx'], ['book-open', 'Reading Hero.tsx'], ['search', 'Searching "pricing"'], ['book-open', 'Reading design-notes.md']] },
      { id: 'd:h2', name: 'General', model: 'claude-sonnet-5', desc: 'Build the pricing section', at: 5, end: 30, steps: [['book-open', 'Reading pricing.md'], ['pencil', 'Editing Pricing.tsx'], ['terminal', 'Running npm test'], ['terminal', 'Checking the build']] },
      { id: 'd:h3', name: 'Plan', model: 'claude-opus-5-5', desc: 'Outline the page sections', at: 7, end: 36, steps: [['sparkles', 'Thinking'], ['list-checks', 'Updating the task list'], ['file-plus', 'Writing outline.md'], ['sparkles', 'Reviewing the outline']] },
      { id: 'd:h4', name: 'Codex', kindDemo: 'codex', model: 'gpt-6.2-sol', desc: 'Render the hero illustration', at: 9, end: 44, steps: [['terminal', 'Running python render.py'], ['image', 'Viewing hero.png'], ['pencil', 'Editing render.py'], ['hourglass', 'Waiting for results']] },
      { id: 'd:h5', name: 'Tester', model: 'claude-sonnet-5', desc: 'Run the test suite', badge: { kind: 'custom', nick: 'Pandora', role: 'Tester', color: AGENT_COLORS.green }, at: 32, end: 50, steps: [['terminal', 'Running npm test'], ['book-open', 'Reading test output'], ['terminal', 'Running npm run lint'], ['list-checks', 'Writing the test report']] },
    ];
    this.demo = { t0: now, lead, helpers, spawned: new Set(), leadSteps: [[0, 'thinking', 'sparkles', 'New task received'], [2, 'working', 'book-open', 'Reading brief.md'], [3, 'working', 'users', 'Delegating to Explore: find the components'], [5, 'working', 'users', 'Delegating to General: build pricing'], [7, 'working', 'users', 'Delegating to Plan: outline the page'], [9, 'working', 'terminal', 'Asking Codex to render the hero image'], [12, 'waiting', 'hourglass', 'Waiting on the team'], [31, 'working', 'users', 'Delegating to Pandora (Tester): run the tests'], [33, 'waiting', 'hourglass', 'Waiting on the team'], [51, 'working', 'pencil', 'Merging results into index.html'], [55, 'waiting', 'message-square', 'Answered, waiting for you']] };
  }
  demoTick(now) {
    const d = this.demo; const t = (now - d.t0) / 1000;
    let cur = null; for (const s of d.leadSteps) if (t >= s[0]) cur = s;
    if (cur) this.setAction(d.lead, cur[1], { icon: cur[2], text: cur[3] }, now, null);
    d.lead.lastTs = now;
    d.lead.demoFlows = t >= 31 && t < 51 ? [{ key: 'demo#test-before-commit', path: 'rules/test-before-commit.md', title: 'test-before-commit', id: 'test-before-commit', name: 'Test before commit', ts: d.t0 + 31000 }] : null;
    for (const h of d.helpers) {
      if (t >= h.at && !d.spawned.has(h.id)) {
        d.spawned.add(h.id);
        this.agents.set(h.id, { id: h.id, kind: h.kindDemo === 'codex' ? 'demo-codex' : 'demo', name: h.name, model: h.model, desc: h.desc, demoBadge: h.badge || null, parent: d.lead.id, pending: new Map(), status: 'thinking', action: { icon: 'sparkles', text: 'Got the task, planning' }, actionAt: now, startTs: now, lastTs: now, doneAt: 0, leaving: 0, version: 0, seed: hash(h.id), cwd: '' });
      }
      const a = this.agents.get(h.id); if (!a || a.leaving) continue;
      a.lastTs = now;
      if (t >= h.end) { if (a.status !== 'done') this.finish(a, now, 'Done, handing back'); if (now - a.doneAt > 4200) a.leaving = now; continue; }
      const span = (h.end - h.at - 2) / h.steps.length;
      const k = Math.floor((t - h.at - 2) / span);
      if (t - h.at < 2) continue;
      const st = h.steps[Math.min(h.steps.length - 1, Math.max(0, k))];
      this.setAction(a, st[0] === 'sparkles' ? 'thinking' : 'working', { icon: st[0], text: st[1] }, now, null);
    }
    if (t > 60) { for (const id of ['d:lead', ...d.helpers.map((h) => h.id)]) { const a = this.agents.get(id); if (a && !a.leaving) a.leaving = now; } this.demo = null; }
  }
}

// ---------- รูปคนนั่งโต๊ะ (SVG) ----------
// ---------- คน (ผู้หญิงทั้งหมด ทรงผม 8 แบบ) ----------
const HAIR_STYLES = 8;
const BANGS = 'M55 39 C54 26 61 21 70 21 C79 21 86 26 85 39 C83.5 37 82 36 80.5 35.6 C79 37 77 37.6 75 36.7 C73 37.8 67 37.8 65 36.7 C63 37.6 61 37 59.5 35.6 C58 36 56.5 37 55 39 Z';
function hairParts(style, hair, acc) {
  const f = (d, cls) => `<path${cls ? ` class="${cls}"` : ''} d="${d}" fill="${hair}"/>`;
  const sideL = 'M55.5 36 C53.5 44 54.5 52 57.5 58 L59.5 57 C57.5 50 57.5 43 58.5 37 Z';
  const sideR = 'M84.5 36 C86.5 44 85.5 52 82.5 58 L80.5 57 C82.5 50 82.5 43 81.5 37 Z';
  switch (style) {
    case 0: // ผมยาวตรง หน้าม้า
      return { back: f('M53 38 C52 24 61 19 70 19 C79 19 88 24 87 38 L89 67 C83 70 76 69 72 67 L68 67 C64 69 57 70 51 67 Z'),
        front: f(BANGS) + f(sideL) + f(sideR) };
    case 1: // บ็อบ ผมปัดข้าง
      return { back: f('M53 40 C52 25 61 19 70 19 C79 19 88 25 87 40 C88 47 87 53 84 57 L56 57 C53 53 52 47 53 40 Z'),
        front: f('M55 41 C54 26 62 20 71 20 C80 20 87 27 85 41 C84 37 82 34.5 80 33.6 C75 35.6 68 37 61 37.4 C58.5 37.6 56.5 39 55 41 Z')
          + f('M55 38 C54 46 55 52 58 57 L61 57 C58 50 58 44 59 38 Z') + f('M85 38 C86 46 85 52 82 57 L79 57 C82 50 82 44 81 38 Z') };
    case 2: // หางม้า
      return { back: f('M82 29 C96 29 100 44 97 59 C95 65 90 67 88 63 C92 52 90 41 81 35 Z', 'ar-tail ar-tail-r')
          + f('M54 40 C52 25 61 19 70 19 C79 19 88 25 86 40 Z'),
        front: f('M55 40 C54 25 62 20 70 20 C78 20 86 25 85 40 C83.5 38.6 82 37.7 79 37.4 C72 37 65 35.6 60 33.8 C58 34.8 56 37 55 40 Z')
          + `<circle cx="83.5" cy="30.5" r="2.6" fill="${acc}"/>` };
    case 3: // มวยผมบนหัว + ปิ่น
      return { back: `<circle cx="70" cy="19" r="7.5" fill="${hair}"/><path d="M61 15.5 L79 22.5" stroke="${acc}" stroke-width="1.6" stroke-linecap="round"/>`
          + f('M54 40 C52 25 61 20 70 20 C79 20 88 25 86 40 Z'),
        front: f('M55 38.5 C54 26 61 22 70 22 C79 22 86 26 85 38.5 C83 36 80.5 35 77.5 35.4 C74.5 36.6 72 36.4 70 35.2 C68 36.4 65.5 36.6 62.5 35.4 C59.5 35 57 36 55 38.5 Z')
          + f('M56 38 C55 44 56 49 58 52 L59.5 51.5 C58 47 58 43 58.5 38 Z') + f('M84 38 C85 44 84 49 82 52 L80.5 51.5 C82 47 82 43 81.5 38 Z') };
    case 4: // แกละสองข้าง
      return { back: f('M57 30 C45 32 42 47 45 61 C46 65 50 66 51 62 C49 51 50 41 58 35 Z', 'ar-tail ar-tail-l')
          + f('M83 30 C95 32 98 47 95 61 C94 65 90 66 89 62 C91 51 90 41 82 35 Z', 'ar-tail ar-tail-r')
          + f('M54 40 C52 25 61 19 70 19 C79 19 88 25 86 40 Z'),
        front: f(BANGS) + `<circle cx="56.5" cy="31.5" r="2.5" fill="${acc}"/><circle cx="83.5" cy="31.5" r="2.5" fill="${acc}"/>` };
    case 5: // ผมยาวลอน แสกข้าง + กิ๊บ
      return { back: f('M53 38 C51 24 61 19 70 19 C80 19 89 25 87 38 C90 46 86 52 90 58 C87 64 81 66 76 64 L64 64 C59 66 53 64 50 58 C54 52 50 46 53 38 Z'),
        front: f('M55 42 C53 27 61 20 70 20 C80 20 87 26 85 40 C84 37.5 82.5 35.8 80 35 C76 34.4 70 34.6 64.5 36 C60.5 37 57 39 55 42 Z')
          + f('M55 40 C53 47 55 53 57 57 L59 56 C57 51 57 46 58 41 Z')
          + `<rect x="77" y="27.5" width="6" height="2.6" rx="1.3" fill="${acc}" transform="rotate(-22 80 29)"/>` };
    case 6: // ผมสั้นซอย + ที่คาดผม
      return { back: f('M54 40 C52 25 61 19 70 19 C79 19 88 25 86 40 C86 44 85 47 84 49 L56 49 C55 47 54 44 54 40 Z'),
        front: f('M55 39.5 C54 25 62 20 70 20 C79 20 86 25 85 39.5 C83.5 37 81.5 35.6 79.5 35.2 L77.5 37.6 L74.5 34.6 L71.5 37.8 L68.5 34.6 L65.5 37.8 L62.5 34.8 C59.5 35.2 57 37 55 39.5 Z')
          + `<path d="M56 30 C60 21.5 80 21.5 84 30" stroke="${acc}" stroke-width="2.4" fill="none" stroke-linecap="round"/>` };
    default: // เปียข้างพาดไหล่
      return { back: f('M53 38 C52 24 61 19 70 19 C79 19 88 24 87 38 L88 56 L52 56 Z'),
        front: f(BANGS) + f(sideR)
          + `<g class="ar-braid">${[0, 1, 2, 3, 4].map((i) => `<ellipse cx="${57.5 - i * 0.9}" cy="${49 + i * 5.2}" rx="3.6" ry="3.1" fill="${hair}"/>`).join('')}</g>`
          + `<circle cx="53.6" cy="74.5" r="1.9" fill="${acc}"/>` };
  }
}

function personSVG(a, lead) {
  const st = modelStyle(a.model, a.kind === 'demo-codex' ? 'codex' : a.kind);
  const skin = SKINS[a.seed % SKINS.length];
  const hair = HAIRS[(a.seed >>> 3) % HAIRS.length];
  const style = a.hair != null ? a.hair : (a.seed >>> 7) % HAIR_STYLES;
  const hp = hairParts(style, hair, st.accent);
  const plant = lead ? '<g class="ar-plant"><path d="M22 90 L19 79 L31 79 L28 90 Z" fill="#E7E2DA"/><path d="M25 79 C20 70 17 66 18 60 C23 64 25 70 25 79 Z" fill="#9CC5A1"/><path d="M25 79 C27 69 31 64 35 62 C35 69 30 74 25 79 Z" fill="#B4D6B4"/><path d="M25 79 C24 72 25 66 27 61 C29 67 28 73 25 79 Z" fill="#86B88D"/></g>' : '';
  return `
<svg viewBox="0 0 140 112" class="ar-svg" style="--c:${st.accent}">
  <ellipse cx="70" cy="105" rx="56" ry="6.5" fill="rgba(25,32,56,0.07)"/>
  <ellipse class="ar-spot" cx="70" cy="100" rx="62" ry="12" fill="${st.accent}"/>
  <rect x="45" y="31" width="50" height="56" rx="15" fill="#ECEEF3"/>
  <g class="ar-jump">
    <g class="ar-hd ar-hd-back">${hp.back}</g>
    <g class="ar-person">
      <path d="M40 94 C40 72 52 62 70 62 C88 62 100 72 100 94 Z" fill="${st.shirt}"/>
      <path d="M62 62.5 C64 68 76 68 78 62.5 Z" fill="rgba(255,255,255,0.4)"/>
      <rect x="66" y="50" width="8" height="13" rx="4" fill="${skin}" style="filter:brightness(0.93)"/>
    </g>
    <g class="ar-hd">
      <circle cx="70" cy="40" r="14.5" fill="${skin}"/>
      <g class="ar-eyes">
        <ellipse cx="64.5" cy="42" rx="1.75" ry="2.2" fill="#2A2730"/><ellipse cx="75.5" cy="42" rx="1.75" ry="2.2" fill="#2A2730"/>
        <circle cx="65.1" cy="41.2" r="0.6" fill="#fff"/><circle cx="76.1" cy="41.2" r="0.6" fill="#fff"/>
        <path d="M62.6 40.6 L61.3 39.6" stroke="#2A2730" stroke-width="0.9" stroke-linecap="round"/>
        <path d="M77.4 40.6 L78.7 39.6" stroke="#2A2730" stroke-width="0.9" stroke-linecap="round"/>
      </g>
      <circle cx="61" cy="46.5" r="2.7" fill="#F29A9A" opacity="0.35"/><circle cx="79" cy="46.5" r="2.7" fill="#F29A9A" opacity="0.35"/>
      <path class="ar-mouth" d="M67.6 48 Q70 49.9 72.4 48" stroke="#D2707C" stroke-width="1.2" fill="none" stroke-linecap="round"/>
      ${hp.front}
      <circle class="ar-glow" cx="70" cy="44" r="19" fill="${st.accent}"/>
      <path class="ar-sweat" d="M87.5 33 C89.6 36.2 89.9 38 87.5 38.6 C85.1 38 85.4 36.2 87.5 33 Z" fill="#9FD3F2" stroke="#7FBDE3" stroke-width="0.5"/>
    </g>
  </g>
  <g class="ar-marks" stroke="${st.accent}" stroke-width="1.6" stroke-linecap="round">
    <path d="M93 22 L97 18"/><path d="M95.5 27 L101 25.5"/><path d="M89 18.5 L90.5 13.5"/>
  </g>
  <g class="ar-excl"><circle cx="70" cy="8" r="6.5" fill="${st.accent}"/><path d="M70 4.6 L70 8.6" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/><circle cx="70" cy="11" r="1.05" fill="#fff"/></g>
  <g class="ar-laptop">
    <rect x="49" y="66" width="42" height="27" rx="3.5" fill="#E2E5EB" stroke="#D2D6DE" stroke-width="0.8"/>
    <circle class="ar-led" cx="70" cy="79.5" r="2.6" fill="${st.accent}"/>
  </g>
  <g class="ar-papers"><rect class="ar-paper ar-paper-1" x="92" y="78" width="7" height="9" rx="1" fill="#fff" stroke="#D8DBE2" stroke-width="0.7"/><rect class="ar-paper ar-paper-2" x="38" y="80" width="7" height="9" rx="1" fill="#fff" stroke="#D8DBE2" stroke-width="0.7"/></g>
  <rect x="12" y="90" width="116" height="8" rx="4" fill="#F5F6F9" stroke="#E2E5EB" stroke-width="0.8"/>
  <rect x="20" y="97.5" width="100" height="6" rx="3" fill="#EDEFF3"/>
  <ellipse class="ar-hand ar-hand-l" cx="47" cy="91" rx="4.6" ry="3.2" fill="${skin}"/>
  <ellipse class="ar-hand ar-hand-r" cx="93" cy="91" rx="4.6" ry="3.2" fill="${skin}"/>
  <g class="ar-mug"><rect x="109" y="80" width="9" height="10" rx="2" fill="#FFFFFF" stroke="#D8DBE2" stroke-width="0.9"/><path d="M118 82.5 C121.5 82.5 121.5 87.5 118 87.5" stroke="#D8DBE2" stroke-width="0.9" fill="none"/>
    <path class="ar-steam ar-steam-1" d="M112 77 C110 74 114 72 112 69" stroke="#C9CDD6" stroke-width="1" fill="none" stroke-linecap="round"/>
    <path class="ar-steam ar-steam-2" d="M115.5 77 C113.5 74 117.5 72 115.5 69" stroke="#C9CDD6" stroke-width="1" fill="none" stroke-linecap="round"/></g>
  ${plant}
  <g class="ar-badge"><circle cx="118" cy="30" r="9" fill="#2FAE6E"/><path d="M113.8 30.2 L116.9 33.2 L122.3 27.3" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>
</svg>`;
}

// ---------- หน้าต่างลอย ----------
const SZ = {
  lead: { fig: 108, maxW: 320, h: 90 },
  help: { fig: 84, minW: 186, maxW: 270, h: 72 },
  idle: { fig: 62, minW: 200, maxW: 250, h: 54 }, // v0.16.0 กลุ่ม Idle: การ์ดเล็ก เรียงเป็นตาราง
  wf: { tile: 30, minW: 180, maxW: 250, h: 44 }, // v0.17.0 การ์ด workflow (ไอคอน + ชื่อ flow)
  gap: 6,
};
const figH = (sz) => Math.round(sz.fig * 0.8);

class Room {
  constructor(plugin) {
    this.p = plugin; this.el = null; this.mode = null; this.view = null; this.pill = null;
    this.nodes = new Map(); this.wires = new Map(); this.drag = null;
    plugin.registerDomEvent(document, 'mousemove', (e) => this.onMove(e));
    plugin.registerDomEvent(document, 'mouseup', () => this.onUp());
  }
  get isOpen() { return !!this.el; }

  // ---- popup ลอย ----
  openPopup() {
    if (this.el && this.mode === 'popup') { this.setCollapsed(false); return; }
    this.unmount();
    const st = this.p.settings, s = st.win, M = 8;
    const W = Math.min(s.w || 500, window.innerWidth - 2 * M);
    const H = st.popupFullHeight ? window.innerHeight - 2 * M : Math.min(s.h || 600, window.innerHeight - 2 * M);
    const x = s.x == null ? window.innerWidth - W - 16 : Math.min(Math.max(0, s.x), window.innerWidth - Math.min(W, 120));
    const y = st.popupFullHeight ? M : (s.y == null ? window.innerHeight - H - 40 : Math.min(Math.max(0, s.y), window.innerHeight - 60));
    const w = document.body.createDiv({ cls: 'ar-root ar-window' });
    w.style.width = W + 'px'; w.style.height = H + 'px'; w.style.left = x + 'px'; w.style.top = y + 'px';
    this.mount(w, 'popup');
    this.pill = document.body.createDiv({ cls: 'ar-pill' });
    this.pill.onclick = () => this.setCollapsed(false);
    this.head.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      this.drag = { sx: e.clientX, sy: e.clientY, ox: w.offsetLeft, oy: w.offsetTop };
      w.addClass('is-dragging'); e.preventDefault();
    });
    this.setCollapsed(!!s.collapsed, true);
  }

  // ---- แผงซ้าย / ขวา / แท็บกลาง ----
  mountView(view, mode) {
    this.unmount();
    view.contentEl.empty();
    view.contentEl.addClass('ar-view-host');
    const root = view.contentEl.createDiv({ cls: 'ar-root ar-panel' });
    this.view = view;
    this.mount(root, mode);
  }
  unmountView(view) { if (this.view === view) this.unmount(); }

  mount(root, mode) {
    this.el = root; this.mode = mode;
    const head = root.createDiv({ cls: 'ar-head' });
    this.head = head;
    const title = head.createDiv({ cls: 'ar-title' });
    title.createSpan({ cls: 'ar-live' });
    title.createSpan({ cls: 'ar-title-text', text: 'Canopy Agent Team' });
    this.stats = head.createDiv({ cls: 'ar-stats' });
    const acts = head.createDiv({ cls: 'ar-actions' });
    const btn = (icon, tip, fn) => { const b = acts.createEl('button', { cls: 'ar-btn', attr: { 'aria-label': tip } }); setIcon(b, icon); b.onclick = (e) => { e.stopPropagation(); fn(e); }; return b; };
    btn('play', 'Play demo', () => { this.p.tracker.startDemo(); this.render(true); });
    btn('user-cog', 'Manage custom agents', () => this.p.openAgentManager());
    btn('layout-dashboard', 'Change position', (e) => this.layoutMenu(e));
    if (mode === 'popup') btn('minus', 'Minimize', () => this.setCollapsed(true));
    else {
      // ปุ่มพับ: โชว์เฉพาะตอนอยู่ในช่องที่แบ่งบน / ล่าง (เช็คใน render)
      this.foldBtn = btn('fold-vertical', 'Collapse this pane', () => this.p.togglePaneFold());
      this.foldIcon = 'fold-vertical';
      head.addEventListener('click', () => { if (this.p.settings.paneFolded && this.el && this.el.hasClass('is-folded')) this.p.togglePaneFold(false); });
    }
    btn('x', 'Close (reopen from the ribbon icon)', () => this.p.closeRoom());

    const body = root.createDiv({ cls: 'ar-body' });
    this.room = body.createDiv({ cls: 'ar-room' });
    this.svgWires = this.room.createSvg('svg', { cls: 'ar-wires' });
    this.sep = this.room.createDiv({ cls: 'ar-sep' });
    this.sepText = this.sep.createSpan({ cls: 'ar-sep-text' });
    this.sep.createSpan({ cls: 'ar-sep-line' });
    const clr = this.sep.createEl('button', { cls: 'ar-sep-clear', text: 'Clear', attr: { 'aria-label': 'Clear the idle list' } });
    clr.onclick = (e) => { e.stopPropagation(); this.p.tracker.clearInactive(); this.render(true); };
    this.empty = body.createDiv({ cls: 'ar-empty' });
    this.empty.innerHTML = `<div class="ar-empty-art">${personSVG({ model: '', kind: 'main', seed: 5 }, false).replace('class="ar-svg"', 'class="ar-svg ar-empty-svg"')}</div>`;
    this.empty.createDiv({ cls: 'ar-empty-title', text: 'The room is empty' });
    this.empty.createDiv({ cls: 'ar-empty-sub', text: 'Give Claude a task, or let it spawn subagents, and the team will show up here.' });
    const demoBtn = this.empty.createEl('button', { cls: 'ar-empty-btn', text: 'Play 1-minute demo' });
    demoBtn.onclick = () => { this.p.tracker.startDemo(); this.render(true); };
    this.feed = root.createDiv({ cls: 'ar-feed' });

    this.ro = new ResizeObserver(() => { if (this.mode === 'popup') this.saveGeom(); this.render(true); });
    this.ro.observe(root);
    this.render(true);
  }

  unmount() {
    if (!this.el) return;
    if (this.ro) this.ro.disconnect();
    this.el.remove();
    if (this.pill) { this.pill.remove(); this.pill = null; }
    this.el = null; this.view = null; this.mode = null; this.drag = null; this.foldBtn = null;
    this.nodes.clear(); this.wires.clear(); this.feedKey = null;
  }

  layoutMenu(e) {
    const menu = new Menu();
    const cur = this.mode;
    let group = '';
    for (const [m, title] of Object.entries(MODES)) {
      const g = m.split('-')[0];
      if (group && g !== group) menu.addSeparator();
      group = g;
      const icon = MODE_ICON[m.split('-')[1]] || MODE_ICON[g];
      menu.addItem((i) => i.setTitle(title).setIcon(icon).setChecked(cur === m).onClick(() => this.p.setMode(m)));
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle('Show activity feed').setIcon('list').setChecked(!!this.p.settings.showFeed).onClick(() => this.p.setShowFeed(!this.p.settings.showFeed)));
    menu.showAtMouseEvent(e);
  }

  setCollapsed(c, silent) {
    if (!this.el || this.mode !== 'popup') return;
    this.el.toggleClass('is-collapsed', c);
    this.pill.toggleClass('is-visible', c);
    if (c) {
      const r = this.el.getBoundingClientRect();
      this.pill.style.left = Math.min(r.left, window.innerWidth - 220) + 'px';
      this.pill.style.top = Math.min(r.top, window.innerHeight - 50) + 'px';
    }
    this.p.settings.win.collapsed = c;
    if (!silent) this.p.saveSettings();
    this.render(true);
  }

  onMove(e) {
    const d = this.drag; if (!d || !this.el) return;
    const nx = Math.min(Math.max(0, d.ox + e.clientX - d.sx), window.innerWidth - 80);
    const ny = Math.min(Math.max(0, d.oy + e.clientY - d.sy), window.innerHeight - 40);
    this.el.style.left = nx + 'px'; this.el.style.top = ny + 'px';
  }
  onUp() { if (this.drag) { this.drag = null; if (this.el) this.el.removeClass('is-dragging'); this.saveGeom(); } }

  saveGeom() {
    if (!this.el || this.mode !== 'popup' || this.el.hasClass('is-collapsed')) return;
    const s = this.p.settings.win;
    s.x = this.el.offsetLeft; s.y = this.el.offsetTop; s.w = this.el.offsetWidth; s.h = this.el.offsetHeight;
    clearTimeout(this.saveT); this.saveT = setTimeout(() => this.p.saveSettings(), 500);
  }

  // ---- วาด ----
  updateFoldBtn() {
    if (!this.foldBtn) return;
    const split = !!(this.view && isSplitMode(this.p.leafMode(this.view.leaf)));
    this.foldBtn.style.display = split ? '' : 'none';
    const folded = split && !!this.p.settings.paneFolded;
    const icon = folded ? 'unfold-vertical' : 'fold-vertical';
    if (icon !== this.foldIcon) { this.foldBtn.empty(); setIcon(this.foldBtn, icon); this.foldIcon = icon; this.foldBtn.setAttr('aria-label', folded ? 'Expand this pane' : 'Collapse this pane'); }
  }
  render(force) {
    this.updateFoldBtn();
    if (!this.el) return;
    const tr = this.p.tracker;
    const now = Date.now();
    const all = [...tr.agents.values()];
    const isLead = (a) => !a.parent || !tr.agents.has(a.parent);
    const leads = all.filter(isLead).sort((a, b) => a.startTs - b.startTs);
    const visible = all.filter((a) => !a.leaving || this.nodes.has(a.id));

    // stats + pill
    const live = all.filter((a) => !a.leaving);
    const busy = live.filter((a) => a.status === 'working' || a.status === 'thinking').length;
    const helpers = live.filter((a) => !isLead(a)).length;
    const nwf = live.reduce((t, a) => t + tr.flowsOf(a).length, 0);
    const statText = live.length ? `${busy} working${helpers ? `, ${helpers} helper${helpers > 1 ? 's' : ''}` : ''}${nwf ? `, ${nwf} workflow${nwf > 1 ? 's' : ''}` : ''}` : 'Idle';
    this.stats.setText(statText);
    this.el.toggleClass('is-busy', busy > 0);
    if (this.pill) {
      this.pill.empty();
      this.pill.createSpan({ cls: 'ar-pill-dot' + (busy ? ' is-busy' : '') });
      this.pill.createSpan({ cls: 'ar-pill-text', text: `Canopy · ${statText}` });
      for (const a of live.slice(0, 6)) { const d = this.pill.createSpan({ cls: 'ar-pill-av' }); d.style.background = modelStyle(a.model, a.kind === 'demo-codex' ? 'codex' : a.kind).accent; }
    }
    if (this.el.hasClass('is-collapsed')) return;

    const hist = tr.inactiveList();
    this.empty.toggleClass('is-visible', visible.length === 0 && hist.length === 0);

    // layout
    const W = Math.max(200, (this.room.clientWidth || this.el.clientWidth - 16) - 6); // เผื่อขอบขวาให้บอลลูน
    const pos = new Map();
    const G = SZ.gap;
    let y = 2;
    const wfAll = [];
    for (const L of leads) {
      const lw = Math.min(W, SZ.lead.maxW);
      pos.set(L.id, { x: Math.round((W - lw) / 2), y, w: lw, lead: true });
      y += SZ.lead.h + G;
      const kids = visible.filter((a) => a.parent === L.id && tr.agents.has(a.parent)).sort((a, b) => a.startTs - b.startTs || (a.id > b.id ? 1 : -1));
      if (kids.length) {
        const cols = Math.max(1, Math.min(kids.length, Math.floor((W + G) / (SZ.help.minW + G))));
        const hw = Math.min(SZ.help.maxW, Math.floor((W - (cols - 1) * G) / cols));
        for (let r = 0; r * cols < kids.length; r++) {
          const row = kids.slice(r * cols, r * cols + cols);
          const x0 = Math.round((W - (row.length * hw + (row.length - 1) * G)) / 2);
          row.forEach((k, i) => pos.set(k.id, { x: x0 + i * (hw + G), y, w: hw, lead: false }));
          y += SZ.help.h + G;
        }
      }
      // workflow ที่ตัวหลัก / ผู้ช่วยกำลังใช้ ⇒ การ์ดไอคอน workflow แถวล่างสุดของทีม มีเส้นโยงหาเจ้าของ (v0.17.0)
      const wfs = [];
      for (const o of [L, ...kids]) { if (o.leaving) continue; for (const f of tr.flowsOf(o)) wfs.push({ key: 'w:' + o.id + '|' + f.key, o, f }); }
      if (wfs.length) {
        const cols = Math.max(1, Math.min(wfs.length, Math.floor((W + G) / (SZ.wf.minW + G))));
        const ww = Math.min(SZ.wf.maxW, Math.floor((W - (cols - 1) * G) / cols));
        y += 4;
        for (let r = 0; r * cols < wfs.length; r++) {
          const row = wfs.slice(r * cols, r * cols + cols);
          const x0 = Math.round((W - (row.length * ww + (row.length - 1) * G)) / 2);
          row.forEach((w, i) => pos.set(w.key, { x: x0 + i * (ww + G), y, w: ww, lead: false, wf: true }));
          y += SZ.wf.h + G;
        }
        wfAll.push(...wfs);
      }
      y += 8;
    }
    // กลุ่ม inactive: ต่อท้ายล่างสุด เรียงตัวที่ทำล่าสุดก่อน (active อยู่บนเสมอ)
    if (hist.length) {
      const sepY = y + (leads.length ? 2 : 0);
      this.sep.style.transform = `translateY(${sepY}px)`; this.sep.style.width = W + 'px';
      this.sep.addClass('is-visible');
      this.sepText.setText(`Idle · ${hist.length}`);
      y = sepY + 26;
      // v0.16.0: การ์ดเล็ก (SZ.idle) เรียงเป็นตารางหลายคอลัมน์ ⇒ เห็นตัวที่ทำเสร็จแล้วทีละหลายตัว
      // แถวสุดท้ายที่ไม่เต็มชิดซ้ายตามตาราง จะได้ดูเป็นตารางเดียวกัน
      const cols = Math.max(1, Math.min(hist.length, Math.floor((W + G) / (SZ.idle.minW + G))));
      const iw = Math.min(SZ.idle.maxW, Math.floor((W - (cols - 1) * G) / cols));
      const x0 = Math.round((W - (cols * iw + (cols - 1) * G)) / 2);
      hist.forEach((h, i) => {
        const c = i % cols, r = Math.floor(i / cols);
        pos.set('i:' + h.id, { x: x0 + c * (iw + G), y: y + r * (SZ.idle.h + G), w: iw, lead: false });
      });
      y += Math.ceil(hist.length / cols) * (SZ.idle.h + G) + 4;
    } else this.sep.removeClass('is-visible');
    this.room.style.height = Math.max(y, hist.length ? 0 : 120) + 'px';

    // nodes
    const seen = new Set();
    for (const a of visible) {
      const p = pos.get(a.id); if (!p) continue;
      seen.add(a.id);
      let n = this.nodes.get(a.id);
      const parentPos = a.parent ? pos.get(a.parent) : null;
      if (!n || n.lead !== p.lead) {
        if (n) n.el.remove();
        n = this.makeNode(a, p.lead);
        this.nodes.set(a.id, n);
        // เข้าจากโต๊ะหัวหน้า (ส่งงาน)
        const from = parentPos ? { x: parentPos.x + (SZ.lead.fig - SZ.help.fig) / 2, y: parentPos.y + 26 } : { x: p.x, y: p.y + 10 };
        n.el.style.transform = `translate(${from.x}px, ${from.y}px) scale(${parentPos ? 0.45 : 0.94})`;
        n.el.style.opacity = '0';
        n.el.getBoundingClientRect();
        if (parentPos) this.sendDot(parentPos, p, a, false);
      }
      n.x = p.x; n.y = p.y;
      if (n.w !== p.w) { n.el.style.width = p.w + 'px'; n.w = p.w; }
      if (a.leaving) {
        if (parentPos && a.status === 'done') {
          n.el.style.transform = `translate(${parentPos.x + (SZ.lead.fig - SZ.help.fig) / 2}px, ${parentPos.y + 26}px) scale(0.45)`;
          if (!n.returned) { n.returned = true; this.sendDot(p, parentPos, a, true); }
        } else n.el.style.transform = `translate(${p.x}px, ${p.y - 10}px) scale(0.96)`;
        n.el.style.opacity = '0';
      } else {
        n.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
        n.el.style.opacity = '1';
        n.returned = false;
      }
      this.updateNode(n, a, now);
    }
    for (const h of hist) {
      const key = 'i:' + h.id, p = pos.get(key); if (!p) continue;
      seen.add(key);
      let n = this.nodes.get(key);
      if (n && n.lead !== p.lead) { n.el.remove(); n = null; }
      if (!n) {
        n = this.makeNode(h, p.lead, SZ.idle); n.el.addClass('is-inactive'); n.el.addClass('is-small');
        this.nodes.set(key, n);
        n.el.style.transform = `translate(${p.x}px, ${p.y + 8}px)`; n.el.style.opacity = '0';
        n.el.getBoundingClientRect();
      }
      if (n.w !== p.w) { n.el.style.width = p.w + 'px'; n.w = p.w; }
      n.el.style.transform = `translate(${p.x}px, ${p.y}px)`; n.el.style.opacity = '1';
      this.updateInactive(n, h, now);
    }
    for (const w of wfAll) {
      const p = pos.get(w.key); if (!p) continue;
      seen.add(w.key);
      let n = this.nodes.get(w.key);
      if (!n) {
        n = this.makeWfNode(); this.nodes.set(w.key, n);
        n.el.style.transform = `translate(${p.x}px, ${p.y - 8}px)`; n.el.style.opacity = '0';
        n.el.getBoundingClientRect();
      }
      if (n.w !== p.w) { n.el.style.width = p.w + 'px'; n.w = p.w; }
      n.el.style.transform = `translate(${p.x}px, ${p.y}px)`; n.el.style.opacity = '1';
      this.updateWfNode(n, w, now);
    }
    for (const [id, n] of this.nodes) {
      if (seen.has(id)) continue;
      this.nodes.delete(id);
      // ตัว inactive ที่กลับมาทำงาน ⇒ จางหายจากกลุ่มล่าง (ตัวใหม่โผล่ในกลุ่ม active ด้านบน)
      if (n.el.hasClass('is-inactive') || n.el.hasClass('ar-wf')) { n.el.style.opacity = '0'; setTimeout(() => n.el.remove(), 500); } else n.el.remove();
    }

    this.renderWires(visible, pos, wfAll);
    this.renderFeed(tr, now);
  }

  makeNode(a, lead, size) {
    const el = this.room.createDiv({ cls: 'ar-agent' + (lead ? ' is-lead' : '') });
    const sz = size || (lead ? SZ.lead : SZ.help);
    el.style.height = sz.h + 'px';
    const fig = el.createDiv({ cls: 'ar-fig' });
    fig.style.width = sz.fig + 'px';
    const side = el.createDiv({ cls: 'ar-side' });
    const bubble = side.createDiv({ cls: 'ar-bubble' });
    const bIcon = bubble.createSpan({ cls: 'ar-bicon' });
    const bText = bubble.createSpan({ cls: 'ar-btext' });
    bubble.createSpan({ cls: 'ar-dots', text: '' }).innerHTML = '<i></i><i></i><i></i>';
    if (a.hair == null) {
      // ทรงผมไม่ซ้ำกับคนที่นั่งอยู่
      const used = new Set([...this.p.tracker.agents.values()].filter((x) => x !== a && x.hair != null && !x.leaving).map((x) => x.hair));
      let h = (a.seed >>> 7) % HAIR_STYLES;
      for (let k = 0; k < HAIR_STYLES && used.has(h); k++) h = (h + 1) % HAIR_STYLES;
      a.hair = h;
    }
    fig.innerHTML = personSVG(a, lead);
    const label = side.createDiv({ cls: 'ar-label' });
    const nameRow = label.createDiv({ cls: 'ar-name' });
    const nm = nameRow.createSpan({ cls: 'ar-nm' });
    const badge = nameRow.createSpan({ cls: 'ar-role' }); // บทบาทของ custom agent / ชื่อ plugin (ว่าง = ซ่อน)
    const chip = nameRow.createSpan({ cls: 'ar-chip' });
    const sub = label.createDiv({ cls: 'ar-sub' });
    return { el, lead, bubble, bIcon, bText, nm, badge, chip, sub, icon: '', text: '', status: '', model: null };
  }

  updateNode(n, a, now) {
    const st = modelStyle(a.model, a.kind === 'demo-codex' ? 'codex' : a.kind);
    n.el.style.setProperty('--c', st.accent);
    if (n.status !== a.status) {
      const prev = n.status;
      for (const c of ['is-working', 'is-thinking', 'is-waiting', 'is-done']) n.el.removeClass(c);
      n.el.addClass('is-' + a.status); n.status = a.status;
      // เพิ่งได้รับงาน ⇒ เด้ง + เครื่องหมาย !
      if ((prev === '' || prev === 'waiting' || prev === 'done') && (a.status === 'working' || a.status === 'thinking')) {
        n.el.removeClass('is-got'); void n.el.offsetWidth; n.el.addClass('is-got');
        clearTimeout(n.gotT); n.gotT = setTimeout(() => n.el.removeClass('is-got'), 1500);
      }
    }
    // model เปลี่ยน (alias → id เต็ม) ⇒ วาดเสื้อสีใหม่
    if (n.model !== st.shirt) {
      if (n.model !== null) { const fig = n.el.querySelector('.ar-fig'); if (fig) fig.innerHTML = personSVG(a, n.lead); }
      n.model = st.shirt;
    }
    let text = a.action.text, icon = a.action.icon;
    if (a.kind === 'main' && a.status === 'waiting') {
      const kids = [...this.p.tracker.agents.values()].filter((k) => k.parent === a.id && !k.leaving && k.status !== 'done').length;
      const nbg = kids ? 0 : this.p.tracker.bgCount(a);
      if (kids) { text = `Waiting on ${kids} helper${kids > 1 ? 's' : ''}`; icon = 'hourglass'; }
      else if (nbg) { text = `Waiting on ${nbg} background job${nbg > 1 ? 's' : ''}`; icon = 'hourglass'; }
    }
    if (icon !== n.icon) { n.bIcon.empty(); setIcon(n.bIcon, icon); n.icon = icon; }
    if (text !== n.text) {
      n.bText.setText(text); n.text = text;
      n.bubble.removeClass('is-pop'); void n.bubble.offsetWidth; n.bubble.addClass('is-pop');
    }
    // subagent (v0.14.2): ตัวหนา = เป็น agent อะไร, บรรทัดเทา = ชื่องาน (เจ้าของทักว่าเห็นแต่ชื่องานแล้วไม่รู้ว่า agent ตัวไหน)
    // custom ⇒ "★ ชื่อเล่น" + ป้ายบทบาทสี, plugin ⇒ ชื่อ agent + ป้ายเทาชื่อ plugin, ติดมากับ Claude ⇒ ชื่อประเภท (Explore, General, Fork)
    // Codex ที่เป็นผู้ช่วยยังโชว์ชื่องานเหมือนเดิม
    const bd = badgeOf(a);
    const isSub = !!a.parent && (a.kind === 'sub' || a.kind === 'demo');
    const label = a.kind === 'main' ? 'Claude' : bd ? (bd.kind === 'custom' ? '★ ' + bd.nick : bd.nick) : isSub ? (a.name || 'Helper') : (a.desc || a.name);
    n.nm.setText(label);
    n.nm.setAttr('title', a.kind === 'main' ? 'Claude' : bd ? `${bd.nick} (${bd.role}, ${bd.kind === 'custom' ? 'custom agent' : 'plugin agent'})${a.desc ? ': ' + a.desc : ''}` : `${a.name}${a.desc ? ': ' + a.desc : ''}`);
    const bkey = bd ? `${bd.kind}|${bd.role}|${bd.color}` : '';
    if (n.bkey !== bkey) {
      n.bkey = bkey;
      n.badge.setText(bd ? bd.role : '');
      n.badge.toggleClass('is-plugin', !!bd && bd.kind === 'plugin');
      n.nm.toggleClass('is-custom', !!bd && bd.kind === 'custom');
      if (bd && bd.color) { n.badge.style.setProperty('--b', bd.color); n.nm.style.setProperty('--b', bd.color); }
      else { n.badge.style.removeProperty('--b'); n.nm.style.removeProperty('--b'); }
    }
    n.chip.setText(prettyModel(a.model) || (a.kind === 'codex' ? 'Codex' : ''));
    const sess = this.p.tracker.titleOf(a);
    const where = ((bd || isSub) && a.desc) ? clip(a.desc, 60) : (sess || base(a.cwd) || 'session');
    n.sub.setText(`${where} · ${elapsed(now - a.startTs)}`);
    n.sub.setAttr('title', `Session: ${sess || '(untitled)'}\n${a.action.text}`);
  }

  updateInactive(n, h, now) {
    const st = modelStyle(h.model, h.kind);
    n.el.style.setProperty('--c', st.accent);
    if (h.icon !== n.icon) { n.bIcon.empty(); setIcon(n.bIcon, h.icon || 'check'); n.icon = h.icon; }
    if (h.text !== n.text) { n.bText.setText(h.text || 'Done'); n.text = h.text; }
    const label = h.kind === 'main' ? 'Claude' : (h.desc || h.name || 'Helper');
    n.nm.setText(label);
    n.nm.setAttr('title', h.kind === 'main' ? 'Claude' : `${h.name}${h.desc ? ': ' + h.desc : ''}`);
    n.chip.setText(prettyModel(h.model) || (h.kind === 'codex' ? 'Codex' : ''));
    const tr = this.p.tracker;
    const sess = (h.kind === 'main' && tr.titleOf(h)) || h.title || '';
    n.sub.setText(`${sess || base(h.cwd) || 'session'} · ${ago(now - h.lastTs)}`);
    n.sub.setAttr('title', `Idle, last active ${hms(h.lastTs)}\nSession: ${sess || '(untitled)'}\nLast: ${h.text || ''}`);
  }

  // ---------- การ์ด workflow ----------
  makeWfNode() {
    const el = this.room.createDiv({ cls: 'ar-agent ar-wf' });
    el.style.height = SZ.wf.h + 'px';
    const tile = el.createDiv({ cls: 'ar-wf-tile' });
    tile.style.width = tile.style.height = SZ.wf.tile + 'px';
    setIcon(tile, 'workflow');
    const label = el.createDiv({ cls: 'ar-label' });
    const nameRow = label.createDiv({ cls: 'ar-name' });
    const nm = nameRow.createSpan({ cls: 'ar-nm' });
    nameRow.createSpan({ cls: 'ar-wf-chip', text: 'Workflow' });
    const sub = label.createDiv({ cls: 'ar-sub' });
    const n = { el, nm, sub, w: 0, path: '', id: '' };
    el.addEventListener('click', () => this.openWorkflow(n.path, n.id));
    return n;
  }
  updateWfNode(n, w, now) {
    const o = w.o, f = w.f, tr = this.p.tracker;
    n.el.style.setProperty('--c', modelStyle(o.model, o.kind === 'demo-codex' ? 'codex' : o.kind).accent);
    n.el.toggleClass('is-live', o.status === 'working' || o.status === 'thinking');
    n.path = f.path; n.id = f.id;
    n.nm.setText(f.name);
    const who = o.parent ? tr.whoOf(o) : '';
    n.sub.setText(`${who ? 'via ' + who + ' · ' : ''}${f.title} · ${elapsed(now - f.ts)}`);
    n.el.setAttr('title', `Workflow: ${f.name} (${f.id})\nFile: ${f.path}\nUsed by: ${who || tr.whoOf(o)}\nClick to open in Canopy AI Workflow Editor`);
  }
  openWorkflow(p, id) {
    if (!p || p.startsWith('rules/test-before-commit')) return; // การ์ด demo ไม่มีไฟล์จริง
    const pl = this.p.tracker.wfPlugin();
    try { if (pl && typeof pl.activate === 'function') { pl.activate(p, id); return; } } catch (e) { console.warn('[Canopy] open workflow', e); }
    this.p.app.workspace.openLinkText(p, '', true);
  }
  wfPath(from, to) {
    const fz = from.lead ? SZ.lead : SZ.help;
    const x1 = from.x + fz.fig / 2, y1 = from.y + figH(fz) * 0.93;
    const x2 = to.x + 6 + SZ.wf.tile / 2, y2 = to.y + (SZ.wf.h - SZ.wf.tile) / 2;
    const my = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
  }

  wirePath(from, to) {
    const x1 = from.x + SZ.lead.fig / 2, y1 = from.y + figH(SZ.lead) * 0.93;
    const x2 = to.x + SZ.help.fig / 2, y2 = to.y + figH(SZ.help) * 0.2;
    const my = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
  }

  renderWires(visible, pos, wfAll) {
    const keep = new Set();
    for (const w of wfAll || []) {
      const from = pos.get(w.o.id), to = pos.get(w.key);
      if (!from || !to) continue;
      keep.add(w.key);
      let el = this.wires.get(w.key);
      if (!el) { el = this.svgWires.createSvg('path', { cls: 'ar-wire is-wf' }); this.wires.set(w.key, el); }
      el.setAttr('d', this.wfPath(from, to));
      el.style.setProperty('--c', modelStyle(w.o.model, w.o.kind === 'demo-codex' ? 'codex' : w.o.kind).accent);
      el.toggleClass('is-live', w.o.status === 'working' || w.o.status === 'thinking');
    }
    for (const a of visible) {
      if (!a.parent || !pos.has(a.parent) || !pos.has(a.id) || a.leaving) continue;
      keep.add(a.id);
      const d = this.wirePath(pos.get(a.parent), pos.get(a.id));
      let w = this.wires.get(a.id);
      if (!w) { w = this.svgWires.createSvg('path', { cls: 'ar-wire' }); this.wires.set(a.id, w); }
      w.setAttr('d', d);
      w.style.setProperty('--c', modelStyle(a.model, a.kind === 'demo-codex' ? 'codex' : a.kind).accent);
      w.toggleClass('is-live', a.status === 'working' || a.status === 'thinking');
    }
    for (const [id, w] of this.wires) if (!keep.has(id)) { w.remove(); this.wires.delete(id); }
    this.svgWires.setAttr('width', this.room.clientWidth); this.svgWires.setAttr('height', this.room.clientHeight);
  }

  sendDot(from, to, a, back) {
    const d = back ? this.wirePathRev(to, from) : this.wirePath(from, to);
    const c = this.svgWires.createSvg('circle', { cls: 'ar-dot', attr: { r: 3.5 } });
    c.style.fill = modelStyle(a.model, a.kind === 'demo-codex' ? 'codex' : a.kind).accent;
    c.style.offsetPath = `path('${d}')`;
    setTimeout(() => c.remove(), 1300);
  }
  wirePathRev(leadPos, helpPos) {
    const x1 = helpPos.x + SZ.help.fig / 2, y1 = helpPos.y + figH(SZ.help) * 0.2;
    const x2 = leadPos.x + SZ.lead.fig / 2, y2 = leadPos.y + figH(SZ.lead) * 0.93;
    const my = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
  }

  renderFeed(tr, now) {
    const items = this.p.settings.showFeed ? tr.feed.slice(0, 4) : [];
    const key = (this.p.settings.showFeed ? '1' : '0') + items.map((f) => f.ts + f.id + f.text).join('|');
    if (key === this.feedKey) return;
    this.feedKey = key;
    this.feed.empty();
    this.feed.toggleClass('is-visible', items.length > 0);
    for (const f of items) {
      const a = tr.agents.get(f.id);
      const row = this.feed.createDiv({ cls: 'ar-feed-row' });
      row.createSpan({ cls: 'ar-feed-time', text: hms(f.ts) });
      const dot = row.createSpan({ cls: 'ar-feed-dot' });
      dot.style.background = modelStyle(a ? a.model : '', a ? (a.kind === 'demo-codex' ? 'codex' : a.kind) : '').accent;
      row.createSpan({ cls: 'ar-feed-who', text: f.who || (a ? this.p.tracker.whoOf(a) : '') });
      row.createSpan({ cls: 'ar-feed-text', text: f.text });
    }
  }
}

// ---------- view สำหรับแผงซ้าย / ขวา / แท็บกลาง ----------
// ---------- หน้าต่าง Manage custom agents ----------
class ArConfirmModal extends Modal {
  constructor(app, o) { super(app); this.o = o; }
  onOpen() {
    const o = this.o;
    this.titleEl.setText(o.title);
    this.contentEl.createEl('p', { text: o.message });
    const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
    row.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    const ok = row.createEl('button', { text: o.ok, cls: o.danger ? 'mod-warning' : 'mod-cta' });
    ok.onclick = async () => { ok.disabled = true; this.close(); await o.onOk(); };
  }
  onClose() { this.contentEl.empty(); }
}

const AGENT_BODY_TEMPLATE = `You are a focused helper on this project's team.

## How to work

1. Read the task message and restate the goal in one line.
2. Do the work inside the scope you were given.
3. Report what you did, the files you touched and anything left open.

## Limits

- Ask the main agent instead of guessing when the task is unclear.
`;

class AgentManagerModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; this.query = ''; this.dirty = false; }
  onOpen() {
    this.modalEl.addClass('ar-am');
    this.scope.register(['Mod'], 'Enter', () => { if (this.saveFn) { this.saveFn(); return false; } });
    this.showList();
  }
  onClose() { this.contentEl.empty(); }
  // Esc / ปุ่ม x ตอนฟอร์มยังไม่บันทึก ⇒ ถามก่อนทิ้ง
  close() {
    if (this.dirty) { this.askDiscard(() => { this.dirty = false; super.close(); }); return; }
    super.close();
  }
  askDiscard(fn) {
    new ArConfirmModal(this.app, { title: 'Discard changes?', message: 'Your edits to this agent are not saved yet.', ok: 'Discard', danger: true, onOk: fn }).open();
  }
  load() { this.scopes = agentScopes(this.plugin); this.items = listAgentFiles(this.scopes); }
  // ไฟล์เปลี่ยน ⇒ ให้ห้องอ่านป้ายใหม่ทันที ไม่ต้องรอรอบ 15 วิ
  changed() {
    const t = this.plugin.tracker;
    t.defScan = 0; t.scanAgentDefs(Date.now());
    if (this.plugin.room.isOpen) this.plugin.room.render(true);
  }

  showList() {
    this.load(); this.dirty = false; this.saveFn = null;
    const c = this.contentEl; c.empty();
    this.titleEl.setText('Custom agents');
    c.createDiv({ cls: 'ar-am-intro', text: 'Subagents Claude Code can hand work to. Each one is a Markdown file in a .claude/agents folder. Changes apply to Claude Code sessions started after you save.' });
    const bar = c.createDiv({ cls: 'ar-am-bar' });
    const search = bar.createEl('input', { cls: 'ar-am-search', attr: { type: 'search', placeholder: 'Filter by name, nickname or role' } });
    search.value = this.query;
    search.oninput = () => { this.query = search.value; this.renderList(); };
    const nb = bar.createEl('button', { cls: 'mod-cta', text: 'New agent' });
    nb.onclick = () => this.showForm(null, false);
    this.listEl = c.createDiv({ cls: 'ar-am-list' });
    this.renderList();
  }
  renderList() {
    const el = this.listEl; el.empty();
    const q = this.query.trim().toLowerCase();
    for (const sc of this.scopes) {
      const all = this.items.filter((x) => x.sc === sc);
      const items = all.filter((x) => !q || [x.fields.name, x.fields['canopy-name'], x.fields['canopy-role'], x.fields.description, x.fileName].join(' ').toLowerCase().includes(q));
      const sec = el.createDiv({ cls: 'ar-am-sec' });
      const h = sec.createDiv({ cls: 'ar-am-sec-head' });
      h.createSpan({ cls: 'ar-am-sec-title', text: sc.label });
      h.createSpan({ cls: 'ar-am-sec-path', text: sc.hint, attr: { title: sc.dir } });
      h.createSpan({ cls: 'ar-am-sec-count', text: String(all.length) });
      const fo = h.createEl('button', { cls: 'ar-am-icon', attr: { 'aria-label': 'Show folder' } });
      setIcon(fo, 'folder-open');
      fo.onclick = () => this.showFolder(sc);
      if (!items.length) sec.createDiv({ cls: 'ar-am-empty', text: q ? 'No match.' : 'No agents here yet.' });
      for (const x of items) this.renderRow(sec, x);
    }
  }
  renderRow(sec, x) {
    const f = x.fields;
    const row = sec.createDiv({ cls: 'ar-am-row' + (x.shadowed ? ' is-shadowed' : '') + (x.ok ? '' : ' is-broken') });
    row.style.setProperty('--c', agentColor(f.color) || '#9aa0ae');
    const main = row.createDiv({ cls: 'ar-am-main' });
    main.onclick = () => this.showForm(x, false);
    const top = main.createDiv({ cls: 'ar-am-top' });
    top.createSpan({ cls: 'ar-am-dot' });
    if (x.ok) {
      top.createSpan({ cls: 'ar-am-nick', text: '★ ' + (f['canopy-name'] || prettyRole(f.name)) });
      if (f['canopy-role']) top.createSpan({ cls: 'ar-am-role', text: f['canopy-role'] });
      top.createSpan({ cls: 'ar-am-id', text: f.name });
      if (f.model) top.createSpan({ cls: 'ar-am-chip', text: f.model });
      if (x.shadowed) top.createSpan({ cls: 'ar-am-chip is-warn', text: 'overridden', attr: { title: 'This vault has an agent with the same name, Claude Code uses that one here.' } });
    } else {
      top.createSpan({ cls: 'ar-am-nick', text: x.fileName });
      top.createSpan({ cls: 'ar-am-chip is-warn', text: 'no name', attr: { title: 'The frontmatter has no name field, so Claude Code skips this file. Open it to fix.' } });
    }
    main.createDiv({ cls: 'ar-am-desc', text: clip(f.description, 220) || 'No description' });
    const acts = row.createDiv({ cls: 'ar-am-acts' });
    const ib = (icon, tip, fn) => { const b = acts.createEl('button', { cls: 'ar-am-icon', attr: { 'aria-label': tip } }); setIcon(b, icon); b.onclick = (e) => { e.stopPropagation(); fn(); }; };
    ib('pencil', 'Edit', () => this.showForm(x, false));
    if (x.ok) ib('copy', 'Duplicate', () => this.showForm(x, true));
    ib('trash-2', 'Delete', () => this.confirmDelete(x));
  }
  showFolder(sc) {
    if (!fs.existsSync(sc.dir)) { new Notice(`${sc.hint} does not exist yet. It is created when you save the first agent there.`); return; }
    try { require('electron').shell.openPath(sc.dir); } catch (e) { new Notice(sc.dir); }
  }
  confirmDelete(x) {
    const f = x.fields;
    const who = x.ok ? `${f['canopy-name'] || prettyRole(f.name)} (${f.name})` : x.fileName;
    new ArConfirmModal(this.app, {
      title: 'Delete agent?', ok: 'Delete', danger: true,
      message: `${who} in ${x.sc.hint}/${x.fileName} moves to your system trash. Claude Code sessions started after this will no longer see it.`,
      onOk: async () => {
        try {
          const r = await trashAgentFile(x.file);
          new Notice(r === 'trash' ? `Moved ${x.fileName} to the trash.` : `Renamed to ${base(r)} (the system trash was not available).`);
        } catch (e) { new Notice('Could not delete: ' + e.message); return; }
        this.dirty = false; this.changed(); this.showList();
      },
    }).open();
  }
  uniqueName(sc, name) {
    const used = new Set(this.items.filter((x) => x.sc === sc).map((x) => x.fields.name));
    let n = `${name}-copy`, i = 2;
    while (used.has(n) || fs.existsSync(path.join(sc.dir, n + '.md'))) n = `${name}-copy-${i++}`;
    return n;
  }

  showForm(x, dup) {
    const isNew = !x || dup;
    let sc = x ? x.sc : this.scopes[0];
    const data = { body: x ? x.body.replace(/\s+$/, '') : AGENT_BODY_TEMPLATE.trim() };
    for (const k of AGENT_KEYS) data[k] = x ? x.fields[k] : '';
    if (dup) { data.name = this.uniqueName(sc, x.fields.name); if (data['canopy-name']) data['canopy-name'] += ' 2'; }
    this.dirty = !!dup;
    const c = this.contentEl; c.empty();
    this.titleEl.setText(dup ? 'Duplicate agent' : isNew ? 'New agent' : 'Edit agent');
    const back = c.createEl('button', { cls: 'ar-am-back', text: '← All agents' });
    back.onclick = () => { if (this.dirty) this.askDiscard(() => this.showList()); else this.showList(); };
    if (x && !x.ok) c.createDiv({ cls: 'ar-am-note', text: 'This file has no name in its frontmatter, so Claude Code skips it. Fill in the fields and save to fix it.' });

    // พรีวิวแบบเดียวกับการ์ดในห้อง
    const prev = c.createDiv({ cls: 'ar-am-preview' });
    const paint = () => {
      prev.empty();
      prev.style.setProperty('--c', agentColor(data.color) || '#9aa0ae');
      prev.createSpan({ cls: 'ar-am-dot' });
      prev.createSpan({ cls: 'ar-am-nick', text: '★ ' + (String(data['canopy-name']).trim() || prettyRole(String(data.name).trim()) || 'Nickname') });
      const r = String(data['canopy-role']).trim();
      if (r) prev.createSpan({ cls: 'ar-am-role', text: r });
      prev.createSpan({ cls: 'ar-am-id', text: String(data.name).trim() || 'agent-name' });
      prev.createSpan({ cls: 'ar-am-prev-hint', text: 'card preview' });
    };
    const set = (k, after) => (v) => { data[k] = v; this.dirty = true; paint(); if (after) after(v); };
    paint();

    new Setting(c).setName('Location')
      .setDesc(isNew ? 'This vault = only Claude Code sessions opened in this vault. All projects = every project on this computer.' : 'To move it, duplicate it into the other location, then delete this one.')
      .addDropdown((d) => {
        for (const s of this.scopes) d.addOption(s.scope, `${s.label} (${s.hint})`);
        d.setValue(sc.scope).onChange((v) => { sc = this.scopes.find((s) => s.scope === v) || sc; this.dirty = true; });
        if (!isNew) d.setDisabled(true);
      });
    const nameSet = new Setting(c).setName('Name').setDesc('The id Claude uses to call it. Lowercase letters, numbers and hyphens, for example code-reviewer. Also the file name.');
    const nameHint = nameSet.descEl.createDiv({ cls: 'ar-am-err' });
    nameSet.addText((t) => t.setPlaceholder('code-reviewer').setValue(data.name).onChange(set('name', (v) => {
      v = v.trim(); nameHint.setText(!v || AGENT_NAME_RE.test(v) ? '' : 'Only a-z, 0-9 and "-", starting with a letter or number.');
    })));
    new Setting(c).setName('Nickname').setDesc('Shown on the card as ★ Nickname. Canopy only, Claude Code ignores it.')
      .addText((t) => t.setPlaceholder('Athena').setValue(data['canopy-name']).onChange(set('canopy-name')));
    new Setting(c).setName('Role badge').setDesc('Short label next to the nickname. Canopy only.')
      .addText((t) => t.setPlaceholder('Reviewer').setValue(data['canopy-role']).onChange(set('canopy-role')));
    new Setting(c).setName('Color').setDesc('Claude Code colour field, also colours the badge.').addDropdown((d) => {
      d.addOption('', 'None');
      for (const k of Object.keys(AGENT_COLORS)) d.addOption(k, k.charAt(0).toUpperCase() + k.slice(1));
      if (data.color && !(data.color in AGENT_COLORS)) d.addOption(data.color, data.color);
      d.setValue(data.color).onChange(set('color'));
    });
    new Setting(c).setName('Model').setDesc('Not set = Claude Code default. inherit = same model as the main session.').addDropdown((d) => {
      for (const m of AGENT_MODELS) d.addOption(m, m || 'Not set');
      if (data.model && !AGENT_MODELS.includes(data.model)) d.addOption(data.model, data.model);
      d.setValue(data.model).onChange(set('model'));
    });
    new Setting(c).setName('Tools').setDesc('Comma-separated, for example Read, Grep, Glob, Bash. Leave empty to allow every tool the main session has.')
      .addText((t) => { t.setPlaceholder('All tools').setValue(data.tools).onChange(set('tools')); t.inputEl.addClass('ar-am-wide'); });

    const area = (label, hint, k, rows, mono) => {
      const w = c.createDiv({ cls: 'ar-am-field' });
      w.createDiv({ cls: 'setting-item-name', text: label });
      w.createDiv({ cls: 'setting-item-description', text: hint });
      const ta = w.createEl('textarea', { cls: 'ar-am-ta' + (mono ? ' is-mono' : ''), attr: { rows: String(rows), spellcheck: 'false' } });
      ta.value = data[k];
      ta.oninput = () => set(k)(ta.value);
      return ta;
    };
    area('Description', 'When Claude should use this agent. Claude reads this to decide, so say what it does and when to call it.', 'description', 3, false);
    area('System prompt', 'Instructions the agent follows (the Markdown body of the file).', 'body', 14, true);

    const err = c.createDiv({ cls: 'ar-am-err ar-am-err-main' });
    const foot = c.createDiv({ cls: 'modal-button-container ar-am-foot' });
    if (!isNew) {
      const del = foot.createEl('button', { cls: 'mod-warning ar-am-del', text: 'Delete' });
      del.onclick = () => this.confirmDelete(x);
    }
    foot.createEl('button', { text: 'Cancel' }).onclick = () => back.onclick();
    const save = foot.createEl('button', { cls: 'mod-cta', text: 'Save', attr: { 'aria-label': 'Save (Ctrl/Cmd + Enter)' } });
    this.saveFn = () => {
      if (!isNew && !this.dirty) { this.showList(); return; } // ไม่ได้แก้อะไร ⇒ ไม่แตะไฟล์
      let file;
      try { file = saveAgentFile(sc, isNew ? null : x.file, isNew ? null : x.text, data, this.items); } catch (e) { err.setText(e.message); return; }
      new Notice(`Saved ${base(file)} in ${sc.hint}. New Claude Code sessions will use it.`);
      this.dirty = false; this.changed(); this.showList();
    };
    save.onclick = () => this.saveFn();
  }
}

const VIEW_TYPE = 'agent-room-view';
const MODES = {
  popup: 'Floating popup',
  left: 'Left panel', 'left-top': 'Left panel, top', 'left-bottom': 'Left panel, bottom',
  right: 'Right panel', 'right-top': 'Right panel, top', 'right-bottom': 'Right panel, bottom',
  main: 'Main area tab', 'main-top': 'Main area, top', 'main-bottom': 'Main area, bottom',
};
const MODE_ICON = { popup: 'app-window', left: 'panel-left', right: 'panel-right', main: 'layout-dashboard', top: 'panel-top', bottom: 'panel-bottom' };
const isSplitMode = (m) => /-(top|bottom)$/.test(m || '');
const CLAUDIAN_VIEW = 'claudian-view';
class AgentRoomView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return 'Canopy Agent Team'; }
  getIcon() { return 'users'; }
  async onOpen() {
    const p = this.plugin;
    if (!p.room.isOpen) { p.tracker.reset(); p.tracker.tick(); }
    p.room.mountView(this, p.leafMode(this.leaf));
    setTimeout(() => p.applyPaneFold(), 60);
  }
  async onClose() { this.plugin.room.unmountView(this); }
}

// ---------- Plugin ----------
module.exports = class AgentRoomPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.settings.win = Object.assign({}, DEFAULTS.win, this.settings.win || {});
    if (!MODES[this.settings.mode]) this.settings.mode = 'popup';
    if (!this.settings.idleV12) { this.settings.keepIdleLeads = 0; this.settings.idleV12 = true; await this.saveSettings(); } // v0.12: session ว่างลงกลุ่ม Idle ทันที
    this.tracker = new Tracker(this);
    this.room = new Room(this);
    this.registerView(VIEW_TYPE, (leaf) => new AgentRoomView(leaf, this));
    this.addRibbonIcon('users', 'Canopy Agent Team', () => this.toggleRoom());
    this.addCommand({ id: 'toggle', name: 'Toggle (saved position)', callback: () => this.toggleRoom() });
    for (const [m, label] of Object.entries(MODES)) this.addCommand({ id: 'open-' + m, name: `Open as ${label}`, callback: () => this.setMode(m) });
    this.addCommand({ id: 'manage-agents', name: 'Manage custom agents', callback: () => this.openAgentManager() });
    this.addCommand({ id: 'demo', name: 'Play 1-minute demo', callback: async () => { await this.openRoom(); this.tracker.startDemo(); } });
    this.addSettingTab(new AgentRoomSettings(this.app, this));
    this.app.workspace.onLayoutReady(() => {
      const hasLeaf = this.app.workspace.getLeavesOfType(VIEW_TYPE).length > 0;
      if (this.settings.mode === 'popup') { if (hasLeaf) this.detachLeaves(); if (this.settings.autoOpen) this.openRoom(); }
      else if (this.settings.autoOpen && !hasLeaf) this.openRoom();
      this.refreshTabTitles();
    });
    this.registerInterval(window.setInterval(() => {
      if (!this.room.isOpen) {
        // แท็บ Canopy Agent Team อยู่ข้างหลัง (Obsidian ยังไม่โหลด view) ⇒ ยังคอยจับงานใหม่เพื่อสลับแท็บมาให้
        if (this.settings.autoReveal && this.app.workspace.getLeavesOfType(VIEW_TYPE).length) this.tracker.tick();
        return;
      }
      this.tracker.tick();
      this.room.render();
    }, 1000));
  }
  onunload() { this.room.unmount(); }

  // แท็บที่ยังไม่ถูกเปิดดู (deferred) Obsidian โชว์ชื่อจาก cache ใน workspace.json ไม่ถาม getDisplayText()
  // ⇒ หลัง rename (v0.12.1 "Agent Room" → "Canopy Agent Team") โหลดแท็บพวกนั้น 1 ครั้ง ให้หัวแท็บ + cache เป็นชื่อใหม่
  async refreshTabTitles() {
    const title = 'Canopy Agent Team';
    if (this.settings.tabTitle === title) return;
    try {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        if (leaf.isDeferred && leaf.loadIfDeferred) await leaf.loadIfDeferred();
        if (leaf.updateHeader) leaf.updateHeader();
      }
      this.app.workspace.requestSaveLayout();
      this.settings.tabTitle = title;
      await this.saveSettings();
    } catch (e) { console.warn('[Canopy] refresh tab title', e); }
  }

  leafMode(leaf) {
    const ws = this.app.workspace, root = leaf.getRoot();
    const base = root === ws.leftSplit ? 'left' : root === ws.rightSplit ? 'right' : 'main';
    // อยู่กลุ่มแท็บของตัวเอง ในช่องที่แบ่งบน-ล่าง ⇒ โหมดด้านบน / ด้านล่าง
    const g = leaf.parent, sp = g && g.parent;
    if (g && g.children && g.children.length === 1 && sp && sp.children && sp.children.length > 1 && sp.direction === 'horizontal') {
      const i = sp.children.indexOf(g);
      if (i === 0) return base + '-top';
      if (i === sp.children.length - 1) return base + '-bottom';
    }
    return base;
  }
  detachLeaves() { for (const l of this.app.workspace.getLeavesOfType(VIEW_TYPE)) l.detach(); }

  async openRoom(mode) {
    mode = mode || this.settings.mode;
    if (mode === 'popup') {
      if (!this.room.isOpen) { this.tracker.reset(); this.tracker.tick(); }
      this.detachLeaves();
      this.room.openPopup();
      return;
    }
    if (this.room.mode === 'popup') this.room.unmount();
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
    if (leaf && this.leafMode(leaf) !== mode) { leaf.detach(); leaf = null; }
    if (!leaf && isSplitMode(mode)) { const [b, p] = mode.split('-'); await this.openSplit(b, p); return; }
    if (!leaf) {
      leaf = mode === 'left' ? ws.getLeftLeaf(false) : mode === 'right' ? ws.getRightLeaf(false) : ws.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    ws.revealLeaf(leaf);
  }
  claudianLeaf() {
    const ws = this.app.workspace;
    return ws.getLeavesOfType(CLAUDIAN_VIEW).find((l) => l.getRoot() === ws.rightSplit) || null;
  }
  // leaf ที่จะไปแบ่งช่องด้วย: ขวา = Claudian, ซ้าย = แท็บที่โชว์อยู่ใน left sidebar, กลาง = โน้ตที่เปิดล่าสุด
  splitTarget(base) {
    const ws = this.app.workspace;
    const notOurs = (l) => l && l.view && l.view.getViewType() !== VIEW_TYPE;
    if (base === 'right') { const c = this.claudianLeaf(); if (c) return c; }
    if (base === 'main') { const r = ws.getMostRecentLeaf ? ws.getMostRecentLeaf(ws.rootSplit) : null; if (notOurs(r)) return r; }
    const side = base === 'left' ? ws.leftSplit : base === 'right' ? ws.rightSplit : ws.rootSplit;
    for (const g of (side && side.children) || []) {
      const kids = (g.children || []).filter(notOurs);
      if (kids.length) return (g.children[g.currentTab] && notOurs(g.children[g.currentTab])) ? g.children[g.currentTab] : kids[0];
    }
    let t = null;
    ws.iterateAllLeaves((l) => { if (!t && l.getRoot() === side && notOurs(l)) t = l; });
    return t;
  }
  async openSplit(base, pos) {
    const ws = this.app.workspace;
    const target = this.splitTarget(base);
    let leaf = null;
    if (target) { try { leaf = ws.createLeafBySplit(target, 'horizontal', pos === 'top'); } catch (e) { console.warn('[Canopy] split failed', e); } }
    if (!leaf) {
      const where = base === 'right' ? 'the right panel' : base === 'left' ? 'the left panel' : 'the main area';
      new Notice('Canopy Agent Team: nothing to split in ' + where + ', opened as a normal tab instead.');
      leaf = base === 'left' ? ws.getLeftLeaf(false) : base === 'right' ? ws.getRightLeaf(false) : ws.getLeaf('tab');
    }
    await leaf.setViewState({ type: VIEW_TYPE, active: false });
    const side = base === 'left' ? ws.leftSplit : base === 'right' ? ws.rightSplit : null;
    if (side && side.collapsed && side.expand) side.expand();
    this.applySplitSize();
    this.applyPaneFold();
    if (target) ws.revealLeaf(target); // ช่องคู่โชว์แท็บเดิม (เช่น Claudian)
    // Obsidian อาจจัดขนาดใหม่หลังแบ่งช่อง ⇒ ตั้งซ้ำอีกรอบแล้วบันทึก layout
    setTimeout(() => { this.applySplitSize(); if (ws.requestSaveLayout) ws.requestSaveLayout(); }, 400);
  }
  // ขนาดช่อง Canopy Agent Team เป็น % ตาม Settings (ทั้งตอนอยู่บนและล่าง)
  applySplitSize() {
    try {
      const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf || !isSplitMode(this.leafMode(leaf))) return;
      const g = leaf.parent, sp = g.parent;
      const others = sp.children.filter((c) => c !== g);
      const pct = Math.min(80, Math.max(15, this.settings.topPct || 30));
      if (!g.setDimension) return;
      g.setDimension(pct);
      for (const c of others) if (c.setDimension) c.setDimension((100 - pct) / others.length);
    } catch (e) { console.warn('[Canopy] could not set pane size', e); }
  }
  closeRoom() { if (this.room.mode === 'popup') this.room.unmount(); else this.detachLeaves(); }
  toggleRoom() { if (this.room.isOpen) this.closeRoom(); else this.openRoom(); }
  onNewTask() {
    if (!this.settings.autoReveal) return;
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (leaf) this.revealQuiet(leaf);
  }
  // โชว์แท็บ Canopy Agent Team โดยไม่ย้าย focus (ช่องพิมพ์ของ Claudian ยังพิมพ์ต่อได้)
  revealQuiet(leaf) {
    try {
      const ws = this.app.workspace, root = leaf.getRoot();
      if ((root === ws.leftSplit || root === ws.rightSplit) && root.collapsed && root.expand) root.expand();
      const g = leaf.parent;
      if (g && g.selectTab && g.children && g.children[g.currentTab] !== leaf) g.selectTab(leaf);
      if (leaf.loadIfDeferred) leaf.loadIfDeferred();
    } catch (e) { console.warn('[Canopy] reveal', e); }
  }
  async togglePaneFold(v) {
    this.settings.paneFolded = v === undefined ? !this.settings.paneFolded : v;
    await this.saveSettings();
    this.applyPaneFold();
  }
  applyPaneFold() {
    const ws = this.app.workspace;
    const leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
    const g = leaf && leaf.parent;
    if (!g || !g.containerEl) return;
    const folded = !!this.settings.paneFolded && isSplitMode(this.leafMode(leaf));
    g.containerEl.toggleClass('ar-pane-folded', folded);
    if (this.room.el) this.room.el.toggleClass('is-folded', folded);
    if (!folded) this.applySplitSize();
    if (this.room.isOpen) this.room.render(true);
    if (ws.requestSaveLayout) ws.requestSaveLayout();
  }
  async setShowFeed(v) { this.settings.showFeed = v; await this.saveSettings(); if (this.room.isOpen) this.room.render(true); }
  async setMode(mode) { this.settings.mode = mode; await this.saveSettings(); await this.openRoom(mode); }
  async saveSettings() { await this.saveData(this.settings); }
  openAgentManager() { new AgentManagerModal(this.app, this).open(); }
};

class AgentRoomSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this; containerEl.empty();
    const s = this.plugin.settings;
    new Setting(containerEl).setName('Position').setDesc('You can also switch from the layout button in the Canopy Agent Team header.').addDropdown((d) => { for (const [m, label] of Object.entries(MODES)) d.addOption(m, label); d.setValue(s.mode).onChange(async (v) => { await this.plugin.setMode(v); }); });
    new Setting(containerEl).setName('Split pane size').setDesc('Canopy Agent Team share (%) in the top / bottom positions (left, right and main area).').addSlider((sl) => sl.setLimits(15, 80, 5).setValue(s.topPct || 30).setDynamicTooltip().onChange(async (v) => { s.topPct = v; await this.plugin.saveSettings(); this.plugin.applySplitSize(); }));
    new Setting(containerEl).setName('Full-height popup').setDesc('The popup opens at full window height every time (you can still resize it).').addToggle((t) => t.setValue(s.popupFullHeight).onChange(async (v) => { s.popupFullHeight = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Open on startup').addToggle((t) => t.setValue(s.autoOpen).onChange(async (v) => { s.autoOpen = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Show Codex').setDesc('Also read ~/.codex/sessions. Codex runs started by Claude via codex exec sit as that Claude\'s helper.').addToggle((t) => t.setValue(s.showCodex).onChange(async (v) => { s.showCodex = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Reveal on new task').setDesc('When you send a new message, switch to the Canopy Agent Team tab (keyboard focus stays where it is).').addToggle((t) => t.setValue(s.autoReveal !== false).onChange(async (v) => { s.autoReveal = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Idle sessions kept at the top').setDesc('Finished sessions that stay in the active group at the top, most recent first (0 = move them to the Idle group right away).').addSlider((sl) => sl.setLimits(0, 5, 1).setValue(s.keepIdleLeads == null ? 0 : s.keepIdleLeads).setDynamicTooltip().onChange(async (v) => { s.keepIdleLeads = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Idle agents to show').setDesc('Finished sessions and helpers sit in the Idle group at the bottom of the room, faded, most recent first. They move back up when they start working again (0 = hide).').addSlider((sl) => sl.setLimits(0, 20, 1).setValue(s.inactiveMax == null ? 8 : s.inactiveMax).setDynamicTooltip().onChange(async (v) => { s.inactiveMax = v; this.plugin.tracker.trimInactive(); this.plugin.tracker.saveInactive(); await this.plugin.saveSettings(); if (this.plugin.room.isOpen) this.plugin.room.render(true); }));
    new Setting(containerEl).setName('Show workflows').setDesc('Needs the Canopy AI Workflow Editor plugin. When an agent reads a rule file that holds a canopy-workflow block (or runs a slash command that has one), the workflow shows as a card under that agent. Click a card to open it in the editor.').addToggle((t) => t.setValue(s.showWorkflows !== false).onChange(async (v) => { s.showWorkflows = v; await this.plugin.saveSettings(); if (this.plugin.room.isOpen) this.plugin.room.render(true); }));
    new Setting(containerEl).setName('Show activity feed').setDesc('The 4-line strip under the room showing who just did what (also in the layout menu).').addToggle((t) => t.setValue(s.showFeed !== false).onChange(async (v) => { await this.plugin.setShowFeed(v); }));
    new Setting(containerEl).setName('Hide commands in balloons').setDesc('Useful for screenshots: Bash commands show only "Running a command".').addToggle((t) => t.setValue(s.hideCommands).onChange(async (v) => { s.hideCommands = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Session idle timeout (minutes)').addSlider((sl) => sl.setLimits(2, 60, 1).setValue(s.activeMinutes).setDynamicTooltip().onChange(async (v) => { s.activeMinutes = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Custom agents').setDesc('Add, edit or delete the subagents in .claude/agents (this vault) and ~/.claude/agents (all projects). Also in the header and the command palette.').addButton((b) => b.setButtonText('Manage').setCta().onClick(() => this.plugin.openAgentManager()));
    new Setting(containerEl).setName('Reset popup position').addButton((b) => b.setButtonText('Reset').onClick(async () => { s.win = Object.assign({}, DEFAULTS.win); await this.plugin.saveSettings(); if (this.plugin.room.mode === 'popup') { this.plugin.room.unmount(); this.plugin.openRoom('popup'); } }));
  }
}
