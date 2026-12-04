// Stop-to-result latency for a live recording (fake mic), with and without a
// GPS fix. Main measured > 6 s for both; the fix in fix/recording-lockups
// brings it to ~0.3 s with a fix and ~1.3 s without.
import { chromium, devices } from "playwright";
const b = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
for (const withFix of [false, true]) {
  const ctx = await b.newContext({ ...devices["Pixel 7"], permissions: ["microphone", "geolocation"], ...(withFix ? { geolocation: { latitude: 20.18, longitude: 85.62, accuracy: 20 } } : {}) });
  const p = await ctx.newPage();
  await p.goto("http://localhost:8080/"); await p.waitForTimeout(1200);
  await p.click("#record-btn"); await p.waitForTimeout(2500);
  await p.click("#record-btn"); const t0 = Date.now();
  let changedAt = null;
  for (let i = 0; i < 24; i++) {
    await p.waitForTimeout(250);
    const s = await p.evaluate(() => ({ fb: !!document.querySelector("#fallback-card:not(.hidden)"), done: !!document.querySelector("#subpanel-confirm") && document.querySelector("#subpanel-confirm").getBoundingClientRect().height > 0 }));
    if (s.fb || s.done) { changedAt = Date.now() - t0; break; }
  }
  console.log(withFix ? "with GPS fix" : "no GPS fix", "UI reacted after stop in", changedAt, "ms");
  await ctx.close();
}
await b.close();
