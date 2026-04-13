/**
 * discover-signing.mjs — 从浏览器运行时环境中提取 ydmap 的签名/加密逻辑
 *
 * 连接到 Chrome, 分析页面 JS 中的请求签名机制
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

  // 1. 搜索所有已加载的 JS 脚本 URL
  console.log("\n=== 已加载的脚本 ===");
  const scripts = await page.evaluate(() => {
    return Array.from(document.querySelectorAll("script[src]")).map((s) => s.src);
  });
  scripts.forEach((s) => console.log(" ", s));

  // 2. 搜索 webpack/vite 模块系统中的签名相关代码
  console.log("\n=== 搜索签名逻辑 ===");
  const sigInfo = await page.evaluate(() => {
    const results = {};

    // 2a. 检查全局变量
    results.hasAxios = typeof window.axios !== "undefined";
    results.hasVue = typeof window.Vue !== "undefined";
    results.hasReact = typeof window.React !== "undefined";

    // 2b. 检查 Vue 实例
    const appEl = document.querySelector("#app");
    if (appEl) {
      results.vue2 = !!appEl.__vue__;
      results.vue3 = !!appEl.__vue_app__;
      if (appEl.__vue__) {
        results.vue2Proto = Object.keys(appEl.__vue__.$options || {});
        results.vue2Http = !!appEl.__vue__.$http;
        results.vue2Axios = !!appEl.__vue__.$axios;
      }
    }

    // 2c. 搜索 webpackJsonp 模块
    results.hasWebpackJsonp = typeof window.webpackJsonp !== "undefined";
    results.hasWebpackChunk = !!window.webpackChunk;

    // 2d. 搜索可能暴露的 API 客户端
    const possibleKeys = Object.keys(window).filter(
      (k) =>
        k.toLowerCase().includes("api") ||
        k.toLowerCase().includes("http") ||
        k.toLowerCase().includes("axios") ||
        k.toLowerCase().includes("request") ||
        k.toLowerCase().includes("ydmap")
    );
    results.globalApiKeys = possibleKeys;

    // 2e. 检查 XMLHttpRequest 是否被 hook
    results.xhrOverridden =
      XMLHttpRequest.prototype.open.toString().length !== (function () {}).toString().length;
    results.xhrOpenStr = XMLHttpRequest.prototype.open.toString().substring(0, 200);
    results.xhrSendStr = XMLHttpRequest.prototype.send.toString().substring(0, 200);

    // 2f. 检查 fetch 是否被 hook
    results.fetchStr = window.fetch.toString().substring(0, 200);

    return results;
  });
  console.log(JSON.stringify(sigInfo, null, 2));

  // 3. Hook XMLHttpRequest 来捕获下一个请求的签名过程
  console.log("\n=== 安装 XHR Hook ===");
  await page.evaluate(() => {
    window.__capturedRequests = [];
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

    XMLHttpRequest.prototype.open = function (method, url) {
      this.__method = method;
      this.__url = url;
      this.__headers = {};
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      this.__headers[name] = value;
      return origSetHeader.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function (body) {
      window.__capturedRequests.push({
        method: this.__method,
        url: this.__url,
        headers: { ...this.__headers },
        bodyPreview: typeof body === "string" ? body.substring(0, 200) : null,
        timestamp: Date.now(),
      });
      return origSend.apply(this, arguments);
    };
    console.log("XHR Hook 已安装");
  });

  // 4. 触发一个测试请求 (调用 isLogin API)
  console.log("\n=== 触发测试请求 ===");
  await page.evaluate(() => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", "/srv100196/api/pub/basic/isLogin?t=" + Date.now());
    xhr.setRequestHeader("accept", "application/json");
    xhr.send();
  });
  await new Promise((r) => setTimeout(r, 1000));

  const captured = await page.evaluate(() => window.__capturedRequests);
  console.log("捕获到的请求:");
  for (const req of captured) {
    console.log(`  ${req.method} ${req.url}`);
    console.log(`  Headers:`, JSON.stringify(req.headers, null, 4));
  }

  // 5. 搜索所有脚本内容中的关键词
  console.log("\n=== 搜索 JS 源码中的签名关键词 ===");
  const cdpSession = await page.target().createCDPSession();

  const { result: scriptIds } = await cdpSession.send("Runtime.evaluate", {
    expression: `
      (function() {
        const scripts = performance.getEntriesByType('resource')
          .filter(r => r.initiatorType === 'script' || r.name.endsWith('.js'))
          .map(r => r.name);
        return JSON.stringify(scripts);
      })()
    `,
    returnByValue: true,
  });
  const jsUrls = JSON.parse(scriptIds.value || "[]");
  console.log(`找到 ${jsUrls.length} 个 JS 文件`);

  // 6. 尝试寻找 Axios 拦截器链
  console.log("\n=== 搜索 Axios 拦截器 ===");
  const axiosInfo = await page.evaluate(() => {
    const results = {};

    // 搜索所有可能的 Axios 实例
    function findAxiosInstances(obj, path = "window", depth = 0) {
      if (depth > 3 || !obj) return;
      try {
        if (obj.interceptors && obj.interceptors.request && obj.interceptors.response) {
          results[path] = {
            hasInterceptors: true,
            requestInterceptorCount: obj.interceptors.request.handlers?.length || 0,
            responseInterceptorCount: obj.interceptors.response.handlers?.length || 0,
            defaultHeaders: obj.defaults?.headers ? Object.keys(obj.defaults.headers) : [],
          };

          // 尝试获取拦截器的函数源码
          if (obj.interceptors.request.handlers) {
            results[path].interceptorSources = obj.interceptors.request.handlers
              .filter((h) => h && h.fulfilled)
              .map((h, i) => ({
                index: i,
                source: h.fulfilled.toString().substring(0, 500),
              }));
          }
        }
      } catch {}
    }

    // 搜索常见位置
    if (window.axios) findAxiosInstances(window.axios, "window.axios");

    // 搜索 Vue 实例中的 HTTP 客户端
    const app = document.querySelector("#app");
    if (app?.__vue__) {
      const vm = app.__vue__;
      if (vm.$http) findAxiosInstances(vm.$http, "vm.$http");
      if (vm.$root?.$http) findAxiosInstances(vm.$root.$http, "vm.$root.$http");
      // 搜索 store
      if (vm.$store?._actions) {
        results.storeActions = Object.keys(vm.$store._actions).slice(0, 30);
      }
    }

    // 搜索 window 上所有带 interceptors 的对象
    for (const key of Object.getOwnPropertyNames(window)) {
      try {
        const val = window[key];
        if (val && typeof val === "object" && val.interceptors) {
          findAxiosInstances(val, `window.${key}`);
        }
      } catch {}
    }

    return results;
  });
  console.log(JSON.stringify(axiosInfo, null, 2));

  // 7. 搜索 signature 相关的全局函数
  console.log("\n=== 搜索签名函数 ===");
  const signFuncs = await page.evaluate(() => {
    const results = {};

    // 通过 Error stack trace 找到签名代码的位置
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    let signatureStack = null;
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (name.toLowerCase() === "signature") {
        signatureStack = new Error().stack;
      }
      return origSetHeader.apply(this, arguments);
    };

    results.hookInstalled = true;
    return results;
  });
  console.log("签名 hook 已安装，等待下一个请求...");

  // 触发另一个请求来捕获签名调用栈
  await page.evaluate(async () => {
    try {
      const r = await fetch("/srv100196/api/pub/basic/isLogin?t=" + Date.now(), {
        headers: { accept: "application/json" },
      });
      await r.json();
    } catch {}
  });
  await new Promise((r) => setTimeout(r, 1500));

  // 获取签名调用栈
  const stack = await page.evaluate(() => {
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    return new Promise((resolve) => {
      XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        if (name.toLowerCase() === "signature") {
          resolve({
            stack: new Error().stack,
            value: value,
          });
        }
        return origSetHeader.apply(this, arguments);
      };

      // 再次触发一个 XHR 请求(通过 axios 如果可用)
      const img = new Image();
      img.src = "/srv200/api/pub/basic/getConfig?t=" + Date.now();
    });
  });

  if (stack) {
    console.log("\n=== 签名调用栈 ===");
    console.log("Signature value:", stack.value);
    console.log("Call stack:", stack.stack);
  }

  // 8. 尝试搜索 webpack 模块
  console.log("\n=== 搜索 webpack 模块 ===");
  const webpackInfo = await page.evaluate(() => {
    const results = {};

    // webpack 4: webpackJsonp
    if (window.webpackJsonp) {
      results.webpackJsonpLength = window.webpackJsonp.length;
    }

    // webpack 5: webpackChunk
    const chunkKeys = Object.keys(window).filter((k) => k.startsWith("webpackChunk"));
    results.webpackChunkKeys = chunkKeys;

    // 尝试搜索已缓存的模块
    if (window.__webpack_modules__) {
      const modKeys = Object.keys(window.__webpack_modules__).slice(0, 20);
      results.moduleKeySample = modKeys;
    }

    // 搜索 __webpack_require__
    results.hasWebpackRequire = typeof window.__webpack_require__ !== "undefined";

    return results;
  });
  console.log(JSON.stringify(webpackInfo, null, 2));

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
