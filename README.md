# Swift-Striker ⚡

半自动体育场馆预订工具，用于因香蜜体育中心 (xfft.ydmap.cn)

## 前置准备

1. 安装依赖
```bash
npm install
```

2. 启动 Chrome（开启远程调试端口）
```bash
node start-chrome.mjs
```

3. 在 Chrome 中登录 ydmap.cn，并打开预订页面

## 两种模式

| | API 模式 (默认) | UI 模式 |
|---|---|---|
| 原理 | 直接调用后端 API，跳过滑块 | Puppeteer 模拟点击 + 手动滑块 |
| 速度 | 毫秒级 | 取决于手速 |
| 风险 | 并发过高可能触发风控 | 安全，但慢 |

## 命令速查

### API 模式（默认，跳过滑块）

```bash
# 基本用法（默认 3 并发）
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00"

# 定时抢场（09:00:00 准时发请求）
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --trigger "09:00:00"

# 指定并发数（1-10）
node book.mjs --venue "5号网球场" --date "2026-04-15" --time "13:00-14:00" --concurrent 5

# 定时 + 并发
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --trigger "09:00:00" --concurrent 5
```

### UI 模式（手动滑块，更安全）

```bash
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --mode ui
```

## 新账号安全使用步骤

> 上次因为短时间大量 API 调试导致封号，以下是安全策略：

**第一步：UI 模式验证账号正常**
```bash
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --mode ui
```

**第二步：API 模式，1 并发试水**
```bash
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --concurrent 1
```

**第三步：确认没问题，2-3 并发实战**
```bash
node book.mjs --venue "4号网球场" --date "2026-04-15" --time "22:00-23:00" --concurrent 3 --trigger "09:00:00"
```

## 参数说明

| 参数 | 说明 | 默认值 | 示例 |
|------|------|--------|------|
| `--venue` | 场地名称 | `5号网球场` | `"4号网球场"` |
| `--date` | 预订日期 | - | `"2026-04-15"` |
| `--time` | 预订时段 | - | `"22:00-23:00"` |
| `--trigger` | 定时触发 (HH:MM:SS) | 立即执行 | `"09:00:00"` |
| `--concurrent` | 并发 save 请求数 | `3` | `5` |
| `--mode` | `api` 或 `ui` | `api` | `ui` |

## 可用场地

- 1号网球场 ~ 7号网球场

## API 模式流程

```
连接 Chrome → 定时等待 → verifyVenue(验证) → setVenueValue(锁定+加密) → N 个 save(提交+加密)
```

- 签名 (`signature`, `nonce`, `timestamp`, `ipcity`) 由页面内 `signature.min.js` 自动注入
- 加密由 `$http.postJSON` + `{ encrypt: true }` 自动处理
- 不需要手动处理任何 header

## 常见报错

| 报错 | 含义 | 处理 |
|------|------|------|
| `无法连接 Chrome` | CDP 没启动 | 先运行 `node start-chrome.mjs` |
| `未找到预订页面` | Chrome 没打开 ydmap 预订页 | 手动打开预订页面 |
| `找不到 $http` | 页面未完全加载 | 刷新页面后重试 |
| `您已被限制下单` | 账号被封 | 换账号或等解封 |
| `签名计算错误` | 签名注入失败 | 刷新页面后重试 |
