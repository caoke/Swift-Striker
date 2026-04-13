/**
 * find-encrypt.mjs — 找到 $http 加密选项和 x-hssi-id 的设置方式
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

  // 1. 搜索 webpack 模块中的 save/encrypt 相关代码
  console.log("\n=== 搜索 webpack 模块中的 save/encrypt 代码 ===");
  const wpSearch = await page.evaluate(() => {
    const chunks = window.webpackChunkydmap_web_portal;
    if (!chunks) return { error: "no chunks" };

    const results = [];
    for (let ci = 0; ci < chunks.length; ci++) {
      const modules = chunks[ci][1];
      if (!modules) continue;

      for (const [modId, modFn] of Object.entries(modules)) {
        const src = modFn.toString();
        // 搜索 save API, encrypt, hssi 相关代码
        if (
          src.includes("venueOrder/save") ||
          src.includes("setVenueValue") ||
          src.includes("x-hssi-id") ||
          src.includes("hssiId") ||
          src.includes("x-encrypt")
        ) {
          // 提取匹配的上下文
          const contexts = [];
          for (const keyword of ["venueOrder/save", "setVenueValue", "x-hssi-id", "hssiId", "x-encrypt", "encrypt"]) {
            let idx = src.indexOf(keyword);
            while (idx >= 0 && contexts.length < 10) {
              const start = Math.max(0, idx - 100);
              const end = Math.min(src.length, idx + keyword.length + 200);
              contexts.push({
                keyword,
                context: src.substring(start, end),
              });
              idx = src.indexOf(keyword, idx + 1);
            }
          }

          results.push({
            chunkIndex: ci,
            moduleId: modId,
            sourceLength: src.length,
            contexts: contexts.slice(0, 15),
          });
        }
      }
    }
    return results;
  });

  for (const mod of wpSearch) {
    console.log(`\nModule ${mod.moduleId} (chunk ${mod.chunkIndex}, ${mod.sourceLength} chars):`);
    for (const ctx of mod.contexts) {
      console.log(`  [${ctx.keyword}] ...${ctx.context}...`);
    }
  }

  // 2. 分析 $http.post 的完整源码
  console.log("\n=== $http.post 完整源码分析 ===");
  const postFullSource = await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm?.$http) return { error: "no $http" };

    return {
      post: vm.$http.post.toString().substring(0, 2000),
      postJSON: vm.$http.postJSON.toString(),
      get: vm.$http.get.toString().substring(0, 2000),
    };
  });
  console.log("post:", postFullSource.post);
  console.log("\npostJSON:", postFullSource.postJSON);

  // 3. 搜索加密选项
  console.log("\n=== 搜索 h() 函数 (header 生成器) ===");
  const hFuncSearch = await page.evaluate(() => {
    const vm = document.querySelector("#app")?.__vue__;
    if (!vm?.$http) return { error: "no $http" };

    // 尝试找到 post 方法闭包中的 h 函数
    // 通过查看所有闭包变量
    const postSrc = vm.$http.post.toString();
    const getSrc = vm.$http.get.toString();

    // 搜索 "encrypt" 或 "hssi" 在完整源码中
    const results = {};

    // 搜索 app.js 中的相关代码
    const scripts = document.querySelectorAll('script[src*="app."]');
    results.appScriptUrl = scripts.length > 0 ? scripts[0].src : "not found";

    return results;
  });
  console.log(JSON.stringify(hFuncSearch, null, 2));

  // 4. 尝试不同的 $http.postJSON 选项
  console.log("\n=== 测试 $http 加密选项 ===");

  const cdpSession = await page.target().createCDPSession();
  await cdpSession.send("Network.enable");

  const requestLog = [];
  cdpSession.on("Network.requestWillBeSent", (params) => {
    if (params.request.url.includes("ydmap.cn/srv") && params.request.url.includes("isLogin")) {
      requestLog.push({
        url: params.request.url,
        headers: params.request.headers,
        postData: params.request.postData?.substring(0, 300),
      });
    }
  });

  // 测试不同选项
  const optionTests = [
    { name: "encrypt:true", opts: { encrypt: true } },
    { name: "hssiId:100341", opts: { hssiId: 100341 } },
    { name: "headers:{x-encrypt:1}", opts: { headers: { "x-encrypt": "1", "x-hssi-id": "100341" } } },
    { name: "extraHeaders", opts: { extraHeaders: { "x-encrypt": "1" } } },
  ];

  for (const test of optionTests) {
    requestLog.length = 0;
    const result = await page.evaluate(
      async (opts) => {
        const vm = document.querySelector("#app")?.__vue__;
        try {
          const resp = await vm.$http.postJSON("/pub/basic/isLogin", {}, opts);
          return { ok: true, data: String(resp).substring(0, 100) };
        } catch (e) {
          return { ok: false, error: e.message?.substring(0, 100) };
        }
      },
      test.opts
    );
    await new Promise((r) => setTimeout(r, 300));

    const req = requestLog[0];
    console.log(
      `${test.name}: x-encrypt=${req?.headers["x-encrypt"] || "N/A"}, x-hssi-id=${req?.headers["x-hssi-id"] || "N/A"}, encrypted=${req?.postData?.startsWith('{"data"') || false}`
    );
  }

  // 5. 搜索 app.js 中的加密逻辑
  console.log("\n=== 获取 app.js 中的加密代码 ===");
  const appJsUrl = await page.evaluate(() => {
    const scripts = document.querySelectorAll("script[src]");
    for (const s of scripts) {
      if (s.src.includes("app.") && s.src.includes(".js")) return s.src;
    }
    return null;
  });
  console.log("app.js URL:", appJsUrl);

  if (appJsUrl) {
    const appJsContent = await page.evaluate(async (url) => {
      try {
        const resp = await fetch(url);
        const text = await resp.text();
        // 搜索 encrypt 和 hssi 相关代码片段
        const results = [];
        for (const keyword of ["x-encrypt", "x-hssi-id", "hssiId", "encrypt", "AES", "GCM"]) {
          let idx = text.indexOf(keyword);
          let count = 0;
          while (idx >= 0 && count < 3) {
            const start = Math.max(0, idx - 150);
            const end = Math.min(text.length, idx + keyword.length + 300);
            results.push({ keyword, context: text.substring(start, end) });
            idx = text.indexOf(keyword, idx + 1);
            count++;
          }
        }
        return { length: text.length, results };
      } catch (e) {
        return { error: e.message };
      }
    }, appJsUrl);

    console.log(`app.js 大小: ${appJsContent.length} 字符`);
    for (const r of appJsContent.results || []) {
      console.log(`\n  [${r.keyword}] ...${r.context.substring(0, 200)}...`);
    }
  }

  console.log("\n=== 完成 ===");
  browser.disconnect();
}

main().catch((e) => {
  console.error("错误:", e);
  process.exit(1);
});
