import { chromium } from "playwright";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
let page = null;
for (const ctx of browser.contexts()) {
  for (const p of ctx.pages()) {
    if (p.url().includes("ydmap.cn/booking")) { page = p; break; }
  }
  if (page) break;
}
if (!page) { console.log("未找到页面"); process.exit(1); }

console.log("URL:", page.url());

const venueId = "102927"; // 3号网球场
const targetRow = 30;     // 22:00

const info = await page.evaluate(({ venueId, targetRow }) => {
  const cells = Array.from(document.querySelectorAll(`td[data-platform-id="${venueId}"]`));
  if (!cells.length) return { err: "no cells found", allIds: Array.from(document.querySelectorAll("td[data-platform-id]")).map(t => t.getAttribute("data-platform-id")).filter((v,i,a) => a.indexOf(v) === i) };

  const results = [];
  let rowPos = 0;
  for (const cell of cells) {
    const rs = parseInt(cell.getAttribute("rowspan") || "1", 10);
    const cls = cell.className;
    const style = cell.getAttribute("style") || "";
    const text = cell.textContent?.trim()?.slice(0, 50);
    const isTarget = targetRow >= rowPos && targetRow < rowPos + rs;
    const r = cell.getBoundingClientRect();

    results.push({
      rowRange: `${rowPos}-${rowPos + rs - 1}`,
      rowspan: rs,
      class: cls,
      style: style.slice(0, 80),
      text,
      isTarget,
      visible: r.width > 0 && r.height > 0,
      rect: `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`,
    });
    rowPos += rs;
  }
  return { totalCells: cells.length, totalRows: rowPos, results };
}, { venueId, targetRow });

console.log(JSON.stringify(info, null, 2));
