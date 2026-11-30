// Cross-engine / cross-viewport audit of KathaBarta.
// Runs inside mcr.microsoft.com/playwright, sharing the app container's network.
import { chromium, webkit, firefox, devices } from "playwright";
import fs from "node:fs";
import os from "node:os";

const BASE = "http://localhost:8080/";
const OUT = "/work/out";
// 12 device/engine profiles x (Odia home, English home, Ward, Helper, demo
// drawer, scripted sample, supervisor, live mic) + axe + offline reload, then
// a slow-3G cold load and an insecure-origin (LAN http) check.
const AXE = fs.readFileSync("/work/node_modules/axe-core/axe.min.js", "utf8");
const results = [];

const MATRIX = [
  // name, engine, context options
  ["android-budget-360", chromium, { viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: devices["Galaxy S9+"].userAgent }],
  ["android-pixel7-412", chromium, { ...devices["Pixel 7"] }],
  ["android-small-320", chromium, { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
  ["android-landscape-640", chromium, { viewport: { width: 640, height: 360 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
  ["android-largetext-360", chromium, { viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, _zoom: 1.3 }],
  ["iphone-se-375", webkit, { ...devices["iPhone SE"] }],
  ["iphone-15-393", webkit, { ...devices["iPhone 15"] }],
  ["ipad-mini-768", webkit, { ...devices["iPad Mini"] }],
  ["firefox-android-360", firefox, { viewport: { width: 360, height: 640 } }],
  ["desktop-chrome-1440", chromium, { viewport: { width: 1440, height: 900 } }],
  ["desktop-firefox-1280", firefox, { viewport: { width: 1280, height: 800 } }],
  ["desktop-safari-1280", webkit, { viewport: { width: 1280, height: 800 } }]
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function layoutProbe(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
    };
    const describe = (el) => {
      const id = el.id ? "#" + el.id : "";
      const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      return el.tagName.toLowerCase() + id + cls;
    };
    // Horizontal overflow
    const docOverflow = document.scrollingElement.scrollWidth - vw;
    const overflowers = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 || r.left < -1) {
        // skip if an ancestor clips horizontally
        let p = el.parentElement, clipped = false;
        while (p && p !== document.body) {
          const o = getComputedStyle(p).overflowX;
          if (o === "hidden" || o === "auto" || o === "scroll" || o === "clip") { clipped = true; break; }
          p = p.parentElement;
        }
        if (!clipped) overflowers.push(`${describe(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
      }
    }
    // Tap targets
    const small = [];
    let tappable = 0;
    for (const el of document.querySelectorAll("button, a[href], input, select, textarea, [role=button], [role=tab], label[for]")) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight * 3) continue;
      tappable++;
      if (r.width < 44 || r.height < 44) {
        if (el.type === "checkbox" && el.closest("label")) continue;
        small.push(`${describe(el)} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 24)}"`);
      }
    }
    // Truncated text (ellipsis or clipped)
    const truncated = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el) || el.children.length > 2) continue;
      const cs = getComputedStyle(el);
      if ((cs.overflow === "hidden" || cs.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 2 && el.innerText.trim()) {
        truncated.push(`${describe(el)} "${el.innerText.trim().slice(0, 30)}"`);
      }
    }
    // Small text
    const tinyText = new Set();
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el)) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 12) tinyText.add(`${fs}px`);
    }
    const nav = document.getElementById("bottom-nav");
    return {
      vw, vh: window.innerHeight,
      docOverflow,
      overflowers: overflowers.slice(0, 12),
      overflowCount: overflowers.length,
      tappable, smallTargets: small.length, smallTargetSamples: small.slice(0, 10),
      truncated: truncated.slice(0, 10), truncatedCount: truncated.length,
      tinyTextSizes: [...tinyText],
      odiaFont: document.fonts.check('16px "Noto Sans Oriya"'),
      navHeight: nav && visible(nav) ? Math.round(nav.getBoundingClientRect().height) : 0,
      headerHeight: Math.round(document.getElementById("app-header-shell")?.getBoundingClientRect().height || 0),
      secure: window.isSecureContext,
      hasMic: Boolean(navigator.mediaDevices?.getUserMedia),
      hasMR: typeof MediaRecorder !== "undefined",
      hasSR: Boolean(window.SpeechRecognition || window.webkitSpeechRecognition),
      hasTTS: Boolean(window.speechSynthesis),
      odiaVoices: (window.speechSynthesis?.getVoices() || []).filter((v) => /^or/i.test(v.lang)).length,
      xlsx: typeof window.XLSX !== "undefined"
    };
  });
}

async function clickIfVisible(page, sel) {
  const loc = page.locator(sel).first();
  if ((await loc.count()) && (await loc.isVisible().catch(() => false))) {
    await loc.click({ timeout: 3000 }).catch(() => {});
    await sleep(500);
    return true;
  }
  return false;
}

async function runCase([name, engine, opts]) {
  const zoom = opts._zoom;
  const ctxOpts = { ...opts };
  delete ctxOpts._zoom;
  const launchOpts = engine === chromium ? { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] } : {};
  const browser = await engine.launch(launchOpts);
  const ctx = await browser.newContext({ ...ctxOpts, locale: "en-IN" });
  if (engine === chromium) await ctx.grantPermissions(["microphone", "geolocation"]).catch(() => {});
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => m.type() === "error" && errors.push("console: " + m.text().slice(0, 200)));
  page.on("requestfailed", (r) => errors.push("reqfail: " + r.url().slice(0, 100) + " " + (r.failure()?.errorText || "")));

  const t0 = Date.now();
  await page.goto(BASE, { waitUntil: "load" });
  const loadMs = Date.now() - t0;
  if (zoom) await page.evaluate((z) => (document.documentElement.style.zoom = z), zoom);
  await sleep(1500);

  const r = { name, engine: engine.name(), loadMs, errors, screens: {} };
  const shot = async (key) => {
    const p = `${OUT}/${name}__${key}.png`;
    await page.screenshot({ path: p, fullPage: false });
    r.screens[key] = await layoutProbe(page);
  };

  await shot("01-home-or");
  await page.screenshot({ path: `${OUT}/${name}__01-home-or-full.png`, fullPage: true });

  // English
  await clickIfVisible(page, "#lang-btn-en");
  await shot("02-home-en");

  // Tabs
  await clickIfVisible(page, "#nav-ward");
  await shot("03-ward");
  await clickIfVisible(page, "#nav-export");
  await shot("04-export");
  await clickIfVisible(page, "#nav-record");

  // Demo drawer + scripted sample
  // First tap enters demo mode (toast), second tap opens the drawer
  if (await clickIfVisible(page, "#demo-drawer-btn")) {
    await sleep(600);
    await shot("05a-demo-first-tap");
    await clickIfVisible(page, "#demo-drawer-btn");
    await shot("05-demo-drawer");
    await clickIfVisible(page, "#sample-chip-v1");
    await sleep(3500);
    r.sampleReachedConfirm = await page.locator("#subpanel-confirm").isVisible().catch(() => false);
    await shot("06-after-sample-v1");
    await page.screenshot({ path: `${OUT}/${name}__06-after-sample-v1-full.png`, fullPage: true });
    // Supervisor
    await clickIfVisible(page, "#demo-drawer-btn");
    await clickIfVisible(page, "#role-btn-supervisor");
    await clickIfVisible(page, "#demo-close-btn");
    await shot("07-supervisor");
    await clickIfVisible(page, "#return-to-asha-btn");
  }

  // Back to Odia, mic tap (chromium has fake mic)
  await clickIfVisible(page, "#lang-btn-or");
  await clickIfVisible(page, "#nav-record");
  if (await clickIfVisible(page, "#record-btn")) {
    await sleep(2500);
    await shot("08-recording");
    await clickIfVisible(page, "#record-btn");
    await sleep(6000);
    await shot("09-after-record");
    r.afterRecord = await page.evaluate(() => ({
      fallbackVisible: !!document.querySelector("#fallback-card:not(.hidden)"),
      confirmVisible: !!document.querySelector("#subpanel-confirm") && document.querySelector("#subpanel-confirm").getBoundingClientRect().height > 0,
      recordText: document.querySelector("#panel-record")?.innerText.slice(0, 300)
    }));
  }

  // Accessibility (axe) on home
  await page.goto(BASE, { waitUntil: "load" });
  await sleep(800);
  await page.addScriptTag({ content: AXE });
  const axe = await page.evaluate(async () => {
    const res = await window.axe.run(document, { resultTypes: ["violations"] });
    return res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }));
  }).catch((e) => [{ id: "axe-failed", help: String(e) }]);
  r.axe = axe;

  // Offline reload (service worker)
  if (engine !== webkit) {
    const swReady = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return "unsupported";
      try {
        await Promise.race([navigator.serviceWorker.ready, new Promise((_, j) => setTimeout(() => j(new Error("timeout")), 8000))]);
        return "ready";
      } catch (e) { return String(e.message); }
    });
    await sleep(1500);
    await ctx.setOffline(true);
    let offlineOk = false, offlineErr = null;
    try {
      await page.reload({ waitUntil: "load", timeout: 10000 });
      await sleep(1200);
      offlineOk = await page.locator("#record-btn").isVisible();
      await page.screenshot({ path: `${OUT}/${name}__10-offline-reload.png` });
      r.offlineProbe = await layoutProbe(page);
    } catch (e) { offlineErr = String(e.message).slice(0, 160); }
    await ctx.setOffline(false);
    r.offline = { swReady, offlineOk, offlineErr };
  }

  await browser.close();
  return r;
}

// Cold load on slow 3G + 4x CPU throttle (budget Android approximation)
async function slowLoad() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: (500 * 1024) / 8, uploadThroughput: (500 * 1024) / 8 });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  let bytes = 0;
  page.on("response", async (res) => { try { bytes += (await res.body()).length; } catch {} });
  const t0 = Date.now();
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 120000 });
  const dcl = Date.now() - t0;
  await page.locator("#record-btn").waitFor({ state: "visible", timeout: 120000 });
  const recordVisible = Date.now() - t0;
  await page.waitForLoadState("load", { timeout: 120000 });
  const load = Date.now() - t0;
  const fontReady = await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px "Noto Sans Oriya"'); });
  const fontMs = Date.now() - t0;
  const perf = await page.evaluate(() => {
    const lcp = performance.getEntriesByType("largest-contentful-paint").pop();
    return { resources: performance.getEntriesByType("resource").map((e) => ({ n: e.name.split("/").slice(-1)[0].slice(0, 40), kb: Math.round(e.transferSize / 1024), ms: Math.round(e.duration) })) };
  });
  // CDN-blocked first load: what if Google Fonts / SheetJS are unreachable (common on flaky rural links)
  const page2 = await (await browser.newContext({ viewport: { width: 360, height: 640 } })).newPage();
  await page2.route(/fonts\.(googleapis|gstatic)\.com|cdn\.sheetjs\.com/, (r) => r.abort());
  const t1 = Date.now();
  await page2.goto(BASE, { waitUntil: "load", timeout: 60000 });
  const blockedLoad = Date.now() - t1;
  await page2.screenshot({ path: `${OUT}/cdn-blocked__home.png` });
  const blockedXlsx = await page2.evaluate(() => typeof window.XLSX !== "undefined");
  await browser.close();
  return { dcl, recordVisible, load, fontReady, fontMs, perf, blockedLoad, blockedXlsx };
}

// Phone on the same Wi-Fi hitting http://<LAN-IP>:8080 (not a secure context)
async function insecureOrigin() {
  const ip = Object.values(os.networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal)?.address;
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream"] });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://${ip}:8080/`, { waitUntil: "load" });
  await sleep(1000);
  const before = await page.evaluate(() => ({ secure: window.isSecureContext, mic: Boolean(navigator.mediaDevices?.getUserMedia), sw: "serviceWorker" in navigator }));
  await clickIfVisible(page, "#record-btn");
  await sleep(1500);
  await page.screenshot({ path: `${OUT}/insecure-lan__after-mic-tap.png` });
  const ui = await page.evaluate(() => {
    const vis = (id) => { const e = document.getElementById(id); return e && !e.classList.contains("hidden") && e.getBoundingClientRect().height > 0; };
    return { fallbackCardVisible: vis("fallback-card"), bodyTextSample: document.querySelector("#panel-record")?.innerText.slice(0, 400) };
  });
  await browser.close();
  return { url: `http://${ip}:8080/`, ...before, ...ui, errors };
}

const only = process.argv[2];
for (const c of MATRIX) {
  if (only && !c[0].includes(only)) continue;
  try {
    const r = await runCase(c);
    results.push(r);
    console.log(`done ${c[0]} errors=${r.errors.length}`);
  } catch (e) {
    results.push({ name: c[0], fatal: String(e.stack || e).slice(0, 500) });
    console.log(`FAIL ${c[0]} ${e.message}`);
  }
}
let slow = null, insecure = null;
if (!only) {
  try { slow = await slowLoad(); console.log("slow done"); } catch (e) { slow = { fatal: String(e.message) }; }
  try { insecure = await insecureOrigin(); console.log("insecure done"); } catch (e) { insecure = { fatal: String(e.message) }; }
}
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ results, slow, insecure }, null, 2));
console.log("wrote results.json");
