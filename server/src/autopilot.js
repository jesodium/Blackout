// AI drive mode: Sage explores on her own. look (fresh still + sensors + lidar ring)
// -> one small BLK move -> run it through runBlk() (mcp.js: the distance guard, then
// the host tab's playBlk) -> look again. Nobody presses YES, so the run is bounded
// (AUTO_MAX_STEPS) and any `stop` from any dashboard ends it (double space, Stop,
// leaving AI mode). Separate from the chat: the chat stays free while she drives.
// Brought back from 3a3ca30 (removed in 3b271f3), now with recon as the default
// task, the lidar ring for the blind sides, and findings logged as she goes.
// IMPORTANT NOTE: open-loop between looks (no odometry, no map) -- the move log is
// her only memory of where she's been. A lidar-built map is the upgrade.
const { pathToFileURL } = require("url");
const path = require("path");
const { app, io, localReq } = require("./http");
const { usbWrite } = require("./link");
const state = require("./state");
const { hasAI } = require("./brain");
const { grabFrames, getLed } = require("./vision");
const { readingLines } = require("./status");
const { ring } = require("./lidar");
const { runBlk } = require("./mcp");
const { askSage, askConfirm, saveShot, emitStep } = require("./sage/agent");
const { AUTO_SYSTEM, langMsg } = require("./sage/prompts");

const AUTO_MAX_STEPS = parseInt(process.env.AUTO_MAX_STEPS || "60", 10);
const AUTO_MAX_BAD = 3;   // malformed moves in a row before the run gives up
// the pause between one move ending and the next look: settles the chassis (a still
// taken while it rocks is blurred) and keeps her decisions watchable. Bench knob.
const AUTO_PAUSE_MS = parseInt(process.env.AUTO_PAUSE_MS || "1500", 10);
// pivots below this barely move the picture and waste a whole look. Bench knob.
const AUTO_TURN_MIN_MS = parseInt(process.env.AUTO_TURN_MIN_MS || "300", 10);
const TURN_PWM = 255;     // the rover doesn't spin below this (chat.md says the same)
const RECON = "General reconnaissance: explore the area, cover new ground, look closely at anything interesting and log findings.";
const BLK_MJS = pathToFileURL(path.join(__dirname, "..", "public", "js", "blk.mjs")).href;

let auto = null;   // { goal, step } while running; identity is the run token
const autoState = () => ({ on: !!auto, goal: auto?.goal || "", step: auto?.step || 0, max: AUTO_MAX_STEPS });
function autoStop(why) {
  if (!auto) return;
  console.log("Autopilot off:", why);
  auto.why = why;   // the run's own loop reads it for the report
  auto = null;
  io.emit("auto", { ...autoState(), why });
}

// every pivot at full power, her own speed put back after it, short ones floored.
// IMPORTANT NOTE: top level only -- the prompt forbids loops/ifs. Recurse if that changes.
function turnsAt(program, DEFAULT_PWM, minMs = AUTO_TURN_MIN_MS) {
  let cur = DEFAULT_PWM;
  return program.flatMap((n) => {
    if (n.op === "speed" && typeof n.arg === "number") cur = n.arg;
    if (n.op !== "left" && n.op !== "right") return [n];
    const t = typeof n.arg === "number" ? { ...n, arg: Math.max(n.arg, minMs) } : n;
    return [{ op: "speed", arg: TURN_PWM }, t, { op: "speed", arg: cur }];
  });
}
// chat drive: same full-power pivots, no floor (the floor is for autopilot's looks)
async function turboMove(text) {
  const { parse, serialize, DEFAULT_PWM } = await import(BLK_MJS);
  const { program, errors } = parse(text);
  return errors.length ? text : serialize(turnsAt(program, DEFAULT_PWM, 0));
}

// numeric fields worth a min/avg/max in the report
const STAT_FIELDS = [["temp", "°C"], ["humid", "%"], ["pressure", "hPa"], ["gas", "/100 gas index"], ["lux", "lx"], ["dist", "cm"]];
function sensorStats(samples) {
  const out = [];
  for (const [k, unit] of STAT_FIELDS) {
    const vs = samples.map((d) => d?.[k]).filter((v) => typeof v === "number" && !isNaN(v) && !(k === "gas" && v < 0));
    if (!vs.length) continue;
    const r = (n) => Math.round(n * 10) / 10;
    out.push({ k, unit, min: r(Math.min(...vs)), avg: r(vs.reduce((a, b) => a + b, 0) / vs.length), max: r(Math.max(...vs)), n: vs.length });
  }
  return out;
}

// End of a run: her turn-by-turn lines (each one is her read of that turn's frame),
// the findings and the sensor stats go back to her once for a spoken summary.
// The chat that started the run shows it with the pictures (sage.jsx, "auto-report").
// IMPORTANT NOTE: text-only summary call -- the frames were already looked at live,
// one per turn. Attach a few key frames here if her summaries miss visual detail.
const REPORT_SHOTS = 8;
async function report(run, why) {
  const turns = run.turns;
  if (!turns.length) return;
  const stats = sensorStats(turns.map((t) => t.data));
  const finds = turns.filter((t) => t.finding);
  // findings' frames first, then evenly spaced ones, in run order
  const withImg = turns.filter((t) => t.img);
  const pick = new Set(finds.filter((t) => t.img).slice(0, REPORT_SHOTS));
  for (let i = 0; pick.size < REPORT_SHOTS && i < withImg.length; i += Math.max(1, Math.floor(withImg.length / REPORT_SHOTS))) pick.add(withImg[i]);
  const shots = turns.filter((t) => pick.has(t)).map((t) => ({ img: t.img, step: t.step, text: t.finding || t.text }));
  const prompt = `Your autopilot run just ended (${why}).
TASK you were given: ${run.goal}

What you saw and did, turn by turn:
${turns.map((t) => `#${t.step}: ${t.text}${t.finding ? ` [FINDING: ${t.finding}]` : ""}${t.move ? ` (move: ${t.move})` : ""}`).join("\n")}

Sensor readings across the run (min / average / max):
${stats.map((x) => `${x.k}: ${x.min} / ${x.avg} / ${x.max} ${x.unit}`).join("\n") || "(no telemetry)"}

Report back to the crew as Sage. In "text": a spoken summary, 4-8 sentences, no markdown, no lists: what you covered, every finding, anything risky, and what the sensor numbers say about the area (name the real numbers, rounded). Answer with ONLY a JSON object: {"text": "…", "status": "clear"|"caution"|"danger"}`;
  const sage = await askSage([
    { role: "system", content: AUTO_SYSTEM },
    ...langMsg(state.currentLanguage),
    { role: "user", content: prompt },
  ], { maxTokens: 700 }).catch((e) => { console.error("autopilot report:", e.message); return {}; });
  io.emit("auto-report", { text: sage.text || `Run over (${why}). ${finds.length} findings.`, status: sage.status || null, why, steps: turns.length, finds: finds.map((t) => t.finding), stats, shots, timestamp: Date.now() });
}

async function autopilot(goal) {
  const run = auto = { goal, step: 0, turns: [] };
  io.emit("auto", autoState());
  const { parse, serialize, DEFAULT_PWM } = await import(BLK_MJS);
  const log = [];
  let bad = 0, why = "step budget used up";
  try {
    while (auto === run && run.step < AUTO_MAX_STEPS) {
      if (run.step) await new Promise((r) => setTimeout(r, AUTO_PAUSE_MS));
      if (auto !== run) break;
      run.step++;
      io.emit("auto", autoState());
      const data = state.freshData(), lidar = ring();
      const eyes = await grabFrames(1, 0, 0);
      if (auto !== run) break;
      const prompt = `TASK: ${goal}
Turn ${run.step} of ${AUTO_MAX_STEPS}.

Readings right now:
${data ? readingLines(data) : "(no telemetry)"}
${lidar ? `Lidar, nearest thing each way: ${lidar}` : "(no lidar: your sides and back are blind)"}
Headlamp: ${getLed()} of 255.

What you have done so far:
${log.slice(-15).join("\n") || "(nothing yet -- this is your first look)"}
${eyes.length ? "\n(Attached: your forward camera, right now.)" : "\n(Your camera is dark this turn -- do not drive forward blind; turn or raise the headlamp.)"}`;
      const sage = await askSage([
        { role: "system", content: AUTO_SYSTEM },
        ...langMsg(state.currentLanguage),
        { role: "user", content: eyes.length ? [{ type: "text", text: prompt }, ...eyes] : prompt },
      ], { maxTokens: 300, lamp: state.lampAllowed });
      if (auto !== run) break;
      io.emit("auto-say", { text: sage.text, status: sage.status, finding: sage.finding, step: run.step, timestamp: Date.now() });
      const img = saveShot(eyes);
      run.turns.push({ step: run.step, text: sage.text || "", finding: sage.finding || null, move: sage.move?.replace(/\s*\n\s*/g, "; ") || null, img, data });
      if (sage.finding) log.push(`#${run.step}: logged finding "${sage.finding}"`);   // askSage saved it
      if (sage.done) { why = "done: " + sage.text; break; }
      if (!sage.move) { log.push(`#${run.step}: looked, did not move`); continue; }
      const oneLine = sage.move.replace(/\s*\n\s*/g, "; ");
      // ask-first mode: a card per move (instant yes in bypass). No = she looks again.
      if (!await askConfirm("move", oneLine)) {
        if (auto !== run) break;
        log.push(`#${run.step}: "${oneLine}" -- the operator said no, nothing moved; pick something else`);
        continue;
      }
      if (auto !== run) break;
      const { program, errors } = parse(sage.move);
      const { code, body } = await runBlk(errors.length ? sage.move : serialize(turnsAt(program, DEFAULT_PWM)));
      if (auto !== run) break;
      emitStep({ kind: "tool", name: "autopilot", arg: oneLine, img, detail: body.error || `ran on ${body.where || "?"}` });
      // a malformed move is her mistake, not the run's: the parser's error goes back
      // as this turn's result so she rewrites it. Only a streak ends the run.
      if (code === 400) {
        log.push(`#${run.step}: "${oneLine}" was REJECTED (${body.error}) -- nothing moved; rewrite it using only the listed line shapes`);
        if (++bad >= AUTO_MAX_BAD) { why = `${bad} unreadable moves in a row: ${body.error}`; break; }
        continue;
      }
      bad = 0;
      if (code !== 200 || body.error) { why = body.error || `move failed (${code})`; break; }
      if (body.cancelled) { why = "cancelled from the dashboard"; break; }
      const after = state.freshData();
      log.push(`#${run.step}: ${oneLine}${after ? ` -> dist now ${after.dist} cm` : ""}`);
    }
  } catch (err) {
    why = "error: " + err.message;
    console.error("autopilot:", err.message);
  }
  if (auto === run) { usbWrite("stop"); io.emit("cmd", "stop"); autoStop(why); }
  await report(run, run.why || why);
}
// chat's "auto" field and the goal box both land here; empty goal = recon
function startAuto(goal) {
  autoStop("replaced by a new run");
  autopilot(String(goal || "").trim().slice(0, 300) || RECON);
}

// {goal} starts (empty goal = recon), {stop: true} stops
app.post("/api/auto", (req, res) => {
  if (!localReq(req)) return res.status(403).json({ error: "loopback only" });
  if (req.body?.stop) { autoStop("stopped by operator"); return res.json(autoState()); }
  if (!hasAI) return res.status(503).json({ error: "AI key not set" });
  startAuto(req.body?.goal);
  res.json(autoState());
});
app.get("/api/auto", (_req, res) => res.json(autoState()));

// any dashboard's stop ends the run (clients.js forwards the command itself)
io.on("connection", (socket) => {
  socket.emit("auto", autoState());
  socket.on("cmd", (w) => { if (w === "stop") autoStop("stop pressed"); });
});

module.exports = { turboMove, startAuto, sensorStats };
