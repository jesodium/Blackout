// explore.js cue phrases: what trips the demo sequence, and what must not.
const { EXPLORE_RE: E, RETURN_RE: R } = require("../src/sage/explore");
const yes = (re, s) => { if (!re.test(s)) throw new Error(`miss: ${s}`); };
const no = (re, s) => { if (re.test(s)) throw new Error(`false hit: ${s}`); };
["Initiate exploration", "Sage, let's explore!", "start the exploration", "lets go explore", "iniciemos la exploración", "exploremos"].forEach((s) => yes(E, s));
["what do you explore?", "tell me about your exploration", "this is my arm"].forEach((s) => no(E, s));
["okay that's great, return to base", "Sage, head back to base", "go back to the base", "regresa a la base", "volvamos a la base"].forEach((s) => yes(R, s));
["okay that's great, let's go back", "what's on your back?", "can you come back later", "the base of the arm"].forEach((s) => no(R, s));
// a long order is Sage's (autopilot mission), not the demo cue -- returns before any move
const { cueReply } = require("../src/sage/explore");
if (cueReply("let's explore this area, take pictures, analyze them and give me a summary with the sensors", "en") !== null) throw new Error("long order tripped the demo cue");
// autopilot report: min/avg/max, gas warm-up (-1) and missing fields skipped
const { sensorStats } = require("../src/autopilot");
const st = sensorStats([{ temp: 20, gas: -1 }, { temp: 22, gas: 90, dist: 40 }, null, { temp: 24, gas: 80 }]);
const by = Object.fromEntries(st.map((x) => [x.k, x]));
if (by.temp.min !== 20 || by.temp.avg !== 22 || by.temp.max !== 24 || by.gas.n !== 2 || by.gas.avg !== 85 || by.dist.n !== 1 || by.humid) throw new Error("sensorStats: " + JSON.stringify(st));
console.log("cue regexes ok");
process.exit(0);
