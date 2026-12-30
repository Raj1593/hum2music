/*
 * End-to-end audio tests against a running app, using an untitled session in a
 * throwaway browser profile so no saved project is touched.
 *   npm run test:audio            (APP_URL defaults to http://127.0.0.1:3000)
 */
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { launch, sleep } = require("./chrome.cjs");

const APP = process.env.APP_URL || "http://127.0.0.1:3000";
const SRC = path.join(__dirname, "..", "..", "src");
const WAV = path.resolve(__dirname, "..", "..", "..", "backend/tests/phase3_samples/melody_c_e_g.wav");
const results = [];
function check(name, ok, detail = "") {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== "" ? ` :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}

function bundle() {
  const mods = {};
  const add = (id) => {
    if (mods[id]) return;
    const { outputText } = ts.transpileModule(fs.readFileSync(path.join(SRC, `${id}.ts`), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    mods[id] = `function(require, module, exports){${outputText}}`;
    for (const m of outputText.matchAll(/require\("@\/([^"]+)"\)/g)) add(m[1]);
  };
  add("lib/instruments/performance");
  add("lib/piano-sampler");
  return `(() => { const mods = {${Object.entries(mods).map(([k, v]) => `"${k}": ${v}`).join(",")}}; const done = {};
    window.__require = (id) => { id = id.replace(/^@\\//, ""); if (done[id]) return done[id].exports; const m = (done[id] = { exports: {} }); mods[id](window.__require, m, m.exports); return m.exports; }; })();`;
}

// Helpers installed in the page.
function installHelpers() {
  const e = window.hum2musicEngine;
  const session = () => JSON.parse(localStorage.getItem("hum2music.session.untitled"));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.T = {
    e, session, wait,
    click: (label) => document.querySelector(`[aria-label='${label}']`).click(),
    clickText: (text) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === text).click(),
    row: (i, label) => document.querySelectorAll("main li")[i].querySelector(`[aria-label='${label}']`).click(),
    range: (title, v) => {
      const el = document.querySelector(`input[title='${title}']`);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, String(v));
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    state: () => Object.fromEntries(e.inspect(session().tracks).map((t) => [t.trackId, t])),
    status: () => document.querySelector("[data-testid='piano-status']")?.textContent ?? "",
    async peak(ms) {
      const p = { master: 0 };
      const end = performance.now() + ms;
      while (performance.now() < end) {
        p.master = Math.max(p.master, e.masterRms());
        for (const t of e.inspect(session().tracks)) p[t.trackId] = Math.max(p[t.trackId] ?? 0, t.rms);
        await wait(15);
      }
      return p;
    },
  };
}

async function main() {
  const b = await launch();
  const ev = b.evaluate;
  const openStudio = async (expect) => {
    await b.goto(`${APP}/studio`);
    await b.waitFor(() => !!window.hum2musicEngine && !!localStorage.getItem("hum2music.session.untitled"));
    await ev(installHelpers);
    return b.waitFor((s) => window.T.status().includes(s) && window.T.status(), expect, 40000);
  };
  const seed = (patch) => ev((p) => {
    const s = JSON.parse(localStorage.getItem("hum2music.session.untitled"));
    localStorage.setItem("hum2music.session.untitled", JSON.stringify({ ...s, ...p }));
  }, patch);
  try {
    // 10. Total failure, then recovery.
    await b.block(["*/samples/*"]);
    const failed = await openStudio("fallback synth");
    check("failure: error and retry shown", failed.includes("Retry loading"), failed);
    await ev(() => T.click("Play"));
    await b.waitFor(() => T.e.playing);
    const fallback = await ev(async () => ({ p: await T.peak(1500), s: T.state().t1 }));
    check("failure: fallback synth still plays", fallback.p.t1 > 0.001, fallback.p.t1.toFixed(3));
    await ev(() => T.click("Stop and return to start"));
    await b.block([]);
    await ev(() => T.clickText("Retry loading"));
    check("recovery: retry loads samples", true, await b.waitFor(() => T.status().includes("Piano ready") && T.status()));

    // Partial failure.
    await ev(() => caches.delete("hum2music-samples-v1"));
    await b.send("Network.setCacheDisabled", { cacheDisabled: true });
    await b.block(["*/firm/60.mp3"]);
    const partial = await openStudio("failed to load");
    check("failure: partial load reported", partial.includes("1 of"), partial);
    await b.block([]);
    await ev(() => T.clickText("Retry loading"));
    check("recovery: partial load recovers", true, await b.waitFor(() => T.status().includes("Piano ready") && T.status()));

    // 1-5 offline renders.
    await b.goto(`${APP}/build-id`);
    await ev(bundle());
    await ev(fs.readFileSync(path.join(__dirname, "render-checks.js"), "utf8"));
    for (const r of await ev(() => window.runRenderChecks())) check(r.name, r.ok, r.detail);

    // 6. Transport.
    await b.goto(`${APP}/build-id`);
    const notes = [0, 16, 32, 48].flatMap((s, i) => [48, 60, 64].map((p) => ({ id: `n${i}${p}`, pitch: p, startStep: s, durationSteps: 16, velocity: 100 })));
    await seed({ looping: false, tempoBpm: 120, masterVolume: 0.8, notesByTrack: { t1: notes, t2: notes.filter((n) => n.pitch === 48) } });
    await openStudio("Piano ready");
    await ev(() => T.click("Play"));
    await b.waitFor(() => T.e.playing);
    const p1 = await ev(() => T.peak(600));
    check("transport: play sounds", p1.t1 > 0.005 && p1.master > 0.005, p1.t1.toFixed(3));
    await ev(() => T.click("Pause"));
    await sleep(250);
    const paused = await ev(() => ({ head: T.e.currentPlayhead(), s: T.state().t1, playing: T.e.playing }));
    check("transport: pause silences and keeps position", !paused.playing && paused.head > 2 && paused.s.midiSources === 0 && paused.s.rms === 0, paused.head.toFixed(1));
    await ev(() => T.click("Play"));
    await b.waitFor(() => T.e.playing);
    const resumed = await ev(async () => ({ head: T.e.currentPlayhead(), p: await T.peak(300) }));
    check("transport: resume continues mid-note", resumed.head >= paused.head && resumed.p.t1 > 0.001, resumed.head.toFixed(1));
    await ev(() => T.click("Stop and return to start"));
    await sleep(250);
    const stopped = await ev(() => ({ head: T.e.currentPlayhead(), s: T.state().t1 }));
    check("transport: stop silences and rewinds", stopped.head === 0 && stopped.s.midiSources === 0 && stopped.s.rms === 0);
    const before = await ev(() => window.hum2musicPiano.bank.fetchCount);
    for (let i = 0; i < 5; i++) {
      await ev(() => T.click("Play")); await b.waitFor(() => T.e.playing); await sleep(80);
      await ev(() => T.click("Stop and return to start")); await sleep(80);
    }
    await ev(() => T.click("Play")); await b.waitFor(() => T.e.playing); await sleep(200);
    const replay = await ev(() => ({ n: T.state().t1.midiSources, f: window.hum2musicPiano.bank.fetchCount }));
    check("transport: repeated replay leaks no voices and refetches nothing", replay.n === 12 && replay.f === before, replay);

    // 7. Mixer.
    await ev(() => T.row(0, "Mute")); await sleep(400);
    let s = await ev(() => ({ s: T.state(), p: null }));
    s.p = await ev(() => T.peak(300));
    check("mixer: mute silences only that track", s.p.t1 < 1e-4 && s.s.t2.gain > 0.5, s.p.t1);
    await ev(() => T.row(0, "Mute"));
    await ev(() => T.row(1, "Solo")); await sleep(400);
    s = await ev(() => T.state());
    check("mixer: solo isolates a track", s.t1.gain < 1e-3 && s.t2.gain > 0.5);
    await ev(() => T.row(1, "Solo"));
    await ev(() => T.range("Lead volume", 0.3)); await sleep(400);
    s = await ev(() => T.state());
    check("mixer: track volume applies", Math.abs(s.t1.gain - 0.3) < 0.01, s.t1.gain.toFixed(2));
    await ev(() => T.range("Master output volume", 0)); await sleep(400);
    const m = await ev(() => T.peak(300));
    check("mixer: master volume applies", m.master < 1e-4 && m.t1 > 0, m.master);
    await ev(() => T.range("Master output volume", 0.8));
    await ev(() => T.range("Lead volume", 0.9));
    await ev(() => T.click("Stop and return to start"));

    // Cancelling a start that is still loading.
    const cancelled = await ev(async () => {
      const t = T.session().tracks;
      const pending = T.e.play({ tempoBpm: 120, playhead: 0, looping: false, tracks: t, takes: [], notesByTrack: { t1: [{ id: "x", pitch: 30, startStep: 0, durationSteps: 8, velocity: 20 }] } });
      T.e.stop();
      await pending;
      return T.e.playing;
    });
    check("transport: stop during loading cancels start", cancelled === false);

    // Natural end.
    await seed({ tempoBpm: 240 });
    await openStudio("Piano ready");
    await ev(() => T.click("Play")); await b.waitFor(() => T.e.playing);
    await b.waitFor(() => !T.e.playing, null, 10000);
    await sleep(1200);
    check("transport: end of song releases every voice", (await ev(() => T.state().t1.midiSources)) === 0);

    // Looping, with piano assigned to a second track through the selector.
    await seed({ looping: true });
    await openStudio("Piano ready");
    await ev(() => {
      const el = document.querySelectorAll("main li")[1].querySelector("select");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, "grand-piano");
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await b.waitFor(() => T.session().tracks[1].instrumentId === "grand-piano");
    await ev(() => T.click("Play")); await b.waitFor(() => T.e.playing);
    check("assignment: second track plays sampled piano", await ev(() => T.e.instruments.get("t2")?.activeVoices() === 4));
    await b.waitFor(() => T.e.currentPlayhead() > 50, null, 10000);
    await b.waitFor(() => T.e.currentPlayhead() < 20, null, 10000);
    const looped = await ev(async () => ({ playing: T.e.playing, n: T.state().t1.midiSources, p: await T.peak(300) }));
    check("transport: loop restarts without piling up voices", looped.playing && looped.n >= 12 && looped.n <= 15 && looped.p.t1 > 0.005, looped.n);
    await ev(() => T.click("Stop and return to start"));
    await sleep(250);
    check("transport: stop after looping silences both tracks", await ev(() => T.state().t1.midiSources + T.state().t2.midiSources === 0));

    // 8-9. Humming to MIDI and isolation.
    await seed({ tempoBpm: 120, looping: false, notesByTrack: { t1: [] } });
    await openStudio("Piano ready");
    await ev(() => T.clickText("Record"));
    await b.waitFor(() => !!document.querySelector("input[type=file]"));
    const { root } = await b.send("DOM.getDocument");
    const { nodeId } = await b.send("DOM.querySelector", { nodeId: root.nodeId, selector: "input[type=file]" });
    await b.send("DOM.setFileInputFiles", { nodeId, files: [WAV] });
    await b.waitFor(() => [...document.querySelectorAll("button")].some((x) => x.textContent.trim() === "Extract Melody"));
    await ev(() => T.clickText("Extract Melody"));
    const extracted = await b.waitFor(() => T.session().notesByTrack.t1.length && T.session().notesByTrack.t1.map((n) => n.pitch), null, 90000);
    check("hum to MIDI: notes extracted", extracted.length >= 3, extracted);
    await b.waitFor(() => T.e.pianoStatus === "ready");
    await ev(() => T.click("Play")); await b.waitFor(() => T.e.playing);
    const both = await ev(async () => ({ s: T.state(), p: await T.peak(1200) }));
    check("hum to MIDI: extracted notes play on piano", both.p.t1 > 0.005, both.p.t1.toFixed(3));
    check("isolation: MIDI on Lead, audio on Vocal", both.s.t1.audioSources === 0 && both.s.t1.midiSources > 0 && both.s.t4.midiSources === 0 && both.s.t4.audioSources === 1 && both.p.t4 > 0.001);
    const crossed = await ev(async () => {
      const ctx = await T.e.ensure();
      await T.e.play({ tempoBpm: 120, playhead: 0, looping: false, tracks: T.session().tracks,
        notesByTrack: { t4: [{ id: "z", pitch: 60, startStep: 0, durationSteps: 8, velocity: 100 }] },
        takes: [{ id: "z", trackId: "t1", startStep: 0, buffer: ctx.createBuffer(1, 48000, 48000) }] });
      const st = T.state(); T.e.stop();
      return st.t4.midiSources + st.t1.audioSources;
    });
    check("isolation: crossed MIDI and audio are refused", crossed === 0);

    // Microphone recording with Chrome's fake input device.
    await ev(() => T.clickText("Record"));
    await b.waitFor(() => !!document.querySelector("input[type=file]"));
    await ev(() => document.querySelector("input[type=file]").closest("div").querySelector("button").click());
    await b.waitFor(() => [...document.querySelectorAll("button")].some((x) => x.textContent.trim() === "Stop recording"));
    await sleep(1500);
    await ev(() => T.clickText("Stop recording"));
    const takes = await b.waitFor(() => T.session().takes.length === 2 && T.session().takes.map((t) => t.trackId));
    check("recording: microphone take lands on Vocal", takes.every((id) => id === "t4"), takes);

    // Library preview.
    await b.goto(`${APP}/library`);
    await b.waitFor(() => [...document.querySelectorAll("button")].some((x) => x.textContent.trim() === "Preview"));
    await ev(() => [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Preview").click());
    await b.waitFor(() => window.hum2musicEngine.masterRms() > 0.005);
    check("library: preview plays and credit is shown", await ev(() => document.body.innerText.includes("Alexander Holm")));
  } finally {
    await b.close();
  }
  const passed = results.filter(Boolean).length;
  console.log(`${passed}/${results.length} passed`);
  process.exitCode = passed === results.length ? 0 : 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
