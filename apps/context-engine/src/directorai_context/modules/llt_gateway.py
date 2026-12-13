"""LLT LLM gateway — thay thế Gemini bằng bộ máy AI nội bộ (app.lttstudios.com).

Cửa chat của LTT giữ ĐÚNG wire OpenAI (POST /api/v1/chat/completions):
    - messages: [{role, content}] với content là string HOẶC list phần tử đa
      phương tiện (text + image_url) cho mô hình đọc ảnh.
    - phản hồi: choices[0].message.content, usage.prompt_tokens/completion_tokens.

Hai điểm khác OpenAI "chợ" mà client phải tôn trọng (từ tài liệu PUBLIC_API):
    1. Header `Idempotency-Key` bắt buộc trên MỌI request. Vì vậy khi gặp timeout
       mạng, client CHỈ được thử lại với ĐÚNG key idempotency cũ — làm thế thì kết
       quả xấu nhất là nhận lại câu trả lời đầu tiên chứ không mua lần thứ hai.
    2. Mô hình LTT (ltt-3.8) là reasoning model: KHÔNG đặt max_tokens < 64 cho câu
       ngắn (phải để budget cho "thinking").

Thiết kế: mỗi hàm ở đây nhận đúng shape mà các module đã dùng cho Gemini, rồi nếu
LTT không sẵn sàng / lỗi KHÔNG thể thu phục được (key sai 401, 5xx không retry),
tự động gọi lại handler `gemini_fallback` do caller truyền vào — để bot vẫn chạy.
"""

from __future__ import annotations

import base64
import json
import os
import random
import time
import uuid
from dataclasses import dataclass
from typing import Any, Callable

import httpx

# ---- Cấu hình đọc từ Settings (pydantic load .env vào environ) ---------------
# Đọc LAZY qua get_settings() để chắc chắn nhận key dù module được import sớm.
from directorai_context.config import get_settings as _get_settings


def _normalize_base(raw: str) -> str:
    """Trả về gốc API chuẩn kết thúc đúng chỗ chứa `/chat/completions`.

    Người dùng có thể đặt LTT_BASE_URL là URL website gốc (không có /api/v1) —
    máy chủ phục vụ REST tại /api/v1. Nếu thiếu thì tự gắn để tránh 404.
    """
    base = (raw or "https://app.lttstudios.com").rstrip("/")
    if "/api/v1" not in base:
        base = base + "/api/v1"
    return base


def _ltt_cfg() -> tuple[str, str, str]:
    """(base_url, api_key, model) — đọc mỗi lần gọi để phản ánh .env hiện hành."""
    s = _get_settings()
    return (
        _normalize_base(s.ltt_base_url),
        (s.ltt_api_key or "").strip(),
        (s.ltt_model or "ltt-3.8").strip(),
    )


# Header User-Agent bắt buộc theo quy ước LTT.
_USER_AGENT = "DirectorAI-Bot/1.0 (+context-engine)"

# Thời gian chờ + retry (tuân PROTOCOL_V1 §5).
_CONNECT_TIMEOUT_S = 15.0
_READ_TIMEOUT_S = 180.0
_MAX_ATTEMPTS = 4
_RETRYABLE_STATUS = {429, 500, 502, 503, 504}


@dataclass
class LltResponse:
    """Kết quả chuẩn hoá từ một lần gọi chat completions."""

    text: str
    model: str
    prompt_tokens: int
    completion_tokens: int
    raw: dict[str, Any]


def is_configured() -> bool:
    """LTT có key để dùng được chưa (không phải lúc nào .env cũng có key)."""
    return bool(_ltt_cfg()[1])


def _problem_code(status: int, body: str) -> tuple[str, str]:
    """Trích mã lỗi + `retry` hint từ problem+json (hoặc trả về rỗng)."""
    try:
        data = json.loads(body)
        return str(data.get("code", "")), str(data.get("retry", "never"))
    except Exception:  # noqa: BLE001 - body không phải JSON thì bỏ qua
        return "", "never"


def _build_messages(
    prompt_text: str, images_b64: list[str] | None, *, system: str | None = None
) -> list[dict[str, Any]]:
    """Định dạng messages kiểu OpenAI-multimodal (ảnh inline base64)."""
    msgs: list[dict[str, Any]] = []
    if system:
        msgs.append({"role": "system", "content": system})

    content: list[dict[str, Any]] = [
        {"type": "text", "text": prompt_text}
    ]
    for b64 in images_b64 or []:
        if not isinstance(b64, str) or not b64.strip():
            continue
        # Đảm bảo có MIME prefix — module gửi raw base64 (không prefix).
        url = b64 if b64.startswith("data:") else f"data:image/jpeg;base64,{b64}"
        content.append({"type": "image_url", "image_url": {"url": url}})
    msgs.append({"role": "user", "content": content})
    return msgs


def _post_chat(messages: list[dict[str, Any]]) -> LltResponse:
    """POST /chat/completions với retry đúng protocol + idempotency key cố định."""
    base_url, api_key, model = _ltt_cfg()
    idem = str(uuid.uuid4())
    headers = {
        "Authorization": f"Bearer {api_key}",
        "User-Agent": _USER_AGENT,
        "Idempotency-Key": idem,
        "Content-Type": "application/json",
    }
    body = {"model": model, "messages": messages}

    last_err: Exception | None = None
    for attempt in range(_MAX_ATTEMPTS):
        try:
            with httpx.Client(
                timeout=httpx.Timeout(_READ_TIMEOUT_S, connect=_CONNECT_TIMEOUT_S)
            ) as client:
                resp = client.post(f"{base_url}/chat/completions", headers=headers, json=body)

            if resp.status_code == 200:
                data = resp.json()
                choice = (data.get("choices") or [{}])[0]
                text = (choice.get("message") or {}).get("content") or ""
                usage = data.get("usage") or {}
                return LltResponse(
                    text=text,
                    model=data.get("model", model),
                    prompt_tokens=int(usage.get("prompt_tokens", 0)),
                    completion_tokens=int(usage.get("completion_tokens", 0)),
                    raw=data,
                )

            status = resp.status_code
            code, retry_hint = _problem_code(status, resp.text)
            # Lỗi KHÔNG thể thu phục: key sai / chưa cấp quyền -> dừng ngay.
            if status in (401, 403):
                raise RuntimeError(f"LLT auth lỗi {status}: {code} ({retry_hint})")
            if status == 400 and code not in ("", "invalid_request"):
                # 400 hợp lệ nhưng không phải lý do retry -> trả về để caller fallback.
                raise RuntimeError(f"LLT invalid_request: {code}: {resp.text[:300]}")

            # Trạng thái có thể retry (429/5xx) hoặc timeout mạng.
            if status in _RETRYABLE_STATUS and attempt < _MAX_ATTEMPTS - 1:
                backoff = min(30.0, (2**attempt)) + random.uniform(0, 1)
                time.sleep(backoff)
                last_err = RuntimeError(f"LLT HTTP {status} ({code})")
                continue

            raise RuntimeError(f"LLT HTTP {status} ({code}): {resp.text[:300]}")

        except httpx.TimeoutException as exc:  # timeout: thử lại với key idempotency cũ
            last_err = exc
            if attempt < _MAX_ATTEMPTS - 1:
                time.sleep(min(30.0, 2**attempt) + random.uniform(0, 1))
                continue
            raise RuntimeError(f"LLT timeout sau {_MAX_ATTEMPTS} lần: {exc}") from exc
        except httpx.HTTPError as exc:  # lỗi mạng khác -> retry rồi bỏ cuộc
            last_err = exc
            if attempt < _MAX_ATTEMPTS - 1:
                time.sleep(min(30.0, 2**attempt) + random.uniform(0, 1))
                continue
            raise RuntimeError(f"LLT lỗi mạng sau {_MAX_ATTEMPTS} lần: {exc}") from exc

    # Vòng lặp chỉ kết thúc khi đã throw; đây là lưới an toàn.
    raise RuntimeError(f"LLT không trả lời: {last_err}")


def _to_text_only(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Biến messages đa phương tiện về dạng text (dùng khi fallback Gemini-Text)."""
    out: list[dict[str, Any]] = []
    for m in messages:
        c = m.get("content")
        if isinstance(c, str):
            out.append({"role": m["role"], "content": c})
        else:
            parts = [p.get("text", "") for p in (c or []) if p.get("type") == "text"]
            out.append({"role": m["role"], "content": "\n".join(p for p in parts if p)})
    return out


# ---- API công khai cho các module --------------------------------------------

def _resolve_or_fallback(
    call: Callable[[], LltResponse], gemini_fallback: Callable[..., str] | None
) -> str:
    """Chạy call; nếu lỗi không thu phục được thì rơi xuống Gemini (nếu có)."""
    try:
        res = call()
        return res.text or ""
    except RuntimeError:
        if gemini_fallback is not None:
            return gemini_fallback()
        raise


def llt_vision(
    prompt: str,
    images_b64: list[str],
    *,
    system: str | None = None,
    gemini_fallback: Callable[..., str] | None = None,
) -> str:
    """Đọc ảnh (frame video) + text qua LTT; trả content text.

    Ưu tiên LTT nếu đã cấu hình key. Nếu LTT chưa cấu hình hoặc lỗi không thu
    phục được, gọi `gemini_fallback` (nếu có) để bot tiếp tục chạy như trước.
    """
    if not is_configured():
        # Rút gọn chi phí: LTT tắt -> đi thẳng Gemini nếu caller cung cấp.
        if gemini_fallback is not None:
            return gemini_fallback()
        raise RuntimeError("LTT_API_KEY chưa cấu hình và không có fallback Gemini.")

    return _resolve_or_fallback(
        lambda: _post_chat(_build_messages(prompt, images_b64, system=system)),
        gemini_fallback,
    )


def llt_text(
    prompt: str,
    *,
    system: str | None = None,
    gemini_fallback: Callable[..., str] | None = None,
) -> str:
    """Text chat qua LTT; fallback Gemini nếu cần."""
    if not is_configured():
        if gemini_fallback is not None:
            return gemini_fallback()
        raise RuntimeError("LTT_API_KEY chưa cấu hình và không có fallback Gemini.")

    return _resolve_or_fallback(
        lambda: _post_chat(_build_messages(prompt, [], system=system)),
        gemini_fallback,
    )


def image_part(b64: str) -> dict[str, Any]:
    """Phần tử ảnh (data-URI) chuẩn OpenAI-multimodal."""
    url = b64 if isinstance(b64, str) and b64.startswith("data:") else f"data:image/jpeg;base64,{b64}"
    return {"type": "image_url", "image_url": {"url": url}}


def text_part(t: str) -> dict[str, Any]:
    """Phần tử text chuẩn OpenAI."""
    return {"type": "text", "text": t}


def llt_parts(
    parts: list[dict[str, Any]],
    *,
    system: str | None = None,
    gemini_fallback: Callable[..., str] | None = None,
) -> str:
    """Gửi danh sách phần tử tuỳ biến (text + ảnh xen kẽ) qua LTT; fallback Gemini.

    Dùng khi caller cần bố trí nội dung theo thứ tự cụ thể (vd shot_analysis gửi
    'Cảnh N — âm thanh: ...' xen kẽ từng frame).
    """
    if not is_configured():
        if gemini_fallback is not None:
            return gemini_fallback()
        raise RuntimeError("LTT_API_KEY chưa cấu hình và không có fallback Gemini.")

    msgs: list[dict[str, Any]] = []
    if system:
        msgs.append({"role": "system", "content": system})
    msgs.append({"role": "user", "content": parts})
    return _resolve_or_fallback(lambda: _post_chat(msgs), gemini_fallback)
