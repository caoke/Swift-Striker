/**
 * 启动 Chrome（远程调试模式），供 book.mjs 连接使用。
 *
 * 使用方法:
 *   node start-chrome.mjs
 *
 * 启动后在 Chrome 中:
 *   1. 打开 https://xfft.ydmap.cn/booking/schedule/101332?salesItemId=100341
 *   2. 登录 + 完成首次滑块验证
 *   3. 然后运行 node book.mjs 开始自动订场
 */

import { execSync, spawn } from "child_process";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { existsSync, mkdirSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = join(__dirname, ".chrome-profile");
const PORT = 9222;

// Ensure profile dir exists
if (!existsSync(PROFILE_DIR)) mkdirSync(PROFILE_DIR, { recursive: true });

// Check if Chrome is already running on this port
try {
  execSync(`curl -s http://127.0.0.1:${PORT}/json/version`, { timeout: 2000 });
  console.log(`✅ Chrome 已在端口 ${PORT} 运行，可以直接使用！`);
  console.log("👉 现在运行: node book.mjs --venue \"5号网球场\" --date \"2026-04-09\" --time \"13:00-13:30\"");
  process.exit(0);
} catch {
  // Not running, start it
}

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

if (!existsSync(CHROME_PATH)) {
  console.error("❌ 未找到 Chrome，请确认安装路径");
  process.exit(1);
}

console.log("🚀 启动 Chrome (远程调试模式)...");
console.log(`   端口: ${PORT}`);
console.log(`   Profile: ${PROFILE_DIR}\n`);

const chrome = spawn(CHROME_PATH, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE_DIR}`,
  "--no-first-run",
  "--no-default-browser-check",
  "https://xfft.ydmap.cn/booking/schedule/101332?salesItemId=100341",
], {
  detached: true,
  stdio: "ignore",
});

chrome.unref();

// Wait a moment then verify
await new Promise((r) => setTimeout(r, 3000));

try {
  execSync(`curl -s http://127.0.0.1:${PORT}/json/version`, { timeout: 3000 });
  console.log("✅ Chrome 已启动！\n");
  console.log("📋 接下来请:");
  console.log("   1. 在 Chrome 中登录 ydmap.cn");
  console.log("   2. 完成首次滑块验证，看到场地表格");
  console.log("   3. 然后在终端运行:");
  console.log('      node book.mjs --venue "5号网球场" --date "2026-04-09" --time "13:00-13:30"\n');
} catch {
  console.log("⏳ Chrome 正在启动，请稍等几秒后运行 book.mjs");
}
