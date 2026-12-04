// Cold load on a budget-Android approximation (360x640, 500 kbps, 400 ms RTT,
// 4x CPU throttle): time until the record button is visible, then checks
// the Mamata Diwas Excel export still downloads.
import { chromium } from "playwright";
const b = await chromium.launch();
async function cold() {
  const ctx = await b.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, deviceScaleFactor: 2, acceptDownloads: true });
  const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 500 * 1024 / 8, uploadThroughput: 500 * 1024 / 8 });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const t0 = Date.now();
  await p.goto("http://localhost:8080/", { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.locator("#record-btn").waitFor({ state: "visible", timeout: 120000 });
  const usable = await p.evaluate(() => new Promise(r => { const b = document.getElementById("record-btn"); r(!!b); }));
  const ms = Date.now() - t0;
  // export: drop throttling, open demo + mamata sheet + export
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await p.click("#demo-drawer-btn"); await p.waitForTimeout(800);
  await p.click("#mamata-sheet-open-btn").catch(() => {}); await p.waitForTimeout(800);
  let dl = null;
  try { const [d] = await Promise.all([p.waitForEvent("download", { timeout: 15000 }), p.click("#mamata-export-btn")]); dl = d.suggestedFilename(); } catch (e) { dl = "NO DOWNLOAD: " + e.message.slice(0, 80); }
  const status = await p.locator("#mamata-export-status").innerText().catch(() => "");
  await ctx.close();
  return { recordButtonVisibleMs: ms, download: dl, status };
}
console.log(JSON.stringify(await cold()));
await b.close();
