/**
 * test-api-call.mjs — 测试通过 page.evaluate 直接调用 ydmap API
 *
 * 验证:
 *   1. $http 的正确路径格式
 *   2. signature.min.js 是否自动给 fetch/XHR 添加签名
 *   3. verifyVenue API 是否可以直接调用
 *   4. save API 是否需要加密 (x-encrypt)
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

  // CDP 监控所有请求的完整 headers
  const cdpSession = await page.target().createCDPSession();
  await cdpSession.send("Network.enable");

  const requestLog = [];
  cdpSession.on("Network.requestWillBeSent", (params) => {
    if (params.request.url.includes("ydmap.cn/srv")) {
      requestLog.push({
        url: params.request.url,
        method: params.request.method,
        headers: params.request.headers,
        postData: params.request.postData?.substring(0, 500),
      });
    }
  });

  const responseLog = {};
  cdpSession.on("Network.responseReceived", (params) => {
    if (params.response.url.includes("ydmap.cn/srv")) {
      responseLog[params.requestId] = {
        url: params.response.url,
        status: params.response.status,
      };
    }
  });

  // Test 1: $http.get 路径格式测试
  console.log("\n=== Test 1: $http 路径格式 ===");
  const pathTest = await page.evaluate(async () => {
    const vm = document.querySelector("#app")?.__vue__;
    const results = [];

    // 测试不同路径
    for (const path of ["/pub/basic/isLogin", "pub/basic/isLogin"]) {
      try {
        const resp = await vm.$http.get(path);
        results.push({ path, ok: true, data: JSON.stringify(resp).substring(0, 200) });
      } catch (e) {
        results.push({ path, ok: false, error: e.message?.substring(0, 200), code: e.code });
      }
    }
    return results;
  });
  console.log(JSON.stringify(pathTest, null, 2));

  // 打印 CDP 捕获的请求
  console.log("\nCDP 捕获的请求 URL:");
  for (const req of requestLog) {
    console.log(`  ${req.method} ${req.url.split("?")[0]}`);
    const sigHeaders = ["signature", "nonce", "timestamp", "access-token", "memid", "visitor-id", "x-encrypt"];
    for (const h of sigHeaders) {
      if (req.headers[h]) console.log(`    ${h}: ${req.headers[h].substring(0, 60)}`);
    }
  }
  requestLog.length = 0;

  // Test 2: 直接用 XHR 调用 (验证 signature.min.js 自动签名)
  console.log("\n=== Test 2: 原生 XHR + signature.min.js 自动签名 ===");
  const xhrTest = await page.evaluate(() => {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/srv100196/api/pub/basic/isLogin?t=" + Date.now());
      xhr.setRequestHeader("accept", "application/json, text/plain, */*");
      xhr.setRequestHeader("x-requested-with", "XMLHttpRequest");
      xhr.onload = () => {
        resolve({
          status: xhr.status,
          response: xhr.responseText.substring(0, 300),
        });
      };
      xhr.onerror = () => resolve({ error: "network error" });
      xhr.send();
    });
  });
  console.log("XHR 结果:", JSON.stringify(xhrTest, null, 2));
  await new Promise((r) => setTimeout(r, 500));

  console.log("CDP 捕获的 XHR 请求头:");
  for (const req of requestLog) {
    if (req.url.includes("isLogin")) {
      const sigHeaders = [
        "signature",
        "nonce",
        "timestamp",
        "access-token",
        "memid",
        "visitor-id",
        "tab-id",
        "x-duration",
        "server-reflexive-ip",
      ];
      for (const h of sigHeaders) {
        if (req.headers[h]) console.log(`    ${h}: ${req.headers[h].substring(0, 80)}`);
      }
    }
  }
  requestLog.length = 0;

  // Test 3: 通过 $http.postJSON 调用 verifyVenue
  console.log("\n=== Test 3: $http.postJSON verifyVenue ===");
  const verifyTest = await page.evaluate(async () => {
    const vm = document.querySelector("#app")?.__vue__;
    const body = {
      itemId: 200001,
      orderDate: new Date("2026-04-15").getTime(),
      salesItemId: 100341,
      venueList: [
        {
          venueId: 102929,
          startTime: 1357016400000,
          endTime: 1357020000000,
          selectPubStudy: true,
          validPubStudy: true,
          faceValidMode: 0,
          parentId: 0,
          colspan: 1,
          rowspan: 2,
          colIndex: 4,
          rowIndex: 13,
          platformInfo: { parentVenueName: "", venueName: "5号网球场" },
        },
      ],
    };

    try {
      const resp = await vm.$http.postJSON("/sport/venueOrder/verifyVenue", body);
      return { ok: true, data: JSON.stringify(resp).substring(0, 500) };
    } catch (e) {
      return {
        ok: false,
        error: e.message?.substring(0, 300),
        code: e.code,
        data: e.data ? JSON.stringify(e.data).substring(0, 300) : null,
      };
    }
  });
  console.log("verifyVenue:", JSON.stringify(verifyTest, null, 2));
  await new Promise((r) => setTimeout(r, 500));

  console.log("CDP 捕获的 verifyVenue 请求:");
  for (const req of requestLog) {
    if (req.url.includes("verifyVenue")) {
      console.log(`  URL: ${req.url.split("?")[0]}`);
      console.log(`  Body: ${req.postData}`);
      const sigHeaders = [
        "signature", "nonce", "timestamp", "access-token",
        "x-encrypt", "x-hssi-id", "content-type",
      ];
      for (const h of sigHeaders) {
        if (req.headers[h]) console.log(`    ${h}: ${req.headers[h].substring(0, 80)}`);
      }
    }
  }
  requestLog.length = 0;

  // Test 4: 直接用 XHR POST 调用 verifyVenue (无 $http 封装)
  console.log("\n=== Test 4: 原生 XHR POST verifyVenue ===");
  const rawVerify = await page.evaluate(() => {
    return new Promise((resolve) => {
      const body = {
        itemId: 200001,
        orderDate: new Date("2026-04-15").getTime(),
        salesItemId: 100341,
        venueList: [
          {
            venueId: 102929,
            startTime: 1357016400000,
            endTime: 1357020000000,
            selectPubStudy: true,
            validPubStudy: true,
            faceValidMode: 0,
            parentId: 0,
            colspan: 1,
            rowspan: 2,
            colIndex: 4,
            rowIndex: 13,
            platformInfo: { parentVenueName: "", venueName: "5号网球场" },
          },
        ],
      };

      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/srv100196/api/sport/venueOrder/verifyVenue?t=" + Date.now());
      xhr.setRequestHeader("accept", "application/json, text/plain, */*");
      xhr.setRequestHeader("content-type", "application/json");
      xhr.setRequestHeader("x-requested-with", "XMLHttpRequest");
      xhr.onload = () =>
        resolve({ status: xhr.status, body: xhr.responseText.substring(0, 500) });
      xhr.onerror = () => resolve({ error: "network error" });
      xhr.send(JSON.stringify(body));
    });
  });
  console.log("原生 XHR verifyVenue:", JSON.stringify(rawVerify, null, 2));
  await new Promise((r) => setTimeout(r, 500));

  console.log("CDP 捕获的原生 XHR 请求头:");
  for (const req of requestLog) {
    if (req.url.includes("verifyVenue")) {
      const ALL_HEADERS = Object.entries(req.headers)
        .filter(([k]) => !["sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site", "user-agent", "accept-language", "cache-control", "pragma", "priority", "referer", "cookie"].includes(k))
        .map(([k, v]) => `    ${k}: ${v.substring(0, 80)}`);
      console.log(ALL_HEADERS.join("\n"));
      console.log(`  Body: ${req.postData?.substring(0, 300)}`);
    }
  }
  requestLog.length = 0;

  // Test 5: 并发 5 个 isLogin 请求测试速度
  console.log("\n=== Test 5: 并发请求速度测试 ===");
  const concTest = await page.evaluate(async () => {
    const N = 5;
    const start = performance.now();
    const promises = Array.from({ length: N }, (_, i) =>
      new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/srv100196/api/pub/basic/isLogin?t=" + (Date.now() + i));
        xhr.setRequestHeader("accept", "application/json");
        xhr.setRequestHeader("x-requested-with", "XMLHttpRequest");
        xhr.onload = () => resolve({ i, status: xhr.status, elapsed: performance.now() - start });
        xhr.onerror = () => resolve({ i, error: true, elapsed: performance.now() - start });
        xhr.send();
      })
    );
    const results = await Promise.all(promises);
    return { total: performance.now() - start, results };
  });
  console.log(`并发 ${concTest.results.length} 个请求, 总耗时: ${concTest.total.toFixed(0)}ms`);
  for (const r of concTest.results) {
    console.log(`  #${r.i}: status=${r.status}, ${r.elapsed.toFixed(0)}ms`);
  }

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
