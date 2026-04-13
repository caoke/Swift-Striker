/**
 * deep-inspect.mjs — 深入分析 ydmap 的 HTTP 客户端和签名机制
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

  // 1. 详细分析 $http 的结构
  console.log("\n=== $http 详细结构 ===");
  const httpDetail = await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm) return { error: "no vue" };

    const http = vm.$http;
    const detail = {
      type: typeof http,
      constructor: http?.constructor?.name,
      keys: http ? Object.keys(http) : [],
      protoKeys: http ? Object.getOwnPropertyNames(Object.getPrototypeOf(http)) : [],
      methods: {},
    };

    if (http) {
      for (const key of [...Object.keys(http), ...Object.getOwnPropertyNames(Object.getPrototypeOf(http))]) {
        try {
          const val = http[key];
          detail.methods[key] = {
            type: typeof val,
            source: typeof val === "function" ? val.toString().substring(0, 300) : String(val).substring(0, 100),
          };
        } catch (e) {
          detail.methods[key] = { error: e.message };
        }
      }
    }

    // 搜索 $root 上的其他 HTTP 相关属性
    const root = vm.$root;
    const rootKeys = Object.keys(root._provided || {});
    detail.providedKeys = rootKeys;

    return detail;
  });
  console.log(JSON.stringify(httpDetail, null, 2));

  // 2. 通过 CDP 拦截网络请求来捕获完整的请求头
  console.log("\n=== 通过 CDP 监控网络请求 ===");
  const cdpSession = await page.target().createCDPSession();
  await cdpSession.send("Network.enable");

  const capturedRequests = [];
  cdpSession.on("Network.requestWillBeSent", (params) => {
    if (params.request.url.includes("ydmap.cn") && params.request.url.includes("/api/")) {
      capturedRequests.push({
        url: params.request.url.split("?")[0],
        method: params.request.method,
        headers: params.request.headers,
        postData: params.request.postData?.substring(0, 200),
      });
    }
  });

  // 触发一个真实的 API 调用 (刷新页面数据)
  console.log("触发页面刷新来捕获请求...");
  await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (vm?.$store) {
      // 尝试调用 store action 来触发 API 请求
      try {
        vm.$http.get("/srv100196/api/pub/basic/isLogin");
      } catch {}
    }
  });
  await new Promise((r) => setTimeout(r, 2000));

  // 也尝试通过重新加载当前路由来触发请求
  await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (vm?.$router) {
      const currentPath = vm.$route?.fullPath;
      if (currentPath) {
        // 软刷新
        vm.$router.replace(currentPath).catch(() => {});
      }
    }
  });
  await new Promise((r) => setTimeout(r, 3000));

  console.log(`捕获到 ${capturedRequests.length} 个请求:`);
  for (const req of capturedRequests.slice(0, 5)) {
    console.log(`\n  ${req.method} ${req.url}`);
    const sigHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (
        ["signature", "nonce", "timestamp", "access-token", "memid", "visitor-id", "tab-id", "x-duration", "x-encrypt", "x-hssi-id", "server-reflexive-ip"].includes(k)
      ) {
        sigHeaders[k] = v;
      }
    }
    console.log(`  签名头:`, JSON.stringify(sigHeaders, null, 4));
    if (req.postData) console.log(`  Body:`, req.postData);
  }

  // 3. 分析 signature.min.js 中暴露的全局对象
  console.log("\n=== 分析 signature.min.js 暴露的对象 ===");
  const sigGlobals = await page.evaluate(() => {
    const results = {};

    // 搜索与签名相关的全局变量
    const candidates = Object.getOwnPropertyNames(window).filter((k) => {
      try {
        const v = window[k];
        if (typeof v === "function") {
          const src = v.toString();
          return (
            src.includes("signature") ||
            src.includes("nonce") ||
            src.includes("md5") ||
            src.includes("MD5") ||
            src.includes("hmac")
          );
        }
      } catch {}
      return false;
    });
    results.signatureFunctions = candidates;

    // 搜索 _ydmap 或类似前缀的全局变量
    results.ydmapGlobals = Object.getOwnPropertyNames(window).filter(
      (k) => k.includes("ydmap") || k.includes("Ydmap") || k.includes("YDMAP")
    );

    // 搜索 md5 相关
    results.md5Globals = Object.getOwnPropertyNames(window).filter(
      (k) => k.toLowerCase().includes("md5") || k.toLowerCase().includes("hash")
    );

    return results;
  });
  console.log(JSON.stringify(sigGlobals, null, 2));

  // 4. 通过 hook 捕获签名生成的精确调用
  console.log("\n=== 精确捕获签名生成过程 ===");
  await page.evaluate(() => {
    // Hook setRequestHeader 来捕获签名值和调用栈
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    window.__sigCaptures = [];

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (name === "signature" || name === "nonce" || name === "timestamp") {
        window.__sigCaptures.push({
          header: name,
          value: String(value).substring(0, 100),
          stack: new Error().stack?.split("\n").slice(1, 8).join("\n"),
        });
      }
      return origSetHeader.apply(this, arguments);
    };
  });

  // 触发通过原始 $http 的请求
  await page.evaluate(async () => {
    const vm = document.querySelector("#app")?.__vue__;
    try {
      await vm.$http.get("/srv100196/api/pub/basic/isLogin");
    } catch {}
  });
  await new Promise((r) => setTimeout(r, 2000));

  const sigCaptures = await page.evaluate(() => window.__sigCaptures);
  console.log(`捕获到 ${sigCaptures.length} 个签名头设置:`);
  for (const cap of sigCaptures) {
    console.log(`\n  ${cap.header}: ${cap.value}`);
    console.log(`  调用栈:\n${cap.stack}`);
  }

  // 5. 搜索 webpackChunkydmap_web_portal 中的模块
  console.log("\n=== 搜索 webpack 模块中的签名代码 ===");
  const wpInfo = await page.evaluate(() => {
    const chunks = window.webpackChunkydmap_web_portal;
    if (!chunks) return { error: "no webpack chunks" };

    const results = {
      chunkCount: chunks.length,
      moduleSearch: [],
    };

    // 搜索模块源码中包含 "signature" 或 "nonce" 的
    for (let ci = 0; ci < chunks.length; ci++) {
      const chunk = chunks[ci];
      if (!chunk[1]) continue; // [1] 是模块对象

      const modules = chunk[1];
      for (const [modId, modFn] of Object.entries(modules)) {
        const src = modFn.toString();
        if (
          (src.includes("signature") && src.includes("nonce") && src.includes("timestamp")) ||
          src.includes("x-encrypt") ||
          (src.includes("MD5") && src.includes("header"))
        ) {
          results.moduleSearch.push({
            chunkIndex: ci,
            moduleId: modId,
            sourcePreview: src.substring(0, 2000),
            sourceLength: src.length,
          });
        }
      }
    }

    return results;
  });
  console.log(`webpack chunks: ${wpInfo.chunkCount || 0}`);
  console.log(`找到签名相关模块: ${wpInfo.moduleSearch?.length || 0}`);
  for (const mod of wpInfo.moduleSearch || []) {
    console.log(`\n  Module ${mod.moduleId} (chunk ${mod.chunkIndex}, ${mod.sourceLength} chars):`);
    console.log(`  ${mod.sourcePreview.substring(0, 500)}`);
  }

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
