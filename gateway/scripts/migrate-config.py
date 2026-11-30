#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""旧配置迁移 / 预检（1.0.3.16 R1）。

背景
----
1.0.3.8 → 1.0.3.15 期间，网关对配置契约收紧了 4 处；用 1.0.3.7 时代的真实配置
直接跑新代码，会出现 4 类一致性失败（不是代码缺陷）：

  1. upstreams.json 已声明的模型，capability_meta.models 里没有条目；
  2. 云端模型显式写 0 元，但 price_source / price_note 没有「免费」标注；
  3. image 链里混入了 vision=false 的模型；
  4. capability_meta.currency_default 不是 CNY（与 pricebook / 展示口径不一致）。

本脚本只做「配置契约对齐」，不猜价、不改路由算法、不动账本：
  * 缺条目 → 补一个 price 结构（价槽为 null，运行时仍由 pricebook 补数）；
  * 0 元 → 只在确实全 0 时补「免费」标注；
  * image 链 → 只剔除「明确 vision=false」的候选；
  * currency_default → 归一为 CNY（外币报价仍按 fx-rates 折算，不在此改数）。

用法
----
    python3 scripts/migrate-config.py                 # 只检查（默认 dry-run）
    python3 scripts/migrate-config.py --apply         # 写回（自动 .bak 备份）
    python3 scripts/migrate-config.py --check --json  # 机读，退出码 1 表示仍有问题

退出码：0 无需改动或已成功应用；1 仍有问题（dry-run/--check）；2 读配置失败。
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

GATEWAY_DIR = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG_DIR = GATEWAY_DIR / "config"
DEFAULT_UPSTREAMS = GATEWAY_DIR / "upstreams.json"

PRICE_KEYS = ("input_per_mtok", "output_per_mtok", "cache_hit_input_per_mtok")


def _load(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as fp:
        return json.load(fp)


def _dump(path: Path, data: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, indent=2)
        fp.write("\n")
    tmp.replace(path)


def _backup(path: Path, stamp: str) -> Path:
    dst = path.with_name(path.name + f".bak-{stamp}")
    shutil.copy2(path, dst)
    return dst


def _is_local(up: dict) -> bool:
    """与 tests/config_ref.py 同口径：base_url 明文 http 视作本地。"""
    return str(up.get("base_url") or "").lower().startswith("http://")


def _vision_of(candidate: str, meta_models: dict, specs: dict) -> bool | None:
    """有效视觉能力：upstreams.vision 是路由/图片链的权威，缺项才回落 capability_meta.modality。

    口径（1.0.3.16 校准）：router_strategies / test_routing 判图片可用一律看
    ``upstreams.json`` 的 ``vision``；能力展示层才优先用 meta.modality。判 image 链时
    必须跟路由同口径，否则会把「upstreams.vision=true、meta.modality=['text','image']」
    这类模型误判成无视觉（样例 local-lan/model-decider_d 即此写法）。
    modality 里的 ``image`` 同样算有视觉能力（与 main._cap_modality 的词表一致）。
    """
    spec = specs.get(candidate) or {}
    if "vision" in spec:
        return bool(spec.get("vision"))
    entry = meta_models.get(candidate)
    if isinstance(entry, dict):
        modality = entry.get("modality")
        if isinstance(modality, list) and modality:
            mods = {str(x) for x in modality}
            return bool(mods & {"vision", "image"})
    return None


def _empty_price(currency: str) -> dict:
    return {
        "currency": currency,
        "input_per_mtok": {"peak": None, "offpeak": None},
        "output_per_mtok": {"peak": None, "offpeak": None},
        "cache_hit_input_per_mtok": {"peak": None, "offpeak": None},
    }


def _num(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _slot(block):
    """pricebook 的 input/output/cache 块 → meta 的 {peak, offpeak}。"""
    if not isinstance(block, dict):
        return None
    if "peak" in block or "offpeak" in block:
        return {"peak": _num(block.get("peak")), "offpeak": _num(block.get("offpeak"))}
    flat = block.get("flat")
    if isinstance(flat, (int, float)) and not isinstance(flat, bool):
        return {"peak": float(flat), "offpeak": float(flat)}
    return None


def _offer_to_meta_price(offer: dict) -> dict | None:
    """pricebook offer → capability_meta 的 price 块（不折算、不猜价；缺输入/输出 → None）。"""
    raw = offer.get("price")
    if not isinstance(raw, dict):
        return None
    currency = str(offer.get("currency") or raw.get("currency") or "").strip() or "CNY"
    inp = _slot(raw.get("input") or raw.get("input_per_mtok"))
    outp = _slot(raw.get("output") or raw.get("output_per_mtok"))
    if not inp or not outp:
        return None
    block = {"currency": currency, "input_per_mtok": inp, "output_per_mtok": outp}
    cache = _slot(raw.get("cache_hit") or raw.get("cache_hit_input_per_mtok"))
    if cache:
        block["cache_hit_input_per_mtok"] = cache
    return block


def load_pricebook_prices(path: Path) -> dict:
    """把 pricebook 里每个 offer 换算成 candidate → meta price 块；读不到 → {}。"""
    try:
        doc = _load(path)
    except Exception:  # noqa: BLE001
        return {}
    models = doc.get("models")
    nodes = models.values() if isinstance(models, dict) else (models if isinstance(models, list) else [])
    out: dict[str, dict] = {}
    for node in nodes:
        if not isinstance(node, dict):
            continue
        for offer in node.get("offers") or []:
            if not isinstance(offer, dict):
                continue
            pid = str(offer.get("provider") or "").strip()
            mid = str(offer.get("model_id") or "").strip()
            block = _offer_to_meta_price(offer) if pid and mid else None
            if block:
                out[f"{pid}/{mid}"] = block
    return out


def _chain_keys(node, path=()):
    """产出 (父容器, 键, 链, 路径)，只针对键名为 image 的列表。"""
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "image" and isinstance(value, list):
                yield node, key, value, path + (key,)
            else:
                yield from _chain_keys(value, path + (key,))
    elif isinstance(node, list):
        for idx, value in enumerate(node):
            yield from _chain_keys(value, path + (str(idx),))


def plan_migration(routing: dict, upstreams_doc: dict,
                   pricebook_prices: dict | None = None) -> tuple[dict, list[str]]:
    """返回 (新 routing, 变更说明列表)。不修改入参。"""
    routing = json.loads(json.dumps(routing))  # deep copy
    notes: list[str] = []
    pricebook_prices = pricebook_prices or {}

    meta = routing.setdefault("capability_meta", {})
    models = meta.setdefault("models", {})

    specs: dict[str, dict] = {}
    upstreams = {str(u.get("id")): u for u in (upstreams_doc.get("upstreams") or [])}
    for uid, up in upstreams.items():
        for mid, spec in (up.get("models") or {}).items():
            specs[f"{uid}/{mid}"] = dict(spec or {})

    # 0) currency_default 先归一 CNY，后续补的条目才不会带着旧币种
    current = str(meta.get("currency_default") or "").strip()
    if current.upper() != "CNY":
        meta["currency_default"] = "CNY"
        notes.append(f"[CURRENCY] capability_meta.currency_default {current or '(空)'} → CNY")

    # 1) 补 capability_meta 条目
    for candidate, spec in specs.items():
        if candidate in models:
            continue
        uid = candidate.split("/", 1)[0]
        up = upstreams.get(uid) or {}
        modality = ["text", "vision"] if spec.get("vision") is True else ["text"]
        # 与运行时一致：pricebook 有有效价就写进 meta（否则运行时单源派生会补价，
        # 而 config_ref.priced_candidates() 只看 meta，会判成「未报价却输出非 null」）。
        price = pricebook_prices.get(candidate) or _empty_price("CNY")
        models[candidate] = {
            "provider": uid,
            "tier": spec.get("tier") or "cheap",
            "modality": modality,
            "price": price,
            "price_source": ("迁移生成：取自本部署 pricebook" if candidate in pricebook_prices
                             else "迁移生成：待按官方价录入（未填价不当作免费）"),
        }
        notes.append(f"[ADD-META] {candidate} 缺 capability_meta，已补条目"
                     f"（{'取自 pricebook 有效价' if candidate in pricebook_prices else '价槽 null，待录入'}）")

    # 2) 云端零价：pricebook 有真价 ⇒ 以单一真源回填；确实无价 ⇒ 补「免费」标注
    for candidate, entry in models.items():
        uid = candidate.split("/", 1)[0]
        up = upstreams.get(uid) or {}
        if _is_local(up):
            continue
        price = entry.get("price")
        if not isinstance(price, dict):
            continue

        def _peak(key):
            block = price.get(key)
            return block.get("peak") if isinstance(block, dict) else None

        main_zero = (_peak("input_per_mtok") == 0 and _peak("output_per_mtok") == 0)
        if not main_zero:
            continue
        label = " ".join(str(entry.get(k) or "") for k in ("price_source", "price_note"))
        if "免费" in label:
            continue
        book = pricebook_prices.get(candidate)
        if book:
            entry["price"] = json.loads(json.dumps(book))
            entry["price_source"] = "迁移生成：取自本部署 pricebook（原 meta 写 0，按单一真源回填）"
            notes.append(f"[PRICE-FROM-PRICEBOOK] {candidate} 云端写 0 元但 pricebook 有真价，已按 pricebook 回填")
        else:
            old = entry.get("price_note")
            entry["price_note"] = (str(old).strip() + "；免费" if old else "免费（配置显式 0 元）")
            notes.append(f"[FREE-LABEL] {candidate} 云端 0 元且 pricebook 无报价，已补免费标注")

    # 3) image 链剔除明确 vision=false 的候选
    for container, key, chain, path in list(_chain_keys(routing)):
        kept = []
        for candidate in chain:
            if _vision_of(str(candidate), models, specs) is False:
                notes.append(f"[IMAGE-REMOVE] {'/'.join(path)} 移除无视觉候选 {candidate}")
            else:
                kept.append(candidate)
        if kept != chain:
            container[key] = kept

    # 4) currency_default 已在第 0 步归一（此处不再重复）

    return routing, notes


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="旧配置迁移/预检（1.0.3.16 R1）")
    ap.add_argument("--config-dir", default=str(DEFAULT_CONFIG_DIR))
    ap.add_argument("--upstreams", default=str(DEFAULT_UPSTREAMS))
    ap.add_argument("--pricebook", default="", help="pricebook 路径（默认 <config-dir>/pricebook.json）")
    ap.add_argument("--apply", action="store_true", help="写回配置（默认只检查）")
    ap.add_argument("--check", action="store_true", help="只检查；有问题退出 1（默认行为）")
    ap.add_argument("--json", action="store_true", help="机读输出")
    args = ap.parse_args(argv)

    config_dir = Path(args.config_dir)
    routing_path = config_dir / "routing.json"
    upstreams_path = Path(args.upstreams)
    pricebook_path = Path(args.pricebook) if args.pricebook else config_dir / "pricebook.json"
    try:
        routing = _load(routing_path)
        upstreams_doc = _load(upstreams_path)
    except Exception as exc:  # noqa: BLE001
        print(f"读取配置失败：{exc}", file=sys.stderr)
        return 2

    new_routing, notes = plan_migration(routing, upstreams_doc,
                                        load_pricebook_prices(pricebook_path))
    result = {"changed": bool(notes), "notes": notes, "routing": str(routing_path),
              "upstreams": str(upstreams_path), "applied": False, "backup": None}

    if notes and args.apply:
        stamp = time.strftime("%y%m%d-%H%M%S")
        backup = _backup(routing_path, stamp)
        _dump(routing_path, new_routing)
        result.update(applied=True, backup=str(backup))

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        if not notes:
            print("配置已对齐：4 类契约检查均无问题。")
        else:
            for line in notes:
                print(line)
            if result["applied"]:
                print(f"已写回 {routing_path}（备份 {result['backup']}）")
            else:
                print("以上为 dry-run；确认后加 --apply 写回（会自动备份）。")

    if args.apply and not notes:
        return 0
    return 1 if notes and not result["applied"] else 0


if __name__ == "__main__":
    raise SystemExit(main())