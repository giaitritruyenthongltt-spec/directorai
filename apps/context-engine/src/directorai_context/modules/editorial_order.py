"""A2 — Gợi ý THỨ TỰ dựng clip theo mạch phim (narrative arc) — bản nâng cấp.

2 tầng:
  1) HIỂU clip: understand_clip (AI-1 Vision, CÓ CACHE) chạy SONG SONG (ThreadPool)
     → sửa nghẽn 40-clip-tuần-tự gây timeout.
  2) SẮP XẾP TỔNG THỂ: nếu có Gemini key → 1 call TEXT đưa CẢ danh sách cảnh cho
     Gemini (đạo diễn) → hoán vị tối ưu (3-act LINH HOẠT + đan-loại chống nhàm +
     chèn nhịp hài + dồn kịch tính). Không key → fallback LOCAL đan-loại + arc
     (hơn hẳn sort đơn điệu cũ: KHÔNG gom cụm cùng loại).

KHÔNG ghi gì — chỉ trả thứ tự đề xuất + lý do.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

from directorai_context.logger import log
from directorai_context.modules.llt_gateway import is_configured as _ltt_ready, llt_text

_PHASE_SETUP, _PHASE_RISING, _PHASE_CLIMAX, _PHASE_END = 0, 1, 2, 3
_PHASE_VI = {0: "mở màn", 1: "dồn nén", 2: "cao trào", 3: "kết"}


def _classify(u: dict) -> tuple[int, float, str]:
    """(phase, action_level, reason) cho 1 understanding clip (dùng cho fallback local)."""
    scene = str(u.get("scene_type") or "").lower()
    action = float(u.get("action_level") or 0)
    is_key = bool(u.get("is_key_moment"))
    key_type = str(u.get("key_moment_type") or "").lower()
    # Taxonomy Nerf MỚI (substring — bền với khoảng trắng "/ "). Phân hồi hợp lý, KHÔNG để mọi
    # clip dồn vào "cao trào".
    if key_type == "celebration":
        return _PHASE_END, action, "ăn mừng → kết"
    if ("nổ" in scene or "cao trào" in scene) or ("bắn nhau" in scene and (action >= 7 or is_key)) or action >= 9:
        return _PHASE_CLIMAX, action, f"cao trào ({scene or 'đỉnh'}, action {action:.0f})"
    if "giới thiệu" in scene or "tĩnh" in scene or "diễn" in scene:
        return _PHASE_SETUP, action, f"thiết lập ({scene or 'setup'})"
    return _PHASE_RISING, action, f"đẩy nhịp ({scene or '?'}, action {action:.0f})"


def _understand_all(clip_paths: list[str]) -> list[dict]:
    """understand_clip SONG SONG (cache-an-toàn). Trả [{path, u}] đúng thứ tự gốc."""
    from directorai_context.modules.vision_understand import understand_clip

    def one(p: str) -> dict:
        try:
            return {"path": p, "u": understand_clip(p)}
        except Exception as e:
            log.warning("order_understand_fail", clip=p, error=str(e))
            return {"path": p, "u": {}}

    # 6 luồng — Gemini Vision I/O-bound; 40 clip ~ 7 lượt thay vì 40 tuần tự.
    with ThreadPoolExecutor(max_workers=6) as ex:
        return list(ex.map(one, clip_paths))


_ORDER_PROMPT = """Bạn là ĐẠO DIỄN dựng phim hành động Nerf (có HÀI, KỊCH TÍNH). Dưới đây là {n}
cảnh rời (index 0..{m}), mỗi cảnh có: loại + action(0-10) + key(khoảnh khắc đắt) + cảm xúc + hài.
Hãy SẮP XẾP thành thứ tự HẤP DẪN NHẤT:
- 3 HỒI LINH HOẠT: mở màn HOOK mạnh (action cao hoặc hài bắt mắt) → dồn nén TĂNG DẦN →
  CAO TRÀO đỉnh → kết thỏa mãn. Điều chỉnh theo nội dung thực tế.
- CAO TRÀO = cụm "nổ / cao trào" + "bắn nhau" action cao + key=có. Dồn các cảnh này về gần cuối,
  cường độ (action + cảm xúc intense/tense) TĂNG DẦN tới đỉnh.
- "giới thiệu vũ khí" → ưu tiên đặt ĐẦU phim (setup, cho người xem làm quen) — không nhồi vào climax.
- HÀI là "relief beat": chèn cảnh hài=có / cảm xúc fun XEN GIỮA các cao trào → người xem thở,
  chống nhàm. KHÔNG dồn nhiều cảnh hài liền nhau.
- NHỊP CẢM XÚC lên-xuống: xen tense/intense (căng) với calm/fun (lắng) — KHÔNG để 1 mạch cùng
  cảm xúc dài.
- ĐAN XEN LOẠI: KHÔNG để nhiều cảnh CÙNG LOẠI liền nhau (vd 4 cảnh "bắn nhau" liên tiếp = nhàm).
{goal_line}
Trả ĐÚNG JSON (không chữ ngoài JSON): {{"order":[index,...],"strategy":"lý do ngắn"}} — `order` PHẢI
là HOÁN VỊ đủ {n} index (0..{m}), không thiếu, không trùng."""


def _gemini_order(rows: list[dict], goal: str | None) -> list[int] | None:
    """1 call TEXT (ưu tiên LTT, fallback Gemini) → hoán vị index tối ưu. None nếu lỗi/không key/hoán vị sai."""
    from directorai_context.config import get_settings

    cfg = get_settings()
    if not (_ltt_ready() or cfg.gemini_api_key):
        return None
    import json

    import httpx

    n = len(rows)
    lines = []
    for i, r in enumerate(rows):
        u = r["u"]
        lines.append(
            f"{i}: loại={u.get('scene_type') or '?'} action={float(u.get('action_level') or 0):.0f} "
            f"key={'có' if u.get('is_key_moment') else '—'} "
            f"cảm-xúc={u.get('emotion') or '?'} hài={'có' if u.get('humor') else '—'} "
            f"| {str(u.get('summary') or '')[:70]}"
        )
    prompt = _ORDER_PROMPT.format(
        n=n, m=n - 1, goal_line=(f"- Mục tiêu: {goal}" if goal else "")
    ) + "\n\nCÁC CẢNH:\n" + "\n".join(lines)

    # ── ƯU TIÊN LTT ────────────────────────────────────────────────
    if _ltt_ready():
        try:
            raw = llt_text(prompt, gemini_fallback=None)
            text = (raw or "").strip()
            if text.startswith("```"):
                text = text.strip("`")
                if text.lower().startswith("json"):
                    text = text[4:]
            order = json.loads(text).get("order")
            if isinstance(order, list) and sorted(int(x) for x in order) == list(range(n)):
                log.info("order_llt_ok", n=n)
                return [int(x) for x in order]
            log.warning("order_llt_bad_perm", got=len(order or []), need=n)
            return None
        except Exception as e:  # noqa: BLE001 - lỗi LTT → thử Gemini bên dưới
            log.info("order_llt_fail", error=str(e))

    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.4,
            "maxOutputTokens": 4096,
            "responseMimeType": "application/json",
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{cfg.gemini_text_model}:generateContent?key={cfg.gemini_api_key}"
    )
    try:
        with httpx.Client(timeout=90.0) as client:
            resp = client.post(url, json=body)
        if resp.status_code != 200:
            log.warning("order_gemini_http", status=resp.status_code, body=resp.text[:200])
            return None
        text = (
            (resp.json().get("candidates") or [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "")
        )
        order = json.loads(text).get("order")
        # VALIDATE: hoán vị đủ n index, không thiếu/trùng.
        if isinstance(order, list) and sorted(int(x) for x in order) == list(range(n)):
            log.info("order_gemini_ok", n=n)
            return [int(x) for x in order]
        log.warning("order_gemini_bad_perm", got=len(order or []), need=n)
        return None
    except Exception as e:
        log.warning("order_gemini_fail", error=str(e))
        return None


def _local_order(rows: list[dict]) -> list[int]:
    """Fallback LOCAL: phase (setup→rising→climax→end), TRONG rising+climax ĐAN XEN loại
    cảnh (round-robin theo scene_type) chống gom cụm. Trả danh sách index gốc."""
    cls = [(_classify(r["u"]), i) for i, r in enumerate(rows)]  # ((phase,action,reason), idx)
    setup = [i for (c, i) in cls if c[0] == _PHASE_SETUP]
    end = [i for (c, i) in cls if c[0] == _PHASE_END]
    mid = [(c, i) for (c, i) in cls if c[0] in (_PHASE_RISING, _PHASE_CLIMAX)]
    # nhóm mid theo loại cảnh → round-robin để KHÔNG cùng-loại liền nhau, đồng thời
    # ưu tiên action thấp trước (dồn dần). Sort mỗi nhóm theo action tăng.
    from collections import OrderedDict, deque

    buckets: OrderedDict[str, deque] = OrderedDict()
    for _c, i in sorted(mid, key=lambda x: x[0][1]):  # action tăng
        st = str(rows[i]["u"].get("scene_type") or "?")
        buckets.setdefault(st, deque()).append(i)
    interleaved: list[int] = []
    while any(buckets.values()):
        for st in list(buckets.keys()):
            if buckets[st]:
                interleaved.append(buckets[st].popleft())
    return setup + interleaved + end


def suggest_order(clip_paths: list[str], goal: str | None = None, use_gemini: bool = True) -> dict:
    """Trả {order:[{path,reason,phase,phase_vi,scene_type,action_level,position}], strategy, understood}."""
    rows = _understand_all(clip_paths)
    understood = sum(1 for r in rows if r["u"])

    perm = _gemini_order(rows, goal) if use_gemini else None
    mode = "gemini" if perm else "local"
    if perm is None:
        perm = _local_order(rows)

    out: list[dict] = []
    for pos, idx in enumerate(perm):
        r = rows[idx]
        phase, action, reason = _classify(r["u"])
        out.append(
            {
                "path": r["path"],
                "reason": reason,
                "phase": phase,
                "phase_vi": _PHASE_VI[phase],
                "scene_type": r["u"].get("scene_type"),
                "action_level": action,
                "position": pos,
                # U4 — chất lượng Gemini (smart: action-blur=keep) để buildCut LỌC thông minh.
                "quality_verdict": r["u"].get("quality_verdict"),
                "humor": bool(r["u"].get("humor")),
            }
        )
    strategy = (
        f"Sắp {len(out)} clip ({mode}): mở màn → dồn nén (đan loại chống nhàm) → cao trào → kết."
        + (f" Mục tiêu: {goal}" if goal else "")
    )
    log.info("order_suggest_done", clips=len(out), understood=understood, mode=mode)
    return {"order": out, "strategy": strategy, "understood": understood}
