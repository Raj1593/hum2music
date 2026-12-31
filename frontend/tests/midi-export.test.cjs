/* Unit tests for Standard MIDI File export. Run with `npm test`. */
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
    midi: load("lib/midi-export"),
    download: load("lib/download"),
  };
}

const { studio, midi, download } = loadModules();

function track(partial) {
  return {
    id: "t1",
    name: "Lead",
    instrumentId: "grand-piano",
    kind: "midi",
    color: "#f59e0b",
    muted: false,
    solo: false,
    armed: true,
    volume: 0.9,
    clips: [],
    ...partial,
  };
}

function note(partial) {
  return {
    id: "n1",
    pitch: 60,
    startStep: 0,
    durationSteps: 4,
    velocity: 96,
    ...partial,
  };
}

function session(partial = {}) {
  const tracks = partial.tracks ?? [
    track({ id: "t1", name: "Lead" }),
    track({ id: "t2", name: "Bass", instrumentId: "finger-bass", armed: false }),
    track({ id: "t3", name: "Drums", instrumentId: "drum-kit", armed: false }),
    track({ id: "t4", name: "Vocal / Hum", kind: "audio", armed: false }),
  ];
  return {
    version: 1,
    projectId: "proj",
    tempoBpm: 120,
    looping: true,
    masterVolume: 0.86,
    selectedTrackId: "t1",
    tracks,
    notesByTrack: {},
    takes: [],
    melody: null,
    ...partial,
    tracks,
  };
}

function readVlq(bytes, offset) {
  let value = 0;
  let index = offset;
  while (index < bytes.length) {
    const byte = bytes[index];
    index += 1;
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, offset: index };
  }
  throw new Error("Truncated MIDI variable-length quantity");
}

function parseMidi(bytes) {
  const data = Buffer.from(bytes);
  let offset = 0;
  const ascii = (count) => {
    const text = data.toString("ascii", offset, offset + count);
    offset += count;
    return text;
  };
  const u16 = () => {
    const value = data.readUInt16BE(offset);
    offset += 2;
    return value;
  };
  const u32 = () => {
    const value = data.readUInt32BE(offset);
    offset += 4;
    return value;
  };

  assert.equal(ascii(4), "MThd");
  assert.equal(u32(), 6);
  const format = u16();
  const trackCount = u16();
  const division = u16();
  const tracks = [];

  for (let i = 0; i < trackCount; i += 1) {
    assert.equal(ascii(4), "MTrk");
    const length = u32();
    const end = offset + length;
    const events = [];
    let tick = 0;
    while (offset < end) {
      const delta = readVlq(data, offset);
      offset = delta.offset;
      tick += delta.value;
      const status = data[offset];
      if (status === 0xff) {
        offset += 1;
        const type = data[offset];
        offset += 1;
        const metaLength = readVlq(data, offset);
        offset = metaLength.offset;
        const payload = data.subarray(offset, offset + metaLength.value);
        offset += metaLength.value;
        events.push({ tick, delta: delta.value, kind: "meta", type, payload, text: payload.toString("ascii") });
      } else if ((status & 0xf0) === 0x90 || (status & 0xf0) === 0x80) {
        offset += 1;
        const pitch = data[offset];
        const velocity = data[offset + 1];
        offset += 2;
        const noteOn = (status & 0xf0) === 0x90 && velocity > 0;
        events.push({
          tick,
          delta: delta.value,
          kind: noteOn ? "on" : "off",
          channel: status & 0x0f,
          pitch,
          velocity,
        });
      } else {
        throw new Error(`Unexpected MIDI status 0x${status.toString(16)} on track ${i}`);
      }
    }
    assert.equal(offset, end);
    tracks.push(events);
  }
  assert.equal(offset, data.length);
  return { format, trackCount, division, tracks, bytes: data };
}

function trackName(events) {
  return events.find((event) => event.kind === "meta" && event.type === 0x03)?.text;
}

function noteEvents(events) {
  return events.filter((event) => event.kind === "on" || event.kind === "off");
}

test("valid MIDI header uses Type 1 and 480 PPQ", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session()));
  assert.equal(parsed.bytes.toString("ascii", 0, 4), "MThd");
  assert.equal(parsed.format, 1);
  assert.equal(parsed.division, midi.MIDI_PPQ);
  assert.equal(parsed.division, 480);
});

test("MIDI Type 1 format is declared in the header", () => {
  const bytes = midi.exportSessionMidi(session());
  assert.equal(bytes[8], 0);
  assert.equal(bytes[9], 1);
});

test("track count is conductor plus MIDI tracks only", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session()));
  assert.equal(parsed.trackCount, 4);
  assert.equal(parsed.tracks.length, 4);
});

test("tempo meta event uses the project BPM", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({ tempoBpm: 90 })));
  const tempo = parsed.tracks[0].find((event) => event.kind === "meta" && event.type === 0x51);
  assert.ok(tempo);
  assert.equal(tempo.payload.length, 3);
  const micros = (tempo.payload[0] << 16) | (tempo.payload[1] << 8) | tempo.payload[2];
  assert.equal(micros, Math.round(60_000_000 / 90));
});

test("track names are preserved on separate MIDI tracks", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session()));
  assert.equal(trackName(parsed.tracks[1]), "Lead");
  assert.equal(trackName(parsed.tracks[2]), "Bass");
  assert.equal(trackName(parsed.tracks[3]), "Drums");
});

test("Note On events are written for MIDI notes", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ pitch: 64, velocity: 110 })] },
  })));
  const ons = parsed.tracks[1].filter((event) => event.kind === "on");
  assert.equal(ons.length, 1);
  assert.equal(ons[0].pitch, 64);
  assert.equal(ons[0].velocity, 110);
});

test("Note Off events are written for MIDI notes", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ pitch: 64, durationSteps: 4 })] },
  })));
  const offs = parsed.tracks[1].filter((event) => event.kind === "off");
  assert.equal(offs.length, 1);
  assert.equal(offs[0].pitch, 64);
});

test("exported notes keep pitch and velocity", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ pitch: 67, velocity: 42 })] },
  })));
  const on = parsed.tracks[1].find((event) => event.kind === "on");
  assert.equal(on.pitch, 67);
  assert.equal(on.velocity, 42);
});

test("note duration is preserved in MIDI ticks", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ startStep: 2, durationSteps: 6 })] },
  })));
  const on = parsed.tracks[1].find((event) => event.kind === "on");
  const off = parsed.tracks[1].find((event) => event.kind === "off");
  assert.equal(on.tick, 2 * midi.MIDI_TICKS_PER_STEP);
  assert.equal(off.tick - on.tick, 6 * midi.MIDI_TICKS_PER_STEP);
});

test("multiple MIDI tracks stay separated", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: {
      t1: [note({ id: "lead", pitch: 72 })],
      t2: [note({ id: "bass", pitch: 36, velocity: 80 })],
    },
  })));
  assert.deepEqual(parsed.tracks[1].filter((event) => event.kind === "on").map((event) => event.pitch), [72]);
  assert.deepEqual(parsed.tracks[2].filter((event) => event.kind === "on").map((event) => event.pitch), [36]);
  assert.equal(parsed.tracks[3].filter((event) => event.kind === "on").length, 0);
});

test("simultaneous notes are both exported", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: {
      t1: [
        note({ id: "a", pitch: 60, startStep: 0, durationSteps: 4, velocity: 90 }),
        note({ id: "b", pitch: 64, startStep: 0, durationSteps: 4, velocity: 70 }),
      ],
    },
  })));
  const ons = parsed.tracks[1].filter((event) => event.kind === "on");
  assert.equal(ons.length, 2);
  assert.deepEqual(ons.map((event) => event.pitch).sort((a, b) => a - b), [60, 64]);
  assert.equal(ons[0].tick, ons[1].tick);
});

test("Note Off is ordered before Note On at the same tick", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: {
      t1: [
        note({ id: "first", pitch: 60, startStep: 0, durationSteps: 4 }),
        note({ id: "second", pitch: 62, startStep: 4, durationSteps: 4 }),
      ],
    },
  })));
  const events = noteEvents(parsed.tracks[1]);
  const sameTick = events.filter((event) => event.tick === 4 * midi.MIDI_TICKS_PER_STEP);
  assert.equal(sameTick[0].kind, "off");
  assert.equal(sameTick[0].pitch, 60);
  assert.equal(sameTick[1].kind, "on");
  assert.equal(sameTick[1].pitch, 62);
});

test("arrangements longer than four bars keep their timing", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ startStep: 80, durationSteps: 8 })] },
  })));
  const on = parsed.tracks[1].find((event) => event.kind === "on");
  const off = parsed.tracks[1].find((event) => event.kind === "off");
  assert.ok(80 > studio.TOTAL_STEPS);
  assert.equal(on.tick, 80 * midi.MIDI_TICKS_PER_STEP);
  assert.equal(off.tick, 88 * midi.MIDI_TICKS_PER_STEP);
  assert.ok(on.delta > 127);
});

test("empty arrangements export a valid MIDI file without notes", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({ notesByTrack: {} })));
  assert.equal(parsed.format, 1);
  for (const events of parsed.tracks) {
    assert.equal(noteEvents(events).length, 0);
    assert.equal(events.at(-1).type, 0x2f);
  }
});

test("audio-only tracks are excluded from MIDI export", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: {
      t1: [note({ pitch: 60 })],
      t4: [note({ id: "hum", pitch: 48, velocity: 100 })],
    },
  })));
  const names = parsed.tracks.map(trackName);
  assert.equal(names.includes("Vocal / Hum"), false);
  assert.equal(parsed.tracks.some((events) => events.some((event) => event.pitch === 48)), false);
  assert.equal(parsed.trackCount, 4);
});

test("invalid pitch is rejected", () => {
  assert.throws(
    () => midi.exportSessionMidi(session({ notesByTrack: { t1: [note({ pitch: 128 })] } })),
    /invalid pitch/i,
  );
});

test("invalid velocity is rejected", () => {
  assert.throws(
    () => midi.exportSessionMidi(session({ notesByTrack: { t1: [note({ velocity: 0 })] } })),
    /invalid velocity/i,
  );
});

test("invalid note duration is rejected", () => {
  assert.throws(
    () => midi.exportSessionMidi(session({ notesByTrack: { t1: [note({ durationSteps: 0 })] } })),
    /invalid note duration/i,
  );
});

test("invalid tempo is rejected", () => {
  assert.throws(() => midi.exportSessionMidi(session({ tempoBpm: 0 })), /Tempo must be between/);
  assert.throws(() => midi.exportSessionMidi(session({ tempoBpm: Number.NaN })), /Tempo must be between/);
});

test("arrangement steps convert with STEPS_PER_BEAT, not one tick per step", () => {
  assert.equal(studio.STEPS_PER_BEAT, 4);
  assert.equal(midi.MIDI_TICKS_PER_STEP, midi.MIDI_PPQ / studio.STEPS_PER_BEAT);
  assert.equal(midi.stepsToMidiTicks(1), 120);
  assert.equal(midi.stepsToMidiTicks(4), 480);
  assert.notEqual(midi.stepsToMidiTicks(1), 1);
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ startStep: 1, durationSteps: 1 })] },
  })));
  const on = parsed.tracks[1].find((event) => event.kind === "on");
  const off = parsed.tracks[1].find((event) => event.kind === "off");
  assert.equal(on.tick, 120);
  assert.equal(off.tick, 240);
});

test("MIDI variable-length quantities encode multi-byte deltas", () => {
  assert.deepEqual(midi.encodeMidiVlq(0), [0x00]);
  assert.deepEqual(midi.encodeMidiVlq(127), [0x7f]);
  assert.deepEqual(midi.encodeMidiVlq(128), [0x81, 0x00]);
  assert.deepEqual(midi.encodeMidiVlq(0x2000), [0xc0, 0x00]);
});

test("MIDI VLQ accepts the maximum four-byte value", () => {
  assert.equal(midi.MIDI_VLQ_MAX, 0x0fffffff);
  assert.deepEqual(midi.encodeMidiVlq(0x0fffffff), [0xff, 0xff, 0xff, 0x7f]);
});

test("MIDI VLQ rejects values above the four-byte maximum", () => {
  assert.throws(() => midi.encodeMidiVlq(0x10000000), /0x0FFFFFFF/);
  assert.throws(
    () => midi.exportSessionMidi(session({
      notesByTrack: { t1: [note({ startStep: 2_236_963, durationSteps: 1 })] },
    })),
    /0x0FFFFFFF/,
  );
});

test("ASCII track names are preserved", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    tracks: [
      track({ id: "t1", name: "Lead Synth 1" }),
      track({ id: "t2", name: "Bass", instrumentId: "finger-bass", armed: false }),
      track({ id: "t3", name: "Drums", instrumentId: "drum-kit", armed: false }),
      track({ id: "t4", name: "Vocal / Hum", kind: "audio", armed: false }),
    ],
  })));
  assert.equal(trackName(parsed.tracks[1]), "Lead Synth 1");
  assert.equal(trackName(parsed.tracks[2]), "Bass");
});

test("Unicode track names fall back to 7-bit ASCII", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    tracks: [
      track({ id: "t1", name: "Café Lead 🎹" }),
      track({ id: "t2", name: "Bass", instrumentId: "finger-bass", armed: false }),
      track({ id: "t3", name: "Drums", instrumentId: "drum-kit", armed: false }),
      track({ id: "t4", name: "Vocal / Hum", kind: "audio", armed: false }),
    ],
  })));
  assert.equal(trackName(parsed.tracks[1]), "Caf? Lead ?");
});

test("long track names are truncated to 127 bytes", () => {
  const longName = `Lead-${"A".repeat(200)}`;
  const parsed = parseMidi(midi.exportSessionMidi(session({
    tracks: [
      track({ id: "t1", name: longName }),
      track({ id: "t2", name: "Bass", instrumentId: "finger-bass", armed: false }),
      track({ id: "t3", name: "Drums", instrumentId: "drum-kit", armed: false }),
      track({ id: "t4", name: "Vocal / Hum", kind: "audio", armed: false }),
    ],
  })));
  const name = trackName(parsed.tracks[1]);
  assert.equal(name.length, 127);
  assert.equal(name, longName.slice(0, 127));
});

test("fractional arrangement steps keep their MIDI timing", () => {
  assert.equal(midi.stepsToMidiTicks(0.25), 30);
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note({ startStep: 0.25, durationSteps: 0.25 })] },
  })));
  const on = parsed.tracks[1].find((event) => event.kind === "on");
  const off = parsed.tracks[1].find((event) => event.kind === "off");
  assert.equal(on.tick, 30);
  assert.equal(off.tick, 60);
});

test("export does not invent program-change events", () => {
  const parsed = parseMidi(midi.exportSessionMidi(session({
    notesByTrack: { t1: [note()] },
  })));
  assert.equal(parsed.tracks.length, 4);
});

test("MIDI blob uses the MIDI MIME type and export does not mutate the session", () => {
  const current = session({ notesByTrack: { t1: [note()] } });
  const snapshot = JSON.stringify(current);
  const blob = midi.midiBlob(current);
  assert.equal(blob.type, "audio/midi");
  assert.equal(JSON.stringify(current), snapshot);
});

test("export filenames use the project name and strip unsafe characters", () => {
  assert.equal(download.exportFilename("Night Sketch", "mid"), "Night Sketch.mid");
  assert.equal(download.exportFilename('A<>:"/\\|?*B', "mid"), "A_B.mid");
  assert.equal(download.exportFilename("   ", "mid"), "hum2music.mid");
});
