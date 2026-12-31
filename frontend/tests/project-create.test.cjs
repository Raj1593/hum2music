/* Unit tests for new-project defaults. Run with `npm test`. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, beforeEach } = require("node:test");
const ts = require("typescript");

const SRC = path.join(__dirname, "..", "src");

class MemoryStorage {
  constructor(map = new Map()) { this.map = map; }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

function loadPage(local) {
  const win = { localStorage: local, sessionStorage: new MemoryStorage(), location: { hostname: "localhost" } };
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
    new Function("require", "module", "exports", "window", outputText)(req, mod, mod.exports, win);
    return mod.exports;
  }
  return { store: load("lib/session-store"), sync: load("lib/project-sync"), studio: load("lib/studio") };
}

let local;
let page;
const ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  local = new MemoryStorage();
  page = loadPage(local);
});

function trackNames(session) {
  return session.tracks.map((track) => track.name);
}

test("new project creates the expected default tracks", () => {
  const payload = page.store.newProjectCreatePayload({ name: "Sketch", tempo_bpm: 120 });
  assert.deepEqual(payload.tracks.map((track) => track.name), ["Lead", "Bass", "Drums", "Vocal / Hum"]);
  assert.deepEqual(payload.tracks.map((track) => track.instrument_id), ["grand-piano", "finger-bass", "drum-kit", "grand-piano"]);
  assert.deepEqual(trackNames(payload.session), ["Lead", "Bass", "Drums", "Vocal / Hum"]);
  assert.deepEqual(payload.session.tracks.map((track) => track.id), ["t1", "t2", "t3", "t4"]);
});

test("dashboard and studio show the same tracks", () => {
  const payload = page.store.newProjectCreatePayload({ name: "Sketch", tempo_bpm: 100 });
  const opened = page.store.sessionFromProject(ID, { ...payload.session, projectId: ID }, payload.tempo_bpm);
  assert.ok(opened);
  assert.deepEqual(opened.tracks.map((track) => track.name), payload.tracks.map((track) => track.name));
  assert.equal(opened.tracks.length, 4);
});

test("no unintended demo notes are inserted", () => {
  const session = page.store.emptySession(ID, 120);
  assert.deepEqual(session.notesByTrack, {});
  const payload = page.store.newProjectCreatePayload({ name: "Blank", tempo_bpm: 120 });
  assert.deepEqual(payload.session.notesByTrack, {});
  const opened = page.sync.resolveSession({
    id: ID,
    tempo_bpm: 120,
    updated_at: "t1",
    session: { ...payload.session, projectId: ID },
  });
  assert.deepEqual(opened.session.notesByTrack, {});
  assert.equal(opened.status, "saved");
});

test("saved default tempo is applied", () => {
  assert.equal(page.store.resolveDefaultTempo(90), 90);
  const payload = page.store.newProjectCreatePayload({ name: "Slow", tempo_bpm: page.store.resolveDefaultTempo(90) });
  assert.equal(payload.tempo_bpm, 90);
  assert.equal(payload.session.tempoBpm, 90);
});

test("fallback tempo works when no setting exists", () => {
  assert.equal(page.store.resolveDefaultTempo(undefined), 120);
  assert.equal(page.store.resolveDefaultTempo(null), 120);
  assert.equal(page.store.emptySession(null).tempoBpm, 120);
});

test("existing projects are not modified", () => {
  const existing = {
    ...page.store.emptySession(ID, 96),
    tempoBpm: 96,
    notesByTrack: { t1: [{ id: "keep", pitch: 64, startStep: 4, durationSteps: 8, velocity: 110 }] },
    tracks: page.store.emptySession(ID, 96).tracks.map((track, index) => (index ? track : { ...track, muted: true })),
  };
  const opened = page.store.sessionFromProject(ID, existing, 120);
  assert.ok(opened);
  assert.equal(opened.tempoBpm, 96);
  assert.equal(opened.notesByTrack.t1[0].id, "keep");
  assert.equal(opened.tracks[0].muted, true);
  assert.equal(opened.tracks.length, 4);
});

test("opening a project does not create duplicate tracks", () => {
  const payload = page.store.newProjectCreatePayload({ name: "Once", tempo_bpm: 120 });
  const remote = { id: ID, tempo_bpm: 120, updated_at: "t1", session: { ...payload.session, projectId: ID } };
  const first = page.sync.resolveSession(remote);
  const second = page.sync.resolveSession(remote);
  assert.equal(first.session.tracks.length, 4);
  assert.equal(second.session.tracks.length, 4);
  assert.deepEqual(first.session.tracks.map((track) => track.id), ["t1", "t2", "t3", "t4"]);
  assert.deepEqual(second.session.tracks.map((track) => track.id), first.session.tracks.map((track) => track.id));
});

test("save and reopen preserve the session", () => {
  const payload = page.store.newProjectCreatePayload({ name: "Keep", tempo_bpm: 88 });
  const session = page.store.sessionFromProject(ID, { ...payload.session, projectId: ID }, 88);
  assert.ok(session);
  session.notesByTrack = { t1: [{ id: "n-new", pitch: 67, startStep: 8, durationSteps: 4, velocity: 90 }] };
  assert.equal(page.store.saveSession(session), true);
  const reopened = page.store.sessionFromProject(ID, JSON.parse(local.getItem(page.store.sessionKey(ID))), 88);
  assert.ok(reopened);
  assert.equal(reopened.tempoBpm, 88);
  assert.deepEqual(trackNames(reopened), ["Lead", "Bass", "Drums", "Vocal / Hum"]);
  assert.equal(reopened.notesByTrack.t1[0].id, "n-new");
});

test("a valid empty session is not treated as missing", () => {
  const empty = { ...page.store.emptySession(ID, 110), notesByTrack: {} };
  const resolved = page.sync.resolveSession({ id: ID, tempo_bpm: 110, updated_at: "t1", session: empty });
  assert.equal(resolved.status, "saved");
  assert.deepEqual(resolved.session.notesByTrack, {});
  assert.equal(resolved.session.tracks.length, 4);
});

test("a missing session initializes defaults without demo notes", () => {
  const resolved = page.sync.resolveSession({ id: ID, tempo_bpm: 84, updated_at: "t1", session: null });
  assert.equal(resolved.status, "unsaved");
  assert.equal(resolved.session.tempoBpm, 84);
  assert.deepEqual(trackNames(resolved.session), ["Lead", "Bass", "Drums", "Vocal / Hum"]);
  assert.deepEqual(resolved.session.notesByTrack, {});
});
