"""AI-1 — Hiểu ngữ nghĩa clip bằng Gemini Vision.

Khác `vision.py` (chỉ caption/tag từng frame), module này HIỂU clip như
một editor: nội dung đang xảy ra, có phải khoảnh khắc đắt giá, blur do
action hay do lỗi, nên giữ hay bỏ — KÈM LÝ DO.

Đây là Tầng 2 trong kiến trúc ai-understanding.md: biến "số" (CV) thành
"ý nghĩa".

Cost: gửi N frame/clip (mặc định 3) tới Gemini Vision. Dùng model flash
cho rẻ + nhanh.
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import json
from pathlib import Path

import httpx

from directorai_context.config import get_settings
from directorai_context.logger import log
from directorai_context.modules.frame_sampler import sample as sample_frames
from directorai_context.modules.llt_gateway import llt_vision


def _parse_json_response(text: str, finish_hint: str = "ok") -> dict:
    """Parse JSON do LLM trả về thành dict (chống Gemini/LLT trả mảng)."""
    if not text or not text.strip():
        raise RuntimeError(f"Vision JSON rỗng (finishReason={finish_hint})")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as e:
        raise RuntimeError(
            f"Vision JSON lỗi (finishReason={finish_hint}, len={len(text)}): "
            f"{e} — đầu chuỗi: {text[:160]!r}"
        ) from e
    # ROBUST: LLM đôi khi trả MẢNG [{...}] thay vì object {...} → lấy dict đầu tiên.
    if isinstance(parsed, list):
        parsed = next((x for x in parsed if isinstance(x, dict)), None)
    if not isinstance(parsed, dict):
        raise RuntimeError(f"Vision JSON không phải object dict (got {type(parsed).__name__})")
    return parsed

# Tăng khi đổi prompt/schema để vô hiệu cache cũ.
_CACHE_VERSION = "v2"  # U1: taxonomy Nerf thống nhất + humor + few-shot + dùng cho cả xếp truyện


def _cache_key(path: Path, frames: int, model: str) -> str:
    """Key cache theo nội dung file (size+mtime) + tham số → không trả phí
    Gemini Vision lặp lại cho cùng 1 clip."""
    try:
        st = path.stat()
        sig = f"{path.resolve()}|{st.st_size}|{int(st.st_mtime)}|{frames}|{model}|{_CACHE_VERSION}"
    except OSError:
        sig = f"{path}|{frames}|{model}|{_CACHE_VERSION}"
    return hashlib.sha1(sig.encode("utf-8")).hexdigest()


def _cache_path(key: str) -> Path:
    d = get_settings().cache_dir / "vision"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{key}.json"

# Prompt hệ thống — hướng dẫn Gemini hiểu như editor video hành động Nerf.
_PROMPT = """Bạn là ĐẠO DIỄN kiêm editor phim hành động Nerf (súng đồ chơi bắn đạn xốp),
có yếu tố HÀI và KỊCH TÍNH. Bạn đang xem vài khung hình trích từ MỘT clip.

Nhiệm vụ: HIỂU clip để vừa ĐẶT TÊN/PHÂN LOẠI vừa phục vụ XẾP CỐT TRUYỆN. Trả JSON ĐÚNG schema.

PHÂN LOẠI `scene_type` — chọn ĐÚNG MỘT (taxonomy thống nhất toàn hệ thống):
- "bắn nhau": đang bắn súng Nerf, nhiều người đấu súng (đầu nòng, đạn bay, né bắn).
- "nổ / cao trào": khoảnh khắc bùng nổ, trúng đích lớn, hiệu ứng/độ căng đỉnh điểm.
- "cận chiến": đánh tay đôi, va chạm gần, giằng co.
- "giới thiệu vũ khí": cầm/khoe súng, ĐANG NÓI/giới thiệu — KHÔNG bắn.
- "hành động / di chuyển": chạy, rượt, áp sát, di chuyển nhanh — chưa giao tranh.
- "diễn / tĩnh": đứng/nói, cảnh nền, chuyển tiếp, không hành động.
ĐỪNG NHẦM: cầm súng mà không bắn = "giới thiệu vũ khí" (không phải "bắn nhau").

ĐÁNH GIÁ CHẤT LƯỢNG — đừng máy móc:
- Mờ do CHUYỂN ĐỘNG NHANH (đang bắn/né/chạy) là BÌNH THƯỜNG, thường ĐẮT GIÁ → "keep".
- Chỉ "discard" khi HỎNG THẬT: rung nát không thấy gì, lia trượt hoàn toàn, che ống kính,
  tối đen vô nghĩa, hoặc đứng yên trống rỗng quá lâu.
- "review" khi không chắc.

VÍ DỤ (few-shot — học phong cách phán đoán):
1) Khung mờ-động, 2 người chĩa súng bắn nhau → scene_type "bắn nhau", action_level 8,
   is_key_moment true, key_moment_type "hit", emotion "intense", humor false, quality "keep"
   (blur do action — giữ).
2) 1 người cầm súng cười, chỉ trỏ, không bắn → "giới thiệu vũ khí", action 2, key false,
   emotion "fun", humor true, quality "keep".
3) Cảnh tối đen, rung nát → "diễn / tĩnh", action 0, key false, quality "discard".

Trả JSON ĐÚNG schema (không thêm chữ ngoài JSON):
{
  "summary": "mô tả ngắn tiếng Việt clip đang xảy ra gì",
  "scene_type": "bắn nhau" | "nổ / cao trào" | "cận chiến" | "giới thiệu vũ khí" | "hành động / di chuyển" | "diễn / tĩnh",
  "action_level": 0-10,
  "is_key_moment": true | false,
  "key_moment_type": "hit" | "dodge" | "aim" | "pose" | "reaction" | "celebration" | null,
  "humor": true | false,
  "subjects": ["chủ thể chính"],
  "blur_assessment": "sharp" | "soft" | "action-blur" | "shake-error",
  "quality_verdict": "keep" | "review" | "discard",
  "quality_reason": "lý do tiếng Việt",
  "emotion": "tense" | "fun" | "intense" | "calm" | "neutral",
  "confidence": 0.0-1.0
}"""


def _gemini_vision_request(jpeg_frames: list[bytes], model: str, api_key: str) -> dict:
    """Gọi Gemini Vision với nhiều frame + prompt, trả JSON đã parse."""
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )
    parts: list[dict] = [{"text": _PROMPT}]
    for jpg in jpeg_frames:
        parts.append(
            {
                "inline_data": {
                    "mime_type": "image/jpeg",
                    "data": base64.b64encode(jpg).decode("ascii"),
                }
            }
        )
    body = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 2048,
            "responseMimeType": "application/json",
            # Gemini 2.5 Flash bật "thinking" mặc định → token suy nghĩ ăn hết
            # budget làm JSON bị cắt ("Unterminated string"). Tắt hẳn cho tác
            # vụ structured ngắn này: nhanh + ổn định + rẻ hơn.
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    with httpx.Client(timeout=60.0) as client:
        resp = client.post(url, json=body)
    if resp.status_code != 200:
        raise RuntimeError(f"Gemini Vision HTTP {resp.status_code}: {resp.text[:300]}")
    data = resp.json()
    candidates = data.get("candidates") or []
    if not candidates:
        block = data.get("promptFeedback", {}).get("blockReason")
        raise RuntimeError(f"Gemini Vision no candidates (block={block})")
    cand = candidates[0]
    text = (cand.get("content", {}).get("parts", [{}]) or [{}])[0].get("text", "")
    return _parse_json_response(text, finish_hint=str(cand.get("finishReason")))


def _gemini_vision_raw(jpeg_frames: list[bytes], model: str, api_key: str) -> str:
    """Gọi Gemini Vision và trả về RAW TEXT (chưa parse JSON).

    Dùng làm fallback của llt_vision khi LTT lỗi. Ném RuntimeError nếu thiếu
    key để adapter biết không có gì để rơi xuống.
    """
    if not api_key:
        raise RuntimeError("Gemini fallback không khả dụng (thiếu GEMINI_API_KEY)")
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )
    parts: list[dict] = [{"text": _PROMPT}]
    for jpg in jpeg_frames:
        parts.append(
            {
                "inline_data": {
                    "mime_type": "image/jpeg",
                    "data": base64.b64encode(jpg).decode("ascii"),
                }
            }
        )
    body = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 2048,
            "responseMimeType": "application/json",
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    with httpx.Client(timeout=60.0) as client:
        resp = client.post(url, json=body)
    if resp.status_code != 200:
        raise RuntimeError(f"Gemini Vision HTTP {resp.status_code}: {resp.text[:300]}")
    data = resp.json()
    candidates = data.get("candidates") or []
    if not candidates:
        block = data.get("promptFeedback", {}).get("blockReason")
        raise RuntimeError(f"Gemini Vision no candidates (block={block})")
    cand = candidates[0]
    return (cand.get("content", {}).get("parts", [{}]) or [{}])[0].get("text", "")


def understand_clip(
    media_path: str, frames: int | None = None, *, use_cache: bool = True
) -> dict:
    """Hiểu 1 clip: sample frame → Gemini Vision → ClipUnderstanding dict.

    Trả về dict gồm media_path + các trường hiểu biết (xem _PROMPT schema).
    Có cache theo nội dung file: lần 2 trở đi trả ngay, không gọi Gemini.
    """
    cfg = get_settings()
    from directorai_context.modules.llt_gateway import is_configured as _ltt_ready

    if not (_ltt_ready() or cfg.gemini_api_key):
        raise RuntimeError("LTT_API_KEY / GEMINI_API_KEY chưa được cấu hình cho sidecar")

    path = Path(media_path)
    if not path.exists():
        raise FileNotFoundError(f"Media not found: {media_path}")

    n = frames or cfg.vision_frames_per_clip
    # Cache key theo PROVIDER thật sự sẽ dùng (LTT hay Gemini) để không nhầm kết quả.
    provider = "ltt" if _ltt_ready() else "gemini"
    model_key = f"{provider}:{model}"

    if use_cache:
        cp = _cache_path(_cache_key(path, n, model_key))
        if cp.exists():
            try:
                cached = json.loads(cp.read_text(encoding="utf-8"))
                cached["_cached"] = True
                log.info("vision_understand_cache_hit", media=str(path))
                return cached
            except (OSError, json.JSONDecodeError):
                pass  # cache hỏng → tính lại

    log.info("vision_understand_start", media=str(path), frames=n, provider=provider)

    sampled = sample_frames(str(path), count=n, max_dim=768)
    if not sampled:
        raise RuntimeError(f"Không trích được frame nào từ {media_path}")
    jpegs = [f.to_jpeg(quality=80) for f in sampled]
    jpegs_b64 = [base64.b64encode(b).decode("ascii") for b in jpegs]

    raw = llt_vision(
        _PROMPT,
        jpegs_b64,
        gemini_fallback=lambda: _gemini_vision_raw(jpegs, model, cfg.gemini_api_key),
    )
    result = _parse_json_response(raw, finish_hint="ltt")
    result["media_path"] = str(path)
    result["frames_used"] = len(jpegs)

    if use_cache:
        with contextlib.suppress(OSError):  # ghi cache lỗi không chặn kết quả
            _cache_path(_cache_key(path, n, model_key)).write_text(
                json.dumps(result, ensure_ascii=False), encoding="utf-8"
            )

    result["_cached"] = False
    log.info(
        "vision_understand_done",
        media=str(path),
        verdict=result.get("quality_verdict"),
        scene=result.get("scene_type"),
        key=result.get("is_key_moment"),
    )
    return result
