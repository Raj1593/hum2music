/* Offline renders of the real sampler with the real samples. Runs inside the page. */
window.runRenderChecks = async function runRenderChecks() {
  const { performNotes } = window.__require("lib/instruments/performance");
  const { pianoSampler, PIANO_PROFILE } = window.__require("lib/piano-sampler");
  const SR = 48000;
  const out = [];
  const check = (name, ok, detail) => out.push({ name, ok: !!ok, detail: String(detail) });
  const db = (x) => 20 * Math.log10(x + 1e-12);
  const f1 = (x) => x.toFixed(1);
  const N = (pitch, start = 0.05, len = 1, velocity = 90) => ({ pitch, velocity, start, keyUp: start + len, release: start + len, offset: 0, articulation: "normal" });

  async function render(notes, seconds, setup) {
    await pianoSampler.load(notes.map((n) => ({ pitch: n.pitch, velocity: n.velocity })));
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
    const inst = pianoSampler.createInstrument(ctx, ctx.destination);
    if (setup) setup(inst, ctx); else inst.schedule(notes);
    const buf = await ctx.startRendering();
    await new Promise((r) => setTimeout(r, 50)); // "ended" events are delivered asynchronously.
    const l = buf.getChannelData(0), r = buf.getChannelData(1);
    const x = new Float32Array(l.length);
    let peak = 0;
    for (let i = 0; i < x.length; i++) { x[i] = (l[i] + r[i]) / 2; peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i])); }
    return { x, peak, inst };
  }
  const rms = (x, a, b) => { let s = 0; const i0 = Math.floor(a * SR), i1 = Math.min(x.length, Math.floor(b * SR)); for (let i = i0; i < i1; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
  const hz = (p) => 440 * 2 ** ((p - 69) / 12);
  // Magnitude at one frequency (Goertzel on a Hann window).
  function mag(x, f, a, b) {
    const i0 = Math.floor(a * SR), n = Math.floor((b - a) * SR), w = (2 * Math.PI * f) / SR, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < n; i++) { const s = x[i0 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)) + c * s1 - s2; s2 = s1; s1 = s; }
    return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / n;
  }
  function cents(x, p) {
    const f = hz(p) * (p < 48 ? 3 : 1);
    let best = 0, at = 0;
    for (let c = -60; c <= 60; c += 2) { const m = mag(x, f * 2 ** (c / 1200), 0.15, 0.95); if (m > best) { best = m; at = c; } }
    return at;
  }
  const maxStep = (x, a, b) => { let m = 0; for (let i = Math.floor(a * SR) + 1; i < Math.floor(b * SR); i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return m; };

  // 1. Registers
  const levels = [];
  for (const p of [36, 47, 60, 70, 84, 96]) {
    const { x } = await render([N(p, 0.05, 1.2)], 1.3);
    const c = cents(x, p), lvl = db(rms(x, 0.05, 0.45));
    levels.push(lvl);
    let on = 0; const pk = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    while (Math.abs(x[on]) < pk * 0.05) on++;
    check(`register: MIDI ${p} pitch and onset`, Math.abs(c) <= 25 && on / SR - 0.05 < 0.05, `${c} cents, ${f1(lvl)} dBFS, onset ${f1((on / SR - 0.05) * 1000)} ms`);
  }
  const spread = Math.max(...levels) - Math.min(...levels);
  check("register: level consistency C2-C7", spread < 8, `${f1(spread)} dB spread`);

  // 2. Velocity
  const vel = [];
  for (const v of [20, 45, 65, 90, 120]) {
    const { x } = await render([N(60, 0.05, 0.6, v)], 0.7);
    vel.push(db(rms(x, 0.05, 0.45)));
  }
  check("velocity: louder with each step", vel.every((l, i) => !i || l > vel[i - 1] + 1), vel.map(f1).join(" < ") + " dBFS");
  const lo = await render([N(60, 0.05, 0.6, 78)], 0.7), hi = await render([N(60, 0.05, 0.6, 79)], 0.7);
  const jump = db(rms(hi.x, 0.05, 0.45)) - db(rms(lo.x, 0.05, 0.45));
  check("velocity: no jump at layer boundary", Math.abs(jump) < 2.5, `${f1(jump)} dB`);
  const bright = (x) => { let e = 0, d = 0; for (let i = 2401; i < 0.4 * SR; i++) { e += x[i] ** 2; d += (x[i] - x[i - 1]) ** 2; } return d / e; };
  const soft = await render([N(60, 0.05, 0.6, 40)], 0.7), hard = await render([N(60, 0.05, 0.6, 120)], 0.7);
  check("velocity: harder notes are brighter", bright(hard.x) > bright(soft.x) * 1.2, `${(bright(hard.x) / bright(soft.x)).toFixed(2)}x high-frequency ratio`);

  // 3. Chords
  const chord = [48, 55, 60, 64, 67, 72];
  const ch = await render(chord.map((p) => N(p)), 1.1);
  const present = chord.filter((p) => mag(ch.x, hz(p), 0.2, 0.9) > 4 * mag(ch.x, hz(p + 1), 0.2, 0.9));
  check("chords: all six notes present", present.length === 6, `${present.length}/6, peak ${f1(db(ch.peak))} dBFS`);

  // 4. Fast sequences
  const fast = Array.from({ length: 32 }, (_, i) => N(60 + (i % 8) * 2, 0.05 + i * 0.0625, 0.05));
  const fr = await render(fast, 3.4);
  const gaps = fast.filter((n) => rms(fr.x, n.start, n.start + 0.06) < 0.005).length;
  check("fast: 16 notes/s all sound and end silent", gaps === 0 && rms(fr.x, 3.2, 3.4) === 0 && fr.inst.activeVoices() === 0, `${gaps} gaps, ${fr.inst.activeVoices()} voices left`);
  const rep = await render(Array.from({ length: 12 }, (_, i) => N(60, 0.05 + i * 0.1, 0.5)), 2.6);
  const single = await render([N(60, 0.05, 0.5)], 0.7);
  check("fast: repeated key does not pile up", rep.peak < single.peak * 2.2 && rms(rep.x, 2.5, 2.6) === 0 && rep.inst.activeVoices() === 0, `peak ${(rep.peak / single.peak).toFixed(2)}x one note`);

  // 5. Sustain and release
  const held = await render([N(60, 0.05, 4)], 4.2);
  check("sustain: held note still rings after 3 s", db(rms(held.x, 3, 3.5)) > -60, `${f1(db(rms(held.x, 3, 3.5)))} dBFS`);
  const rel = await render([N(60, 0.05, 1)], 2.2);
  const before = rms(rel.x, 0.95, 1.05), mid = rms(rel.x, 1.3, 1.4);
  check("release: decays after note-off then silent", mid < before * 0.2 && mid > 0 && rms(rel.x, 1.9, 2.2) === 0, `${f1(db(mid / before))} dB after 0.3 s`);
  check("release: no discontinuity", maxStep(rel.x, 1.04, 1.1) <= maxStep(rel.x, 0.9, 1.04) * 1.2, "sample step within prior range");
  const top = await render([N(93, 0.05, 0.1)], 1);
  const damped = await render([N(84, 0.05, 0.1)], 1);
  const tail = (r) => db(rms(r.x, 0.5, 0.6) / rms(r.x, 0.05, 0.15));
  check("release: undamped top notes ring longer", tail(top) > tail(damped) + 10, `${f1(tail(top))} vs ${f1(tail(damped))} dB`);

  const win = { origin: 0.05, fromStep: 0, endStep: 64, secondsPerStep: 0.125 };
  const written = [{ id: "a", pitch: 60, startStep: 0, durationSteps: 2, velocity: 90 }];
  const perf = (c) => performNotes(written, c, PIANO_PROFILE.capabilities, win);
  const ped = await render(perf({ pedal: [{ startStep: 0, endStep: 16 }] }), 3.2);
  check("pedal: holds note and releases on pedal up", rms(ped.x, 1.5, 1.8) > 0.001 && rms(ped.x, 3, 3.2) === 0, `${f1(db(rms(ped.x, 1.5, 1.8)))} dBFS while held`);
  const live = await render([N(60)], 3, (inst) => { inst.setSustainPedal(true, 0); inst.noteOn(60, 90, 0.05); inst.noteOff(60, 0.3); inst.setSustainPedal(false, 1.8); });
  check("pedal: live note on/off with pedal", rms(live.x, 1.2, 1.5) > 0.001 && rms(live.x, 2.7, 3) === 0, "held then released");
  const long = [{ ...written[0], durationSteps: 8 }];
  const st = await render(performNotes(long, { articulation: "staccato" }, PIANO_PROFILE.capabilities, win), 1.2);
  const nm = await render(performNotes(long, {}, PIANO_PROFILE.capabilities, win), 1.2);
  check("articulation: staccato shorter than normal", rms(st.x, 0.7, 0.9) === 0 && rms(nm.x, 0.7, 0.9) > 0.001, "silent at 0.7 s");
  const ex = await render([N(60, 0.2)], 1.3, (inst) => { inst.setControls({ expression: 0.5 }); inst.schedule([N(60, 0.2)]); });
  const full = await render([N(60, 0.2)], 1.3);
  const ratio = rms(ex.x, 0.3, 0.8) / rms(full.x, 0.3, 0.8);
  check("expression: scales level", Math.abs(ratio - 0.5) < 0.02, ratio.toFixed(3));

  // Stop mid-note and resume mid-note.
  const stopped = await render([N(48, 0.05, 2), N(60, 1.5, 1)], 2, (inst, ctx) => {
    inst.schedule([N(48, 0.05, 2), N(60, 1.5, 1)]);
    ctx.suspend(0.6).then(() => { inst.stop(); ctx.resume(); });
  });
  check("stop: fades out and cancels future notes", rms(stopped.x, 0.7, 2) === 0 && maxStep(stopped.x, 0.59, 0.65) <= maxStep(stopped.x, 0.5, 0.59) * 1.2, "silent 100 ms after stop");
  const resumed = await render([{ ...N(48, 0.1, 1), offset: 0.5 }], 1.2);
  check("resume: mid-note entry fades in", rms(resumed.x, 0.1, 0.103) < rms(resumed.x, 0.13, 0.2) * 0.3, "soft entry");

  // Polyphony limit
  const many = Array.from({ length: 120 }, (_, i) => N(36 + (i % 60), 0.05 + i * 0.01, 3));
  const t0 = performance.now();
  const big = await render(many, 7.5);
  check("polyphony: 120 overlapping notes render and clean up", big.inst.activeVoices() === 0 && Number.isFinite(big.peak), `7.5 s rendered in ${Math.round(performance.now() - t0)} ms incl. loading, ${big.inst.activeVoices()} voices left`);
  return out;
};
