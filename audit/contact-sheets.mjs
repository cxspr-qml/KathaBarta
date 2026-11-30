// Stitches matrix screenshots from out/ into side-by-side contact sheets.
import { chromium } from "playwright";
import fs from "node:fs";
const files = fs.readdirSync("out").filter(f => f.endsWith(".png") && !f.includes("full"));
const sheets = {
  phones_home: ["android-small-320__02-home-en", "android-budget-360__01-home-or", "iphone-se-375__01-home-or", "android-largetext-360__01-home-or", "firefox-android-360__01-home-or"],
  phones_ward_export: ["android-small-320__03-ward", "android-small-320__04-export", "android-largetext-360__03-ward", "iphone-se-375__04-export", "android-budget-360__07-supervisor"],
  wide: ["android-landscape-640__01-home-or", "ipad-mini-768__01-home-or", "desktop-chrome-1440__02-home-en", "desktop-chrome-1440__07-supervisor"],
  drawer_offline: ["android-budget-360__05a-demo-first-tap", "android-budget-360__05-demo-drawer", "android-small-320__05-demo-drawer", "android-budget-360__10-offline-reload", "cdn-blocked__home", "insecure-lan__after-mic-tap"]
};
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1800, height: 900 } });
for (const [name, list] of Object.entries(sheets)) {
  const imgs = list.filter(n => files.includes(n + ".png")).map(n => `<figure><img src="data:image/png;base64,${fs.readFileSync("out/" + n + ".png").toString("base64")}"><figcaption>${n}</figcaption></figure>`).join("");
  await p.setContent(`<style>body{margin:0;background:#222;display:flex;gap:12px;padding:12px;align-items:flex-start}figure{margin:0;flex:1;min-width:0}img{width:100%;display:block}figcaption{color:#fff;font:14px sans-serif;padding:4px}</style>${imgs}`);
  await p.waitForTimeout(300);
  await p.screenshot({ path: `out/SHEET-${name}.png`, fullPage: true });
}
await b.close();
