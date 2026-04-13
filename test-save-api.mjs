/**
 * test-save-api.mjs — 测试完整的订场 API 调用链路
 *
 * 验证:
 *   1. verifyVenue → setVenueValue → save 整个流程
 *   2. $http 是否自动处理加密 (x-encrypt)
 *   3. 并发 save 请求能力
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

  // CDP 监控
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

  // 明天的日期
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 2);
  tomorrow.setHours(0, 0, 0, 0);
  const orderDate = tomorrow.getTime();
  console.log(`测试日期: ${tomorrow.toISOString().split("T")[0]} (${orderDate})`);

  // Step 1: 测试 verifyVenue
  console.log("\n=== Step 1: verifyVenue ===");
  const verifyResult = await page.evaluate(async (orderDate) => {
    const vm = document.querySelector("#app")?.__vue__;
    const body = {
      itemId: 200001,
      orderDate,
      salesItemId: 100341,
      venueList: [
        {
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
        },
      ],
    };

    try {
      const resp = await vm.$http.postJSON("/sport/venueOrder/verifyVenue", body);
      return { ok: true, data: resp };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code, data: e.data };
    }
  }, orderDate);
  console.log("verifyVenue 结果:", JSON.stringify(verifyResult, null, 2));

  await new Promise((r) => setTimeout(r, 300));
  console.log("\nCDP 请求详情:");
  for (const req of requestLog) {
    if (req.url.includes("verifyVenue")) {
      console.log(`  URL: ${req.url}`);
      console.log(`  x-encrypt: ${req.headers["x-encrypt"] || "N/A"}`);
      console.log(`  x-hssi-id: ${req.headers["x-hssi-id"] || "N/A"}`);
      console.log(`  content-type: ${req.headers["content-type"]}`);
      console.log(`  Body preview: ${req.postData?.substring(0, 200)}`);
    }
  }
  requestLog.length = 0;

  // Step 2: 测试 setVenueValue (这个需要加密)
  console.log("\n=== Step 2: setVenueValue ===");
  const setValueResult = await page.evaluate(async (orderDate) => {
    const vm = document.querySelector("#app")?.__vue__;
    const body = {
      itemId: 200001,
      orderDate,
      salesItemId: 100341,
      venueList: [
        {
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
        },
      ],
    };

    try {
      const resp = await vm.$http.postJSON("/pub/sport/venue/setVenueValue", body);
      return { ok: true, data: resp };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code, data: e.data };
    }
  }, orderDate);
  console.log("setVenueValue 结果:", JSON.stringify(setValueResult, null, 2));

  await new Promise((r) => setTimeout(r, 300));
  console.log("\nCDP setVenueValue 请求详情:");
  for (const req of requestLog) {
    if (req.url.includes("setVenueValue")) {
      console.log(`  URL: ${req.url}`);
      console.log(`  x-encrypt: ${req.headers["x-encrypt"] || "N/A"}`);
      console.log(`  x-hssi-id: ${req.headers["x-hssi-id"] || "N/A"}`);
      console.log(`  content-type: ${req.headers["content-type"]}`);
      console.log(`  Body preview: ${req.postData?.substring(0, 200)}`);
    }
  }
  requestLog.length = 0;

  // Step 3: 测试 save (需要 dataKey)
  console.log("\n=== Step 3: save API 测试 ===");
  const saveResult = await page.evaluate(async (orderDate) => {
    const vm = document.querySelector("#app")?.__vue__;

    // 构建 save 请求的 body (与 1.yaml 中观察到的格式一致)
    const saveBody = {
      contactCollectList: [],
      dataKey: "",
      itemId: 200001,
      orderDate,
      salesItemId: 100341,
      venueList: [
        {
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
        },
      ],
    };

    try {
      const resp = await vm.$http.postJSON("/sport/venueOrder/save", saveBody);
      return { ok: true, data: resp };
    } catch (e) {
      return {
        ok: false,
        error: e.message?.substring(0, 300),
        code: e.code,
        data: e.data,
        response: e.response ? JSON.stringify(e.response).substring(0, 300) : null,
      };
    }
  }, orderDate);
  console.log("save 结果:", JSON.stringify(saveResult, null, 2));

  await new Promise((r) => setTimeout(r, 300));
  console.log("\nCDP save 请求详情:");
  for (const req of requestLog) {
    if (req.url.includes("venueOrder/save")) {
      console.log(`  URL: ${req.url}`);
      console.log(`  x-encrypt: ${req.headers["x-encrypt"] || "N/A"}`);
      console.log(`  x-hssi-id: ${req.headers["x-hssi-id"] || "N/A"}`);
      console.log(`  content-type: ${req.headers["content-type"]}`);
      console.log(`  Body preview: ${req.postData?.substring(0, 300)}`);
    }
  }
  requestLog.length = 0;

  // Step 4: 测试并发 verifyVenue + save (模拟抢场)
  console.log("\n=== Step 4: 并发测试 ===");
  const concResult = await page.evaluate(async (orderDate) => {
    const vm = document.querySelector("#app")?.__vue__;
    const N = 3;

    const body = {
      contactCollectList: [],
      dataKey: "",
      itemId: 200001,
      orderDate,
      salesItemId: 100341,
      venueList: [
        {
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
        },
      ],
    };

    const start = performance.now();
    const promises = Array.from({ length: N }, (_, i) =>
      vm.$http
        .postJSON("/sport/venueOrder/save", body)
        .then((r) => ({ i, ok: true, data: r, elapsed: performance.now() - start }))
        .catch((e) => ({
          i,
          ok: false,
          error: e.message?.substring(0, 100),
          code: e.code,
          elapsed: performance.now() - start,
        }))
    );

    const results = await Promise.all(promises);
    return { total: performance.now() - start, results };
  }, orderDate);
  console.log(`并发 ${concResult.results.length} 个 save 请求, 总耗时: ${concResult.total.toFixed(0)}ms`);
  for (const r of concResult.results) {
    console.log(`  #${r.i}: ok=${r.ok}, ${r.elapsed.toFixed(0)}ms, ${r.ok ? JSON.stringify(r.data).substring(0, 100) : r.error}`);
  }

  await new Promise((r) => setTimeout(r, 500));
  console.log("\nCDP save 并发请求加密状态:");
  for (const req of requestLog) {
    if (req.url.includes("venueOrder/save")) {
      const encrypted = req.postData?.startsWith('{"data"') || req.postData?.includes('"data":');
      console.log(
        `  x-encrypt=${req.headers["x-encrypt"] || "N/A"}, bodyEncrypted=${encrypted}, preview=${req.postData?.substring(0, 80)}`
      );
    }
  }

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
