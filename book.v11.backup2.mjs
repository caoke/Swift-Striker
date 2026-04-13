/**
 * Swift-Striker v11: Ultra-fast sport venue booking for ydmap.cn
 *
 * v11: 从 Playwright 迁移到 puppeteer-core + targetFilter
 *      连接 Chrome 从 ~2.2s 降到 ~0.25s (90 个标签页场景)
 *
 * 用法:
 *   node book.mjs --venue "4号网球场" --date "2026-04-10" --time "22:00-23:00" --trigger "09:00:00"
 */

import puppeteer from "puppeteer-core";
// 自动验证已禁用，改为手动验证
// import { solveCaptcha, warmupDetector, stopWorker } from "./captcha-solver.mjs";

const VENUE_MAP = {
  "1号网球场": "102925",
  "2号网球场": "102926",
  "3号网球场": "102927",
  "4号网球场": "102928",
  "5号网球场": "102929",
  "6号网球场": "102930",
  "7号网球场": "104446",
};

const TIME_START_HOUR = 7;
const ROW_MINUTES = 30;

function timeToRowIndex(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return Math.floor(((h - TIME_START_HOUR) * 60 + m) / ROW_MINUTES);
}

function timeRangeToRows(timeRange) {
  const [startStr, endStr] = timeRange.split("-").map(s => s.trim());
  const startRow = timeToRowIndex(startStr);
  const endRow = timeToRowIndex(endStr);
  const effectiveEnd = endRow <= startRow ? timeToRowIndex("23:00") : endRow;
  const rows = [];
  for (let r = startRow; r < effectiveEnd; r += 2) rows.push(r);
  if (rows.length === 0) rows.push(startRow);
  return rows;
}

const CDP_URL = "http://127.0.0.1:9222";
const BOOKING_URL_PATTERN = "ydmap.cn/booking/";
const DEFAULT_CONFIG = { venue: "5号网球场", date: "2026-04-09", time: "13:00-13:30", trigger: "" };

function parseArgs() {
  const args = process.argv.slice(2);
  const config = { ...DEFAULT_CONFIG };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, "");
    const val = args[i + 1];
    if (key && val) config[key] = val;
  }
  const venueId = VENUE_MAP[config.venue];
  if (!venueId) {
    console.error(`❌ 未知场地: ${config.venue}\n   可选: ${Object.keys(VENUE_MAP).join(", ")}`);
    process.exit(1);
  }
  console.log(`\n⚡ Swift-Striker v11 | ${config.venue} (${venueId}) | ${config.date} | ${config.time}${config.trigger ? ` | 定时 ${config.trigger}` : ""}\n`);
  return { ...config, venueId };
}

let t0 = Date.now();
const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitUntilTrigger(triggerStr) {
  const parts = triggerStr.split(":").map(Number);
  const target = new Date();
  target.setHours(parts[0], parts[1], parts[2] || 0, 0);
  const diff = target.getTime() - Date.now();
  if (diff <= 0) { log(`⏰ 触发时间已过，立即开始！`); return; }
  log(`⏰ 等待触发: ${triggerStr} (还有 ${(diff / 1000).toFixed(0)} 秒)`);
  while (target.getTime() - Date.now() > 2000) {
    const remain = target.getTime() - Date.now();
    process.stdout.write(`\r   ⏳ ${String(Math.floor(remain / 60000)).padStart(2, "0")}:${String(Math.floor((remain % 60000) / 1000)).padStart(2, "0")}  `);
    await sleep(1000);
  }
  while (Date.now() < target.getTime()) { /* spin */ }
  process.stdout.write("\r");
  log(`🚀 时间到！`);
}

function log(msg) {
  const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false, fractionalSecondDigits: 3 });
  console.log(`[${ts}] [${elapsed()}] ${msg}`);
}

// ─── 单次 IPC: captcha + 按钮 + URL ──────────────────────────────────────

async function detectState(page, buttonTexts) {
  return page.evaluate((texts) => {
    const result = { captcha: false, btn: null, url: location.href };
    for (const sel of ["#aliyunCaptcha-window-popup", "#aliyunCaptcha-mask", "#aliyunCaptcha-sliding-body"]) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null && el.getBoundingClientRect().height > 0) {
        result.captcha = true;
        return result;
      }
    }
    for (const el of document.querySelectorAll('[id*="aliyunCaptcha"]')) {
      if (el.offsetParent !== null && el.getBoundingClientRect().height > 0) {
        result.captcha = true;
        return result;
      }
    }
    for (const text of texts) {
      for (const el of document.querySelectorAll("button, a, div[role='button'], span[role='button']")) {
        if (el.textContent?.trim() === text && el.offsetParent !== null) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            result.btn = { text, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
            return result;
          }
        }
      }
    }
    return result;
  }, buttonTexts);
}

async function isCaptchaVisible(page) {
  return page.evaluate(() => {
    for (const sel of ["#aliyunCaptcha-window-popup", "#aliyunCaptcha-mask", "#aliyunCaptcha-sliding-body"]) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null && el.getBoundingClientRect().height > 0) return true;
    }
    for (const el of document.querySelectorAll('[id*="aliyunCaptcha"]')) {
      if (el.offsetParent !== null && el.getBoundingClientRect().height > 0) return true;
    }
    return false;
  });
}

async function waitCaptchaDone(page) {
  log("🔒 滑块验证出现，请手动完成！");
  while (await isCaptchaVisible(page)) {
    await sleep(500);
  }
  log("✅ 验证完成！");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const config = parseArgs();
  const targetRows = timeRangeToRows(config.time);
  log(`📊 目标: ${config.time} → rows [${targetRows.join(", ")}]`);
  const targetDate = (() => {
    const d = new Date(config.date + "T00:00:00");
    return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();

  log("🔗 连接 Chrome...");
  let browser;
  try {
    browser = await puppeteer.connect({
      browserURL: CDP_URL,
      defaultViewport: null,
      targetFilter: (target) => target.url().includes("ydmap.cn") || target.type() === "browser",
    });
  } catch {
    console.error("\n❌ 无法连接 Chrome。请先运行: node start-chrome.mjs\n");
    process.exit(1);
  }

  const pages = await browser.pages();
  const page = pages.find(p => p.url().includes(BOOKING_URL_PATTERN));
  if (!page) { console.error("❌ 未找到预订页面"); process.exit(1); }

  t0 = Date.now();
  log("📄 已连接");
  await page.bringToFront();

  // ─── 定时等待 ───────────────────────────────────────────────────────────
  if (config.trigger) {
    log("✅ Chrome 已就绪，进入定时等待...");
    await waitUntilTrigger(config.trigger);
    t0 = Date.now();
    log("⏳ 等待场地数据...");
    const tableDeadline = Date.now() + 10_000;
    while (Date.now() < tableDeadline) {
      try {
        const found = await page.evaluate((pid) =>
          document.querySelectorAll(`td[data-platform-id="${pid}"]`).length > 0, config.venueId);
        if (found) break;
      } catch {}
      await sleep(50);
    }
    log(`   ✓ 就绪 [${elapsed()}]`);
  }

  // ─── 检测当前步骤 ──────────────────────────────────────────────────────
  const url0 = page.url();
  let startStep = 1;
  if (url0.includes("contact-collect")) { startStep = 6; log("⏩ 已在联系人页"); }
  else if (url0.includes("/booking/service/") && !url0.includes("contact-collect")) { startStep = 5; log("⏩ 已在场地确认页"); }

  // ═══════════════════════════════════════════════════════════════════════
  // STEP 1-4: 选日期 → 选场地 → 下一步 → 接受订场须知
  // ═══════════════════════════════════════════════════════════════════════
  if (startStep <= 1) {
    log("── Step 1: 选日期 ──");
    const dateInfo = await page.evaluate((target) => {
      for (const el of document.querySelectorAll(".active, .selected, [class*='active'], [class*='selected'], [class*='current']")) {
        const text = el.textContent?.trim();
        if (text && text.includes(target) && text.length < 30) return { skip: true };
      }
      for (const el of document.querySelectorAll("*")) {
        if (el.children.length > 5) continue;
        const text = el.textContent?.trim();
        if (!text || !text.includes(target) || text.length > 30) continue;
        if (el.offsetParent === null) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0) return { skip: false, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }
      return null;
    }, targetDate);

    if (dateInfo?.skip) {
      log(`📅 ${targetDate} 已选中，跳过`);
    } else if (dateInfo) {
      await page.evaluate((pid) => {
        const td = document.querySelector(`td[data-platform-id="${pid}"]`);
        if (td) td.setAttribute("data-old-marker", "1");
      }, config.venueId);
      await page.mouse.click(dateInfo.x, dateInfo.y);
      log(`📅 日期已点击 ${targetDate}`);
      const dateDl = Date.now() + 5000;
      while (Date.now() < dateDl) {
        const refreshed = await page.evaluate((pid) => {
          const tds = document.querySelectorAll(`td[data-platform-id="${pid}"]`);
          if (tds.length === 0) return false;
          return !document.querySelector('td[data-old-marker="1"]');
        }, config.venueId);
        if (refreshed) break;
        await sleep(50);
      }
      log(`   ✓ 表格已刷新 [${elapsed()}]`);
    } else {
      log(`⚠️  未找到日期 ${targetDate}`);
    }

    log(`── Step 2: 选场地 ──`);
    for (const targetRow of targetRows) {
      const cellPos = await page.evaluate(({ venueId, targetRow }) => {
        const cells = Array.from(document.querySelectorAll(`td[data-platform-id="${venueId}"]`));
        if (!cells.length) return { ok: false, err: "no cells" };
        let rowPos = 0;
        for (const cell of cells) {
          const rs = parseInt(cell.getAttribute("rowspan") || "1", 10);
          if (targetRow >= rowPos && targetRow < rowPos + rs) {
            cell.scrollIntoView({ block: "center" });
            const r = cell.getBoundingClientRect();
            return { ok: true, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          }
          rowPos += rs;
        }
        return { ok: false, err: `row ${targetRow} out of ${rowPos}` };
      }, { venueId: config.venueId, targetRow });

      if (!cellPos.ok) {
        log(`   ❌ row=${targetRow}: ${cellPos.err}`);
      } else {
        await page.mouse.click(cellPos.x, cellPos.y);
        log(`   🎯 row=${targetRow} (${cellPos.x},${cellPos.y}) [${elapsed()}]`);
        if (targetRows.length > 1) await sleep(80);
      }
    }

    log("── Step 3+4: 下一步 → 接受 ──");
    const deadline34 = Date.now() + 15_000;
    while (Date.now() < deadline34) {
      if (page.url().includes("/booking/service/")) {
        log(`   ✓ 到达确认页 [${elapsed()}]`);
        break;
      }
      const state = await detectState(page, ["接受", "确认", "下一步"]);
      if (state.btn) {
        await page.mouse.click(state.btn.x, state.btn.y);
        log(`   → 「${state.btn.text}」[${elapsed()}]`);
        await sleep(state.btn.text === "下一步" ? 100 : 150);
        continue;
      }
      await sleep(50);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // STEP 5+6: 确认页 → 联系人页 → 滑块
  // 提前预热 ddddocr 模型（在等待确认页时并行加载）
  // ═══════════════════════════════════════════════════════════════════════
  log("── Step 5+6: 确认→验证 ──");
  // warmupDetector(log);

  let captchaFound = false;
  const deadline56 = Date.now() + 30_000;
  let lastContactClick = 0;

  while (Date.now() < deadline56) {
    const state = await detectState(page, ["下一步"]);

    if (state.captcha) {
      log(`⏱️  滑块验证出现！[${elapsed()}]`);
      captchaFound = true;
      log("🔒 请手动完成滑块验证！");
      await waitCaptchaDone(page);
      break;
    }

    if (state.url.includes("success") || state.url.includes("result")) {
      log(`   → 结果页 [${elapsed()}]`);
      break;
    }

    const isContactPage = state.url.includes("contact-collect");

    if (isContactPage) {
      if (state.btn && (lastContactClick === 0 || Date.now() - lastContactClick > 600)) {
        const label = lastContactClick === 0 ? "联系人页" : "重试";
        log(`   → 「下一步」[${elapsed()}] (${label})`);
        await page.mouse.click(state.btn.x, state.btn.y);
        lastContactClick = Date.now();
      }
      await sleep(30);
      continue;
    }

    if (state.btn) {
      await page.mouse.click(state.btn.x, state.btn.y);
      log(`   → 「下一步」[${elapsed()}]`);
      await sleep(100);
      continue;
    }

    await sleep(30);
  }

  if (!captchaFound) {
    log("⚠️  未检测到滑块验证，等待手动操作...");
    await waitForEnter();
  }

  // ═══════════════════════════════════════════════════════════════════════
  // STEP 8: 提交
  // ═══════════════════════════════════════════════════════════════════════
  log("── Step 8: 提交 ──");
  for (const kw of ["提交订单", "提交", "确认订单", "立即支付"]) {
    const pos = await detectState(page, [kw]);
    if (pos.btn) {
      await page.mouse.click(pos.btn.x, pos.btn.y);
      log(`   → 「${kw}」[${elapsed()}]`);
      break;
    }
  }

  log(`\n🎉 完成！总耗时: ${elapsed()}`);
  // stopWorker();
}

function waitForEnter() {
  return new Promise((r) => {
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.once("data", () => { process.stdin.setRawMode?.(false); process.stdin.pause(); r(); });
  });
}

main().catch((e) => { console.error("\n❌ 错误:", e.message); process.exit(1); });
