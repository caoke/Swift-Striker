/**
 * 调试脚本: 检查验证码弹窗的 DOM 结构，找到正确的滑块元素和坐标
 * 使用方法: 手动触发验证码弹窗后运行此脚本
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
  const page = pages.find(p => p.url().includes("ydmap.cn/booking"));
  if (!page) { console.error("❌ 未找到预订页面"); process.exit(1); }

  console.log("📄 已连接:", page.url().slice(0, 80));

  // 检查验证码是否可见
  const captchaInfo = await page.evaluate(() => {
    const result = {
      visible: false,
      elements: [],
      images: [],
      sliderCandidates: [],
      iframes: [],
    };

    // 查找所有 aliyunCaptcha 相关元素
    for (const el of document.querySelectorAll('[id*="aliyunCaptcha"], [class*="captcha"], [class*="slider"], [class*="Captcha"]')) {
      const rect = el.getBoundingClientRect();
      const styles = window.getComputedStyle(el);
      result.elements.push({
        tag: el.tagName,
        id: el.id,
        class: el.className?.toString()?.slice(0, 100),
        visible: el.offsetParent !== null && rect.height > 0,
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        display: styles.display,
        children: el.children.length,
      });
      if (el.offsetParent !== null && rect.height > 0) result.visible = true;
    }

    // 查找所有图片
    for (const img of document.querySelectorAll("img")) {
      const src = img.src || "";
      if (src.includes("captcha") || src.includes("aliyun") || src.includes("inpainted") || src.includes("bitwise")) {
        const rect = img.getBoundingClientRect();
        result.images.push({
          src: src.slice(0, 120),
          rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
          visible: img.offsetParent !== null,
        });
      }
    }

    // 查找可能的滑块按钮（小的可拖拽元素）
    for (const el of document.querySelectorAll('[id*="aliyunCaptcha"] *, [class*="captcha"] *, [class*="Captcha"] *')) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 20 && rect.width < 80 && rect.height > 20 && rect.height < 80 && el.offsetParent !== null) {
        const styles = window.getComputedStyle(el);
        if (styles.cursor === "pointer" || styles.cursor === "grab" || styles.cursor === "move" || el.draggable ||
            el.className?.toString()?.includes("btn") || el.className?.toString()?.includes("slider") ||
            el.className?.toString()?.includes("drag")) {
          result.sliderCandidates.push({
            tag: el.tagName,
            id: el.id,
            class: el.className?.toString()?.slice(0, 100),
            cursor: styles.cursor,
            rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
          });
        }
      }
    }

    // 查找 iframe（验证码可能在 iframe 里）
    for (const iframe of document.querySelectorAll("iframe")) {
      const rect = iframe.getBoundingClientRect();
      result.iframes.push({
        src: (iframe.src || "").slice(0, 120),
        id: iframe.id,
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        visible: iframe.offsetParent !== null && rect.height > 0,
      });
    }

    return result;
  });

  console.log("\n=== 验证码状态 ===");
  console.log("可见:", captchaInfo.visible);

  console.log("\n=== 相关元素 ===");
  for (const el of captchaInfo.elements) {
    console.log(`  ${el.visible ? "✅" : "❌"} <${el.tag}> id="${el.id}" class="${el.class}" rect=${JSON.stringify(el.rect)} children=${el.children}`);
  }

  console.log("\n=== 验证码图片 ===");
  for (const img of captchaInfo.images) {
    console.log(`  ${img.visible ? "✅" : "❌"} src=${img.src} rect=${JSON.stringify(img.rect)}`);
  }

  console.log("\n=== 滑块候选 ===");
  for (const s of captchaInfo.sliderCandidates) {
    console.log(`  <${s.tag}> id="${s.id}" class="${s.class}" cursor=${s.cursor} rect=${JSON.stringify(s.rect)}`);
  }

  console.log("\n=== iframe ===");
  for (const f of captchaInfo.iframes) {
    console.log(`  ${f.visible ? "✅" : "❌"} id="${f.id}" src=${f.src} rect=${JSON.stringify(f.rect)}`);
  }

  // 如果有 iframe，尝试进入 iframe 查看内部结构
  if (captchaInfo.iframes.some(f => f.visible)) {
    console.log("\n=== iframe 内部结构 ===");
    for (const frame of page.frames()) {
      const url = frame.url();
      if (url.includes("captcha") || url.includes("aliyun")) {
        console.log(`\n  Frame: ${url.slice(0, 100)}`);
        try {
          const innerInfo = await frame.evaluate(() => {
            const els = [];
            for (const el of document.querySelectorAll("*")) {
              const rect = el.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0 && el.offsetParent !== null) {
                const cls = el.className?.toString() || "";
                if (cls.includes("slider") || cls.includes("btn") || cls.includes("drag") || cls.includes("track") || cls.includes("puzzle") || cls.includes("img")) {
                  els.push({
                    tag: el.tagName,
                    class: cls.slice(0, 80),
                    rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
                    cursor: window.getComputedStyle(el).cursor,
                  });
                }
              }
            }
            return els;
          });
          for (const el of innerInfo) {
            console.log(`    <${el.tag}> class="${el.class}" cursor=${el.cursor} rect=${JSON.stringify(el.rect)}`);
          }
        } catch (e) {
          console.log(`    ❌ 无法访问 iframe: ${e.message}`);
        }
      }
    }
  }

  process.exit(0);
}

main().catch(e => { console.error("❌", e.message); process.exit(1); });
