/**
 * 诊断脚本：获取验证码 DOM 元素的精确尺寸和映射关系
 * 
 * 使用方法：先手动触发验证码弹窗，然后运行此脚本
 * node debug-mapping.mjs
 */

import puppeteer from "puppeteer-core";

const CDP = "http://127.0.0.1:9222";

async function main() {
  const browser = await puppeteer.connect({
    browserURL: CDP,
    defaultViewport: null,
    targetFilter: (t) => t.type === "page" && t.url.includes("ydmap.cn"),
  });

  const pages = await browser.pages();
  const page = pages[0];
  if (!page) { console.log("No page found"); return; }

  console.log("=== 验证码 DOM 诊断 ===\n");

  const info = await page.evaluate(() => {
    const bgImg = document.querySelector("#aliyunCaptcha-img");
    const puzzleImg = document.querySelector("#aliyunCaptcha-puzzle");
    const slider = document.querySelector("#aliyunCaptcha-sliding-slider") ||
                   document.querySelector("#aliyunCaptcha-sliding-btn");
    const track = document.querySelector("#aliyunCaptcha-sliding-body");
    const imgBox = document.querySelector("#aliyunCaptcha-img-box") ||
                   bgImg?.parentElement;

    if (!bgImg || !puzzleImg) {
      return { error: "验证码元素未找到，请先触发验证码弹窗" };
    }

    const bgRect = bgImg.getBoundingClientRect();
    const puzzleRect = puzzleImg.getBoundingClientRect();
    const sliderRect = slider?.getBoundingClientRect();
    const trackRect = track?.getBoundingClientRect();
    const imgBoxRect = imgBox?.getBoundingClientRect();

    const puzzleStyle = window.getComputedStyle(puzzleImg);

    return {
      bg: {
        naturalWidth: bgImg.naturalWidth,
        naturalHeight: bgImg.naturalHeight,
        cssWidth: bgRect.width,
        cssHeight: bgRect.height,
        left: bgRect.left,
        top: bgRect.top,
      },
      puzzle: {
        naturalWidth: puzzleImg.naturalWidth,
        naturalHeight: puzzleImg.naturalHeight,
        cssWidth: puzzleRect.width,
        cssHeight: puzzleRect.height,
        left: puzzleRect.left,
        top: puzzleRect.top,
        styleLeft: puzzleStyle.left,
        styleTop: puzzleStyle.top,
        styleWidth: puzzleStyle.width,
        styleHeight: puzzleStyle.height,
        stylePosition: puzzleStyle.position,
        src: puzzleImg.src?.substring(0, 80),
      },
      imgBox: imgBoxRect ? {
        width: imgBoxRect.width,
        height: imgBoxRect.height,
        left: imgBoxRect.left,
        top: imgBoxRect.top,
      } : null,
      slider: sliderRect ? {
        width: sliderRect.width,
        height: sliderRect.height,
        left: sliderRect.left,
        centerX: sliderRect.left + sliderRect.width / 2,
      } : null,
      track: trackRect ? {
        width: trackRect.width,
        left: trackRect.left,
      } : null,
      puzzleRelativeToBg: {
        offsetX: puzzleRect.left - bgRect.left,
        offsetY: puzzleRect.top - bgRect.top,
      },
    };
  });

  if (info.error) {
    console.log(info.error);
    browser.disconnect();
    return;
  }

  console.log("背景图 (bg):");
  console.log(`  naturalSize: ${info.bg.naturalWidth}x${info.bg.naturalHeight}`);
  console.log(`  cssSize: ${info.bg.cssWidth}x${info.bg.cssHeight}`);
  console.log(`  position: left=${info.bg.left}, top=${info.bg.top}`);
  console.log(`  scale: ${info.bg.cssWidth / info.bg.naturalWidth}`);

  console.log("\n拼图块 (puzzle):");
  console.log(`  naturalSize: ${info.puzzle.naturalWidth}x${info.puzzle.naturalHeight}`);
  console.log(`  cssSize: ${info.puzzle.cssWidth}x${info.puzzle.cssHeight}`);
  console.log(`  position: left=${info.puzzle.left}, top=${info.puzzle.top}`);
  console.log(`  style.left: ${info.puzzle.styleLeft}`);
  console.log(`  style.top: ${info.puzzle.styleTop}`);
  console.log(`  style.width: ${info.puzzle.styleWidth}`);
  console.log(`  style.height: ${info.puzzle.styleHeight}`);
  console.log(`  style.position: ${info.puzzle.stylePosition}`);

  console.log("\n拼图块相对背景图偏移:");
  console.log(`  offsetX: ${info.puzzleRelativeToBg.offsetX}`);
  console.log(`  offsetY: ${info.puzzleRelativeToBg.offsetY}`);

  if (info.imgBox) {
    console.log("\n图片容器 (imgBox):");
    console.log(`  size: ${info.imgBox.width}x${info.imgBox.height}`);
  }

  if (info.slider) {
    console.log("\n滑块按钮 (slider):");
    console.log(`  width: ${info.slider.width}`);
    console.log(`  left: ${info.slider.left}, centerX: ${info.slider.centerX}`);
  }

  if (info.track) {
    console.log("\n滑轨 (track):");
    console.log(`  width: ${info.track.width}`);
    console.log(`  maxSlider: ${info.track.width - (info.slider?.width || 0)}`);
  }

  // 关键分析
  console.log("\n=== 关键分析 ===");
  const bgScale = info.bg.cssWidth / info.bg.naturalWidth;
  console.log(`bgScale (css/natural): ${bgScale}`);
  
  const puzzleStyleLeft = parseFloat(info.puzzle.styleLeft) || 0;
  console.log(`puzzle 当前 style.left: ${puzzleStyleLeft}px`);
  console.log(`puzzle 当前相对bg的offsetX: ${info.puzzleRelativeToBg.offsetX}px`);
  
  if (info.puzzle.cssWidth !== info.puzzle.naturalWidth) {
    console.log(`\n⚠️ puzzle CSS宽度(${info.puzzle.cssWidth}) ≠ naturalWidth(${info.puzzle.naturalWidth})`);
    console.log(`   puzzle 被缩放了 ${info.puzzle.cssWidth / info.puzzle.naturalWidth}x`);
  }

  // 测试拖动映射
  console.log("\n=== 拖动映射测试 ===");
  console.log("请手动拖动滑块到不同位置，然后重新运行此脚本查看 puzzle.style.left 的变化");

  browser.disconnect();
}

main().catch(e => { console.error(e.message); process.exit(1); });
