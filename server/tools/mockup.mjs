// Staged screenshot of the desktop app: boots electron on a spare port, swaps the
// page's socket + api fetches for canned data before any script runs (cam stream,
// sensors, lidar, arm pose, a linked robot, a Sage chat), then shoots the window.
// Nothing reaches the robot or data/: every non-GET /api call and the missions PUT are swallowed.
//   node tools/mockup.mjs [out.png]      W=1440 H=900 SCALE=2 THEME=dark|light
// IMPORTANT NOTE: the dialogue/numbers are made up for marketing, edit STAGE below.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ELECTRON_DIR = path.join(HERE, "..", "..", "electron");
const PORT = 3112, CDP = "http://127.0.0.1:9336"   // node resolves localhost to ::1, devtools only binds v4;
const OUT = path.resolve(process.argv[2] || "mockup.png");
const W = +process.env.W || 1680, H = +process.env.H || 1050, SCALE = +process.env.SCALE || 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const now = Date.now(), min = 60000;
const STAGE = {
  theme: process.env.THEME || "dark",
  cam: "/findings/1789137267149.jpg",   // a real front-cam still from the practice cave
  sensors: { temp: 21.4, humid: 58, dist: 42, pressure: 1012.3, alt: 0.4, lux: 36, gas: 94 },
  arm: { base: 104, shoulder: 140, elbow: 40, gripper: 100 },
  auto: { on: true, step: 4, max: 12 },
  aiLast: "looked · painted vessel on the right, 25 cm",
  findings: [
    { timestamp: now - 2 * min, text: "VESSEL: painted clay vessel, intact, 25 cm ahead on the right", img: "/findings/1789146577425.jpg" },
    { timestamp: now - 9 * min, text: "FIGURINE: carved stone figure by the east wall", img: "/findings/1789058456141.jpg" },
    { timestamp: now - 14 * min, snap: true, text: "21.4 °C · 58 % · gas 94/100" },
  ],
  mission: {
    id: "m1795000000000", title: "Chamber B survey", brief: "Map the second chamber and log anything man-made.",
    created: now - 30 * min, memory: ["Ramp into chamber B is on the east side"],
    chats: [{
      id: "c1795000000001", title: "Approach the vessel", created: now - 20 * min,
      findings: [{ id: 1, at: now - 2 * min, text: "Painted clay vessel, intact, 25 cm ahead on the right", img: "/findings/1789146577425.jpg" }],
      messages: [
        { role: "user", content: "Sage, what's ahead of us?" },
        { role: "assistant", by: "sage", acts: [{ k: "tool", verb: "looked", what: "fresh view" }, { k: "tool", verb: "read sensors", what: "42 cm ahead · 21°C" }],
          content: "Narrow chamber, about 40 cm to the far wall. There's a clay vessel on the right with a small figurine next to it. Air is clean, gas index 94." },
        { role: "user", content: "Get closer to the vessel and log it." },
        { role: "assistant", by: "sage", acts: [{ k: "tool", verb: "drive", what: "fwd 20" }, { k: "tool", verb: "looked", what: "fresh view" }],
          find: { id: 1, at: now - 2 * min, text: "Painted clay vessel, intact, 25 cm ahead on the right", img: "/findings/1789146577425.jpg" },
          content: "Moved 20 cm forward. The vessel looks intact, with painted bands around the neck. Logged it." },
        { role: "user", content: "Can the arm reach it?" },
        { role: "assistant", by: "sage", acts: [{ k: "tool", verb: "looked at gripper", what: "gripper view" }, { k: "arm", verb: "moved arm", what: "LOWER → OPEN" }],
          content: "Yes, it's in reach. I lowered the arm and opened the gripper, but I'd rather not grab something this old. Want a closer photo instead?" },
      ],
    }],
  },
};

// runs in the page before dash.js / sage.bundle.js; `S` is STAGE
function stage(S) {
  for (const [k, v] of Object.entries({ theme: S.theme, lang: "en", drive: "ai", camRot: "0", sageVoice: "off", debug: "0" })) localStorage.setItem(k, v);

  // fake socket.io: dash.js and Sage share it (window.socket); __fire plays server events
  const subs = {};
  const sock = { connected: true, id: "mock",
    on(e, f) { (subs[e] ||= []).push(f); return sock; },
    once(e, f) { const g = (...a) => { sock.off(e, g); f(...a); }; return sock.on(e, g); },
    off(e, f) { subs[e] = (subs[e] || []).filter((x) => x !== f); return sock; },
    emit() { return sock; } };
  window.__fire = (e, ...a) => (subs[e] || []).forEach((f) => f(...a));
  Object.defineProperty(window, "io", { get: () => () => sock, set() {} });   // the real /socket.io script loses

  const json = (v) => Promise.resolve(new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } }));
  const real = window.fetch.bind(window);
  let jpg = null;
  const mjpeg = () => new Response(new ReadableStream({
    async start(c) {
      jpg ||= new Uint8Array(await (await real(S.cam)).arrayBuffer());
      const head = new TextEncoder().encode(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`);
      setInterval(() => { c.enqueue(head); c.enqueue(jpg); }, 100);
    },
  }));
  window.fetch = (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url, location.href), m = (init.method || "GET").toUpperCase();
    if (u.pathname.endsWith("/stream")) return Promise.resolve(mjpeg());
    if (!u.pathname.startsWith("/api/") || u.host !== location.host) return real(input, init);
    if (m !== "GET") return json({ ok: true });
    return ({ "/api/bridge": json({ running: true, usb: false }), "/api/cams": json([true]), "/api/cloud": json({ sage: true, tts: true }),
      "/api/missions": json([S.mission]), "/api/findings": json(S.findings) })[u.pathname] || real(input, init);
  };
}

// lidar: a ~1.8 x 1.3 m chamber, rover a bit left of centre, the vessel at ~35° and 30 cm
function scan() {
  const out = new Array(360).fill(0), [L, R, F, B] = [1400, 1900, 2700, 1300];
  for (let d = 0; d < 360; d++) {
    const a = (d * Math.PI) / 180, x = Math.sin(a), y = Math.cos(a);
    let r = Math.min(x > 0 ? R / x : x < 0 ? -L / x : 1e9, y > 0 ? F / y : y < 0 ? -B / y : 1e9);
    if (d >= 30 && d <= 42) r = 300 + Math.abs(d - 36) * 6;
    if (d >= 330 && d <= 336) r = 480;   // the figurine
    out[d] = (d >= 160 && d <= 175) ? 0 : Math.round(r + (Math.random() - 0.5) * 18);   // a dropout behind, like a real one
  }
  return out;
}

// the binary itself, not .bin/electron: killing that wrapper orphans the app
const proc = spawn(createRequire(path.join(ELECTRON_DIR, "main.js"))("electron"), [ELECTRON_DIR, "--remote-debugging-port=9336"], {
  env: { ...process.env, PORT: String(PORT) }, stdio: "ignore",
});
let ws;
try {
  let tgt = null;
  for (let i = 0; i < 60 && !tgt; i++) {
    await sleep(500);
    tgt = await fetch(CDP + "/json/list").then((r) => r.json())
      .then((l) => l.find((t) => t.type === "page" && t.url.startsWith(`http://localhost:${PORT}`))).catch(() => null);
  }
  if (!tgt) throw new Error("electron window never loaded the dashboard");

  ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); pending.get(m.id)?.(m); pending.delete(m.id); };
  const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval failed");
    return r.result.result.value;
  };
  const fire = (e, ...a) => ev(`window.__fire(${[e, ...a].map((x) => JSON.stringify(x)).join(",")}); return 1;`);

  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${stage})(${JSON.stringify(STAGE)})` });
  await send("Page.reload", { ignoreCache: true });
  await sleep(2500);

  await fire("connect");
  await fire("lidar", { state: "live", model: "RPLIDAR C1", port: "/dev/cu.usbserial" });
  // the usb log's "arm <joint> @ <deg>" sets the pose outright
  await fire("cmd", "armen,1");
  for (const [j, d] of Object.entries(STAGE.arm)) await fire("serial-line", { line: `arm ${j} @ ${d}` });
  await fire("cmd", `armto,1,${STAGE.arm.shoulder}`);   // a no-op move: flips the badge from limp to live
  await fire("auto", STAGE.auto);
  await ev(`document.getElementById("ai-last").textContent = ${JSON.stringify(STAGE.aiLast)}; return 1;`);
  await fire("sage-finding", STAGE.findings[0]);   // badge shows one new

  // Sage: home -> the session -> its chat
  await ev(`document.querySelector(".sage .rows .row")?.click(); return 1;`); await sleep(500);
  await ev(`document.querySelector(".sage .rows .row")?.click(); return 1;`); await sleep(500);

  // a couple of seconds of live data so the lidar eases in, ping settles, the arm glides to pose
  // live data keeps ticking in the page so ping never goes stale before the shot
  await ev(`const scan = ${scan}, S = ${JSON.stringify(STAGE.sensors)};
    setInterval(() => window.__fire("sensor-data", { ...S, temp: +(S.temp + Math.random() * 0.2).toFixed(1), timestamp: Date.now() - 14 - Math.round(Math.random() * 12) }), 200);
    setInterval(() => window.__fire("lidar-scan", scan()), 50); return 1;`);
  await sleep(2500);
  // capped: lazy imgs in closed dialogs never decode
  await ev(`await Promise.race([Promise.all([...document.images].map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 3000))]); await document.fonts.ready; document.querySelector("#chat > li:last-child")?.scrollIntoView({ block: "end" }); return 1;`);
  await sleep(400);

  const { data } = (await send("Page.captureScreenshot", { format: "png" })).result;
  fs.writeFileSync(OUT, Buffer.from(data, "base64"));
  console.log("wrote", OUT, `${W * SCALE}x${H * SCALE}`);
} finally {
  ws?.close();
  proc.kill();
}
