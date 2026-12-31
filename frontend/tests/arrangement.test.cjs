/* Unit tests for dynamic arrangement length. Run with `npm test`. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const SRC = path.join(__dirname, "..", "src");

function loadModules() {
  const cache = new Map();
  function load(id) {
    if (cache.has(id)) return cache.get(id).exports;
    const file = path.join(SRC, `${id}.ts`);
    const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    const mod = { exports: {} };
    cache.set(id, mod);
    const req = (name) => load(name.startsWith("@/") ? name.slice(2) : path.posix.join(path.posix.dirname(id), name));
    new Function("require", "module", "exports", outputText)(req, mod, mod.exports);
    return mod.exports;
  }
  return {
    studio: load("lib/studio"),
    store: load("lib/session-store"),
    pianoRoll: load("lib/piano-roll"),
  };
}

const { studio, store, pianoRoll } = loadModules();

function note(partial) {
  return {
    note: 60,
    name: "C4",
    start: 0,
    duration: 0.5,
    velocity: 96,
    confidence: 0.9,
    ...partial,
  };
}

function melodySession(notes, tempoBpm = 120) {
  const session = store.emptySession("proj", tempoBpm);
  const midi = store.extractedNotesToMidi(notes, tempoBpm);
  return {
    ...store.applyExtractedMelody(session, midi),
    melody: {
      takeId: "take-1",
      originalNotes: notes,
      correctedNotes: null,
      analysis: null,
      key: null,
      tuning: { ...store.DEFAULT_TUNING, tempo_bpm: tempoBpm },
      applied: "original",
    },
  };
}

test("notes inside four bars stay on the default arrangement", () => {
  const notes = [note({ start: 0, duration: 0.5 }), note({ start: 1.5, duration: 0.5, note: 64, name: "E4" })];
  const midi = store.extractedNotesToMidi(notes, 120);
  assert.equal(midi.length, notes.length);
  assert.ok(midi.every((item) => item.startStep + item.durationSteps <= studio.TOTAL_STEPS));
  const session = melodySession(notes);
  assert.equal(store.arrangementStepsForSession(session), studio.TOTAL_STEPS);
  assert.equal(studio.barsForSteps(store.contentEndStep(session)), 4);
});

test("notes beyond four bars are preserved and grow the arrangement", () => {
  const notes = [note({ start: 0 }), note({ start: 9, duration: 0.5, note: 67, name: "G4" })];
  const midi = store.extractedNotesToMidi(notes, 120);
  assert.equal(midi.length, 2);
  assert.ok(midi[1].startStep >= studio.TOTAL_STEPS);
  const session = melodySession(notes);
  assert.ok(store.arrangementStepsForSession(session) > studio.TOTAL_STEPS);
  assert.equal(session.notesByTrack.t1.length, notes.length);
});

test("a 12-second melody at 120 BPM keeps every note", () => {
  const notes = [];
  for (let start = 0; start < 12; start += 0.5) {
    notes.push(note({ start, duration: 0.4, note: 60 + (notes.length % 5), name: "C4" }));
  }
  const midi = store.extractedNotesToMidi(notes, 120);
  const session = melodySession(notes);
  assert.equal(midi.length, notes.length);
  assert.equal(session.notesByTrack.t1.length, session.melody.originalNotes.length);
  assert.ok(midi[midi.length - 1].startStep > studio.TOTAL_STEPS);
  const steps = store.arrangementStepsForSession(session);
  assert.ok(steps >= 96);
  assert.equal(steps % studio.STEPS_PER_BAR, 0);
  assert.ok(studio.playbackDurationSeconds(steps, 120) >= 12);
});

test("a melody near the 60-second limit is fully placed", () => {
  const notes = [
    note({ start: 0, duration: 0.5 }),
    note({ start: 30, duration: 1, note: 62, name: "D4" }),
    note({ start: 59.4, duration: 0.5, note: 64, name: "E4" }),
  ];
  const midi = store.extractedNotesToMidi(notes, 120);
  const session = melodySession(notes);
  assert.equal(midi.length, 3);
  assert.equal(session.notesByTrack.t1.length, 3);
  const last = midi[2];
  assert.ok(last.startStep + last.durationSteps > 64);
  const steps = store.arrangementStepsForSession(session);
  assert.ok(steps >= last.startStep + last.durationSteps);
  assert.ok(studio.playbackDurationSeconds(steps, 120) >= 59.4);
});

test("notes crossing bar boundaries keep their full duration", () => {
  const notes = [note({ start: 1.75, duration: 0.75 })];
  const [midi] = store.extractedNotesToMidi(notes, 120);
  assert.equal(midi.startStep, 14);
  assert.equal(midi.durationSteps, 6);
  assert.ok(midi.startStep < 16 && midi.startStep + midi.durationSteps > 16);
  const clamped = pianoRoll.clampNote({
    id: "cross",
    pitch: 60,
    startStep: midi.startStep,
    durationSteps: midi.durationSteps,
    velocity: 96,
  });
  assert.equal(clamped.durationSteps, 6);
});

test("long note durations are not clipped to four bars", () => {
  const notes = [note({ start: 7.5, duration: 3 })];
  const [midi] = store.extractedNotesToMidi(notes, 120);
  assert.equal(midi.startStep, 60);
  assert.equal(midi.durationSteps, 24);
  const session = melodySession(notes);
  assert.ok(store.arrangementStepsForSession(session) >= 84);
  const clamped = pianoRoll.clampNote({
    id: "long",
    pitch: 60,
    startStep: 60,
    durationSteps: 24,
    velocity: 90,
  });
  assert.equal(clamped.startStep, 60);
  assert.equal(clamped.durationSteps, 24);
});

test("tempo changes reconvert extracted timing and keep note counts aligned", () => {
  const notes = [note({ start: 0, duration: 1 }), note({ start: 11, duration: 1, note: 67, name: "G4" })];
  const at120 = store.extractedNotesToMidi(notes, 120);
  const at60 = store.extractedNotesToMidi(notes, 60);
  assert.equal(at120.length, notes.length);
  assert.equal(at60.length, notes.length);
  assert.equal(at120[1].startStep, 88);
  assert.equal(at60[1].startStep, 44);
  const session120 = melodySession(notes, 120);
  const session60 = { ...melodySession(notes, 60), tempoBpm: 60 };
  assert.ok(store.arrangementStepsForSession(session120) > store.arrangementStepsForSession(session60));
  assert.equal(session120.notesByTrack.t1.length, session120.melody.originalNotes.length);
  assert.equal(session60.notesByTrack.t1.length, session60.melody.originalNotes.length);
});

test("longer arrangements survive save and reopen", () => {
  const notes = [note({ start: 0 }), note({ start: 10.5, duration: 1, note: 72, name: "C5" })];
  const session = melodySession(notes);
  const saved = JSON.parse(JSON.stringify(session));
  const reopened = store.sessionFromProject("proj", saved, 120);
  assert.ok(reopened);
  assert.equal(reopened.tracks.map((track) => track.id).join(","), session.tracks.map((track) => track.id).join(","));
  assert.equal(reopened.tempoBpm, 120);
  assert.equal(reopened.notesByTrack.t1.length, notes.length);
  assert.deepEqual(
    reopened.notesByTrack.t1.map((item) => [item.pitch, item.startStep, item.durationSteps]),
    session.notesByTrack.t1.map((item) => [item.pitch, item.startStep, item.durationSteps]),
  );
  assert.equal(store.arrangementStepsForSession(reopened), store.arrangementStepsForSession(session));
  assert.ok(store.arrangementStepsForSession(reopened) > studio.TOTAL_STEPS);
});

test("existing four-bar sessions keep their timing and default length", () => {
  const session = store.emptySession("legacy", 120);
  session.notesByTrack = {
    t1: [
      { id: "n1", pitch: 60, startStep: 0, durationSteps: 4, velocity: 96 },
      { id: "n7", pitch: 60, startStep: 28, durationSteps: 4, velocity: 90 },
    ],
  };
  const reopened = store.sessionFromProject("legacy", JSON.parse(JSON.stringify(session)), 120);
  assert.ok(reopened);
  assert.deepEqual(
    reopened.notesByTrack.t1.map((item) => [item.id, item.pitch, item.startStep, item.durationSteps]),
    session.notesByTrack.t1.map((item) => [item.id, item.pitch, item.startStep, item.durationSteps]),
  );
  assert.equal(store.arrangementStepsForSession(reopened), studio.TOTAL_STEPS);
});

test("playback duration follows the full arrangement", () => {
  const notes = [note({ start: 0, duration: 0.5 }), note({ start: 11.5, duration: 0.5 })];
  const session = melodySession(notes);
  const steps = store.arrangementStepsForSession(session);
  assert.equal(studio.playbackDurationSeconds(steps, 120), steps * 0.125);
  assert.ok(studio.playbackDurationSeconds(steps, 120) >= 12);
  assert.equal(studio.playbackDurationSeconds(studio.TOTAL_STEPS, 120), 8);
});

test("loop and seek use the dynamic arrangement end", () => {
  const steps = 96;
  assert.deepEqual(studio.transportAfterStep(40, steps, true), { playhead: 40, ended: false, looped: false });
  assert.deepEqual(studio.transportAfterStep(96, steps, true), { playhead: 0, ended: false, looped: true });
  assert.deepEqual(studio.transportAfterStep(96, steps, false), { playhead: 96, ended: true, looped: false });
  assert.equal(studio.seekStepForBar(0, 6), 0);
  assert.equal(studio.seekStepForBar(5, 6), 80);
  assert.equal(studio.seekStepForBar(9, 6), 80);
  assert.equal(studio.clampPlayhead(120, steps), 96);
  assert.equal(studio.clampPlayhead(-4, steps), 0);
});

test("melody assistant notes and piano roll notes stay the same count", () => {
  const notes = [
    note({ start: 0.1, duration: 0.2 }),
    note({ start: 4.2, duration: 0.3, note: 62, name: "D4" }),
    note({ start: 8.8, duration: 0.4, note: 64, name: "E4" }),
    note({ start: 11.6, duration: 0.3, note: 65, name: "F4" }),
  ];
  const session = melodySession(notes);
  const lead = session.notesByTrack[store.leadMidiTrack(session).id];
  assert.equal(session.melody.originalNotes.length, lead.length);
  assert.deepEqual(
    lead.map((item) => item.pitch),
    notes.map((item) => item.note),
  );
});
