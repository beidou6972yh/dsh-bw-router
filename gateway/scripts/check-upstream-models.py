#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""上游模型可用性核对（1.0.3.16 R4）。

用途
----
配置里写了、上游已下线的模型名（典型：迁移旧配置后仍留着已停用的别名），
只会在真实调用时暴露 404。本脚本在上线前把「配置声明的模型」与
「上游 /models 当前返回的模型」对一遍，提前列出不可用项；不写任何文件、不打印密钥。

用法
----
    python3 scripts/check-upstream-models.py
    python3 scripts/check-upstream-models.py --upstream kla --json
    python3 scripts/check-upstream-models.py --timeout 5

凭据：按 upstreams.json 的 ``api_key_env`` 从环境变量取；未设置的跳过并标注。
退出码：0 全部可对上/已跳过；1 有配置模型在上游不存在；2 没有任何上游可探测。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

GATEWAY_DIR = Path(__file__).resolve().parents[1]
DEFAULT_UPSTREAMS = GATEWAY_DIR / "upstreams.json"


def _load(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as fp:
        return json.load(fp)


def _models_url(base_url: str) -> str:
    base = str(base_url or "").rstrip("/")
    if base.endswith("/models"):
        return base
    return base + "/models"


def _extract_ids(payload) -> list[str]:
    """兼容 OpenAI（data[].id）与常见（models[] / 裸数组）。"""
    rows = None
    if isinstance(payload, dict):
        rows = payload.get("data") or payload.get("models") or payload.get("result")
    elif isinstance(payload, list):
        rows = payload
    if not isinstance(rows, list):
        return []
    out: list[str] = []
    for row in rows:
        if isinstance(row, str):
            out.append(row)
        elif isinstance(row, dict):
            mid = row.get("id") or row.get("name") or row.get("model")
            if mid:
                out.append(str(mid))
    return out


def probe(up: dict, timeout: float) -> dict:
    uid = str(up.get("id"))
    configured = [str(m) for m in (up.get("models") or {})]
    key_env = str(up.get("api_key_env") or "").strip()
    base_url = str(up.get("base_url") or "").strip()
    result = {"upstream": uid, "base_url": base_url, "key_env": key_env or None,
              "configured": configured, "available": [], "missing": [], "extra": [],
              "status": "skipped", "detail": ""}
    if not base_url:
        result["detail"] = "未配置 base_url"
        return result
    if not key_env:
        result["detail"] = "未配置 api_key_env，跳过"
        return result
    key = (os.environ.get(key_env) or "").strip()
    if not key:
        result["detail"] = f"环境变量 {key_env} 未设置，跳过"
        return result
    req = urllib.request.Request(_models_url(base_url), headers={
        "accept": "application/json",
        "authorization": f"Bearer {key}",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310
            raw = resp.read()
            payload = json.loads(raw.decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        result["status"] = "unsupported"
        result["detail"] = f"HTTP {exc.code}（该上游可能不提供 /models）"
        return result
    except Exception as exc:  # noqa: BLE001
        result["status"] = "error"
        result["detail"] = f"{type(exc).__name__}: {exc}"
        return result
    available = _extract_ids(payload)
    if not available:
        result["status"] = "unsupported"
        result["detail"] = "响应里没有可识别的模型列表"
        return result
    result["available"] = sorted(set(available))
    result["missing"] = sorted(set(configured) - set(available))
    result["extra"] = sorted(set(available) - set(configured))
    result["status"] = "ok"
    result["detail"] = f"配置 {len(configured)} 个，上游返回 {len(available)} 个"
    return result


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="上游模型可用性核对（1.0.3.16 R4）")
    ap.add_argument("--upstreams", default=str(DEFAULT_UPSTREAMS))
    ap.add_argument("--upstream", default="", help="只核对指定 upstream id（逗号分隔）")
    ap.add_argument("--timeout", type=float, default=10.0)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)

    try:
        doc = _load(Path(args.upstreams))
    except Exception as exc:  # noqa: BLE001
        print(f"读取配置失败：{exc}", file=sys.stderr)
        return 2

    wanted = {x.strip() for x in args.upstream.split(",") if x.strip()}
    rows = []
    for up in doc.get("upstreams") or []:
        if wanted and str(up.get("id")) not in wanted:
            continue
        rows.append(probe(up, args.timeout))

    ok = [r for r in rows if r["status"] == "ok"]
    bad = [r for r in rows if r["missing"]]
    result = {"probed": len(ok), "skipped": len(rows) - len(ok),
              "missing_total": sum(len(r["missing"]) for r in bad), "results": rows}
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        for r in rows:
            print(f"[{r['status']}] {r['upstream']}: {r['detail']}")
            for mid in r["missing"]:
                print(f"    ❌ 上游没有：{mid}")
        if bad:
            print("结论：存在配置声明但上游未返回的模型；请替换为上游当前可用名后再上线。")
        elif ok:
            print("结论：配置模型与上游返回一致（或无可比对差异）。")
        else:
            print("结论：没有成功探测的上游（检查凭据/网络/接口路径）。")
    if bad:
        return 1
    return 0 if ok else 2


if __name__ == "__main__":
    raise SystemExit(main())