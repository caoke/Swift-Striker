/**
 * 调试: 分析验证码图片和 DOM 中的所有可用信息
 * 触发验证码后运行
 */
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import { writeFileSync } from "fs";

const CDP_URL = "http://127.0.0.1:9222";

async function main() {
  const browser = await puppeteer.connect({
    browserURL: CDP_URL,
    defaultViewport: null,
    targetFilter: (t) => t.url().includes("ydmap.cn") || t.type() === "browser",
  });

  const pages = await browser.pages();
  const page = pages.find(p => p.url().includes("ydmap.cn"));
  if (!page) { console.error("❌ 未找到页面"); process.exit(1); }

  // 1. 获取所有验证码相关的 DOM 信息
  const info = await page.evaluate(() => {
    const result = {
      imgs: [],
      canvases: [],
      allCaptchaEls: [],
      puzzleSrc: null,
      bgSrc: null,
    };

    // 找所有图片
    for (const img of document.querySelectorAll("img")) {
      const src = img.src || "";
      const rect = img.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && (
        src.includes("captcha") || src.includes("aliyun") ||
        img.id?.includes("Captcha") || img.id?.includes("captcha") ||
        img.closest("[id*='Captcha']")
      )) {
        result.imgs.push({
          id: img.id,
          src: src.slice(0, 200),
          isDataUri: src.startsWith("data:"),
          naturalW: img.naturalWidth,
          naturalH: img.naturalHeight,
          displayW: rect.width,
          displayH: rect.height,
          x: rect.x,
          y: rect.y,
        });
      }
    }

    // 找所有 canvas
    for (const canvas of document.querySelectorAll("canvas")) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        result.canvases.push({
          id: canvas.id,
          w: canvas.width,
          h: canvas.height,
          displayW: rect.width,
          displayH: rect.height,
          parent: canvas.parentElement?.id || canvas.parentElement?.className?.toString()?.slice(0, 50),
        });
      }
    }

    // 检查验证码 JS 暴露的变量
    const captchaEl = document.querySelector("#aliyunCaptcha-window-popup");
    if (captchaEl) {
      // 遍历属性
      for (const key of Object.keys(captchaEl)) {
        if (key.startsWith("__") || key.startsWith("_")) {
          const val = captchaEl[key];
          if (val && typeof val === "object") {
            result.allCaptchaEls.push({
              key,
              type: typeof val,
              keys: Object.keys(val).slice(0, 20),
            });
          }
        }
      }
    }

    // 获取图片 src
    const bgImg = document.querySelector("#aliyunCaptcha-img");
    const puzzleImg = document.querySelector("#aliyunCaptcha-puzzle");
    result.bgSrc = bgImg?.src?.slice(0, 100) || null;
    result.puzzleSrc = puzzleImg?.src?.slice(0, 100) || null;
    result.bgIsDataUri = bgImg?.src?.startsWith("data:") || false;
    result.puzzleIsDataUri = puzzleImg?.src?.startsWith("data:") || false;

    return result;
  });

  console.log("=== 验证码图片 ===");
  for (const img of info.imgs) {
    console.log(`  ${img.id || "(no id)"}: ${img.isDataUri ? "data:..." : img.src}`);
    console.log(`    natural=${img.naturalW}x${img.naturalH} display=${img.displayW}x${img.displayH} pos=(${img.x.toFixed(0)},${img.y.toFixed(0)})`);
  }

  console.log("\n=== Canvas ===");
  for (const c of info.canvases) {
    console.log(`  ${c.id || "(no id)"}: ${c.w}x${c.h} display=${c.displayW}x${c.displayH} parent=${c.parent}`);
  }

  console.log("\n=== 验证码内部对象 ===");
  for (const el of info.allCaptchaEls) {
    console.log(`  ${el.key}: ${el.type} keys=[${el.keys.join(",")}]`);
  }

  console.log("\n=== 图片来源 ===");
  console.log("背景图:", info.bgIsDataUri ? "data URI" : info.bgSrc);
  console.log("拼图块:", info.puzzleIsDataUri ? "data URI" : info.puzzleSrc);

  // 2. 从浏览器上下文下载图片并保存
  console.log("\n=== 下载图片 ===");
  const imgData = await page.evaluate(() => {
    const toB64 = (el) => {
      if (!el?.src) return null;
      if (el.src.startsWith("data:image")) {
        return el.src.split(",")[1];
      }
      // 对于网络图片，用 canvas 转换
      try {
        const canvas = document.createElement("canvas");
        canvas.width = el.naturalWidth;
        canvas.height = el.naturalHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(el, 0, 0);
        return canvas.toDataURL("image/png").split(",")[1];
      } catch (e) {
        return null;
      }
    };

    const bgImg = document.querySelector("#aliyunCaptcha-img");
    const puzzleImg = document.querySelector("#aliyunCaptcha-puzzle");

    return {
      bg: toB64(bgImg),
      puzzle: toB64(puzzleImg),
    };
  });

  if (imgData.bg) {
    writeFileSync("debug-bg-new.png", Buffer.from(imgData.bg, "base64"));
    console.log("✅ 保存 debug-bg-new.png");
  } else {
    console.log("❌ 无法获取背景图");
  }

  if (imgData.puzzle) {
    writeFileSync("debug-puzzle-new.png", Buffer.from(imgData.puzzle, "base64"));
    console.log("✅ 保存 debug-puzzle-new.png");
  } else {
    console.log("❌ 无法获取拼图块");
  }

  // 3. 分析图片
  if (imgData.bg && imgData.puzzle) {
    const bgBuf = Buffer.from(imgData.bg, "base64");
    const puzzleBuf = Buffer.from(imgData.puzzle, "base64");

    const bgMeta = await sharp(bgBuf).metadata();
    const puzzleMeta = await sharp(puzzleBuf).metadata();

    console.log("\n=== 图片尺寸 ===");
    console.log("背景图:", bgMeta.width, "x", bgMeta.height);
    console.log("拼图块:", puzzleMeta.width, "x", puzzleMeta.height);

    // 用当前算法计算
    const { findGapOffset } = await import("./captcha-solver.mjs");
    const gapX = await findGapOffset(bgBuf, puzzleBuf);
    console.log("\n当前算法缺口 X:", gapX, "px");
  }

  // 4. 检查是否有第三张图（原始带缺口的图）
  console.log("\n=== 检查网络请求中的其他图片 ===");
  const allImgUrls = await page.evaluate(() => {
    const urls = [];
    // 检查 performance entries
    for (const entry of performance.getEntriesByType("resource")) {
      if (entry.name.includes("captcha") || entry.name.includes("aigc")) {
        urls.push(entry.name);
      }
    }
    return urls;
  });

  for (const url of allImgUrls) {
    console.log("  ", url.slice(0, 150));
  }

  process.exit(0);
}

main().catch(e => { console.error("❌", e.message); process.exit(1); });
