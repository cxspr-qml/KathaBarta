// Voice backend contract test with a mocked /api (no real Sarvam/Gemini keys
// needed). Checks the client speaks worker.js's contract and that offline
// clips are transcribed on reconnect.
import { chromium, devices } from "playwright";
const BASE = "http://localhost:8080/";
const results = {};
const b = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });

async function setup(mock) {
  const ctx = await b.newContext({ ...devices["Pixel 7"], permissions: ["microphone", "geolocation"], geolocation: { latitude: 20.18, longitude: 85.62, accuracy: 20 } });
  const p = await ctx.newPage();
  const calls = { health: 0, stt: [], tts: [], sr: 0 };
  await p.addInitScript(() => {
    // count browser SpeechRecognition starts
    const SR = window.webkitSpeechRecognition || window.SpeechRecognition;
    if (SR) { const o = SR.prototype.start; SR.prototype.start = function () { window.__srStarts = (window.__srStarts || 0) + 1; return o.call(this); }; }
  });
  if (mock) {
    await p.route("**/api/health", (r) => { calls.health++; r.fulfill({ json: { ok: true, sarvam: true, gemini: true } }); });
    await p.route("**/api/stt**", async (r) => {
      const req = r.request();
      const h = req.headers();
      const body = req.postDataBuffer();
      let keyterms = null; try { keyterms = JSON.parse(decodeURIComponent(h["x-keyterms"] || "")); } catch {}
      calls.stt.push({ url: req.url(), contentType: h["content-type"], bytes: body ? body.length : 0, multipart: /multipart/.test(h["content-type"] || ""), keytermsSample: keyterms ? keyterms.slice(0, 4) : null, keytermCount: keyterms ? keyterms.length : 0 });
      const text = await p.evaluate(() => window.__KATHABARTA_CORE__.DEMO_SAMPLES.v1.text);
      r.fulfill({ json: { transcript: text, provider: "mock:saaras" } });
    });
    await p.route("**/api/tts", async (r) => {
      calls.tts.push(JSON.parse(r.request().postData() || "{}"));
      // 0.2 s of silence as WAV
      const n = 4800, buf = Buffer.alloc(44 + n * 2);
      buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(24000, 24); buf.writeUInt32LE(48000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
      r.fulfill({ status: 200, contentType: "audio/wav", body: buf });
    });
  }
  await p.goto(BASE); await p.waitForTimeout(1200);
  // enter demo session (seeded ward) without opening the drawer
  await p.click("#demo-drawer-btn"); await p.waitForTimeout(1000);
  if (await p.locator("#demo-sheet:not(.hidden)").count()) { await p.click("#demo-close-btn").catch(() => {}); await p.waitForTimeout(500); }
  return { ctx, p, calls };
}
const confirmVisible = (p) => p.evaluate(() => { const e = document.getElementById("subpanel-confirm"); return !!e && e.getBoundingClientRect().height > 0; });

// 1. Online live recording with server STT
{
  const { ctx, p, calls } = await setup(true);
  await p.click("#nav-record").catch(() => {});
  await p.click("#record-btn"); await p.waitForTimeout(2500);
  await p.click("#record-btn");
  let ok = false; for (let i = 0; i < 20 && !ok; i++) { await p.waitForTimeout(250); ok = await confirmVisible(p); }
  const card = ok ? await p.locator("#subpanel-confirm").innerText() : await p.locator("#panel-record").innerText();
  results.onlineLive = { reachedConfirm: ok, stt: calls.stt, srStarts: await p.evaluate(() => window.__srStarts || 0), cardSample: card.replace(/\s+/g, " ").slice(0, 220) };
  // 2. read-back via /api/tts
  const listen = p.locator("#subpanel-confirm button:has-text('ଶୁଣନ୍ତୁ'), #subpanel-confirm button:has-text('Listen')").first();
  if (await listen.count()) { await listen.click(); await p.waitForTimeout(800); }
  results.tts = { calls: calls.tts.length, sample: calls.tts[0] ? calls.tts[0].text.slice(0, 80) : null };
  await ctx.close();
}
// 3. Offline record -> reconnect -> transcribed
{
  const { ctx, p, calls } = await setup(true);
  await ctx.setOffline(true); await p.waitForTimeout(300);
  await p.click("#record-btn"); await p.waitForTimeout(2500);
  await p.click("#record-btn"); await p.waitForTimeout(2500);
  const before = await p.evaluate(async () => { const r = indexedDB.open("kb_demo"); const db = await new Promise(res => r.onsuccess = () => res(r.result)); const all = await new Promise(res => { const q = db.transaction("pendingQueue").objectStore("pendingQueue").getAll(); q.onsuccess = () => res(q.result); }); return all.map(x => ({ status: x.status, transcript: x.rawTranscript, lang: x.captureLang, hasAudio: !!x.audioBlob })); });
  await ctx.setOffline(false); await p.waitForTimeout(3000);
  const after = await p.evaluate(async () => { const r = indexedDB.open("kb_demo"); const db = await new Promise(res => r.onsuccess = () => res(r.result)); const all = await new Promise(res => { const q = db.transaction("pendingQueue").objectStore("pendingQueue").getAll(); q.onsuccess = () => res(q.result); }); return all.map(x => ({ status: x.status, transcript: (x.rawTranscript || "").slice(0, 40), ts: x.transcriptionStatus, hh: x.extractedDraft && x.extractedDraft.hhId, preview: x.extractedDraft && x.extractedDraft.summaryPreview })); });
  await p.screenshot({ path: "out/voice-offline-after-reconnect.png" });
  results.offlineQueue = { before, after, sttCalls: calls.stt.length };
  await ctx.close();
}
// 4. Real server without keys: browser speech path unchanged
{
  const { ctx, p } = await setup(false);
  await p.click("#record-btn"); await p.waitForTimeout(1500);
  const srStarts = await p.evaluate(() => window.__srStarts || 0);
  await p.click("#record-btn"); await p.waitForTimeout(2500);
  results.noKeys = { srStarts, fallbackOrStill: await p.locator("#panel-record").innerText().then(t => t.replace(/\s+/g, " ").slice(0, 160)) };
  await ctx.close();
}
console.log(JSON.stringify(results, null, 1));
await b.close();
