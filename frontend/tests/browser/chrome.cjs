/* Minimal headless Chrome driver for audio tests. */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  const found = candidates.find((c) => c && fs.existsSync(c));
  if (!found) throw new Error("Chrome not found. Set CHROME_PATH.");
  return found;
}

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "h2m-audio-"));
  const proc = spawn(findChrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required", "--mute-audio", "--window-size=1400,1000",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "about:blank",
  ], { stdio: "ignore" });
  const portFile = path.join(profile, "DevToolsActivePort");
  let port;
  for (let i = 0; i < 300 && !port; i++) {
    await sleep(200);
    try { port = fs.readFileSync(portFile, "utf8").split("\n")[0]; } catch { /* not ready */ }
  }
  if (!port) throw new Error("Chrome did not start");
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
    const w = waiting.get(d.id);
    if (!w) return;
    waiting.delete(d.id);
    if (d.error) w.reject(new Error(d.error.message)); else w.resolve(d.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send("Page.enable");
  await send("Network.enable");

  const evaluate = async (fn, arg) => {
    const expression = typeof fn === "string" ? fn : `(${fn})(${JSON.stringify(arg ?? null)})`;
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (fn, arg, timeout = 20000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try { const v = await evaluate(fn, arg); if (v) return v; } catch { /* navigating */ }
      await sleep(100);
    }
    throw new Error(`Timed out waiting for ${fn}`);
  };
  return {
    send, evaluate, waitFor,
    goto: async (url) => { await send("Page.navigate", { url }); await sleep(300); await waitFor(() => document.readyState === "complete"); },
    block: (urls) => send("Network.setBlockedURLs", { urls }),
    close: async () => {
      ws.close();
      const exited = new Promise((r) => proc.on("exit", r));
      proc.kill();
      await exited;
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* temp dir */ }
    },
  };
}

module.exports = { launch, sleep };
