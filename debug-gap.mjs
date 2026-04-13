/**
 * 调试脚本: 捕获验证码图片，保存到本地，分析缺口位置
 * 使用: 先触发验证码弹窗，然后运行 node debug-gap.mjs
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

  console.log("📄 已连接:", page.url().slice(0, 80));

  // 1. 从 DOM 获取图片 URL 和元素详细信息
  const info = await page.evaluate(() => {
    const bgImg = document.querySelector("#aliyunCaptcha-img");
    const puzzleImg = document.querySelector("#aliyunCaptcha-puzzle");
    const slider = document.querySelector("#aliyunCaptcha-sliding-slider");
    const track = document.querySelector("#aliyunCaptcha-sliding-body");
    const imgBox = document.querySelector("#aliyunCaptcha-img-box");
    const overlay = document.querySelector("#aliyunCaptcha-overlay");

    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const s = window.getComputedStyle(el);
      return {
        x: r.x, y: r.y, w: r.width, h: r.height,
        left: s.left, top: s.top, transform: s.transform,
        position: s.position,
      };
    };

    return {
      bgSrc: bgImg?.src || null,
      puzzleSrc: puzzleImg?.src || null,
      bgRect: rect(bgImg),
      puzzleRect: rect(puzzleImg),
      sliderRect: rect(slider),
      trackRect: rect(track),
      imgBoxRect: rect(imgBox),
      overlayRect: rect(overlay),
      // 检查 puzzle 的 style.left（这是关键 — 拼图块的初始偏移）
      puzzleStyleLeft: puzzleImg?.style?.left || "none",
      puzzleStyleTop: puzzleImg?.style?.top || "none",
      puzzleNaturalW: bgImg?.naturalWidth || 0,
      puzzleNaturalH: bgImg?.naturalHeight || 0,
    };
  });

  console.log("\n=== DOM 元素详情 ===");
  console.log("背景图 src:", info.bgSrc?.slice(0, 100));
  console.log("拼图块 src:", info.puzzleSrc?.slice(0, 100));
  console.log("背景图 rect:", JSON.stringify(info.bgRect));
  console.log("拼图块 rect:", JSON.stringify(info.puzzleRect));
  console.log("拼图块 style.left:", info.puzzleStyleLeft);
  console.log("拼图块 style.top:", info.puzzleStyleTop);
  console.log("滑块 rect:", JSON.stringify(info.sliderRect));
  console.log("轨道 rect:", JSON.stringify(info.trackRect));
  console.log("图片容器 rect:", JSON.stringify(info.imgBoxRect));
  console.log("overlay rect:", JSON.stringify(info.overlayRect));
  console.log("背景图 naturalSize:", info.puzzleNaturalW, "x", info.puzzleNaturalH);

  // 2. 下载两张图片
  if (!info.bgSrc || !info.puzzleSrc) {
    console.error("❌ 无法获取图片 URL");
    process.exit(1);
  }

  console.log("\n=== 下载图片 ===");

  // 用 page.evaluate + fetch 在浏览器上下文中下载（避免跨域问题）
  const [bgB64, puzzleB64] = await page.evaluate(async (bgUrl, puzzleUrl) => {
    const toB64 = async (url) => {
      const resp = await fetch(url);
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    };
    return Promise.all([toB64(bgUrl), toB64(puzzleUrl)]);
  }, info.bgSrc, info.puzzleSrc);

  const bgBuffer = Buffer.from(bgB64, "base64");
  const puzzleBuffer = Buffer.from(puzzleB64, "base64");

  writeFileSync("debug-bg.png", bgBuffer);
  writeFileSync("debug-puzzle.png", puzzleBuffer);
  console.log("✅ 已保存 debug-bg.png 和 debug-puzzle.png");

  // 3. 分析图片
  const bgMeta = await sharp(bgBuffer).metadata();
  const puzzleMeta = await sharp(puzzleBuffer).metadata();

  console.log("\n=== 图片尺寸 ===");
  console.log("背景图:", bgMeta.width, "x", bgMeta.height);
  console.log("拼图块:", puzzleMeta.width, "x", puzzleMeta.height);

  // 4. 用当前算法计算缺口位置
  const bgRaw = await sharp(bgBuffer).ensureAlpha().raw().toBuffer();
  const puzzleRaw = await sharp(puzzleBuffer).ensureAlpha().raw().toBuffer();

  const bgW = bgMeta.width, bgH = bgMeta.height;
  const pW = puzzleMeta.width, pH = puzzleMeta.height;

  // 统计拼图块不透明像素
  let opaqueCount = 0, transparentCount = 0;
  let minPx = pW, maxPx = 0, minPy = pH, maxPy = 0;
  for (let py = 0; py < pH; py++) {
    for (let px = 0; px < pW; px++) {
      const pi = (py * pW + px) * 4;
      if (puzzleRaw[pi + 3] > 128) {
        opaqueCount++;
        minPx = Math.min(minPx, px);
        maxPx = Math.max(maxPx, px);
        minPy = Math.min(minPy, py);
        maxPy = Math.max(maxPy, py);
      } else {
        transparentCount++;
      }
    }
  }

  console.log("\n=== 拼图块分析 ===");
  console.log("不透明像素:", opaqueCount, "透明像素:", transparentCount);
  console.log("不透明区域范围: x=[", minPx, "-", maxPx, "] y=[", minPy, "-", maxPy, "]");
  console.log("不透明区域尺寸:", maxPx - minPx + 1, "x", maxPy - minPy + 1);

  // 5. 模板匹配 — 输出前5个最佳匹配位置
  const opaquePixels = [];
  for (let py = 0; py < pH; py++) {
    for (let px = 0; px < pW; px++) {
      const pi = (py * pW + px) * 4;
      if (puzzleRaw[pi + 3] > 128) {
        opaquePixels.push({ px, py, r: puzzleRaw[pi], g: puzzleRaw[pi + 1], b: puzzleRaw[pi + 2] });
      }
    }
  }

  const sampleStep = Math.max(1, Math.floor(opaquePixels.length / 300));
  const startX = Math.floor(bgW * 0.1);
  const endX = bgW - pW;

  const scores = [];
  for (let ox = startX; ox <= endX; ox++) {
    let score = 0;
    let count = 0;
    for (let i = 0; i < opaquePixels.length; i += sampleStep) {
      const { px, py, r, g, b } = opaquePixels[i];
      const bx = ox + px;
      const by = py;
      if (by >= bgH || bx >= bgW) continue;
      const bi = (by * bgW + bx) * 4;
      score += Math.abs(bgRaw[bi] - r) + Math.abs(bgRaw[bi + 1] - g) + Math.abs(bgRaw[bi + 2] - b);
      count++;
    }
    scores.push({ x: ox, score: count > 0 ? score / count : Infinity });
  }

  scores.sort((a, b) => a.score - b.score);

  console.log("\n=== 模板匹配 Top 10 ===");
  for (let i = 0; i < Math.min(10, scores.length); i++) {
    const s = scores[i];
    const displayScale = (info.imgBoxRect?.w || 300) / bgW;
    console.log(`  #${i + 1}: X=${s.x} (显示X=${Math.round(s.x * displayScale)}) 平均差=${s.score.toFixed(1)}`);
  }

  // 6. 计算最终拖动距离
  const bestX = scores[0].x;
  const displayScale = (info.imgBoxRect?.w || 300) / bgW;
  const dragDistance = Math.round(bestX * displayScale);

  console.log("\n=== 最终计算 ===");
  console.log("最佳匹配 X:", bestX, "px (原始图片)");
  console.log("显示缩放:", displayScale.toFixed(3));
  console.log("拖动距离:", dragDistance, "px");
  console.log("轨道宽度:", info.trackRect?.w || "unknown");
  console.log("滑块按钮中心:", info.sliderRect ? `(${Math.round(info.sliderRect.x + info.sliderRect.w / 2)}, ${Math.round(info.sliderRect.y + info.sliderRect.h / 2)})` : "unknown");

  process.exit(0);
}

main().catch(e => { console.error("❌", e.message); process.exit(1); });
