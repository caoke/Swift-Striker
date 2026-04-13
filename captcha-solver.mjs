/**
 * captcha-solver.mjs — 阿里云滑块验证码自动求解模块
 *
 * v3 策略:
 *   1. 多尺度模板匹配定位缺口 X
 *   2. 二次函数映射计算拖动距离（已用实验数据验证）
 *   3. 纯预计算轨迹的平滑拖拽（零 evaluate 调用，规避行为检测）
 *   4. 重试时加入 ±3px 偏移探测真实缺口位置
 */

import { spawn } from "child_process";
import { writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PYTHON = join(__dirname, ".venv", "bin", "python3");
const GAP_SCRIPT = join(__dirname, "gap_detect.py");

// ─── Python 常驻进程管理 ────────────────────────────────────────────────

let _worker = null;
let _workerReady = false;
let _pendingResolve = null;
let _pendingReject = null;
let _lineBuf = "";

function getWorker() {
  if (_worker && !_worker.killed) return _worker;
  _workerReady = false;
  _worker = spawn(PYTHON, [GAP_SCRIPT, "--serve"], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  _worker.stdout.on("data", (chunk) => {
    _lineBuf += chunk.toString();
    let idx;
    while ((idx = _lineBuf.indexOf("\n")) >= 0) {
      const line = _lineBuf.slice(0, idx).trim();
      _lineBuf = _lineBuf.slice(idx + 1);
      if (!line) continue;
      if (line === "READY") { _workerReady = true; continue; }
      if (_pendingResolve) {
        const resolve = _pendingResolve;
        _pendingResolve = null;
        _pendingReject = null;
        try { resolve(JSON.parse(line)); } catch { resolve({ error: "invalid json" }); }
      }
    }
  });

  _worker.on("exit", () => {
    _worker = null;
    _workerReady = false;
    if (_pendingReject) {
      _pendingReject(new Error("worker exited"));
      _pendingResolve = null;
      _pendingReject = null;
    }
  });

  _worker.stderr.on("data", () => {});
  return _worker;
}

async function waitWorkerReady(timeoutMs = 10000) {
  const w = getWorker();
  if (_workerReady) return w;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (_workerReady) return w;
    await sleep(50);
  }
  throw new Error("worker startup timeout");
}

async function detectGap(bgBuffer, puzzleBuffer) {
  const w = await waitWorkerReady();
  const req = JSON.stringify({
    bg: bgBuffer.toString("base64"),
    puzzle: puzzleBuffer.toString("base64"),
  });
  return new Promise((resolve, reject) => {
    _pendingResolve = resolve;
    _pendingReject = reject;
    w.stdin.write(req + "\n");
    setTimeout(() => {
      if (_pendingReject) {
        _pendingReject(new Error("detect timeout"));
        _pendingResolve = null;
        _pendingReject = null;
      }
    }, 10000);
  });
}

export function stopWorker() {
  if (_worker && !_worker.killed) {
    try { _worker.stdin.write('{"cmd":"quit"}\n'); } catch {}
    setTimeout(() => { try { _worker?.kill(); } catch {} }, 500);
  }
  _worker = null;
}

export async function warmupDetector(log = console.log) {
  try {
    log("🔧 预热缺口检测器...");
    const t0 = Date.now();
    await waitWorkerReady();
    log(`🔧 检测器就绪 (${Date.now() - t0}ms)`);
  } catch (e) {
    log(`⚠️ 检测器预热失败: ${e.message}`);
  }
}

// ─── 纯预计算平滑拖拽（零 evaluate） ──────────────────────────────────────

/**
 * 生成仿真人拖拽轨迹：
 *  - ~60fps 事件频率（每 ~16ms 一个 mousemove）
 *  - 四次缓动函数（加速→匀速→减速）
 *  - Y 轴自然弧线 + 噪声
 *  - 末尾微过冲 + 回弹
 */
function buildTrajectory(distance) {
  const totalTime = 500 + Math.random() * 350;
  const numSteps = Math.max(25, Math.round(totalTime / 16));
  const points = [];

  for (let i = 1; i <= numSteps; i++) {
    const t = i / numSteps;
    const eased = t < 0.5
      ? 8 * t * t * t * t
      : 1 - Math.pow(-2 * t + 2, 4) / 2;

    const x = eased * distance;
    const yArc = Math.sin(t * Math.PI) * (1.5 + Math.random() * 2);
    const yNoise = (Math.random() - 0.5) * 1.2;

    let dt = totalTime / numSteps;
    dt *= 0.85 + Math.random() * 0.3;
    if (t < 0.08 || t > 0.92) dt *= 1.2;
    if (Math.random() < 0.08) dt += 8 + Math.random() * 20;

    points.push({ x, y: yArc + yNoise, dt });
  }

  points.push({
    x: distance + 0.8 + Math.random() * 1.5,
    y: (Math.random() - 0.5) * 0.6,
    dt: 25 + Math.random() * 25,
  });
  points.push({
    x: distance + Math.random() * 0.3,
    y: (Math.random() - 0.5) * 0.3,
    dt: 20 + Math.random() * 20,
  });

  return points;
}

async function smoothDrag(page, startX, startY, distance) {
  const trajectory = buildTrajectory(distance);

  await page.mouse.move(startX, startY);
  await sleep(40 + Math.random() * 60);

  await page.mouse.down();
  await sleep(25 + Math.random() * 45);

  for (const p of trajectory) {
    await page.mouse.move(startX + p.x, startY + p.y);
    await sleep(p.dt);
  }

  await sleep(40 + Math.random() * 80);
  await page.mouse.up();
}

// ─── 主入口 ──────────────────────────────────────────────────────────────

export async function solveCaptcha(page, options = {}) {
  const { maxAttempts = 3, log = console.log } = options;
  const offsets = [0, -3, 4];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    log(`🤖 自动验证 (${attempt}/${maxAttempts})...`);

    try {
      const images = await getImagesFromDOM(page);
      if (!images?.bg || !images?.puzzle) {
        log("   ❌ 无法获取验证码图片");
        continue;
      }
      log(`   📷 bg=${images.bg.length}B puzzle=${images.puzzle.length}B`);

      try {
        writeFileSync(`debug-bg-${attempt}.png`, images.bg);
        writeFileSync(`debug-puzzle-${attempt}.png`, images.puzzle);
      } catch {}

      const t0 = Date.now();
      const result = await detectGap(images.bg, images.puzzle);
      const detectMs = Date.now() - t0;

      if (result.error) {
        log(`   ❌ 检测错误: ${result.error}`);
        continue;
      }

      const offset = offsets[attempt - 1] || 0;
      const gapX = result.x + offset;
      const cands = (result.candidates || []).map(c => `${c.m}:x=${c.x},c=${c.c}`).join(" | ");
      log(`   📐 原始X=${result.x} 偏移=${offset > 0 ? "+" : ""}${offset} → 目标X=${gapX} 置信=${result.confidence} (${detectMs}ms)`);
      log(`   📊 ${cands}`);

      const sliderInfo = await page.evaluate(() => {
        const btn = document.querySelector("#aliyunCaptcha-sliding-slider") ||
                    document.querySelector("#aliyunCaptcha-sliding-btn");
        const box = document.querySelector("#aliyunCaptcha-img-box") ||
                    document.querySelector("#aliyunCaptcha-img")?.parentElement;
        const track = document.querySelector("#aliyunCaptcha-sliding-body");
        const bg = document.querySelector("#aliyunCaptcha-img");
        if (!btn) return null;
        const br = btn.getBoundingClientRect();
        const ir = box?.getBoundingClientRect();
        const tr = track?.getBoundingClientRect();
        return {
          btnX: Math.round(br.x + br.width / 2),
          btnY: Math.round(br.y + br.height / 2),
          btnW: Math.round(br.width),
          imgW: ir?.width || 300,
          trackW: tr?.width || 300,
          bgNatW: bg?.naturalWidth || 300,
        };
      });

      if (!sliderInfo) { log("   ❌ 未找到滑块"); continue; }

      const scale = sliderInfo.imgW / sliderInfo.bgNatW;
      const targetLeft = gapX * scale;
      const maxSlider = sliderInfo.trackW - sliderInfo.btnW;

      const b = sliderInfo.btnW / (2 * maxSlider);
      const a = (1 - b) / maxSlider;
      const disc = b * b + 4 * a * targetLeft;
      const dragDist = Math.round((-b + Math.sqrt(Math.max(0, disc))) / (2 * a));

      log(`   🎯 targetLeft=${targetLeft.toFixed(1)} drag=${dragDist}px (max=${maxSlider})`);

      if (dragDist < 5 || dragDist > maxSlider + 10) {
        log("   ⚠️ 距离异常，跳过");
        continue;
      }

      await sleep(150 + Math.random() * 250);

      await smoothDrag(page, sliderInfo.btnX, sliderInfo.btnY, dragDist);
      log("   ✋ 拖拽完成");

      const success = await waitForResult(page, 3000);
      if (success) {
        log("   ✅ 自动验证通过！");
        return true;
      }

      log("   ❌ 验证失败，" + (attempt < maxAttempts ? "等待新验证码..." : "回退手动"));

      if (attempt < maxAttempts) {
        const oldSrc = await page.evaluate(() => document.querySelector("#aliyunCaptcha-img")?.src);
        const dl = Date.now() + 5000;
        while (Date.now() < dl) {
          await sleep(200);
          const s = await page.evaluate(() => document.querySelector("#aliyunCaptcha-img")?.src);
          if (s && s !== oldSrc) break;
        }
        await sleep(200);
      }
    } catch (err) {
      log(`   ❌ 异常: ${err.message}`);
    }
  }

  return false;
}

// ─── 辅助函数 ─────────────────────────────────────────────────────────────

async function getImagesFromDOM(page) {
  const urls = await page.evaluate(() => {
    const bg = document.querySelector("#aliyunCaptcha-img");
    const pz = document.querySelector("#aliyunCaptcha-puzzle");
    if (!bg?.src || !pz?.src) return null;
    return { bgSrc: bg.src, puzzleSrc: pz.src };
  });
  if (!urls) return null;

  async function fetchImg(url) {
    if (url.startsWith("data:")) {
      return Buffer.from(url.replace(/^data:image\/\w+;base64,/, ""), "base64");
    }
    const arr = await page.evaluate(async (u) => {
      const r = await fetch(u);
      const buf = await r.arrayBuffer();
      return Array.from(new Uint8Array(buf));
    }, url);
    return Buffer.from(arr);
  }

  const [bg, puzzle] = await Promise.all([fetchImg(urls.bgSrc), fetchImg(urls.puzzleSrc)]);
  return { bg, puzzle };
}

async function waitForResult(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const visible = await page.evaluate(() => {
      for (const sel of ["#aliyunCaptcha-window-popup", "#aliyunCaptcha-mask", "#aliyunCaptcha-sliding-body"]) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null && el.getBoundingClientRect().height > 0) return true;
      }
      for (const el of document.querySelectorAll('[id*="aliyunCaptcha"]')) {
        if (el.offsetParent !== null && el.getBoundingClientRect().height > 0) return true;
      }
      return false;
    });
    if (!visible) return true;
    await sleep(100);
  }
  return false;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
