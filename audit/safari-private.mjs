// Safari Private Browsing repro: WebKit with ephemeral storage (like Private
// Browsing) vs persistent storage. Runs demo samples V1 then V2 and reports
// whether each reaches the confirm card and whether the recorder is stuck.
import { webkit, devices } from "playwright";
async function go(label, ctx) {
  const p = ctx.pages()[0] || await ctx.newPage();
  const errs = []; p.on("pageerror", e => errs.push(e.message));
  await p.goto("http://localhost:8080/"); await p.waitForTimeout(1500);
  await p.click("#demo-drawer-btn"); await p.waitForTimeout(1000);
  await p.click("#demo-drawer-btn"); await p.waitForTimeout(1000);
  await p.click("#sample-chip-v1"); await p.waitForTimeout(4000);
  const confirm = await p.locator("#subpanel-confirm").isVisible();
  // is the app stuck? try tapping V2 sample and the record button
  await p.click("#demo-drawer-btn").catch(()=>{}); await p.waitForTimeout(800);
  await p.click("#sample-chip-v2", { timeout: 2000 }).catch(()=>{}); await p.waitForTimeout(3500);
  const confirm2 = await p.locator("#subpanel-confirm").isVisible();
  const recState = await p.evaluate(() => ({ recBtnClass: document.getElementById("record-btn")?.className, heard: document.querySelector("#panel-record")?.innerText.match(/What I heard[^\n]*\n([^\n]*)/)?.[1] }));
  await p.screenshot({ path: `out/wk2-${label}.png` });
  console.log(label, JSON.stringify({ confirm, confirm2, errs, recState }));
}
const b = await webkit.launch();
await go("ephemeral", await b.newContext({ ...devices["iPhone 15"] }));
await b.close();
const pc = await webkit.launchPersistentContext("/tmp/wkprofile", { ...devices["iPhone 15"] });
await go("persistent", pc);
await pc.close();
