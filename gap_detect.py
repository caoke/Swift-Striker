#!/usr/bin/env python3
"""
滑块验证码缺口识别服务 — 多尺度模板匹配 + 投票融合

两种运行模式:
  1. 单次模式: python3 gap_detect.py <bg.png> <puzzle.png>
  2. 常驻模式: python3 gap_detect.py --serve

核心策略:
  - 多尺度 (0.90~1.10) × 多方法 (TM_CCOEFF_NORMED + TM_CCORR_NORMED)
  - 对所有候选结果按置信度加权投票
  - 如果两种方法结果一致（±5px），取加权平均作为最终结果
  - 否则取最高置信度方法的结果
"""

import sys
import json
import time
import base64

import cv2
import numpy as np

SCALES = [0.90, 0.93, 0.95, 0.97, 1.00, 1.03, 1.05, 1.07, 1.10]

METHODS = [
    ("ccoeff", cv2.TM_CCOEFF_NORMED),
    ("ccorr", cv2.TM_CCORR_NORMED),
]


def extract_opaque_region(puzzle_bytes):
    """从带透明通道的拼图块中提取不透明区域的 BGR 图像"""
    arr = np.frombuffer(puzzle_bytes, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)

    if img is None:
        return None, 0, 0

    x_min = 0
    if len(img.shape) == 3 and img.shape[2] == 4:
        alpha = img[:, :, 3]
        ys = np.where(alpha.max(axis=1) > 128)[0]
        xs = np.where(alpha.max(axis=0) > 128)[0]

        if len(ys) > 0 and len(xs) > 0:
            y_min, y_max = int(ys.min()), int(ys.max())
            x_min, x_max = int(xs.min()), int(xs.max())
            crop = img[y_min : y_max + 1, x_min : x_max + 1, :3]
            return crop, x_min, crop.shape[1]

    bgr = img[:, :, :3] if len(img.shape) == 3 and img.shape[2] >= 3 else img
    return bgr, 0, bgr.shape[1]


def multi_scale_match(bg_bgr, template_bgr, method_id):
    """多尺度模板匹配，返回 (best_x, best_val, best_scale)"""
    best_val = -1
    best_x = 0
    best_scale = 1.0

    bg_h, bg_w = bg_bgr.shape[:2]

    for scale in SCALES:
        scaled = cv2.resize(template_bgr, None, fx=scale, fy=scale)
        sh, sw = scaled.shape[:2]
        if sh > bg_h or sw > bg_w:
            continue

        result = cv2.matchTemplate(bg_bgr, scaled, method_id)
        _, max_val, _, max_loc = cv2.minMaxLoc(result)

        if max_val > best_val:
            best_val = max_val
            best_x = max_loc[0]
            best_scale = scale

    return best_x, best_val, best_scale


def detect(bg_bytes, puzzle_bytes):
    t0 = time.time()

    bg_arr = np.frombuffer(bg_bytes, np.uint8)
    bg_img = cv2.imdecode(bg_arr, cv2.IMREAD_COLOR)

    if bg_img is None:
        return {"x": 150, "confidence": 0, "method": "fallback", "elapsed_ms": 0}

    crop_bgr, x_min, crop_w = extract_opaque_region(puzzle_bytes)

    if crop_bgr is None:
        return {"x": 150, "confidence": 0, "method": "fallback", "elapsed_ms": 0}

    candidates = []
    for method_name, method_id in METHODS:
        loc_x, val, scale = multi_scale_match(bg_img, crop_bgr, method_id)
        final_x = loc_x - x_min
        candidates.append({
            "method": method_name,
            "x": final_x,
            "raw_x": loc_x,
            "confidence": round(val, 4),
            "scale": scale,
        })

    c0, c1 = candidates[0], candidates[1]

    if abs(c0["x"] - c1["x"]) <= 5:
        w0, w1 = c0["confidence"], c1["confidence"]
        total_w = w0 + w1
        if total_w > 0:
            final_x = round((c0["x"] * w0 + c1["x"] * w1) / total_w)
        else:
            final_x = c0["x"]
        best_conf = max(c0["confidence"], c1["confidence"])
        method_used = "fusion"
    else:
        best = max(candidates, key=lambda c: c["confidence"])
        final_x = best["x"]
        best_conf = best["confidence"]
        method_used = best["method"]

    elapsed = (time.time() - t0) * 1000

    return {
        "x": final_x,
        "confidence": best_conf,
        "method": method_used,
        "crop_w": crop_w,
        "candidates": [
            {"m": c["method"], "x": c["x"], "c": c["confidence"], "s": c["scale"]}
            for c in candidates
        ],
        "elapsed_ms": round(elapsed, 1),
    }


def single_mode(bg_path, puzzle_path):
    bg = open(bg_path, "rb").read()
    puzzle = open(puzzle_path, "rb").read()
    result = detect(bg, puzzle)
    print(json.dumps(result, indent=2))


def serve_mode():
    sys.stdout.write("READY\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            sys.stdout.write(json.dumps({"error": "invalid json"}) + "\n")
            sys.stdout.flush()
            continue

        if req.get("cmd") == "quit":
            break

        try:
            bg = base64.b64decode(req["bg"])
            puzzle = base64.b64decode(req["puzzle"])
            result = detect(bg, puzzle)
            sys.stdout.write(json.dumps(result) + "\n")
        except Exception as e:
            sys.stdout.write(json.dumps({"error": str(e)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "--serve":
        serve_mode()
    elif len(sys.argv) == 3:
        single_mode(sys.argv[1], sys.argv[2])
    else:
        print(f"Usage: {sys.argv[0]} <bg.png> <puzzle.png>")
        print(f"       {sys.argv[0]} --serve")
        sys.exit(1)
