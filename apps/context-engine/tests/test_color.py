"""Sprint F.1 — Color analyzer tests using synthetic frames."""

from __future__ import annotations

import numpy as np
import pytest

from directorai_context.modules.color import (
    analyze_clip_color,
    analyze_frame_color,
)


def _solid(r: int, g: int, b: int, size: int = 200) -> np.ndarray:
    """Solid BGR image (OpenCV order)."""
    img = np.zeros((size, size, 3), dtype=np.uint8)
    img[:, :, 0] = b
    img[:, :, 1] = g
    img[:, :, 2] = r
    return img


def test_solid_red_classified_warm() -> None:
    result = analyze_frame_color(_solid(220, 30, 30))
    assert result.warmth > 0.3
    assert result.mood in ("warm", "bright")
    # Dominant should be ~red
    top = result.dominants[0]
    assert top.r > 150
    assert top.b < 100


def test_solid_blue_classified_cool() -> None:
    result = analyze_frame_color(_solid(20, 20, 200))
    assert result.warmth < -0.3
    assert result.mood == "cool"
    top = result.dominants[0]
    assert top.b > 150
    assert top.r < 100


def test_dark_image_mood() -> None:
    result = analyze_frame_color(_solid(15, 15, 15))
    assert result.brightness < 0.10
    assert result.mood == "dark"


def test_bright_white_image_mood() -> None:
    result = analyze_frame_color(_solid(250, 250, 250))
    assert result.brightness > 0.90
    assert result.saturation < 0.10
    assert result.mood == "bright"


def test_neutral_grey() -> None:
    result = analyze_frame_color(_solid(128, 128, 128))
    assert abs(result.warmth) < 0.1
    assert abs(result.tint) < 0.05  # xám trung tính → tint ~0
    assert result.mood == "neutral"


def test_shadow_highlight_percentiles() -> None:
    # Nửa tối / nửa sáng → shadow (p10) thấp, highlight (p90) cao.
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    img[:, :50] = 20
    img[:, 50:] = 235
    r = analyze_frame_color(img)
    assert r.shadow < 0.2
    assert r.highlight > 0.8
    assert r.black < 0.15  # điểm đen (p2)
    assert r.white > 0.85  # điểm trắng (p98)


def test_neutral_wb_ignores_small_saturated_patch() -> None:
    # WB đo từ VÙNG TRUNG TÍNH: nền xám lớn + đốm đỏ nhỏ → KHÔNG bị kéo ấm (A2).
    img = np.full((100, 100, 3), 128, dtype=np.uint8)  # xám trung tính
    img[:10, :10] = (0, 0, 255)  # đốm đỏ nhỏ (BGR)
    r = analyze_frame_color(img)
    assert abs(r.warmth) < 0.1  # vùng trung tính lấn át → không ấm giả


def test_green_cast_tint_negative() -> None:
    # Ám xanh-lá (G trội) → tint âm.
    result = analyze_frame_color(_solid(60, 200, 60))
    assert result.tint < -0.2


def test_magenta_cast_tint_positive() -> None:
    # Ám hồng/tím (R+B trội, G thấp) → tint dương.
    result = analyze_frame_color(_solid(200, 40, 200))
    assert result.tint > 0.2


def test_dominant_fractions_sum_to_one() -> None:
    img = _solid(120, 80, 200)
    result = analyze_frame_color(img)
    total = sum(d.fraction for d in result.dominants)
    assert abs(total - 1.0) < 1e-3


def test_dominants_sorted_desc() -> None:
    img = _solid(100, 100, 100)
    result = analyze_frame_color(img)
    fractions = [d.fraction for d in result.dominants]
    assert fractions == sorted(fractions, reverse=True)


def test_rejects_grayscale() -> None:
    with pytest.raises(ValueError):
        analyze_frame_color(np.zeros((10, 10), dtype=np.uint8))


def test_clip_average_combines_frames() -> None:
    frames = [_solid(255, 0, 0), _solid(0, 0, 255)]
    result = analyze_clip_color(frames)
    # Average of pure red + pure blue → near-zero warmth
    assert abs(result.warmth) < 0.3


def test_empty_frames_list_raises() -> None:
    with pytest.raises(ValueError):
        analyze_clip_color([])


def test_to_dict_serializable() -> None:
    import json

    result = analyze_frame_color(_solid(100, 150, 200))
    payload = json.dumps(result.to_dict())
    assert "dominants" in payload
    assert "mood" in payload


def test_per_segment_in_out_range(tmp_path) -> None:  # type: ignore[no-untyped-def]
    """1 file, 2 mảnh khác màu: đo theo in/out phải ra màu THẬT của từng mảnh
    (không phải màu trung bình cả file). Chứng minh fix 'khớp shot cho file cắt mảnh'."""
    import cv2
    import numpy as np

    from directorai_context.modules.color_analyze import analyze_clip_path

    path = str(tmp_path / "clip.avi")
    fps = 10.0
    w = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"MJPG"), fps, (64, 64))
    if not w.isOpened():
        import pytest

        pytest.skip("VideoWriter MJPG không khả dụng")
    # 0.0–1.0s: ĐỎ (ấm) ; 1.0–2.0s: XANH DƯƠNG (lạnh)
    for _ in range(10):
        w.write(_solid(220, 30, 30, size=64))
    for _ in range(10):
        w.write(_solid(30, 30, 220, size=64))
    w.release()

    warm_seg = analyze_clip_path(path, sample_count=5, in_sec=0.0, out_sec=0.9)
    cool_seg = analyze_clip_path(path, sample_count=5, in_sec=1.0, out_sec=1.9)
    assert float(warm_seg["warmth"]) > 0.2, warm_seg["warmth"]  # mảnh đầu ấm
    assert float(cool_seg["warmth"]) < -0.2, cool_seg["warmth"]  # mảnh sau lạnh
    # đo cả file → trung hoà, KHÁC hẳn từng mảnh (đây là điểm bản cũ sai)
    whole = analyze_clip_path(path, sample_count=5)
    assert abs(float(whole["warmth"])) < float(warm_seg["warmth"])
