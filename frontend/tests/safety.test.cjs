/* Unit tests for persistence safety. Run with `npm test`. */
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

// Each call loads a fresh copy of the modules, like a page load.
function loadPage(local, session = new MemoryStorage()) {
  const win = { localStorage: local, sessionStorage: session, location: { hostname: "localhost" } };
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
  return {
    store: load("lib/session-store"),
    tabs: load("lib/tab-sync"),
    requests: load("lib/save-as-requests"),
    sync: load("lib/project-sync"),
    guard: load("lib/leave-guard"),
  };
}

let local;
let page;
const ID = "11111111-1111-4111-8111-111111111111";
beforeEach(() => {
  local = new MemoryStorage();
  page = loadPage(local);
});

test("Save As key survives a reload and a browser restart", () => {
  const session = page.store.emptySession(ID);
  const first = page.requests.beginSaveAs(ID, "Copy", session);
  assert.equal(first.retry, false);
  const restarted = loadPage(local);
  const again = restarted.requests.beginSaveAs(ID, "Copy", session);
  assert.equal(again.request.id, first.request.id);
  assert.equal(again.retry, true);
  assert.notEqual(restarted.requests.beginSaveAs(ID, "Other", session).request.id, first.request.id);
  assert.equal(restarted.requests.beginSaveAs(ID, "Copy", session).request.id, first.request.id);
  restarted.requests.finishSaveAs(ID, first.request.id);
  assert.notEqual(restarted.requests.beginSaveAs(ID, "Copy", session).request.id, first.request.id);
});

test("retrying a completed Save As does not send it again", async () => {
  const session = page.store.emptySession(null);
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, init) => {
    calls.push(init?.method ?? "GET");
    return new Response(JSON.stringify({ id: ID, name: "Copy", tempo_bpm: 120, updated_at: "t1", session: { ...session, projectId: ID } }));
  };
  try {
    const result = await page.sync.saveSessionAsNewProject(session, { name: "Copy", sourceProjectId: null, requestId: ID, retry: true });
    assert.equal(result.project.id, ID);
    assert.deepEqual(calls, ["GET"]);
  } finally {
    global.fetch = original;
  }
});

test("a second tab cannot overwrite the first tab's local edits", () => {
  const base = page.store.emptySession(ID);
  page.store.saveSession(base);
  const tabStorage = new MemoryStorage();
  const other = loadPage(local, tabStorage);
  const a = new page.tabs.TabCopy(ID);
  const b = new other.tabs.TabCopy(ID);
  b.setBase("t1");
  a.write({ ...base, tempoBpm: 100 });
  assert.equal(b.sharedChanged(), true);
  b.write({ ...base, tempoBpm: 90 });
  assert.equal(b.detached, true);
  assert.equal(page.store.loadSession(ID).tempoBpm, 100);

  const reloaded = new (loadPage(local, tabStorage).tabs.TabCopy)(ID);
  const draft = reloaded.reclaim();
  assert.equal(draft.session.tempoBpm, 90);
  assert.equal(draft.baseUpdatedAt, "t1");
  assert.equal(reloaded.ownsShared(), false);

  const restarted = new (loadPage(local).tabs.TabCopy)(ID);
  assert.equal(restarted.reclaim(), null);
  assert.equal(restarted.otherDrafts().length, 1);
});

test("a save finishing late leaves another tab's copy and version alone", () => {
  const base = page.store.emptySession(ID);
  page.store.saveSession(base);
  const a = new page.tabs.TabCopy(ID);
  a.write({ ...base, tempoBpm: 100 });
  page.store.saveSession({ ...base, tempoBpm: 80 });
  page.store.writeSyncState(ID, "t0", base);
  a.recordSave("t1", { ...base, tempoBpm: 100 }, { ...base, tempoBpm: 101 });
  assert.equal(page.store.readSyncState(ID).updatedAt, "t0");
  assert.equal(page.store.loadSession(ID).tempoBpm, 80);
  assert.equal(page.tabs.listDrafts(ID)[0].session.tempoBpm, 101);
});

test("stale local edits resolve to a conflict", () => {
  const base = page.store.emptySession(ID);
  page.store.writeSyncState(ID, "t1", base);
  page.store.saveSession({ ...base, tempoBpm: 90 });
  const resolved = page.sync.resolveSession({ id: ID, tempo_bpm: 100, updated_at: "t2", session: { ...base, tempoBpm: 100 } });
  assert.equal(resolved.status, "conflict");
  assert.equal(resolved.baseUpdatedAt, "t1");
});

test("unsaved work without a preserver blocks reloading", () => {
  page.guard.setLeaveGuard(true);
  assert.equal(page.guard.preserveWorkForReload(), false);
  page.guard.setWorkPreserver(() => true);
  assert.equal(page.guard.preserveWorkForReload(), true);
});
