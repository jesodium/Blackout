// Sage's half of the dashboard: a chat, sessions, and react-bits' PromptBar.
// Built into public/js/sage.bundle.{js,css} by `npm run build:web`.
//
// The panel opens on HOME: start a session or a temporary chat, or reopen a session.
// A TEMPORARY chat saves nothing and is gone when you leave it.
// A SESSION is a saved folder (server/data/missions/, /api/missions -- the server
// still calls them missions): a title and a description the crew writes, the
// notes Sage keeps across it ("remember"), what she found, and its chats. Every
// turn in one of its chats hands Sage AND Claude the whole folder (folderLine),
// so a new chat already knows what the session is for and what the others said.
// Only a chat (temporary, or one inside a session) shows the prompt bar.
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Camera01Icon, Camera02Icon, ClaudeIcon } from '@hugeicons/core-free-icons';
import PromptBar from './PromptBar';
import SageFace from './SageFace';

// What Sage DID this turn, as small trace rows above her reply (tool calls, arm
// takes, the lamp, notes): the server already returns them as `steps`.
const VERB = { camera: 'looked', armcam: 'looked at gripper', sensors: 'read sensors', arm: 'moved arm', move: 'drive', tape: 'play run', lamp: 'set lamp', autopilot: 'started mission' };
const actsOf = (steps, reply) => [
  ...(steps || []).map((st) => st.error
    ? { k: 'err', verb: '[error]', what: `${VERB[st.name] || st.name}: ${st.detail}` }
    : { k: st.name === 'arm' ? 'arm' : 'tool', verb: VERB[st.name] || st.name, what: String(st.arg || st.detail || '').slice(0, 90) }),
  ...(reply.move ? [{ k: 'tool', verb: 'drive', what: reply.move.replace(/\n/g, ' · ').slice(0, 90) }] : []),
  ...(reply.led != null ? [{ k: 'tool', verb: 'set lamp', what: `→ ${reply.led}` }] : []),
  ...(reply.remember ? [{ k: 'note', verb: 'noted', what: reply.remember }] : []),
];

// @ rows just put the camera's name in the message; Sage picks her own eye from it
const SOURCES = [
  { key: 'front', name: 'Front camera', description: 'cam 0, the headlamp eye', icon: Camera01Icon },
  { key: 'arm', name: 'Arm camera', description: 'cam 1, the gripper view', icon: Camera02Icon }
];
const COMMANDS = [
  { key: 'scan', name: '/scan', description: 'Look ahead and report' },
  { key: 'clear', name: '/clear', description: 'Clear this chat' }
];
// who answers. Sage is the Qwen backend (/api/chat, ~1s); the rest talk to Claude
// directly (/api/claude), the same model/effort lists runClaude() accepts
const CLAUDE_WARN = "This will go to Anthropic's servers and prompts may take longer.";
const MODELS = [
  { key: 'sage', name: 'Sage', badge: 'Recommended', tag: '[FASTEST]', icon: <span className="ascii-face">^_^</span> },
  { key: 'haiku', name: 'Haiku', tag: 'Fast', icon: ClaudeIcon, warn: CLAUDE_WARN },
  { key: 'sonnet', name: 'Sonnet', tag: 'Balanced', icon: ClaudeIcon, warn: CLAUDE_WARN },
  { key: 'opus', name: 'Opus', tag: 'Deep', icon: ClaudeIcon, warn: CLAUDE_WARN },
  { key: 'fable', name: 'Fable', tag: 'Flagship', icon: ClaudeIcon, warn: CLAUDE_WARN }
];
// Sage's are Qwen's reasoning levels (Standard = thinking off, her usual ~1s); Claude's are runClaude()'s
const SAGE_EFFORTS = ['Standard', 'Low', 'Medium', 'High'];
const CLAUDE_EFFORTS = ['Low', 'Medium', 'High', 'Xhigh', 'Max'];

const TEMP = 'temp';   // the chat key of the temporary chat

const keep = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };
const kept = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// old findings carry only a `time` string; new ones the epoch ms `at`
const when = (f) => (f.at ? new Date(f.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : f.time || '');

// what Sage found: the still she saw it in, her line about it, and when. In the chat
// under her reply; in a session's ALL FINDINGS with a jump back to that spot in the chat.
function FindCard({ f, from, onOpen }) {
  return (
    <figure className="find-card">
      <figcaption><b>Finding saved</b><time>{when(f)}</time></figcaption>
      {f.img ? <a href={f.img} target="_blank" rel="noreferrer"><img src={f.img} alt={f.text} loading="lazy" /></a> : null}
      <p>{f.text}</p>
      {onOpen ? <button type="button" className="btn" onClick={onOpen}>Open in “{from}” →</button> : null}
    </figure>
  );
}

// an autopilot run's end: her frames in run order, then min/avg/max per sensor
function ReportCard({ r }) {
  return (
    <figure className="find-card report-card">
      <figcaption><b>Mission report</b><span>{r.steps} turns · {r.finds?.length || 0} findings</span></figcaption>
      {r.shots?.length ? (
        <div className="shots">{r.shots.map((x) => (
          <a key={x.img} href={x.img} target="_blank" rel="noreferrer" title={`#${x.step} ${x.text}`}><img src={x.img} alt={x.text} loading="lazy" /></a>
        ))}</div>
      ) : null}
      {r.stats?.length ? (
        <table><thead><tr><th>sensor</th><th>min</th><th>avg</th><th>max</th></tr></thead>
          <tbody>{r.stats.map((x) => <tr key={x.k}><td>{x.k} <small>{x.unit}</small></td><td>{x.min}</td><td>{x.avg}</td><td>{x.max}</td></tr>)}</tbody></table>
      ) : null}
    </figure>
  );
}

// debug mode: canned server replies, so the chat UI (finding cards, trace rows,
// notes, errors, the thinking face) can be checked with no robot, camera or AI key
const DEBUG_FAKES = [
  { label: 'Finding', by: 'sage', d: { steps: [{ name: 'camera', detail: 'fresh view' }],
    reply: { text: 'There is something red on the left wall, I logged it.', finding: 'Red marker on the left wall, about 40 cm ahead', findingImg: '/debug-finding.svg' } } },
  { label: 'Finding, no pic', by: 'sage', d: { reply: { text: 'Logged it, but my eye was dark.', finding: 'Sensors read a heat spot at 31 °C' } } },
  { label: 'Actions', by: 'sage', d: { reply: { text: 'Looked around, lowered the arm and brightened the lamp.', led: 180 }, steps: [
    { name: 'camera', detail: 'fresh view' }, { name: 'armcam', detail: 'gripper view' }, { name: 'sensors', detail: '42 cm ahead · 24°C' },
    { name: 'arm', detail: 'LOWER → OPEN' }, { name: 'move', detail: 'robot not connected', error: true }] } },
  { label: 'Note', by: 'sage', d: { reply: { text: "I'll remember that.", remember: 'Debug note: the ramp is on the east side' } } },
  { label: 'Report', by: 'sage', d: { reply: { text: 'Survey done. I covered the chamber in 12 turns and logged one drawing on the left wall. Air is clean and steady around 22 degrees.' },
    report: { steps: 12, finds: ['DRAWING DETECTED: looks like a bison'], shots: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ img: '/debug-finding.svg?' + i, step: i, text: 'debug frame' })),
      stats: [{ k: 'temp', unit: '°C', min: 21.4, avg: 22.1, max: 23 }, { k: 'humid', unit: '%', min: 48, avg: 51.2, max: 55 }, { k: 'gas', unit: '/100 gas index', min: 88, avg: 93.5, max: 99 }, { k: 'dist', unit: 'cm', min: 12, avg: 64.3, max: 180 }] } } },
  { label: 'Claude', by: 'claude', d: { text: 'Debug reply from Claude. Nothing was sent to Anthropic.' } },
  { label: 'Long', by: 'sage', d: { reply: { text: 'A long reply to check wrapping. '.repeat(30).trim() } } },
  { label: 'Error', err: 'debug: fake server error (503 AI key not set)' },
  { label: 'Thinking', busy: 3000 }
];

const newChat = (title, messages = []) => ({ id: `c${Date.now()}`, title, messages, findings: [], created: Date.now() });

// title + description: blank to create a session, prefilled to edit one
// the face on Sage's latest reply, read off her own words. IMPORTANT NOTE: keyword match,
// same lists the old dashboard used; a reply that says "no danger" still reads as alert.
const moodOf = (t = '') => {
  t = t.toLowerCase();
  if (/\b(danger|abort|critical|hazard|emergency|evacuat|fire|toxic|peligro|abortar|cr[ií]tico|emergencia|evacua|fuego|t[óo]xico)\b/.test(t)) return 'alert';
  if (/\b(caution|warning|careful|slow|obstacle|collision|bump|elevated|moderate|watch|precauci[óo]n|advertencia|cuidado|lento|obst[áa]cul|colisi[óo]n|moderad|vigila)\b/.test(t)) return 'caution';
  return 'clear';
};

function SessionForm({ session, onSubmit, onCancel }) {
  const [title, setTitle] = useState(session?.title || '');
  const [desc, setDesc] = useState(session?.brief || '');
  return (
    <form className="session-form" onSubmit={(e) => { e.preventDefault(); if (title.trim()) onSubmit(title.trim(), desc.trim()); }}>
      <label>
        <span className="k">Title</span>
        <input value={title} placeholder="East tunnel survey" autoFocus onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        <span className="k">Description</span>
        <textarea rows={4} value={desc} placeholder="What this session is for. Sage and Claude read this in every chat in it."
          onChange={(e) => setDesc(e.target.value)} />
      </label>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={!title.trim()}>{session ? 'Save' : 'Create session'}</button>
      </div>
    </form>
  );
}

// the ⋯ beside New chat. Closes on a pick, an outside click or Esc, and plays its
// exit before unmounting like the prompt bar's menus.
const MENU_EXIT_MS = 140;
function More({ items }) {
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const root = useRef(null);
  const close = () => {
    setLeaving(true);
    setTimeout(() => { setOpen(false); setLeaving(false); }, MENU_EXIT_MS);
  };
  useEffect(() => {
    if (!open || leaving) return undefined;
    const down = (e) => { if (!root.current?.contains(e.target)) close(); };
    const key = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open, leaving]);
  return (
    <div className="more" ref={root}>
      <button type="button" className="btn icon" aria-label="More" aria-haspopup="menu" aria-expanded={open}
        data-on={open ? '' : undefined} onClick={() => (open ? close() : setOpen(true))}>⋯</button>
      {open ? (
        <div className="more-menu" role="menu" data-closing={leaving ? '' : undefined}>
          {items.filter(Boolean).map((it) => (
            <button key={it.label} type="button" role="menuitem" className={it.danger ? 'danger' : ''}
              onClick={() => { close(); it.run(); }}>{it.label}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// Sage's spoken replies: off, Edge neural voices (always there), and Siri in the desktop
// app on a Mac or Deepgram (when the server has a key) everywhere else
const DESKTOP = !!window.blackout?.desktop;
const VOICES = [['off', 'Voice off'], ['edge', 'Edge voice'], ['deepgram', 'Deepgram voice'], ['apple', 'Siri voice']];
function VoiceSel({ voice, providers, onChange }) {
  const siri = DESKTOP && providers.apple;
  const shown = (k) => k === voice || (k === 'apple' ? siri : k === 'deepgram' ? providers.deepgram && !siri : true);
  return (
    <select className="voice-sel" value={voice} aria-label="Sage's voice" title="Read Sage's replies aloud"
      onChange={(e) => onChange(e.target.value)}>
      {VOICES.filter(([k]) => shown(k)).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
    </select>
  );
}

function Sage() {
  const [missions, setMissions] = useState([]);
  const [voice, setVoice] = useState(() => kept('sageVoice') || 'off');
  const [providers, setProviders] = useState({});
  const audio = useRef(null);
  // view: 'home' | 'temp' (temporary chat) | 'new' (session form) | 'session' (its folder) | 'chat' (a session's chat)
  // only 'temp' and 'chat' are chats, and only they get the prompt bar
  const [view, setView] = useState('home');
  const [mid, setMid] = useState('');
  const [cid, setCid] = useState('');
  const [temp, setTemp] = useState([]);
  const [busy, setBusy] = useState(null);   // { by, key } of the turn in flight
  // the prompt bar unmounts outside a chat, so the picks live here and seed it back
  const [who, setWho] = useState(() => kept('sageModel') || 'sage');
  const [effort, setEffort] = useState(() => kept('sageEffort'));
  const [editing, setEditing] = useState(false);   // the open session's title/description form
  const ctl = useRef(null);
  const tempSession = useRef(null);
  const autoChat = useRef(null);   // the chat that started the autopilot (land() sets it)   // claude --resume for the temporary chat
  const list = useRef(null);
  // dashboard debug mode (Debug › Show debug area, ⌘⇧D) also shows DEBUG_FAKES above the prompt bar
  const [debug, setDebug] = useState(() => kept('debug') === '1');
  useEffect(() => {
    const on = (e) => setDebug(e.detail);
    window.addEventListener('blackout-debug', on);
    return () => window.removeEventListener('blackout-debug', on);
  }, []);

  // ---- load + write back ----
  // Every change writes its whole session back, one request at a time so two quick
  // edits can't land out of order.
  const saved = useRef({});
  const chain = useRef(Promise.resolve());
  const queue = (fn) => { chain.current = chain.current.then(fn).catch((e) => console.error('sessions:', e.message)); };
  useEffect(() => {
    fetch('/api/missions').then((r) => (r.ok ? r.json() : [])).then((ms) => {
      for (const m of ms) saved.current[m.id] = m;
      saved.current.loaded = true;
      setMissions(ms);
    }).catch((e) => console.error('sessions:', e.message));
    try { ['sageChat', 'activeMission', 'activeChat'].forEach((k) => localStorage.removeItem(k)); } catch {}   // old keys
  }, []);
  useEffect(() => {
    if (!saved.current.loaded) return;
    for (const m of missions) {
      if (saved.current[m.id] === m) continue;
      saved.current[m.id] = m;
      queue(() => fetch(`/api/missions/${m.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m)
      }));
    }
  }, [missions]);
  useEffect(() => { keep('sageModel', who); keep('sageEffort', effort); }, [who, effort]);

  const mission = missions.find((m) => m.id === mid) || null;
  const chat = mission?.chats.find((c) => c.id === cid) || null;
  // a session or chat deleted out from under the view falls back home
  const at = ((view === 'session' || view === 'findings') && !mission) || (view === 'chat' && !chat) ? 'home' : view;
  const inChat = at === 'temp' || at === 'chat';
  const messages = at === 'temp' ? temp : chat?.messages || [];
  const chatKey = at === 'temp' ? TEMP : cid;

  // updates go by id, so a reply lands in its own chat even if the operator moved on
  const patchMission = (id, fn) => setMissions((ms) => ms.map((m) => (m.id === id ? { ...m, ...fn(m) } : m)));
  const patchChat = (m, c, fn) => patchMission(m, (x) => ({ chats: x.chats.map((y) => (y.id === c ? { ...y, ...fn(y) } : y)) }));
  const push = (t, msg) => (t.key === TEMP ? setTemp((xs) => [...xs, msg]) : patchChat(t.m, t.key, (y) => ({ messages: [...y.messages, msg] })));

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages.length, busy, chatKey, at]);
  // ALL FINDINGS -> "Open in": after the chat mounts (and the effect above pinned it
  // to the bottom), bring that finding's reply into view and flash it
  const jump = useRef(null);
  useEffect(() => {
    const id = jump.current;
    jump.current = null;
    const el = id && list.current?.querySelector(`[data-find="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
  }, [chatKey, at]);

  // ---- voice ----
  useEffect(() => {
    fetch('/api/tts/providers').then((r) => r.json()).then((p) => {
      setProviders(p);
      if (DESKTOP && p.apple) setVoice((v) => (v === 'deepgram' ? 'apple' : v));   // Siri replaces Deepgram in the desktop app
    }).catch(() => {});
  }, []);
  const hush = () => { audio.current?.pause(); audio.current = null; };
  const pickVoice = (v) => { hush(); setVoice(v); keep('sageVoice', v === 'off' ? '' : v); };
  const speak = (text) => {
    hush();
    if (voice === 'off' || !text) return;
    const es = kept('lang') === 'es';
    const q = new URLSearchParams({ text, provider: voice, ...(es ? { voice: 'es-ES-AlvaroNeural' } : {}) });
    audio.current = new Audio(`/api/tts?${q}`);
    audio.current.play().catch(() => {});   // autoplay can refuse before the first click; the reply is still on screen
    return audio.current;
  };
  // The presentation's beats (reply.cues, from routes.js) fire as her voice reaches
  // each one's spot in the text: robot screen flips and the arm take. No voice, or it
  // fails: paced off the text length instead, so the show still runs.
  const playCues = (a, cues, text) => {
    const left = [...cues];
    const fire = (i) => fetch('/api/cue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ i }) }).catch(() => {});
    const tick = (f) => { while (left.length && f >= left[0].at) fire(left.shift().i); };
    let ended = false;
    const end = () => { if (!ended) { ended = true; tick(1); fire('end'); } };
    if (!a) {
      const ms = text.length * 65;   // IMPORTANT NOTE: rough speaking pace, only when there's no audio clip
      cues.forEach((c) => setTimeout(() => tick(c.at), c.at * ms));
      return void setTimeout(end, ms);
    }
    a.addEventListener('timeupdate', () => a.duration && tick(a.currentTime / a.duration));
    a.addEventListener('ended', end);
    a.addEventListener('error', () => { if (!ended) { ended = true; playCues(null, left, text); } });
    a.play().catch(() => { if (!ended) { ended = true; playCues(null, left, text); } });
  };

  // ---- talking ----
  const ask = async (path, body, by, t) => {
    hush();
    setBusy({ by, key: t.key });
    ctl.current = new AbortController();
    try {
      const r = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: ctl.current.signal
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || r.status);
      land(t, by, d);
    } catch (e) {
      push(t, { role: 'assistant', by, err: true, content: e.name === 'AbortError' ? 'stopped' : String(e.message || e) });
    }
    setBusy(null);
  };
  // a server reply landing in its chat: the bubble, voice, cues, notes, findings.
  // The debug buttons hand it canned replies, so they go down this exact path.
  const land = (t, by, d) => {
    const reply = d.reply || {};
    const find = reply.finding ? { id: Date.now(), text: reply.finding, img: reply.findingImg || null, at: Date.now() } : null;
    push(t, { role: 'assistant', by, content: reply.text || d.text || '(no reply)', acts: actsOf(d.steps, reply), ...(find ? { find } : {}), ...(d.report ? { report: d.report } : {}) });
    if (reply.auto) autoChat.current = t;   // the run's report comes back to this chat
    const said = speak(reply.text || d.text);
    if (reply.cues) playCues(said, reply.cues, reply.text);
    if (reply.move) window.dispatchEvent(new CustomEvent('sage-move', { detail: reply.move }));   // dash.js drives it
    if (d.session) {
      if (t.key === TEMP) tempSession.current = d.session;
      else patchChat(t.m, t.key, () => ({ claudeSession: d.session }));
    }
    // notes and findings only have somewhere to live inside a session
    if (t.key !== TEMP && reply.remember) {
      patchMission(t.m, (x) => ({ memory: [...(x.memory || []).filter((n) => n !== reply.remember), reply.remember].slice(-40) }));
    }
    if (t.key !== TEMP && find) {
      patchChat(t.m, t.key, (y) => ({ findings: [...(y.findings || []), { ...find, kind: 'find' }].slice(-40) }));
    }
  };
  // autopilot.js's end-of-run report: into the chat that started it, else the open one.
  // land() reads fresh state every render, the socket handler only ever sees the ref.
  const landNow = useRef(land);
  landNow.current = land;
  const here = useRef(null);
  here.current = at === 'temp' ? { key: TEMP } : at === 'chat' ? { m: mission.id, key: chat.id } : null;
  useEffect(() => {
    const s = window.socket;
    if (!s) return undefined;
    const on = ({ text, status, ...report }) => {
      const t = autoChat.current || here.current;
      autoChat.current = null;
      if (t) landNow.current(t, 'sage', { reply: { text, status }, report });
    };
    s.on('auto-report', on);
    return () => s.off('auto-report', on);
  }, []);

  const send = (text, { model, effort: level }) => {
    const t = at === 'temp' ? { key: TEMP } : { m: mission.id, key: chat.id };
    const history = at === 'temp' ? temp : chat.messages;
    if (text === '/clear') {
      if (t.key === TEMP) { setTemp([]); tempSession.current = null; }
      else patchChat(t.m, t.key, () => ({ messages: [], claudeSession: null }));
      return;
    }
    if (text === '/scan') return ask('/api/scan', {}, 'sage', t);
    const next = [...history.filter((x) => !x.err), { role: 'user', content: text }];
    push(t, next[next.length - 1]);
    if (t.key !== TEMP && !chat.messages.length) patchChat(t.m, t.key, () => ({ title: clip(text, 30) }));
    const folder = t.key === TEMP ? {} : { mission: t.m, chat: t.key };
    if (model.key !== 'sage') {
      const session = t.key === TEMP ? tempSession.current : chat.claudeSession || null;
      return ask('/api/claude', { text, session, lang: kept('lang') || 'en', model: model.key, effort: level.toLowerCase(), ...folder }, 'claude', t);
    }
    // moves: only in the dashboard's AI drive mode (dash.js runs her "move" BLK), else the
    // server tells her she's parked; arm:true -- her recorded arm takes the server plays itself
    return ask('/api/chat', {
      messages: next.filter((x) => x.by !== 'claude').map(({ role, content }) => ({ role, content })),
      lang: kept('lang') || 'en', moves: kept('drive') === 'ai', arm: true, cues: true, effort: level === 'Standard' ? null : level.toLowerCase(), ...folder
    }, 'sage', t);
  };

  const fake = (x) => {
    const t = at === 'temp' ? { key: TEMP } : { m: mission.id, key: chat.id };
    if (x.busy) { setBusy({ by: 'sage', key: t.key }); return setTimeout(() => setBusy(null), x.busy); }
    if (x.err) return push(t, { role: 'assistant', by: 'sage', err: true, content: x.err });
    land(t, x.by, x.d);
  };

  // ---- navigation + session actions ----
  const go = (v, m = mid, c = '') => { setMid(m); setCid(c); setView(v); setEditing(false); };
  const openTemp = () => {   // a temporary chat starts clean every time it's opened from home
    setTemp([]);
    tempSession.current = null;
    go('temp', '');
  };
  const create = (title, brief) => {
    const m = { id: `m${Date.now()}`, title, brief, memory: [], created: Date.now(), chats: [] };
    setMissions((ms) => [...ms, m]);
    go('session', m.id);
  };
  const startChat = () => {
    const n = newChat('New chat');
    patchMission(mission.id, (x) => ({ chats: [...x.chats, n] }));
    go('chat', mission.id, n.id);
  };
  const back = () => {
    if (at === 'temp' && temp.length && !confirm("Leave the temporary chat? It isn't saved.")) return;
    if (at === 'chat' || at === 'findings') go('session');
    else go('home', '');
  };
  const delMission = (m) => {
    if (!confirm(`Delete session "${m.title}" and its ${plural(m.chats.length, 'chat')}?`)) return;
    setMissions((ms) => ms.filter((x) => x.id !== m.id));
    delete saved.current[m.id];
    queue(() => fetch(`/api/missions/${m.id}`, { method: 'DELETE' }));
    if (mid === m.id) go('home', '');
  };
  const delChat = (c) => {
    if (!confirm(`Delete chat "${c.title}"?`)) return;
    patchMission(mission.id, (x) => ({ chats: x.chats.filter((y) => y.id !== c.id) }));
  };
  const clearNotes = () => {
    if (confirm(`Clear all ${plural(mission.memory.length, 'note')} Sage kept in "${mission.title}"?`)) patchMission(mission.id, () => ({ memory: [] }));
  };
  const forget = (note) => patchMission(mission.id, (x) => ({ memory: (x.memory || []).filter((n) => n !== note) }));

  const efforts = who === 'sage' ? SAGE_EFFORTS : CLAUDE_EFFORTS;   // [0] is each list's default
  // every finding in the session, newest first, with the chat it came from
  const finds = mission ? mission.chats.flatMap((c) => (c.findings || []).map((f) => ({ f, c }))).sort((a, b) => (b.f.at || b.f.id) - (a.f.at || a.f.id)) : [];
  const nav = {
    temp: ['Temporary chat', 'not saved'],
    new: ['New session', ''],
    session: [mission?.title, plural(mission?.chats.length || 0, 'chat')],
    findings: ['All findings', mission?.title],
    chat: [chat?.title, mission?.title]
  }[at];

  return (
    <>
      {nav ? (
        <nav className="crumbs" aria-label="Sage">
          <button type="button" className="crumb-back" aria-label={at === 'chat' || at === 'findings' ? `Back to ${mission.title}` : 'Back'} onClick={back}>←</button>
          <span className="crumb-text">
            <span className="crumb-title">{nav[0]}</span>
            {nav[1] ? <span className="crumb-sub">{nav[1]}</span> : null}
          </span>
          {inChat ? <VoiceSel voice={voice} providers={providers} onChange={pickVoice} /> : null}
        </nav>
      ) : null}

      {at === 'home' ? (
        <div className="folder home" key="home">
          <div className="start">
            <SageFace mood="clear" className="big" />
            <button type="button" className="btn primary" onClick={() => go('new', '')}>New session</button>
            <button type="button" className="btn" onClick={openTemp}>Temporary chat</button>
            <span className="k">A temporary chat isn't saved. A session keeps its chats, notes and findings, and every chat in it can see the rest.</span>
          </div>
          {missions.length ? (
            <>
              <h3 className="k">Sessions</h3>
              <ul className="rows">
                {missions.map((m) => (
                  <li key={m.id}>
                    <button type="button" className="row" onClick={() => go('session', m.id)}>
                      <span className="row-t">{m.title}</span>
                      <span className="k">{plural(m.chats.length, 'chat')}</span>
                    </button>
                    <button type="button" className="row-del" aria-label={`Delete ${m.title}`} onClick={() => delMission(m)}>×</button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : at === 'new' ? (
        <div className="folder" key="new">
          <SessionForm onSubmit={create} onCancel={() => go('home', '')} />
        </div>
      ) : at === 'session' ? (
        <div className="folder" key={`s${mission.id}`}>
          {editing ? (
            <SessionForm session={mission} onCancel={() => setEditing(false)}
              onSubmit={(title, brief) => { patchMission(mission.id, () => ({ title, brief })); setEditing(false); }} />
          ) : (
            <div className="folder-actions">
              <button type="button" className="btn primary" onClick={startChat}>+ New chat</button>
              <More items={[
                { label: 'Edit title & description', run: () => setEditing(true) },
                (mission.memory || []).length ? { label: "Clear Sage's notes", run: clearNotes } : null,
                { label: 'Delete session', danger: true, run: () => delMission(mission) }
              ]} />
            </div>
          )}
          {mission.chats.length ? (
            <>
              <h3 className="k">Chats</h3>
              <ul className="rows">
                {mission.chats.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="row" onClick={() => go('chat', mission.id, c.id)}>
                      <span className="row-t">{c.title}</span>
                      <span className="k">{plural(c.messages.length, 'msg')}</span>
                    </button>
                    <button type="button" className="row-del" aria-label={`Delete ${c.title}`} onClick={() => delChat(c)}>×</button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {(mission.memory || []).length ? (
            <>
              <h3 className="k">Sage's notes</h3>
              <ul className="notes">
                {mission.memory.map((n) => (
                  <li key={n}>
                    <span>{n}</span>
                    <button type="button" className="row-del" aria-label="Forget" title="Forget" onClick={() => forget(n)}>×</button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {finds.length ? (
            <>
              <h3 className="k">Found</h3>
              <ul className="rows">
                <li>
                  <button type="button" className="row" onClick={() => go('findings')}>
                    <span className="row-t">All findings</span>
                    <span className="k">{finds.length}</span>
                  </button>
                </li>
              </ul>
            </>
          ) : null}
        </div>
      ) : at === 'findings' ? (
        <div className="folder findings" key={`f${mission.id}`}>
          {finds.length ? finds.map(({ f, c }) => (
            <FindCard key={`${c.id}-${f.id}`} f={f} from={c.title} onOpen={() => { jump.current = f.id; go('chat', mission.id, c.id); }} />
          )) : <span className="k">Nothing found yet.</span>}
        </div>
      ) : (
        <ol id="chat" ref={list} aria-live="polite" key={chatKey}>
          {messages.length === 0 && busy?.key !== chatKey ? (
            <li className="start">
              <SageFace mood="scanning" className="big" />
              <span className="k">
                {at === 'temp' ? "Temporary chat. Nothing here is saved." : `New chat in ${mission.title}. Sage and Claude can see the whole session.`}
              </span>
            </li>
          ) : null}
          {messages.map((x, i) => (
            <li key={i} className={x.role === 'user' ? 'user' : x.err ? 'sage err' : 'sage'} data-by={x.by || 'sage'} data-find={x.find?.id}>
              {i === messages.length - 1 && x.role !== 'user' && (x.by || 'sage') === 'sage' && busy?.key !== chatKey
                ? <SageFace mood={x.err ? 'alert' : moodOf(x.content)} className="reply" gaze={false} /> : null}
              {x.acts?.length ? (
                <ul className="acts">{x.acts.map((a, j) => <li key={j} data-k={a.k}><b>{a.verb}</b>{a.what ? ` ${a.what}` : ''}</li>)}</ul>
              ) : null}
              {x.content}
              {x.find ? <FindCard f={x.find} /> : null}
              {x.report ? <ReportCard r={x.report} /> : null}
            </li>
          ))}
          {busy?.key === chatKey ? (
            busy.by === 'claude'
              ? <li className="sage thinking" data-by="claude">working — Claude can take a while…</li>
              : <li className="sage pondering" data-by="sage"><SageFace mood="thinking" className="mid" /></li>
          ) : null}
        </ol>
      )}

      {inChat ? (
        <div className="pb">
          {debug ? (
            <div className="dbg-fakes" aria-label="Debug: fake replies">
              <span className="k">debug</span>
              {DEBUG_FAKES.map((x) => <button key={x.label} type="button" className="btn" disabled={!!busy} onClick={() => fake(x)}>{x.label}</button>)}
            </div>
          ) : null}
          <PromptBar
            placeholder={who === 'sage' ? 'Ask Sage' : 'Ask Claude'}
            background="var(--bar)"
            color="var(--bar-ink)"
            menuBackground="var(--bar-menu)"
            sources={SOURCES}
            commands={COMMANDS}
            models={MODELS}
            defaultModel={who}
            onModelChange={(x) => {
              // Sage and Claude have different effort lists: crossing over starts at the new list's default
              if ((x.key === 'sage') !== (who === 'sage')) setEffort('');
              setWho(x.key);
            }}
            efforts={efforts}
            defaultEffort={efforts.includes(effort) ? effort : efforts[0]}
            onEffortChange={setEffort}
            sparkFrom={efforts.indexOf(who === 'sage' ? 'Low' : 'Medium')}
            effortHelp={who === 'sage'
              ? 'Standard answers in about a second. Low to High let Sage think first: better on hard questions, a few seconds slower each step.'
              : 'How long Claude thinks before answering. Higher is smarter on hard jobs but slower and uses more of the plan.'}
            busy={!!busy}
            voiceSend
            lang={kept('lang') || 'en'}
            onSend={send}
            onStop={() => {
              ctl.current?.abort();
              hush();
              if (busy?.by === 'claude') fetch('/api/claude/stop', { method: 'POST' }).catch(() => {});
            }}
            width={4000}
          />
        </div>
      ) : null}
    </>
  );
}

createRoot(document.getElementById('sage-root')).render(<Sage />);
