/**
 * extract-api.mjs — 提取 ydmap 的 HTTP 客户端并测试直接 API 调用
 *
 * 核心思路: 不逆向签名算法，而是直接复用浏览器中已有的 axios 拦截器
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

  // Step 1: 深度分析 Vue $http 实例
  console.log("\n=== 分析 Vue $http 拦截器 ===");
  const httpInfo = await page.evaluate(() => {
    const app = document.querySelector("#app");
    const vm = app?.__vue__;
    if (!vm || !vm.$http) return { error: "no $http found" };

    const http = vm.$http;
    const info = {
      type: typeof http,
      isFunction: typeof http === "function",
      hasInterceptors: !!(http.interceptors),
      hasDefaults: !!(http.defaults),
      defaultHeaders: {},
      requestInterceptors: [],
      responseInterceptors: [],
    };

    if (http.defaults?.headers) {
      for (const [k, v] of Object.entries(http.defaults.headers)) {
        if (typeof v === "object") {
          info.defaultHeaders[k] = Object.keys(v);
        } else {
          info.defaultHeaders[k] = typeof v;
        }
      }
    }

    if (http.interceptors?.request?.handlers) {
      info.requestInterceptors = http.interceptors.request.handlers
        .filter((h) => h && h.fulfilled)
        .map((h, i) => ({
          index: i,
          fulfilled: h.fulfilled.toString().substring(0, 1000),
          rejected: h.rejected ? h.rejected.toString().substring(0, 200) : null,
        }));
    }

    if (http.interceptors?.response?.handlers) {
      info.responseInterceptors = http.interceptors.response.handlers
        .filter((h) => h && h.fulfilled)
        .map((h, i) => ({
          index: i,
          fulfilled: h.fulfilled.toString().substring(0, 500),
        }));
    }

    return info;
  });
  console.log(JSON.stringify(httpInfo, null, 2));

  // Step 2: 测试直接使用 $http 发起 API 请求
  console.log("\n=== 测试使用 $http 发起请求 ===");
  const testResult = await page.evaluate(async () => {
    const app = document.querySelector("#app");
    const vm = app?.__vue__;
    if (!vm?.$http) return { error: "no $http" };

    try {
      const resp = await vm.$http.get("/srv100196/api/pub/basic/isLogin", {
        params: { t: Date.now() },
      });
      return {
        ok: true,
        status: resp.status,
        data: resp.data,
        requestHeaders: resp.config?.headers
          ? Object.fromEntries(
              Object.entries(resp.config.headers).filter(
                ([k]) =>
                  ["signature", "nonce", "timestamp", "access-token", "memid", "visitor-id", "tab-id", "x-duration"].includes(k)
              )
            )
          : null,
      };
    } catch (e) {
      return { ok: false, error: e.message, response: e.response?.data };
    }
  });
  console.log("isLogin 测试:", JSON.stringify(testResult, null, 2));

  // Step 3: 测试调用 verifyVenue API (不加密的 POST)
  console.log("\n=== 测试 verifyVenue API ===");
  const verifyResult = await page.evaluate(async () => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm?.$http) return { error: "no $http" };

    const body = {
      itemId: 200001,
      orderDate: 1776124800000, // 2026-04-13 (today)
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
          platformInfo: {
            parentVenueName: "",
            venueName: "5号网球场",
          },
        },
      ],
    };

    try {
      const resp = await vm.$http.post(
        "/srv100196/api/sport/venueOrder/verifyVenue",
        body,
        { params: { t: Date.now() } }
      );
      return {
        ok: true,
        status: resp.status,
        data: resp.data,
        signatureUsed: resp.config?.headers?.signature,
        nonceUsed: resp.config?.headers?.nonce,
        timestampUsed: resp.config?.headers?.timestamp,
      };
    } catch (e) {
      return {
        ok: false,
        error: e.message,
        status: e.response?.status,
        data: e.response?.data,
      };
    }
  });
  console.log("verifyVenue 测试:", JSON.stringify(verifyResult, null, 2));

  // Step 4: 测试并发请求能力
  console.log("\n=== 测试并发请求 ===");
  const concurrentResult = await page.evaluate(async () => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm?.$http) return { error: "no $http" };

    const start = Date.now();
    const promises = [];
    for (let i = 0; i < 5; i++) {
      promises.push(
        vm.$http
          .get("/srv100196/api/pub/basic/isLogin", { params: { t: Date.now() + i } })
          .then((r) => ({ ok: true, status: r.status, sig: r.config?.headers?.signature }))
          .catch((e) => ({ ok: false, error: e.message }))
      );
    }
    const results = await Promise.all(promises);
    return { elapsed: Date.now() - start, results };
  });
  console.log("并发测试:", JSON.stringify(concurrentResult, null, 2));

  // Step 5: 分析加密逻辑 — 查找 x-encrypt 相关代码
  console.log("\n=== 搜索加密逻辑 ===");
  const encryptInfo = await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm?.$http) return { error: "no $http" };

    // 查看拦截器中是否有加密相关逻辑
    const interceptors = vm.$http.interceptors.request.handlers;
    const results = [];
    for (let i = 0; i < interceptors.length; i++) {
      const h = interceptors[i];
      if (h?.fulfilled) {
        const src = h.fulfilled.toString();
        if (
          src.includes("encrypt") ||
          src.includes("x-encrypt") ||
          src.includes("crypto") ||
          src.includes("aes") ||
          src.includes("AES")
        ) {
          results.push({
            index: i,
            source: src.substring(0, 2000),
          });
        }
      }
    }

    // 搜索全局对象中的加密函数
    const globalEncrypt = [];
    for (const key of Object.getOwnPropertyNames(window)) {
      try {
        if (
          key.toLowerCase().includes("encrypt") ||
          key.toLowerCase().includes("crypto") ||
          key.toLowerCase().includes("aes")
        ) {
          globalEncrypt.push({ key, type: typeof window[key] });
        }
      } catch {}
    }

    return { interceptorEncrypt: results, globalEncrypt };
  });
  console.log(JSON.stringify(encryptInfo, null, 2));

  // Step 6: 搜索 setVenueValue 和 save 调用链
  console.log("\n=== 搜索 Vuex store 中的 API 方法 ===");
  const storeInfo = await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm?.$store) return { error: "no store" };

    const store = vm.$store;
    return {
      stateKeys: Object.keys(store.state).slice(0, 20),
      getterKeys: Object.keys(store.getters).slice(0, 20),
      actionKeys: Object.keys(store._actions),
      mutationKeys: Object.keys(store._mutations).slice(0, 20),
    };
  });
  console.log(JSON.stringify(storeInfo, null, 2));

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
