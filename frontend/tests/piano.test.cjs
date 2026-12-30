/* Unit tests for the sampled piano engine. Run with `npm test`. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const ts = require("typescript");

const SRC = path.join(__dirname, "..", "src");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "public/samples/salamander-v1/manifest.json"), "utf8"));

const cache = new Map();
function load(id) {
  if (cache.has(id)) return cache.get(id).exports;
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(SRC, `${id}.ts`), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const mod = { exports: {} };
  cache.set(id, mod);
  new Function("require", "module", "exports", outputText)((name) => load(name.slice(2)), mod, mod.exports);
  return mod.exports;
}

const { SampleBank } = load("lib/instruments/sample-bank");
const { performNotes, allocateVoices, supportedControls } = load("lib/instruments/performance");
const { velocityToGain } = load("lib/instruments/sampler");
const { PIANO_PROFILE, describePianoProgress } = load("lib/piano-sampler");
const store = load("lib/session-store");
const caps = PIANO_PROFILE.capabilities;

let fetched, broken;
global.OfflineAudioContext = class {
  async decodeAudioData(data) {
    if (data.byteLength === 0) throw new Error("bad");
    const samples = new Float32Array(1000).fill(0.5);
    return { length: 1000, numberOfChannels: 2, sampleRate: 48000, duration: 1000 / 48000, getChannelData: () => samples };
  }
};
global.fetch = async (url) => {
  fetched.push(url);
  if (broken(url)) return new Response("", { status: 503 });
  return url.endsWith("manifest.json") ? new Response(JSON.stringify(MANIFEST)) : new Response(new Uint8Array([1, 2, 3]));
};
beforeEach(() => { fetched = []; broken = () => false; });
const bank = (extra) => new SampleBank({ basePath: "/s", retries: 0, ...extra });
const req = (pitch, velocity = 90) => ({ pitch, velocity });

test("each sample is fetched once, even for concurrent loads", async () => {
  const b = bank();
  await Promise.all([b.load([req(60), req(61)]), b.load([req(60), req(61)])]);
  await b.load([req(59)]);
  assert.deepEqual(fetched, ["/s/manifest.json", "/s/firm/60.mp3"]);
});

test("velocity selects the layer and pitch is shifted from the root", async () => {
  const b = bank();
  const cases = [[30, "soft"], [60, "medium"], [90, "firm"], [120, "loud"]];
  await b.load(cases.map(([v]) => req(61, v)));
  for (const [v, layer] of cases) assert.equal(b.resolve(61, v).layer, layer);
  assert.ok(Math.abs(b.resolve(61, 90).playbackRate - 2 ** ((1 - 0.06) / 12)) < 1e-9);
});

test("velocity gain rises smoothly across layer boundaries", () => {
  for (let v = 2; v <= 127; v++) {
    const step = 20 * Math.log10(velocityToGain(v, 30) / velocityToGain(v - 1, 30));
    assert.ok(step > 0 && step < 0.5);
  }
});

test("failures are reported and recover on retry without refetching good samples", async () => {
  const b = bank();
  broken = (url) => url.endsWith("firm/60.mp3");
  assert.equal(await b.load([req(60), req(63)]), "partial");
  assert.equal(b.resolve(60, 90).root, 63);
  assert.match(describePianoProgress(b.progress()), /1 of 2 piano samples failed/);
  broken = () => false;
  fetched = [];
  assert.equal(await b.retry([req(60), req(63)]), "ready");
  assert.deepEqual(fetched, ["/s/firm/60.mp3"]);

  const c = bank();
  broken = () => true;
  assert.equal(await c.load([req(60)]), "fallback");
  assert.match(describePianoProgress(c.progress()), /HTTP 503.*fallback synth/);
  broken = () => false;
  assert.equal(await c.retry([req(60)]), "ready");
});

test("decoded audio beyond the budget is evicted", async () => {
  const b = bank({ memoryBudgetBytes: 16000 });
  await b.load([req(48), req(60)]);
  await b.load([req(72)]);
  assert.equal(b.memoryBytes, 16000);
});

const win = { origin: 10, fromStep: 0, endStep: 64, secondsPerStep: 0.125 };
const note = (pitch, startStep, durationSteps, extra) => ({ id: "n", pitch, startStep, durationSteps, velocity: 80, ...extra });

test("note timing and resuming mid-note", () => {
  const [n] = performNotes([note(60, 4, 8)], undefined, caps, win);
  assert.equal(n.start, 10.5);
  assert.equal(n.release, 11.5);
  const [r] = performNotes([note(60, 4, 8)], undefined, caps, { ...win, fromStep: 8 });
  assert.equal(r.start, 10);
  assert.equal(r.offset, 0.5);
  assert.equal(r.release, 10.5);
  assert.deepEqual(performNotes([note(NaN, 0, 4), note(60, 0, 0)], undefined, caps, win), []);
});

test("articulations change length and velocity", () => {
  const notes = [note(60, 0, 4), note(62, 5, 4)];
  const [stac] = performNotes(notes, { articulation: "staccato" }, caps, win);
  assert.ok(stac.release - stac.start <= 0.1801);
  const [leg, next] = performNotes(notes, { articulation: "legato" }, caps, win);
  assert.ok(leg.release > next.start);
  assert.equal(performNotes([note(60, 0, 4, { articulation: "accent" })], undefined, caps, win)[0].velocity, 102);
});

test("sustain pedal holds notes until the pedal lifts", () => {
  const [n] = performNotes([note(60, 0, 4)], { pedal: [{ startStep: 2, endStep: 16 }] }, caps, win);
  assert.equal(n.keyUp, 10.5);
  assert.equal(n.release, 12);
  assert.equal(performNotes([note(60, 0, 4)], { sustain: true }, caps, win)[0].release, 18);
});

test("unsupported expression is ignored", () => {
  const c = supportedControls({ vibratoDepth: 50, pitchBendSemitones: 2, expression: 7 }, caps);
  assert.equal(c.vibratoDepth, 0);
  assert.equal(c.pitchBendSemitones, 0);
  assert.equal(c.expression, 1);
});

test("restrikes and the polyphony limit cut earlier voices", () => {
  const notes = performNotes([note(60, 0, 16), note(64, 1, 16), note(60, 2, 16), note(67, 3, 16)], undefined, caps, win);
  const ends = notes.map((n) => n.release);
  assert.deepEqual(allocateVoices(notes, ends, 8), [10.25, Infinity, Infinity, Infinity]);
  assert.deepEqual(allocateVoices(notes, ends, 2), [10.25, 10.375, Infinity, Infinity]);
});

test("performance data counts as a change and old fingerprints are unaffected", () => {
  const s = store.emptySession(null);
  assert.ok(!store.sessionFingerprint(s).includes("performance"));
  const t = { ...s, tracks: s.tracks.map((x, i) => (i ? x : { ...x, performance: { sustain: true } })) };
  assert.notEqual(store.sessionFingerprint(s), store.sessionFingerprint(t));
});
