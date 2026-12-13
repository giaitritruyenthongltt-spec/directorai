"""Phân tích cảnh quay — phân loại nội dung từng đoạn (shot) bằng AI CHẠY LOCAL.

Fusion đa-mô-thức, 0 token API:
  - CLIP zero-shot (sentence-transformers `clip-ViT-B-32`) đa-frame + softmax → loại nội dung
  - optical-flow motion (tái dùng scene_class) → cường độ (cao trào vs tĩnh)
  - quality (blur/exposure, tái dùng quality.py) → điểm chất lượng
  - [audio PANNs — bổ sung ở bước sau, slot `audio_tags` đã chừa]

Taxonomy (VN): kịch tính / võ thuật / bắn nhau / hài / diễn cơ bản.

Vì sao fusion (không chỉ CLIP-1-frame): validate trên clip Nerf thật cho thấy CLIP
1-frame separation YẾU (sims ~0.24-0.29, margin mỏng). → đa-frame TRUNG BÌNH embedding
+ softmax(temperature) tách rõ hơn; motion thấp ⇒ ép "diễn cơ bản" (đoạn tĩnh chắc chắn).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path

import cv2
import numpy as np

from directorai_context.logger import log
from directorai_context.modules.quality import score_frames
from directorai_context.modules.scene_class import _motion_score_flow

# ─── TAXONOMY 7-loại (audio-first) ───────────────────────────────────────
# Nhãn cuối có 7 loại. CLIP chỉ ĐOÁN HÌNH cho 6 loại nhìn-được (HÀI thuần audio);
# nhãn CUỐI do _fuse quyết theo CÔNG THỨC AUDIO-FIRST (audio = trọng tài, CLIP phụ).
# Prompt theo HÀNH ĐỘNG + tương phản → chống object-bias (thấy súng ≠ đang bắn).
CLIP_PROMPTS: dict[str, list[str]] = {
    "bắn nhau": [
        "people actively firing guns at each other, muzzle flash and bullets",
        "an intense firefight in progress, shooting",
    ],
    "nổ / cao trào": [
        "a huge explosion with a fireball and smoke",
        "intense dramatic visual effects, energy blast, slow motion impact",
    ],
    "cận chiến": [
        "two people fighting hand to hand, kicks and punches",
        "close-quarters melee combat, sword or staff fight",
    ],
    "giới thiệu vũ khí": [
        "toy nerf guns displayed on a table, a product review",
        "a person holding and showing a gun to the camera while talking",
    ],
    "hành động / di chuyển": [
        "a person running, chasing or moving quickly through a location",
        "dynamic camera following fast movement",
    ],
    "diễn / tĩnh": [
        "a person standing or talking calmly with no action",
        "a quiet establishing shot of scenery, no people moving",
    ],
}
ALL_LABELS = [*list(CLIP_PROMPTS.keys()), "hài"]

# CLIP sims thô ~0.2-0.3 → temperature NHỎ để softmax tách thành phân phối.
_SOFTMAX_TEMP = 0.01

# ─── Nhóm audio (AudioSet) — trọng tài của công thức ──────────────────────
_AUD_GUN = {"Gunshot, gunfire", "Machine gun", "Fusillade", "Cap gun"}
_AUD_EXPLOSION = {"Explosion", "Boom", "Eruption", "Burst, pop", "Artillery fire"}
_AUD_LAUGH = {"Laughter", "Giggle", "Chuckle, chortle", "Snicker", "Belly laugh", "Baby laughter"}
_AUD_MELEE = {"Smash, crash", "Whack, thwack", "Slap, smack", "Thump, thud", "Crack", "Breaking"}
_AUD_SPEECH = {"Speech", "Male speech, man speaking", "Female speech, woman speaking",
               "Conversation", "Narration, monologue"}
# Ngưỡng (tổng prob nhóm) — tinh chỉnh từ raw signals 15 cảnh Nerf thật.
_TH_LAUGH = 0.20
_TH_GUN = 0.15      # #96 bắn thật: Machine gun+Gunshot vượt; review (#0) chỉ Music → KHÔNG đạt
_TH_EXPLO = 0.20    # #36/#84/#144 nổ: Explosion/Boom vượt
_TH_MELEE = 0.15
_TH_SPEECH = 0.15
# Ngưỡng motion (optical-flow ~0-1)
_M_HIGH = 0.12      # > → có chuyển động đáng kể
_M_STILL = 0.05     # < → gần như tĩnh

_clip_model = None  # singleton (nạp 1 lần, ~0.6GB, GPU nếu có)
_text_emb = None
_labels: list[str] | None = None
_audio_model = None  # PANNs Cnn14 (~327MB), lazy

_clip_model = None  # singleton (nạp 1 lần, ~0.6GB, GPU nếu có)
_text_emb = None
_labels: list[str] | None = None
_audio_model = None  # PANNs Cnn14 (~327MB), lazy


def _get_clip():  # type: ignore[no-untyped-def]
    global _clip_model
    if _clip_model is None:
        import torch
        from sentence_transformers import SentenceTransformer

        # Sidecar CHỈ inference → tắt autograd TOÀN CỤC: chống tích lũy graph VRAM
        # khi chạy hàng trăm đoạn liên tiếp (nguyên nhân crash ~171/188 trước đó).
        torch.set_grad_enabled(False)
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        _clip_model = SentenceTransformer("clip-ViT-B-32", device=dev)
        log.info("shot_clip_loaded", device=dev)
    return _clip_model


def _get_text_emb():  # type: ignore[no-untyped-def]
    """Embedding text mỗi nhãn = TRUNG BÌNH các prompt ensemble (chuẩn-hoá)."""
    global _text_emb, _labels
    if _text_emb is None:
        import torch

        m = _get_clip()
        _labels = list(CLIP_PROMPTS.keys())
        embs = []
        for lbl in _labels:
            e = m.encode(CLIP_PROMPTS[lbl], convert_to_tensor=True, normalize_embeddings=True)
            embs.append(e.mean(dim=0))
        _text_emb = torch.nn.functional.normalize(torch.stack(embs), dim=1)
    return _text_emb, _labels


def _sample_frames(
    cap, fps: float, total: int, start_sec: float, dur_sec: float, n: int
) -> tuple[list[np.ndarray], list[np.ndarray]]:
    """Lấy n frame cách đều TRONG [start, start+dur] từ cap ĐÃ MỞ (tái dùng cho cả
    file — KHÔNG mở/đóng per-đoạn để tránh leak/crash native khi nhiều đoạn)."""
    f0 = round(start_sec * fps)
    f1 = round((start_sec + dur_sec) * fps) - 1
    f1 = min(f1, total - 1) if total > 0 else f1
    f1 = max(f1, f0)
    n = max(2, n)
    idxs = [f0 + round(i * (f1 - f0) / max(1, n - 1)) for i in range(n)]
    bgr: list[np.ndarray] = []
    gray: list[np.ndarray] = []
    for idx in idxs:
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, idx))
        ok, fr = cap.read()
        if not ok or fr is None:
            continue
        bgr.append(fr)
        gray.append(cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY))
    if not bgr:
        raise RuntimeError(f"Không đọc được frame trong đoạn @{start_sec:.1f}s")
    return bgr, gray


def _clip_label(frames_bgr: list[np.ndarray]) -> tuple[str, float, dict[str, float]]:
    """CLIP đa-frame: trung bình embedding ảnh → cos-sim taxonomy → softmax."""
    import torch
    from PIL import Image
    from sentence_transformers import util

    m = _get_clip()
    txt, labels = _get_text_emb()
    assert labels is not None
    pil = [Image.fromarray(cv2.cvtColor(f, cv2.COLOR_BGR2RGB)) for f in frames_bgr]
    imgs = m.encode(pil, convert_to_tensor=True, normalize_embeddings=True)
    img = torch.nn.functional.normalize(imgs.mean(dim=0, keepdim=True), dim=1)
    sims = util.cos_sim(img, txt)[0]
    probs = torch.softmax(sims / _SOFTMAX_TEMP, dim=0)
    top = int(probs.argmax())
    dist = {labels[i]: round(float(probs[i]), 3) for i in range(len(labels))}
    return labels[top], float(probs[top]), dist


def _get_audio():  # type: ignore[no-untyped-def]
    global _audio_model
    if _audio_model is None:
        import torch
        from panns_inference import AudioTagging

        torch.set_grad_enabled(False)  # inference-only → không tích lũy graph
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        _audio_model = AudioTagging(checkpoint_path=None, device=dev)
        log.info("shot_audio_loaded", device=dev)
    return _audio_model


_AUDIO_SR = 32000
_audio_cache: dict = {}  # {path: (mtime, ndarray)} — né trích lại audio mỗi chunk (chunking)


def _cached_full_audio(video_path: str):  # type: ignore[no-untyped-def]
    """Trích audio toàn-file, CACHE theo (path, mtime) → các chunk dùng lại (giữ
    last-1 để bound RAM). Tăng tốc rõ khi composite gọi nhiều lô cùng 1 nguồn."""
    import os

    try:
        mtime = os.path.getmtime(video_path)
    except OSError:
        mtime = 0.0
    hit = _audio_cache.get(video_path)
    if hit and hit[0] == mtime:
        return hit[1]
    audio = _extract_full_audio(video_path)
    _audio_cache.clear()  # giữ last-1 nguồn
    _audio_cache[video_path] = (mtime, audio)
    return audio


def _extract_full_audio(video_path: str):  # type: ignore[no-untyped-def]
    """Trích TOÀN BỘ audio file MỘT LẦN → 32kHz mono ndarray (tránh 188 lần spawn
    ffmpeg cho 188 đoạn → nhanh + ổn định hơn nhiều). Trả None nếu không có audio."""
    import os
    import subprocess
    import tempfile

    import librosa

    wav = os.path.join(tempfile.gettempdir(), f"directorai_full_{os.getpid()}.wav")
    try:
        r = subprocess.run(
            ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", video_path,
             "-ac", "1", "-ar", str(_AUDIO_SR), wav],
            capture_output=True,
        )
        if r.returncode != 0 or not os.path.exists(wav):
            return None
        a, _ = librosa.load(wav, sr=_AUDIO_SR, mono=True)
        return a
    except Exception as e:
        log.warning("shot_full_audio_err", err=str(e))
        return None
    finally:
        try:
            if os.path.exists(wav):
                os.remove(wav)
        except OSError:
            pass


# ─── TỈA PHẦN THỪA — phát hiện span hành-động (audio RMS + motion) ─────────
def _audio_active_span(audio_full, s: float, d: float, ratio: float = 0.12):  # type: ignore[no-untyped-def]
    """Trong [s, s+d] (giây): offset (đầu, cuối) nơi audio VƯỢT ngưỡng (= có tiếng).
    Cửa sổ 50ms RMS; ngưỡng = ratio x max. None nếu im hết → trả (0, d)."""
    import numpy as np

    if audio_full is None:
        return 0.0, d
    i0, i1 = int(s * _AUDIO_SR), int((s + d) * _AUDIO_SR)
    seg = audio_full[max(0, i0):i1]
    if seg.size < _AUDIO_SR * 0.1:
        return 0.0, d
    win = max(1, int(_AUDIO_SR * 0.05))
    n = seg.size // win
    if n < 2:
        return 0.0, d
    rms = np.sqrt(np.maximum(0, (seg[: n * win].reshape(n, win) ** 2).mean(axis=1)))
    mx = float(rms.max())
    if mx <= 1e-6:
        return 0.0, d
    active = np.where(rms >= ratio * mx)[0]
    if active.size == 0:
        return 0.0, d
    return float(active[0] * win / _AUDIO_SR), float((active[-1] + 1) * win / _AUDIO_SR)


def _motion_active_span(cap, fps: float, total: int, s: float, d: float, n: int = 14, ratio: float = 0.18):  # type: ignore[no-untyped-def]
    """Trong [s, s+d]: offset (đầu, cuối) nơi CHUYỂN ĐỘNG vượt ngưỡng (frame-diff).
    Lấy n khung rải đều; None/đứng-yên → trả (0, d)."""
    import numpy as np

    if d <= 0.3:
        return 0.0, d
    times = [s + d * (k / (n - 1)) for k in range(n)]
    diffs: list[float] = []
    prev = None
    for t in times:
        f = round(t * fps)
        if total > 0:
            f = min(f, total - 1)
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, f))
        ok, fr = cap.read()
        if not ok or fr is None:
            diffs.append(0.0)
            continue
        g = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
        diffs.append(float(cv2.absdiff(prev, g).mean()) if prev is not None and prev.shape == g.shape else 0.0)
        prev = g
    arr = np.array(diffs)
    mx = float(arr.max())
    if mx <= 1e-6:
        return 0.0, d
    active = np.where(arr >= ratio * mx)[0]
    if active.size == 0:
        return 0.0, d
    step = d / (n - 1)
    return float(active[0] * step), float(min(d, (active[-1] + 1) * step))


def trim_suggest(video_path: str, segments: list[dict], handle_sec: float = 0.27) -> dict:
    """TỈA PHẦN THỪA: mỗi segment {startSec, durationSec} (toạ độ NGUỒN) → tìm span
    hành-động (audio HOẶC motion) → in/out mới = span ± handle, chặn min 1s. Cắt đầu/đuôi
    CHẾT (im + đứng yên) → cú cắt N→N+1 tight. Trả {trims:[{in_sec,out_sec,head,tail}]}."""
    path = Path(video_path)
    if not path.exists():
        raise FileNotFoundError(video_path)
    audio_full = _cached_full_audio(str(path))
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"Không mở được media: {video_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    trims: list[dict] = []
    try:
        for seg in segments:
            s = float(seg.get("startSec", 0.0))
            d = float(seg.get("durationSec", 0.0))
            if d <= 1.2:  # quá ngắn → không tỉa
                trims.append({"in_sec": s, "out_sec": s + d, "head": 0.0, "tail": 0.0})
                continue
            a0, a1 = _audio_active_span(audio_full, s, d)
            m0, m1 = _motion_active_span(cap, fps, total, s, d)
            act_s = min(a0, m0)  # giữ từ khi BẤT KỲ kênh nào bắt đầu hoạt động
            act_e = max(a1, m1)
            new_in = max(s, s + act_s - handle_sec)
            new_out = min(s + d, s + act_e + handle_sec)
            if new_out - new_in < 1.0:  # chặn cụt
                new_in, new_out = s, s + d
            trims.append(
                {
                    "in_sec": round(new_in, 3),
                    "out_sec": round(new_out, 3),
                    "head": round(new_in - s, 3),
                    "tail": round((s + d) - new_out, 3),
                }
            )
    finally:
        cap.release()
    return {"trims": trims}


def _audio_tags_slice(
    audio_full, start_sec: float, dur_sec: float, top_k: int = 8
) -> list[tuple[str, float]]:
    """Cắt mảng audio toàn-file tại [start,dur] → PANNs → top tag (prob>0.1)."""
    import numpy as np
    from panns_inference import labels

    if audio_full is None:
        return []
    i0 = int(start_sec * _AUDIO_SR)
    i1 = int((start_sec + dur_sec) * _AUDIO_SR)
    seg = audio_full[max(0, i0):i1]
    if seg.size < _AUDIO_SR * 0.1:  # < 0.1s = gần như rỗng → bỏ
        return []
    # Clip NGẮN (< 1s) làm mel-spectrogram PANNs sụp 0-frame ("output too small") →
    # PAD bằng silence lên 1s. Im lặng prob thấp, KHÔNG thêm tag giả.
    if seg.size < _AUDIO_SR:
        seg = np.pad(seg, (0, _AUDIO_SR - seg.size), mode="constant")
    try:
        cw, _ = _get_audio().inference(seg[None, :])
        idx = np.argsort(cw[0])[::-1][:top_k]
        return [(labels[i], float(cw[0][i])) for i in idx if cw[0][i] > 0.1]
    except Exception as e:
        log.warning("shot_audio_err", err=str(e))
        return []


def _fuse(
    clip_lbl: str, clip_conf: float, motion: float, atags: list[tuple[str, float]]
) -> tuple[str, float]:
    """CÔNG THỨC AUDIO-FIRST (audio = trọng tài; CLIP phụ). Trị object-bias:
    KHÔNG gán 'bắn nhau' chỉ vì thấy súng — phải có TIẾNG SÚNG. Nổ tách khỏi bắn.
    Cầm-súng-nói → giới thiệu. Chạy/di-chuyển → hành động, không phải bắn."""
    g = lambda grp: sum(s for t, s in atags if t in grp)  # noqa: E731
    gun, explo, laugh, melee, speech = (
        g(_AUD_GUN), g(_AUD_EXPLOSION), g(_AUD_LAUGH), g(_AUD_MELEE), g(_AUD_SPEECH)
    )
    cf = lambda base, x: round(min(0.99, base + x), 3)  # noqa: E731

    # 1) Sự kiện audio xác nhận (mạnh nhất — CLIP không thấy được)
    if laugh >= _TH_LAUGH:
        return "hài", cf(0.55, laugh)
    if gun >= _TH_GUN:
        return "bắn nhau", cf(0.6, gun)  # đang BẮN thật (có tiếng súng)
    if explo >= _TH_EXPLO:
        return "nổ / cao trào", cf(0.55, explo)
    if melee >= _TH_MELEE and motion > _M_STILL:
        return "cận chiến", cf(0.5, melee)

    # 2) Cận chiến qua CLIP (tiếng va đập thường bị BGM át) + có chuyển động
    if clip_lbl == "cận chiến" and motion > _M_HIGH:
        return "cận chiến", round(clip_conf * 0.9, 3)

    # 3) Review/giới thiệu: đang NÓI + ít chuyển động (cầm súng/đồ giới thiệu)
    if speech >= _TH_SPEECH and motion < _M_HIGH:
        return "giới thiệu vũ khí", cf(0.5, speech)

    # 4) CLIP đoán 'bắn nhau'/'nổ' NHƯNG KHÔNG có audio xác nhận → KHÔNG tin
    #    (object-bias: thấy súng/VFX mà im tiếng). motion cao→di chuyển, thấp→giới thiệu.
    if clip_lbl in ("bắn nhau", "nổ / cao trào"):
        if motion > _M_HIGH:
            return "hành động / di chuyển", 0.5
        return "giới thiệu vũ khí", 0.45

    # 5) CLIP đoán loại nhìn-được khác → theo CLIP, hiệu chỉnh motion
    if clip_lbl == "hành động / di chuyển":
        return ("hành động / di chuyển" if motion > _M_STILL else "diễn / tĩnh"), round(clip_conf, 3)
    if clip_lbl == "giới thiệu vũ khí":
        return "giới thiệu vũ khí", round(clip_conf, 3)
    # diễn / tĩnh hoặc fallback theo motion
    if motion > _M_HIGH:
        return "hành động / di chuyển", 0.4
    return "diễn / tĩnh", round(clip_conf, 3)


@dataclass
class ShotAnalysis:
    index: int
    start_sec: float
    duration_sec: float
    label: str  # nhãn cuối (sau fusion)
    confidence: float
    motion: float  # 0-1 optical-flow
    quality: float  # 0-1 composite
    clip_label: str  # nhãn CLIP thô (trước fusion) — minh bạch
    clip_dist: dict[str, float] = field(default_factory=dict)
    audio_tags: list[str] = field(default_factory=list)  # slot PANNs
    source: str = "local"  # 'local' | 'gemini' (đoạn được escalate)

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def analyze_shot(
    cap,  # type: ignore[no-untyped-def]  # cv2.VideoCapture ĐÃ MỞ (tái dùng)
    fps: float,
    total: int,
    index: int,
    start_sec: float,
    dur_sec: float,
    sample: int = 4,
    use_audio: bool = True,
    audio_full=None,  # type: ignore[no-untyped-def]  # ndarray audio toàn-file (cắt per-đoạn)
) -> ShotAnalysis:
    bgr, gray = _sample_frames(cap, fps, total, start_sec, dur_sec, sample)
    clip_lbl, clip_conf, dist = _clip_label(bgr)
    motion = _motion_score_flow(gray)
    quality = score_frames(bgr).composite
    atags = _audio_tags_slice(audio_full, start_sec, dur_sec) if use_audio else []
    label, conf = _fuse(clip_lbl, clip_conf, motion, atags)
    return ShotAnalysis(
        index=index,
        start_sec=round(start_sec, 2),
        duration_sec=round(dur_sec, 2),
        label=label,
        confidence=conf,
        motion=round(motion, 4),
        quality=round(quality, 3),
        clip_label=clip_lbl,
        clip_dist=dist,
        audio_tags=[t for t, _ in atags[:4]],
    )


def _assess(shots: list[ShotAnalysis]) -> dict[str, object]:
    """Đánh giá tổng quan: phân bố loại + chất lượng + nhịp + cảnh báo + gợi ý."""
    n = len(shots)
    if n == 0:
        return {"shotCount": 0, "warnings": ["Không có đoạn nào để phân tích."]}
    from collections import Counter

    dist = Counter(s.label for s in shots)
    total_dur = sum(s.duration_sec for s in shots) or 1.0
    # phân bố theo THỜI LƯỢNG (sát thực hơn theo số đoạn)
    dur_by_label: dict[str, float] = {}
    for s in shots:
        dur_by_label[s.label] = dur_by_label.get(s.label, 0.0) + s.duration_sec
    pct = {k: round(v / total_dur * 100, 1) for k, v in dur_by_label.items()}
    avg_q = round(sum(s.quality for s in shots) / n, 3)
    low_q = [s.index for s in shots if s.quality < 0.4]
    # Nhóm cao-trào (action) vs filler theo taxonomy 7-loại.
    _CLIMAX = ("bắn nhau", "nổ / cao trào", "cận chiến", "hành động / di chuyển")
    _FILLER = ("diễn / tĩnh", "giới thiệu vũ khí")
    filler_pct = sum(pct.get(k, 0.0) for k in _FILLER)
    climax_pct = sum(pct.get(k, 0.0) for k in _CLIMAX)

    warnings: list[str] = []
    if filler_pct > 55:
        warnings.append(
            f"Nhiều đoạn tĩnh/giới-thiệu ({filler_pct:.0f}% thời lượng) — thiếu cao trào, dễ lê thê."
        )
    if climax_pct < 25:
        warnings.append(f"Cao trào ít ({climax_pct:.0f}%) — phim thiếu điểm nhấn hành động.")
    if low_q:
        warnings.append(
            f"{len(low_q)} đoạn chất lượng thấp (mờ/tối/rung): #{', #'.join(map(str, low_q[:8]))}."
        )
    # mở màn: 3 đoạn đầu có cao trào không?
    opener = [s.label for s in shots[:3]]
    if not any(lbl in _CLIMAX for lbl in opener):
        warnings.append("Mở màn yếu — 3 đoạn đầu không có hành động/cao trào để hút người xem.")

    return {
        "shotCount": n,
        "totalDurationSec": round(total_dur, 1),
        "distributionPct": pct,
        "distributionCount": dict(dist),
        "avgQuality": avg_q,
        "climaxPct": round(climax_pct, 1),
        "fillerPct": round(filler_pct, 1),
        "lowQualityShots": low_q,
        "warnings": warnings or ["Nhịp và chất lượng ở mức ổn — không phát hiện vấn đề lớn."],
    }


# ─── Escalation Gemini cho đoạn confidence THẤP (ca khó) ──────────────────
_ESCALATE_THRESHOLD = 0.62  # conf < → "khó" → hỏi Gemini Vision (bắt cả đoạn fight conf ~0.57)
_ESCALATE_MAX = 200  # cap tổng số đoạn escalate (bound chi phí cho video bất thường)
_GEMINI_BATCH = 12  # số ảnh / 1 Gemini call — nhỏ hơn 24 để attention bớt loãng, vẫn rẻ
_GEMINI_PROMPT = """Bạn là editor phim hành động Nerf (súng đồ chơi bắn đạn xốp). Tôi gửi MỖI
cảnh gồm 1 dòng mô tả ÂM THANH phát hiện được + 1 khung hình đỉnh-chuyển-động, đúng thứ tự.
DÙNG CẢ âm thanh LẪN hình để phân loại MỖI cảnh vào ĐÚNG MỘT loại:
- "bắn nhau": đang BẮN súng (tiếng súng/đạn, đầu nòng, đạn bay) — nhiều người đấu súng
- "nổ / cao trào": tiếng nổ, trúng đích lớn, hiệu ứng/độ căng đỉnh điểm
- "cận chiến": đánh tay đôi, va đập gần, giằng co
- "giới thiệu vũ khí": cầm/khoe súng, ĐANG NÓI — KHÔNG có tiếng bắn
- "hành động / di chuyển": chạy, rượt, di chuyển nhanh — KHÔNG bắn/đánh
- "diễn / tĩnh": đứng/nói yên, cảnh nền, không hành động
- "hài": RÕ RÀNG vui/cười/té ngã hài/biểu cảm tấu hài — và KHÔNG đang bắn-nhau (nếu vừa bắn vừa
  vui thì ưu tiên "bắn nhau"; "hài" chỉ khi yếu tố hài là CHÍNH)
QUY TẮC ưu tiên: tiếng súng/đạn → "bắn nhau"; tiếng nổ → "nổ / cao trào"; chỉ tiếng nói + cầm
súng mà KHÔNG bắn → "giới thiệu vũ khí" (ĐỪNG nhầm cầm súng = bắn nhau).

VÍ DỤ (few-shot):
- audio "tiếng súng, hò hét" + khung 2 người chĩa bắn → "bắn nhau"
- audio "giọng nói" + khung 1 người cầm súng chỉ trỏ → "giới thiệu vũ khí"
- audio "tiếng nổ lớn" + khung cầu lửa → "nổ / cao trào"
- audio "cười lớn" + khung té ngã hài hước → "hài"
- audio "im lặng" + khung đứng nói chuyện → "diễn / tĩnh"

Trả JSON đúng schema (không thêm chữ ngoài JSON), labels theo ĐÚNG thứ tự cảnh, mỗi nhãn
PHẢI nằm trong danh sách trên: { "labels": ["...", "..."] }"""


def _action_frame_jpeg(cap, fps: float, total: int, start: float, dur: float, width: int = 384):  # type: ignore[no-untyped-def]
    """Trích khung ĐỈNH CHUYỂN-ĐỘNG trong đoạn (thay vì khung giữa naive): lấy 3 khung
    rải đều, chọn khung có khác-biệt (frame-diff) lớn nhất với khung trước → bắt đúng
    khoảnh khắc hành động. 0 thêm chi phí API. Fallback khung giữa. → JPEG bytes."""
    cands = [start + dur * r for r in (0.3, 0.5, 0.7)] if dur > 0.4 else [start + dur / 2.0]
    best_fr = None
    best_score = -1.0
    prev_gray = None
    for sec in cands:
        f = round(sec * fps)
        if total > 0:
            f = min(f, total - 1)
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, f))
        ok, fr = cap.read()
        if not ok or fr is None:
            continue
        g = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
        if prev_gray is not None and prev_gray.shape == g.shape:
            score = float(cv2.absdiff(prev_gray, g).mean())
        else:
            score = 0.0
        prev_gray = g
        if best_fr is None or score > best_score:
            best_fr, best_score = fr, score
    if best_fr is None:
        return None
    h, w = best_fr.shape[:2]
    if w > width and w > 0:
        best_fr = cv2.resize(
            best_fr, (width, max(1, round(h * width / w))), interpolation=cv2.INTER_AREA
        )
    ok2, buf = cv2.imencode(".jpg", best_fr, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return buf.tobytes() if ok2 else None


def _parse_shot_labels(raw_text: str) -> list[str]:
    """Parse JSON {labels:[...]} từ raw text của LLM (chống bọc ```json```)."""
    import json

    text = (raw_text or "").strip()
    if not text:
        raise RuntimeError("LLM trả về rỗng khi phân loại cảnh")
    if text.startswith("```"):
        text = text.strip("`")
        if text[:4].lower() == "json":
            text = text[4:]
        text = text.strip()
    parsed = json.loads(text)
    labels = parsed.get("labels") if isinstance(parsed, dict) else None
    if not isinstance(labels, list):
        raise RuntimeError("LLM thiếu mảng 'labels'")
    return [str(x) for x in labels]


def _gemini_classify(items: list[dict], model: str, api_key: str) -> list[str]:
    """items=[{jpeg, audio}] → gửi xen kẽ (text âm-thanh + ảnh) MỖI cảnh → list nhãn.
    Ưu tiên LTT, fallback Gemini. Cho mô hình biết audio (nó không nghe được)."""
    import base64

    from directorai_context.modules.llt_gateway import is_configured as _ltt_ready
    from directorai_context.modules.llt_gateway import image_part, llt_parts, text_part

    if not (_ltt_ready() or api_key):
        raise RuntimeError("Không có LTT_API_KEY / GEMINI_API_KEY để phân loại cảnh")

    # Dựng parts OpenAI (text + ảnh xen kẽ).
    parts: list[dict] = [text_part(_GEMINI_PROMPT)]
    for i, it in enumerate(items):
        hint = it.get("audio") or "không rõ"
        parts.append(text_part(f"Cảnh {i + 1} — âm thanh: {hint}"))
        parts.append(image_part(base64.b64encode(it["jpeg"]).decode("ascii")))

    raw = llt_parts(
        parts,
        gemini_fallback=lambda: _gemini_classify_raw(items, model, api_key),
    )
    return _parse_shot_labels(raw)


def _gemini_classify_raw(items: list[dict], model: str, api_key: str) -> str:
    """Gọi Gemini Vision trả raw text (fallback khi LTT lỗi / thiếu key)."""
    import base64

    import httpx

    if not api_key:
        raise RuntimeError("Gemini fallback không khả dụng (thiếu GEMINI_API_KEY)")
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{model}:generateContent?key={api_key}"
    )
    parts: list[dict] = [{"text": _GEMINI_PROMPT}]
    for i, it in enumerate(items):
        hint = it.get("audio") or "không rõ"
        parts.append({"text": f"Cảnh {i + 1} — âm thanh: {hint}"})
        parts.append(
            {
                "inline_data": {
                    "mime_type": "image/jpeg",
                    "data": base64.b64encode(it["jpeg"]).decode("ascii"),
                }
            }
        )
    body = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 8192,
            "responseMimeType": "application/json",
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    with httpx.Client(timeout=90.0) as client:
        resp = client.post(url, json=body)
    if resp.status_code != 200:
        raise RuntimeError(f"Gemini HTTP {resp.status_code}: {resp.text[:200]}")
    cand = (resp.json().get("candidates") or [{}])[0]
    return (cand.get("content", {}).get("parts", [{}]) or [{}])[0].get("text", "")


def _gemini_apply(cap, fps: float, total: int, targets: list) -> int:  # type: ignore[no-untyped-def]
    """Gửi `targets` (list ShotAnalysis) lên Gemini theo lô (frame đỉnh-motion + audio context),
    ghi đè label cho đoạn Gemini phán hợp lệ. Trả số đoạn được sửa. Lô lỗi → giữ nhãn local."""
    from directorai_context.config import get_settings

    cfg = get_settings()
    if not cfg.gemini_api_key:
        log.info("shot_gemini_skip", reason="no GEMINI_API_KEY")
        return 0
    items: list[dict] = []
    kept = []
    for s in targets:
        jpg = _action_frame_jpeg(cap, fps, total, s.start_sec, s.duration_sec)
        if jpg:
            items.append({"jpeg": jpg, "audio": ", ".join(s.audio_tags) if s.audio_tags else ""})
            kept.append(s)
    if not items:
        return 0
    valid = set(ALL_LABELS)
    fixed = 0
    for b in range(0, len(items), _GEMINI_BATCH):
        bi = items[b : b + _GEMINI_BATCH]
        bk = kept[b : b + _GEMINI_BATCH]
        try:
            labels = _gemini_classify(bi, cfg.gemini_vision_model, cfg.gemini_api_key)
        except Exception as e:
            log.warning("shot_gemini_fail", err=str(e), batch=b)
            continue
        for s, lab in zip(bk, labels, strict=False):
            lab = (lab or "").strip()
            if lab in valid:
                s.label = lab
                s.confidence = 0.9
                s.source = "gemini"
                fixed += 1
    return fixed


def _gemini_escalate(cap, fps: float, total: int, shots: list) -> None:  # type: ignore[no-untyped-def]
    """Mode 'escalate': CHỈ đoạn confidence < ngưỡng (ca khó) → Gemini. Rẻ nhất nhưng BỎ SÓT
    đoạn CLIP tự-tin-sai. Giữ cho ai cần tiết kiệm tuyệt đối."""
    low = sorted(
        (s for s in shots if s.confidence < _ESCALATE_THRESHOLD), key=lambda s: s.confidence
    )[:_ESCALATE_MAX]
    if not low:
        return
    fixed = _gemini_apply(cap, fps, total, low)
    log.info("shot_gemini_done", mode="escalate", escalated=len(low), applied=fixed)


def _gemini_full(cap, fps: float, total: int, shots: list) -> None:  # type: ignore[no-untyped-def]
    """Mode 'full': gửi TẤT CẢ đoạn lên Gemini (frame đỉnh-motion + audio context) → sửa
    triệt để cả đoạn CLIP tự-tin-sai (gốc bệnh over-grouping). Chi phí ~500đ/188 clip."""
    fixed = _gemini_apply(cap, fps, total, list(shots))
    log.info("shot_gemini_done", mode="full", sent=len(shots), applied=fixed)


def analyze_shots(
    video_path: str,
    segments: list[dict],
    sample: int = 4,
    use_audio: bool = True,
    use_gemini: bool = False,
    gemini_mode: str = "",
) -> dict[str, object]:
    """Phân loại + đánh giá danh sách đoạn. segments = [{startSec, durationSec}, ...].
    gemini_mode: 'off' | 'escalate' (chỉ ca khó, rẻ nhất) | 'full' (cả 188, chuẩn nhất ~500đ).
    use_gemini=True (cũ) ⇒ 'escalate' nếu gemini_mode trống (tương thích ngược)."""
    mode = (gemini_mode or ("escalate" if use_gemini else "off")).strip().lower()
    path = Path(video_path)
    if not path.exists():
        raise FileNotFoundError(f"Media not found: {video_path}")
    # Full/escalate đều cần audio_tags (làm context cho Gemini) → bật audio nếu dùng Gemini.
    need_audio = use_audio or mode in ("escalate", "full")
    # Trích audio TOÀN FILE (cache theo path+mtime → các chunk dùng lại, không trích lại).
    audio_full = _cached_full_audio(str(path)) if need_audio else None
    # Mở VideoCapture 1 LẦN cho cả file (tái dùng — KHÔNG mở/đóng per-đoạn).
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise RuntimeError(f"Không mở được media: {video_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    shots: list[ShotAnalysis] = []
    try:
        for i, seg in enumerate(segments):
            start = float(seg.get("startSec", 0.0))
            dur = float(seg.get("durationSec", 0.0))
            if dur <= 0:
                continue
            try:
                shots.append(
                    analyze_shot(cap, fps, total, i, start, dur, sample, need_audio, audio_full)
                )
            except Exception as e:  # 1 đoạn lỗi không chặn cả batch
                log.warning("shot_analyze_err", index=i, err=str(e))
            # Giải phóng VRAM định kỳ (nhiều đoạn liên tục → tránh tích lũy).
            if (i + 1) % 10 == 0:
                try:
                    import torch

                    if torch.cuda.is_available():
                        torch.cuda.empty_cache()
                except Exception:
                    pass
        # GEMINI: 'full' → gửi cả 188 (sửa cả CLIP tự-tin-sai, chuẩn nhất);
        # 'escalate' → chỉ ca khó (rẻ nhất). Lô lỗi giữ nhãn local.
        if mode == "full":
            _gemini_full(cap, fps, total, shots)
        elif mode == "escalate":
            _gemini_escalate(cap, fps, total, shots)
    finally:
        cap.release()
    log.info(
        "shots_analyzed",
        count=len(shots),
        total=len(segments),
        gemini_mode=mode,
        gemini=sum(1 for s in shots if s.source == "gemini"),
    )
    return {
        "videoPath": str(path),
        "shots": [s.to_dict() for s in shots],
        "assessment": _assess(shots),
    }
