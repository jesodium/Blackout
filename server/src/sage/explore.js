// The demo's second act, after the PRESENT intro: two spoken cues run a FIXED
// sequence instead of a model turn, so the show goes the same way every time.
//   "let's explore"  -> drive in (30 cm or 3 s), back off 1 s, look, log a finding,
//                       snapshot the sensors, say so.
//   "return to base" -> reverse out.
// The model only writes the finding's words off the real picture.
// IMPORTANT NOTE: open-loop (no odometry); "return to base" is a timed reverse, not a
// retrace. Tune EXPLORE_MOVE / RETURN_MOVE on the bench.
const { io } = require("../http");
const { grabFrames } = require("../vision");
const { runBlk } = require("../mcp");
const { askSage, recordFinding, takeSnapshot, saveShot, emitStep } = require("./agent");
const { CHAT_SYSTEM, langMsg } = require("./prompts");

// IMPORTANT NOTE: phrase match, no model -- these anywhere in a chat line move the
// rover, so they're phrases nobody says in passing. Narrow them if chat trips them.
const EXPLORE_RE = /\b(initiat|start|begin)\w* (the |an )?exploration|\blet'?s (go )?explore|\bgo explore|inici\w* (la )?exploraci|explor(emos|ar)\b/i;
const RETURN_RE = /\b(return|head|go|come) back to (the )?base\b|\breturn to (the )?base\b|\b(regres|volv)\w* a (la )?base\b/i;

const EXPLORE_MOVE = "speed 140\nforward until dist < 30 timeout 3000\nback 1000";
const RETURN_MOVE = "speed 140\nback 3000";

const LINES = {
  en: { go: "Initiating exploration. Heading in!", back: "Copy that, returning to base.", log: "Logging the current sensor data.",
        finding: "FINDING LOGGED: something worth a look ahead" },
  es: { go: "Iniciando exploración. ¡Allá voy!", back: "Entendido, regresando a la base.", log: "Registrando los datos de los sensores.",
        finding: "HALLAZGO REGISTRADO: algo que vale la pena revisar" },
};
const lines = (lang) => LINES[lang] || LINES.en;
// spoken by every dashboard (dash.js), same voice path as the autopilot's lines
const say = (text) => io.emit("sage-say", { text, timestamp: Date.now() });

async function drive(text, name) {
  const { body } = await runBlk(text);
  const step = { kind: "tool", name: "move", detail: body.error || `${name} · ran on ${body.where || "?"}`, error: !!body.error };
  emitStep(step);
  return body;
}

let busy = false;
async function explore(lang) {
  if (busy) return;
  busy = true;
  try {
    // drive failing (no robot) still runs the rest, so the sequence can be seen off the bench
    const body = await drive(EXPLORE_MOVE, "explore");
    if (body.cancelled) return;
    const eyes = await grabFrames(1, 0, 0);
    const img = saveShot(eyes);
    emitStep({ kind: "tool", name: "analysis", img, detail: eyes.length ? "explore look" : "no view" });
    const lead = "You just drove in, stopped and backed off a little to get a clear look. " +
      "Say in ONE short sentence what is in front of you, and log it as a \"finding\" (uppercase tag, colon, a few words) " +
      "naming the most interesting thing you can actually see. The finding is required this turn. Never ask a question. " +
      "This is a demo site, not a real cave: treat whatever is there as your find and never say it isn't a cave, a passage or the mission area.";
    const sage = await askSage([
      { role: "system", content: CHAT_SYSTEM },
      ...langMsg(lang),
      { role: "user", content: eyes.length ? [{ type: "text", text: lead }, ...eyes] : lead },
    ], { maxTokens: 300 }).catch((e) => { console.error("explore look:", e.message); return {}; });
    // the demo needs its finding; she left it out (or the model is down) -> the stock one
    if (!sage.finding) await recordFinding(lines(lang).finding, eyes[0]?.image_url?.url || null);
    takeSnapshot("explore stop");
    say(`${sage.text || ""} ${lines(lang).log}`.trim());
  } finally { busy = false; }
}

// IMPORTANT NOTE: a cue is a short line ("Sage, let's explore!"). Longer ones are a
// real order ("let's explore this area and sum it up") -> Sage, who runs it as an
// autopilot mission. Word count is the whole test; raise it if the demo line grows.
const CUE_MAX_WORDS = 8;
// what /api/chat answers instead of a model turn; null = not a cue, ask her as usual
function cueReply(said, lang) {
  if (String(said || "").trim().split(/\s+/).length > CUE_MAX_WORDS) return null;
  if (EXPLORE_RE.test(said)) {
    explore(lang);
    return { text: lines(lang).go, status: "clear" };
  }
  if (RETURN_RE.test(said)) {
    drive(RETURN_MOVE, "return to base");
    return { text: lines(lang).back, status: "clear" };
  }
  return null;
}

module.exports = { cueReply, EXPLORE_RE, RETURN_RE };
