/**
 * 调试脚本: 分析拖动滑块时拼图块的实际行为
 * 手动触发验证码后运行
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
  const page = pages.find(p => p.url().includes("ydmap.cn"));
  if (!page) { console.error("❌ 未找到页面"); process.exit(1); }

  // 1. 初始状态
  const info0 = await getState(page);
  console.log("=== 初始状态 ===");
  printState(info0);

  if (!info0.slider) {
    console.error("❌ 未找到滑块");
    process.exit(1);
  }

  // 2. 拖动 50px，观察拼图块变化
  const startX = info0.slider.cx;
  const startY = info0.slider.cy;

  console.log("\n=== 拖动 50px ===");
  await page.mouse.move(startX, startY);
  await new Promise(r => setTimeout(r, 100));
  await page.mouse.down();
  await new Promise(r => setTimeout(r, 50));

  for (let i = 0; i <= 10; i++) {
    await page.mouse.move(startX + i * 5, startY, { steps: 2 });
    await new Promise(r => setTimeout(r, 30));
  }

  const info50 = await getState(page);
  console.log("拖动 50px 后:");
  printState(info50);

  // 3. 继续拖到 100px
  console.log("\n=== 拖动 100px ===");
  for (let i = 10; i <= 20; i++) {
    await page.mouse.move(startX + i * 5, startY, { steps: 2 });
    await new Promise(r => setTimeout(r, 30));
  }

  const info100 = await getState(page);
  console.log("拖动 100px 后:");
  printState(info100);

  // 4. 继续拖到 150px
  console.log("\n=== 拖动 150px ===");
  for (let i = 20; i <= 30; i++) {
    await page.mouse.move(startX + i * 5, startY, { steps: 2 });
    await new Promise(r => setTimeout(r, 30));
  }

  const info150 = await getState(page);
  console.log("拖动 150px 后:");
  printState(info150);

  // 5. 松手
  await page.mouse.up();

  // 6. 分析拼图块移动规律
  console.log("\n=== 移动规律分析 ===");
  const states = [
    { drag: 0, ...info0 },
    { drag: 50, ...info50 },
    { drag: 100, ...info100 },
    { drag: 150, ...info150 },
  ];

  for (const s of states) {
    if (s.puzzle && s.slider) {
      const puzzleLeft = s.puzzle.x;
      const sliderLeft = s.slider.x;
      console.log(`  拖动=${String(s.drag).padStart(3)}px → 滑块left=${sliderLeft.toFixed(1)} 拼图left=${puzzleLeft.toFixed(1)} 拼图宽=${s.puzzle.w.toFixed(1)} 拼图style.left=${s.puzzleStyleLeft}`);
    }
  }

  process.exit(0);
}

async function getState(page) {
  return page.evaluate(() => {
    const slider = document.querySelector("#aliyunCaptcha-sliding-slider");
    const puzzle = document.querySelector("#aliyunCaptcha-puzzle");
    const bgImg = document.querySelector("#aliyunCaptcha-img");
    const imgBox = document.querySelector("#aliyunCaptcha-img-box");
    const track = document.querySelector("#aliyunCaptcha-sliding-body");

    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
    };

    const getStyle = (el) => {
      if (!el) return {};
      const s = window.getComputedStyle(el);
      return { left: s.left, top: s.top, transform: s.transform, width: s.width };
    };

    return {
      slider: rect(slider),
      puzzle: rect(puzzle),
      bgImg: rect(bgImg),
      imgBox: rect(imgBox),
      track: rect(track),
      sliderStyle: getStyle(slider),
      puzzleStyleLeft: puzzle?.style?.left || "none",
      puzzleStyleWidth: puzzle?.style?.width || "none",
      puzzleComputedStyle: getStyle(puzzle),
      bgNaturalW: bgImg?.naturalWidth || 0,
      bgNaturalH: bgImg?.naturalHeight || 0,
      puzzleNaturalW: puzzle?.naturalWidth || 0,
      puzzleNaturalH: puzzle?.naturalHeight || 0,
    };
  });
}

function printState(info) {
  if (info.slider) console.log("  滑块:", JSON.stringify(info.slider));
  if (info.puzzle) console.log("  拼图:", JSON.stringify(info.puzzle));
  console.log("  滑块style:", JSON.stringify(info.sliderStyle));
  console.log("  拼图style.left:", info.puzzleStyleLeft, "style.width:", info.puzzleStyleWidth);
  console.log("  拼图computed:", JSON.stringify(info.puzzleComputedStyle));
  console.log("  拼图natural:", info.puzzleNaturalW, "x", info.puzzleNaturalH);
  if (info.imgBox) console.log("  图片容器:", JSON.stringify(info.imgBox));
}

main().catch(e => { console.error("❌", e.message); process.exit(1); });
