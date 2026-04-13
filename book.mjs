/**
 * Swift-Striker v12: API-direct sport venue booking for ydmap.cn
 *
 * v12: 跳过滑块验证，通过浏览器内置的 $http 直接调用后端 API
 *      signature.min.js 自动处理签名/nonce/timestamp/ipcity
 *      $http.postJSON + { encrypt:true } 自动处理 AES 加密
 *
 *      --mode api    (默认) API 直连模式，完全跳过滑块
 *      --mode ui     退回 v11 的 Puppeteer UI 模式 (需手动滑块)
 *
 * 用法:
 *   node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --trigger "09:00:00"
 *   node book.mjs --venue "5号网球场" --date "2026-04-15" --time "13:00-14:00" --concurrent 3
 *   node book.mjs --venue "5号网球场" --date "2026-04-15" --time "13:00-14:00" --mode ui
 */

import puppeteer from "puppeteer-core";

// ─── 常量 ────────────────────────────────────────────────────────────────────

const VENUE_MAP = {
  "1号网球场": "102925",
  "2号网球场": "102926",
  "3号网球场": "102927",
  "4号网球场": "102928",
  "5号网球场": "102929",
  "6号网球场": "102930",
  "7号网球场": "104446",
};

const VENUE_COL_INDEX = {
  "102925": 0, "102926": 1, "102927": 2, "102928": 3,
  "102929": 4, "102930": 5, "104446": 6,
};

const SALES_ID = "101332";
const SALES_ITEM_ID = 100341;
const ITEM_ID = 200001;
const TIME_BASE_EPOCH = 1356969600;  // 2013-01-01 00:00:00 UTC+8, 用于编码时段
const TIME_START_HOUR = 7;
const ROW_MINUTES = 30;

const CDP_URL = "http://127.0.0.1:9222";
const BOOKING_URL_PATTERN = "ydmap.cn/booking/";

const DEFAULT_CONFIG = {
  venue: "5号网球场",
  date: "2026-04-09",
  time: "13:00-14:00",
  trigger: "",
  concurrent: "3",
  mode: "api",
};

// ─── 工具函数 ────────────────────────────────────────────────────────────────

let t0 = Date.now();
const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(msg) {
  const ts = new Date().toLocaleTimeString("zh-CN", { hour12: false, fractionalSecondDigits: 3 });
  console.log(`[${ts}] [${elapsed()}] ${msg}`);
}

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
  const concurrent = Math.max(1, Math.min(10, parseInt(config.concurrent, 10) || 3));
  const mode = config.mode === "ui" ? "ui" : "api";
  console.log(
    `\n⚡ Swift-Striker v12 [${mode.toUpperCase()}] | ${config.venue} (${venueId}) | ${config.date} | ${config.time} | 并发=${concurrent}${config.trigger ? ` | 定时 ${config.trigger}` : ""}\n`
  );
  return { ...config, venueId, concurrent, mode };
}

function timeToRowIndex(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return Math.floor(((h - TIME_START_HOUR) * 60 + m) / ROW_MINUTES);
}

function timeRangeToRows(timeRange) {
  const [startStr, endStr] = timeRange.split("-").map((s) => s.trim());
  const startRow = timeToRowIndex(startStr);
  const endRow = timeToRowIndex(endStr);
  const effectiveEnd = endRow <= startRow ? timeToRowIndex("23:00") : endRow;
  const rows = [];
  for (let r = startRow; r < effectiveEnd; r += 2) rows.push(r);
  if (rows.length === 0) rows.push(startRow);
  return rows;
}

function buildOrderDate(dateStr) {
  return new Date(dateStr + "T00:00:00+08:00").getTime();
}

function buildTimeSlot(timeRange) {
  const [startStr, endStr] = timeRange.split("-").map((s) => s.trim());
  const [sh, sm] = startStr.split(":").map(Number);
  const [eh, em] = endStr.split(":").map(Number);
  return {
    startTime: (TIME_BASE_EPOCH + sh * 3600 + sm * 60) * 1000,
    endTime: (TIME_BASE_EPOCH + eh * 3600 + em * 60) * 1000,
  };
}

function buildVenueList(config) {
  const { startTime, endTime } = buildTimeSlot(config.time);
  const [startStr] = config.time.split("-").map((s) => s.trim());
  const startRow = timeToRowIndex(startStr);
  const rowspan = Math.max(1, Math.round((endTime - startTime) / (ROW_MINUTES * 60 * 1000)));
  return [{
    venueId: parseInt(config.venueId, 10),
    startTime,
    endTime,
    selectPubStudy: true,
    validPubStudy: true,
    faceValidMode: 0,
    parentId: 0,
    colspan: 1,
    rowspan,
    colIndex: VENUE_COL_INDEX[config.venueId] ?? 4,
    rowIndex: startRow,
    platformInfo: {
      parentVenueName: "",
      venueName: config.venue,
    },
  }];
}

async function waitUntilTrigger(triggerStr) {
  const parts = triggerStr.split(":").map(Number);
  const target = new Date();
  target.setHours(parts[0], parts[1], parts[2] || 0, 0);
  const diff = target.getTime() - Date.now();
  if (diff <= 0) {
    log(`⏰ 触发时间已过，立即开始！`);
    return;
  }
  log(`⏰ 等待触发: ${triggerStr} (还有 ${(diff / 1000).toFixed(0)} 秒)`);
  while (target.getTime() - Date.now() > 2000) {
    const remain = target.getTime() - Date.now();
    process.stdout.write(
      `\r   ⏳ ${String(Math.floor(remain / 60000)).padStart(2, "0")}:${String(Math.floor((remain % 60000) / 1000)).padStart(2, "0")}  `
    );
    await sleep(1000);
  }
  while (Date.now() < target.getTime()) {
    /* spin */
  }
  process.stdout.write("\r");
  log(`🚀 时间到！`);
}

// ─── UI 模式辅助函数 (v11 保留) ─────────────────────────────────────────────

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
  while (await isCaptchaVisible(page)) await sleep(500);
  log("✅ 验证完成！");
}

// ═══════════════════════════════════════════════════════════════════════════════
// API 直连模式: 完全跳过 UI 和滑块验证，直接调用后端接口
// ═══════════════════════════════════════════════════════════════════════════════

async function apiDirectMode(page, config) {
  const orderDate = buildOrderDate(config.date);
  const venueList = buildVenueList(config);

  log(`📦 orderDate=${orderDate} venueId=${venueList[0].venueId}`);
  log(`   时段=${new Date(venueList[0].startTime).toISOString()} ~ ${new Date(venueList[0].endTime).toISOString()}`);

  // ── Step 1: verifyVenue (验证场地可用性) ────────────────────────────────
  log("── API Step 1: verifyVenue ──");
  const verifyResult = await page.evaluate(
    async (params) => {
      const vm = document.querySelector("#app")?.__vue__;
      if (!vm?.$http) return { ok: false, error: "页面未就绪，找不到 $http" };
      try {
        const data = await vm.$http.postJSON("/sport/venueOrder/verifyVenue", {
          itemId: params.itemId,
          orderDate: params.orderDate,
          salesItemId: params.salesItemId,
          venueList: params.venueList,
        });
        return { ok: true, data };
      } catch (e) {
        return { ok: false, error: e.message, code: e.code };
      }
    },
    { itemId: ITEM_ID, orderDate, salesItemId: SALES_ITEM_ID, venueList }
  );

  if (!verifyResult.ok) {
    log(`   ❌ verifyVenue 失败: [${verifyResult.code}] ${verifyResult.error}`);
    return false;
  }
  log(`   ✓ 场地可预订 [${elapsed()}]`);

  // ── Step 2: setVenueValue (锁定场地，获取 dataKey) ─────────────────────
  log("── API Step 2: setVenueValue ──");
  const setValueResult = await page.evaluate(
    async (params) => {
      const vm = document.querySelector("#app")?.__vue__;
      try {
        const dataKey = await vm.$http.postJSON(
          "/pub/sport/venue/setVenueValue",
          {
            itemId: params.itemId,
            orderDate: params.orderDate,
            salesItemId: params.salesItemId,
            venueList: params.venueList,
          },
          { hackSceneSalesItemId: params.salesItemId, encrypt: true }
        );
        return { ok: true, dataKey };
      } catch (e) {
        return { ok: false, error: e.message, code: e.code };
      }
    },
    { itemId: ITEM_ID, orderDate, salesItemId: SALES_ITEM_ID, venueList }
  );

  if (!setValueResult.ok) {
    log(`   ❌ setVenueValue 失败: [${setValueResult.code}] ${setValueResult.error}`);
    return false;
  }
  const dataKey = setValueResult.dataKey;
  log(`   ✓ dataKey=${dataKey} [${elapsed()}]`);

  // ── Step 3: save (提交订单，并发请求) ──────────────────────────────────
  const N = config.concurrent;
  log(`── API Step 3: 🚀 并发 ${N} 个 save 请求 ──`);

  const saveResults = await page.evaluate(
    async (params) => {
      const vm = document.querySelector("#app")?.__vue__;
      const body = {
        itemId: params.itemId,
        orderDate: params.orderDate,
        salesItemId: params.salesItemId,
        dataKey: params.dataKey,
        contactCollectList: [],
        venueList: params.venueList,
      };

      const start = performance.now();
      const promises = Array.from({ length: params.N }, (_, i) =>
        vm.$http
          .postJSON("/sport/venueOrder/save", body, {
            hackSceneSalesItemId: params.salesItemId,
            encrypt: true,
          })
          .then((r) => ({ i, ok: true, data: r, ms: Math.round(performance.now() - start) }))
          .catch((e) => ({
            i,
            ok: false,
            error: e.message?.substring(0, 200),
            code: e.code,
            ms: Math.round(performance.now() - start),
          }))
      );

      const results = await Promise.all(promises);
      return { total: Math.round(performance.now() - start), results };
    },
    { itemId: ITEM_ID, orderDate, salesItemId: SALES_ITEM_ID, dataKey, venueList, N }
  );

  let anySuccess = false;
  for (const r of saveResults.results) {
    if (r.ok) {
      log(`   ✅ #${r.i} 成功！(${r.ms}ms) data=${JSON.stringify(r.data).substring(0, 100)}`);
      anySuccess = true;
    } else {
      log(`   ❌ #${r.i} [${r.code}] ${r.error} (${r.ms}ms)`);
    }
  }
  log(`   ⏱️  ${N} 个请求总耗时: ${saveResults.total}ms`);

  return anySuccess;
}

// ═══════════════════════════════════════════════════════════════════════════════
// UI 模式 (v11 退回): Puppeteer 自动化 + 手动滑块
// ═══════════════════════════════════════════════════════════════════════════════

async function uiMode(page, config) {
  const targetRows = timeRangeToRows(config.time);
  const targetDate = (() => {
    const d = new Date(config.date + "T00:00:00");
    return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();

  const url0 = page.url();
  let startStep = 1;
  if (url0.includes("contact-collect")) {
    startStep = 6;
    log("⏩ 已在联系人页");
  } else if (url0.includes("/booking/service/") && !url0.includes("contact-collect")) {
    startStep = 5;
    log("⏩ 已在场地确认页");
  }

  // STEP 1-4: 选日期 → 选场地 → 下一步 → 接受
  if (startStep <= 1) {
    log("── Step 1: 选日期 ──");
    const dateInfo = await page.evaluate((target) => {
      for (const el of document.querySelectorAll(
        ".active, .selected, [class*='active'], [class*='selected'], [class*='current']"
      )) {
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
      const cellPos = await page.evaluate(
        ({ venueId, targetRow }) => {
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
        },
        { venueId: config.venueId, targetRow }
      );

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

  // STEP 5+6: 确认 → 联系人 → 滑块
  log("── Step 5+6: 确认→验证 ──");
  let captchaFound = false;
  const deadline56 = Date.now() + 30_000;
  let lastContactClick = 0;

  while (Date.now() < deadline56) {
    const state = await detectState(page, ["下一步"]);

    if (state.captcha) {
      log(`⏱️  滑块验证出现！[${elapsed()}]`);
      captchaFound = true;
      await waitCaptchaDone(page);
      break;
    }

    if (state.url.includes("success") || state.url.includes("result")) {
      log(`   → 结果页 [${elapsed()}]`);
      break;
    }

    if (state.url.includes("contact-collect")) {
      if (state.btn && (lastContactClick === 0 || Date.now() - lastContactClick > 600)) {
        log(`   → 「下一步」[${elapsed()}] (${lastContactClick === 0 ? "联系人页" : "重试"})`);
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

  // STEP 8: 提交
  log("── Step 8: 提交 ──");
  for (const kw of ["提交订单", "提交", "确认订单", "立即支付"]) {
    const pos = await detectState(page, [kw]);
    if (pos.btn) {
      await page.mouse.click(pos.btn.x, pos.btn.y);
      log(`   → 「${kw}」[${elapsed()}]`);
      break;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Main
// ═══════════════════════════════════════════════════════════════════════════════

async function main() {
  const config = parseArgs();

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
  const page = pages.find((p) => p.url().includes(BOOKING_URL_PATTERN));
  if (!page) {
    console.error("❌ 未找到预订页面");
    process.exit(1);
  }

  t0 = Date.now();
  log("📄 已连接");
  await page.bringToFront();

  // ─── 定时等待 ─────────────────────────────────────────────────────────
  if (config.trigger) {
    log("✅ Chrome 已就绪，进入定时等待...");
    await waitUntilTrigger(config.trigger);
    t0 = Date.now();

    if (config.mode === "ui") {
      log("⏳ 等待场地数据...");
      const tableDeadline = Date.now() + 10_000;
      while (Date.now() < tableDeadline) {
        try {
          const found = await page.evaluate(
            (pid) => document.querySelectorAll(`td[data-platform-id="${pid}"]`).length > 0,
            config.venueId
          );
          if (found) break;
        } catch {}
        await sleep(50);
      }
      log(`   ✓ 就绪 [${elapsed()}]`);
    }
  }

  // ─── 执行 ─────────────────────────────────────────────────────────────
  if (config.mode === "api") {
    log("━━━ API 直连模式 ━━━");
    const ok = await apiDirectMode(page, config);
    if (ok) {
      log(`\n🎉 预订成功！总耗时: ${elapsed()}`);
    } else {
      log(`\n⚠️  API 模式未成功，可用 --mode ui 退回手动模式`);
    }
  } else {
    log("━━━ UI 模式 (手动滑块) ━━━");
    await uiMode(page, config);
    log(`\n🎉 完成！总耗时: ${elapsed()}`);
  }
}

function waitForEnter() {
  return new Promise((r) => {
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.once("data", () => {
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
      r();
    });
  });
}

main().catch((e) => {
  console.error("\n❌ 错误:", e.message);
  process.exit(1);
});
