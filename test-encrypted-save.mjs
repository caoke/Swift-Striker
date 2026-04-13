/**
 * test-encrypted-save.mjs — 用正确的加密选项测试 save API
 */
import puppeteer from "puppeteer-core";

const CDP_URL = "http://127.0.0.1:9222";

async function main() {
  const browser = await puppeteer.connect({
    browserURL: CDP_URL,
    defaultViewport: null,
    targetFilter: (t) => t.url().includes("ydmap.cn") || t.type() === "browser",
  });

  const pages = await browser.pages();
  const page = pages.find((p) => p.url().includes("ydmap.cn"));
  if (!page) {
    console.error("未找到 ydmap 页面");
    process.exit(1);
  }
  console.log("已连接:", page.url());

  const cdpSession = await page.target().createCDPSession();
  await cdpSession.send("Network.enable");

  const requestLog = [];
  cdpSession.on("Network.requestWillBeSent", (params) => {
    if (params.request.url.includes("ydmap.cn/srv")) {
      requestLog.push({
        url: params.request.url.split("?")[0],
        method: params.request.method,
        headers: params.request.headers,
        postData: params.request.postData?.substring(0, 500),
      });
    }
  });

  // 先看看 webpack 中 save 的完整调用方式
  console.log("\n=== 搜索 save 调用代码 ===");
  const saveCode = await page.evaluate(() => {
    const chunks = window.webpackChunkydmap_web_portal;
    const results = [];
    for (const chunk of chunks) {
      const modules = chunk[1];
      if (!modules) continue;
      for (const [modId, modFn] of Object.entries(modules)) {
        const src = modFn.toString();
        if (src.includes("venueOrder/save")) {
          let idx = src.indexOf("venueOrder/save");
          while (idx >= 0 && results.length < 5) {
            results.push(src.substring(Math.max(0, idx - 300), Math.min(src.length, idx + 500)));
            idx = src.indexOf("venueOrder/save", idx + 1);
          }
        }
      }
    }
    return results;
  });
  for (const code of saveCode) {
    console.log("\n--- save 上下文 ---");
    console.log(code);
  }

  // 测试 setVenueValue + save 完整链路
  const orderDate = new Date("2026-04-15T00:00:00").getTime();

  // Step 1: verifyVenue (无加密)
  console.log("\n=== Step 1: verifyVenue ===");
  const verifyBody = {
    itemId: 200001,
    orderDate,
    salesItemId: 100341,
    venueList: [{
      venueId: 102929,
      startTime: 1357063200000,
      endTime: 1357066800000,
      selectPubStudy: true,
      validPubStudy: true,
      faceValidMode: 0,
      parentId: 0,
      colspan: 1,
      rowspan: 2,
      colIndex: 4,
      rowIndex: 25,
      platformInfo: { parentVenueName: "", venueName: "5号网球场" },
    }],
  };

  requestLog.length = 0;
  const verifyResult = await page.evaluate(async (body) => {
    const vm = document.querySelector("#app")?.__vue__;
    try {
      return { ok: true, data: await vm.$http.postJSON("/sport/venueOrder/verifyVenue", body) };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  }, verifyBody);
  console.log("verifyVenue:", JSON.stringify(verifyResult));

  // Step 2: setVenueValue (加密!)
  console.log("\n=== Step 2: setVenueValue (encrypt:true) ===");
  requestLog.length = 0;
  const setValueResult = await page.evaluate(async (body) => {
    const vm = document.querySelector("#app")?.__vue__;
    try {
      const resp = await vm.$http.postJSON("/pub/sport/venue/setVenueValue", body, {
        hackSceneSalesItemId: 100341,
        encrypt: true,
      });
      return { ok: true, data: resp };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  }, verifyBody);
  console.log("setVenueValue:", JSON.stringify(setValueResult));

  await new Promise((r) => setTimeout(r, 300));
  for (const req of requestLog) {
    if (req.url.includes("setVenueValue")) {
      console.log(`  x-encrypt: ${req.headers["x-encrypt"]}`);
      console.log(`  x-hssi-id: ${req.headers["x-hssi-id"]}`);
      console.log(`  Body encrypted: ${req.postData?.startsWith('{"data"')}`);
      console.log(`  Body: ${req.postData?.substring(0, 150)}`);
    }
  }

  // Step 3: save (加密!)
  const dataKey = setValueResult.ok ? setValueResult.data : "";
  console.log(`\n=== Step 3: save (dataKey="${dataKey}") ===`);

  requestLog.length = 0;
  const saveResult = await page.evaluate(async (body, dataKey) => {
    const vm = document.querySelector("#app")?.__vue__;
    const saveBody = {
      ...body,
      dataKey: dataKey || "",
      contactCollectList: [],
    };
    try {
      const resp = await vm.$http.postJSON("/sport/venueOrder/save", saveBody, {
        hackSceneSalesItemId: 100341,
        encrypt: true,
      });
      return { ok: true, data: resp };
    } catch (e) {
      return { ok: false, error: e.message?.substring(0, 300), code: e.code, data: e.data };
    }
  }, verifyBody, dataKey);
  console.log("save:", JSON.stringify(saveResult, null, 2));

  await new Promise((r) => setTimeout(r, 300));
  for (const req of requestLog) {
    if (req.url.includes("venueOrder/save")) {
      console.log(`  x-encrypt: ${req.headers["x-encrypt"]}`);
      console.log(`  x-hssi-id: ${req.headers["x-hssi-id"]}`);
      console.log(`  Body encrypted: ${req.postData?.startsWith('{"data"')}`);
      console.log(`  Body: ${req.postData?.substring(0, 150)}`);
    }
  }

  // Step 4: 并发 save 测试 (加密)
  console.log("\n=== Step 4: 并发 5 个 save (encrypt:true) ===");
  requestLog.length = 0;
  const concResult = await page.evaluate(async (body, dataKey) => {
    const vm = document.querySelector("#app")?.__vue__;
    const N = 5;
    const saveBody = {
      ...body,
      dataKey: dataKey || "",
      contactCollectList: [],
    };

    const start = performance.now();
    const promises = Array.from({ length: N }, (_, i) =>
      vm.$http.postJSON("/sport/venueOrder/save", saveBody, {
        hackSceneSalesItemId: 100341,
        encrypt: true,
      })
      .then((r) => ({ i, ok: true, data: r, ms: performance.now() - start }))
      .catch((e) => ({ i, ok: false, error: e.message?.substring(0, 100), code: e.code, ms: performance.now() - start }))
    );

    const results = await Promise.all(promises);
    return { total: performance.now() - start, results };
  }, verifyBody, dataKey);

  console.log(`并发 ${concResult.results.length} 个请求, 总耗时: ${concResult.total.toFixed(0)}ms`);
  for (const r of concResult.results) {
    console.log(`  #${r.i}: ok=${r.ok}, ${r.ms.toFixed(0)}ms, ${r.ok ? JSON.stringify(r.data)?.substring(0, 80) : `[${r.code}] ${r.error}`}`);
  }

  await new Promise((r) => setTimeout(r, 300));
  console.log("\nCDP 并发请求加密状态:");
  let saveIdx = 0;
  for (const req of requestLog) {
    if (req.url.includes("venueOrder/save")) {
      console.log(`  #${saveIdx++}: x-encrypt=${req.headers["x-encrypt"]}, x-hssi-id=${req.headers["x-hssi-id"]}, encrypted=${req.postData?.startsWith('{"data"')}`);
    }
  }

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
