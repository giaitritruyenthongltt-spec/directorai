"""Sprint F.1 — Color analyzer.

Extract dominant colors + brightness / saturation / mood per clip frame.
Lightweight (k-means on a downsampled HSV image), no ML model required.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class DominantColor:
    """One cluster from the dominant-color extraction."""

    r: int
    g: int
    b: int
    fraction: float  # 0-1 share of pixels


@dataclass(frozen=True)
class ColorAnalysis:
    """All color stats for a single frame (or averaged across frames)."""

    dominants: list[DominantColor]
    brightness: float  # 0-1 average V channel
    saturation: float  # 0-1 average S channel
    contrast: float  # 0-1 std-dev of V
    warmth: float  # -1 (cool/blue) … 1 (warm/red) — WB đo từ vùng trung tính
    tint: float  # -1 (green) … 1 (magenta) — trục ám xanh-lá/hồng (đèn/thời tiết)
    shadow: float  # 0-1 percentile 10 kênh V — vùng TỐI (cho shadows)
    highlight: float  # 0-1 percentile 90 kênh V — vùng SÁNG (cho highlights)
    black: float  # 0-1 percentile 2 kênh V — ĐIỂM ĐEN (cho blacks, căng dải)
    white: float  # 0-1 percentile 98 kênh V — ĐIỂM TRẮNG (cho whites, căng dải)
    mood: str  # 'warm' | 'cool' | 'neutral' | 'dark' | 'bright'

    def to_dict(self) -> dict[str, object]:
        out = asdict(self)
        out["dominants"] = [asdict(d) for d in self.dominants]
        return out


def _kmeans_dominants(image_bgr: np.ndarray, k: int = 5) -> list[DominantColor]:
    """Downsample then k-means in BGR space — fast on small images."""
    # Resize for speed — 96px max
    h, w = image_bgr.shape[:2]
    scale = 96.0 / max(h, w)
    if scale < 1.0:
        image_bgr = cv2.resize(
            image_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA
        )
    flat = image_bgr.reshape(-1, 3).astype(np.float32)
    if len(flat) < k:
        k = max(1, len(flat))
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 10, 1.0)
    _, labels, centers = cv2.kmeans(
        flat, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS
    )
    counts = np.bincount(labels.flatten(), minlength=k)
    total = counts.sum()
    dominants: list[DominantColor] = []
    for i in range(k):
        b, g, r = centers[i]
        dominants.append(
            DominantColor(
                r=round(r),
                g=round(g),
                b=round(b),
                fraction=float(counts[i] / total) if total > 0 else 0.0,
            )
        )
    dominants.sort(key=lambda d: d.fraction, reverse=True)
    return dominants


def _classify_mood(brightness: float, saturation: float, warmth: float) -> str:
    """Coarse mood bucket from the 3 axes."""
    if brightness < 0.20:
        return "dark"
    if brightness > 0.80 and saturation < 0.20:
        return "bright"
    if warmth > 0.20:
        return "warm"
    if warmth < -0.20:
        return "cool"
    return "neutral"


def analyze_frame_color(image_bgr: np.ndarray) -> ColorAnalysis:
    """Full color stats for one frame."""
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise ValueError("analyze_frame_color expects a 3-channel BGR image")

    hsv = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2HSV)
    v = hsv[:, :, 2].astype(np.float32) / 255.0
    s = hsv[:, :, 1].astype(np.float32) / 255.0

    brightness = float(v.mean())
    saturation = float(s.mean())
    contrast = float(v.std())
    # A1 — percentile vùng tối/sáng + điểm đen/trắng (bền outlier hơn min/max).
    shadow = float(np.percentile(v, 10))
    highlight = float(np.percentile(v, 90))
    black = float(np.percentile(v, 2))
    white = float(np.percentile(v, 98))

    # A2 — White-balance đo từ VÙNG TRUNG TÍNH (pixel bão-hoà thấp, không quá tối/sáng)
    # → không bị da/trời/vật thể màu kéo lệch. Không đủ pixel trung tính → fallback cả khung.
    bch = image_bgr[:, :, 0].astype(np.float32)
    gch = image_bgr[:, :, 1].astype(np.float32)
    rch = image_bgr[:, :, 2].astype(np.float32)
    neutral = (s < 0.20) & (v > 0.15) & (v < 0.95)
    if float(neutral.mean()) > 0.02:
        r_m = float(rch[neutral].mean())
        g_m = float(gch[neutral].mean())
        b_m = float(bch[neutral].mean())
    else:
        r_m, g_m, b_m = float(rch.mean()), float(gch.mean()), float(bch.mean())
    warmth = max(-1.0, min(1.0, (r_m - b_m) / 255.0))
    # Tint: green (đèn huỳnh quang) vs magenta. G nhiều → âm (green); R+B nhiều → dương.
    tint = max(-1.0, min(1.0, ((r_m + b_m) / 2.0 - g_m) / 255.0))

    dominants = _kmeans_dominants(image_bgr, k=5)
    mood = _classify_mood(brightness, saturation, warmth)
    return ColorAnalysis(
        dominants=dominants,
        brightness=brightness,
        saturation=saturation,
        contrast=contrast,
        warmth=warmth,
        tint=tint,
        shadow=shadow,
        highlight=highlight,
        black=black,
        white=white,
        mood=mood,
    )


def _robust_center(vals: list[float]) -> float:
    """Trimmed-mean: loại frame outlier bằng MAD rồi lấy MEAN của phần còn lại.

    Bền hơn mean thuần khi 1-2 frame bất thường (flash sáng, cắt cảnh đen) NHƯNG vẫn
    GIỮ tính trung-bình cho nội dung bimodal hợp lệ (vd clip nửa ấm nửa lạnh → cast
    trung bình, không nhảy về 1 cực như median). Với <=2 mẫu / độ tản ~0 → mean thuần.
    """
    arr = np.asarray(vals, dtype=np.float64)
    if arr.size == 0:
        return 0.0
    if arr.size <= 2:
        return float(arr.mean())
    med = float(np.median(arr))
    mad = float(np.median(np.abs(arr - med)))
    if mad <= 1e-9:  # không đủ tản để phát hiện outlier → mean thuần (giữ blend bimodal)
        return float(arr.mean())
    keep = arr[np.abs(arr - med) <= 3.5 * mad]
    return float(keep.mean()) if keep.size else float(arr.mean())


def analyze_clip_color(frames_bgr: list[np.ndarray]) -> ColorAnalysis:
    """Average color stats across a list of sampled frames.

    Dominant clusters are re-run on a stack of frames concatenated
    horizontally so the k-means sees the whole clip's color distribution
    (not just the first frame).
    """
    if not frames_bgr:
        raise ValueError("frames_bgr must be non-empty")
    # Normalise sizes — resize each to 96 wide so concatenation is cheap
    resized: list[np.ndarray] = []
    for f in frames_bgr:
        h, w = f.shape[:2]
        scale = 96.0 / w
        if scale < 1.0:
            resized.append(
                cv2.resize(f, (96, int(h * scale)), interpolation=cv2.INTER_AREA)
            )
        else:
            resized.append(f)
    # Match heights for concatenation
    min_h = min(f.shape[0] for f in resized)
    cropped = [f[:min_h, :, :] for f in resized]
    stacked = np.hstack(cropped)

    per_frame_stats = [analyze_frame_color(f) for f in frames_bgr]
    # HM-6 — gộp bằng MEDIAN + loại frame outlier (MAD) thay vì MEAN: 1 frame flash/chớp
    # đen không còn kéo lệch "đại diện" của cả clip → recipe cân màu ổn định hơn.
    brightness = _robust_center([s.brightness for s in per_frame_stats])
    saturation = _robust_center([s.saturation for s in per_frame_stats])
    contrast = _robust_center([s.contrast for s in per_frame_stats])
    warmth = _robust_center([s.warmth for s in per_frame_stats])
    tint = _robust_center([s.tint for s in per_frame_stats])
    shadow = _robust_center([s.shadow for s in per_frame_stats])
    highlight = _robust_center([s.highlight for s in per_frame_stats])
    black = _robust_center([s.black for s in per_frame_stats])
    white = _robust_center([s.white for s in per_frame_stats])
    mood = _classify_mood(brightness, saturation, warmth)

    return ColorAnalysis(
        dominants=_kmeans_dominants(stacked, k=5),
        brightness=brightness,
        saturation=saturation,
        contrast=contrast,
        warmth=warmth,
        tint=tint,
        shadow=shadow,
        highlight=highlight,
        black=black,
        white=white,
        mood=mood,
    )
