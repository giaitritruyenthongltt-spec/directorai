"""Configuration loaded from environment / .env."""

from __future__ import annotations

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


def _find_env_files() -> list[str]:
    """Tìm .env ở cả thư mục hiện tại lẫn repo root (đi lên tối đa 5 cấp)
    để sidecar đọc được GEMINI_API_KEY đặt ở .env gốc của monorepo."""
    found: list[str] = []
    cur = Path.cwd()
    for _ in range(6):
        candidate = cur / ".env"
        if candidate.exists():
            found.append(str(candidate))
        if (cur / "pnpm-workspace.yaml").exists() or (cur / ".git").exists():
            break
        if cur.parent == cur:
            break
        cur = cur.parent
    return found or [".env"]


class Settings(BaseSettings):
    """Application settings."""

    model_config = SettingsConfigDict(
        env_file=_find_env_files(), env_prefix="CONTEXT_", extra="ignore"
    )

    # Service
    host: str = "127.0.0.1"
    port: int = 8000
    log_level: str = "INFO"

    # Whisper
    whisper_model: str = "base"
    whisper_device: str = "auto"
    whisper_compute_type: str = "int8"

    # Scene detect
    # detector: 'content' (ContentDetector, ngưỡng HSV cố định) hoặc
    # 'adaptive' (AdaptiveDetector, so delta với trung-bình-trượt cục bộ —
    # bền với chuyển động mạnh của footage Nerf: pan/nổ/chớp nòng).
    scene_detector: str = "content"
    scene_threshold: float = 27.0  # ContentDetector
    scene_adaptive_threshold: float = 3.0  # AdaptiveDetector (tỉ lệ vượt rolling-avg)
    scene_min_scene_len: float = 1.0  # giây — cảnh ngắn hơn sẽ bị gộp
    scene_thumb_width: int = 192  # px — bề rộng thumbnail xem trước
    # gom shot→cảnh: ngưỡng tương-quan histogram (HSV) giữa 2 shot kề nhau;
    # >= ngưỡng → cùng 1 cảnh (cùng bối cảnh). 0.6 = vừa.
    scene_group_threshold: float = 0.6

    # Beat
    beat_sample_rate: int = 22_050

    # Vision (Claude — legacy)
    vision_sample_interval_sec: float = 2.0
    anthropic_api_key: str = Field(default="", validation_alias="ANTHROPIC_API_KEY")
    vision_model: str = "claude-haiku-4-5-20251001"

    # AI-1 — Gemini Vision (hiểu ngữ nghĩa clip)
    gemini_api_key: str = Field(default="", validation_alias="GEMINI_API_KEY")
    gemini_vision_model: str = "gemini-2.5-flash"
    vision_frames_per_clip: int = 3  # số frame gửi Gemini / clip (cost)

    # AI nền tảng LTT (app.lttstudios.com) — thay Gemini. Cửa chat giữ wire
    # OpenAI; model ltt-3.8 đọc được cả text + ảnh nên Vision không cần endpoint riêng.
    ltt_api_key: str = Field(default="", validation_alias="LTT_API_KEY")
    ltt_base_url: str = Field(
        default="https://app.lttstudios.com/api/v1", validation_alias="LTT_BASE_URL"
    )
    ltt_model: str = Field(default="ltt-3.8", validation_alias="LTT_MODEL")

    # AI-2 — Gemini text (gộp understandings → bản đồ video, Tầng 3) [FALLBACK LTT]
    gemini_text_model: str = "gemini-2.5-flash"
    # AI-3 — trần token OUTPUT cho kế hoạch edit. Phim dài (hàng trăm clip →
    # nhiều chương + nhiều bước, mỗi bước lặp đường dẫn dài) sinh JSON lớn; 4096
    # gây MAX_TOKENS → JSON bị cắt → 500. Trần cao chỉ là CAP (không bị tính tiền
    # nếu không sinh tới); gemini-2.5-flash hỗ trợ tới 65536.
    gemini_text_max_tokens: int = 16_384

    # Cache
    cache_dir: Path = Field(default_factory=lambda: Path.home() / ".directorai" / "cache")

    # Embeddings
    embeddings_model: str = "all-MiniLM-L6-v2"


_settings: Settings | None = None


def get_settings() -> Settings:
    """Return cached settings instance."""
    global _settings
    if _settings is None:
        _settings = Settings()
        _settings.cache_dir.mkdir(parents=True, exist_ok=True)
    return _settings
