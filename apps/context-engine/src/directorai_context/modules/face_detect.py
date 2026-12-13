"""Dò mặt người per-segment (OpenCV DNN — YuNet) cho tính năng làm mịn da Beauty Box.

Lấy mẫu vài frame trong đoạn [in,out] → FaceDetectorYN → diện tích mặt LỚN NHẤT /
diện tích khung (%). Dùng để quyết clip nào 'cận cảnh mặt' đủ lớn để chạy Beauty Box
(mịn mặt nền nhỏ vô nghĩa). Model onnx ~230KB đặt tại directorai_context/models/.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

from directorai_context.logger import log

_DETECTOR = None
_MODEL_PATH = (
    Path(__file__).resolve().parents[1] / "models" / "face_detection_yunet_2023mar.onnx"
)


def _install_root() -> Path:
    env = os.environ.get("DIRECTORAI_HOME")
    if env and Path(env).is_dir():
        return Path(env)
    return Path(__file__).resolve().parents[5]


def _ffbin(name: str) -> str:
    """ffmpeg/ffprobe: ưu tiên vendor/ffmpeg (decode MỌI codec, tránh giới hạn của
    cv2.VideoCapture khiến 'không tìm được mặt' trên máy có codec lạ), rồi PATH."""
    cand = _install_root() / "vendor" / "ffmpeg" / f"{name}.exe"
    return str(cand) if cand.is_file() else name


def _get_detector(input_size: tuple[int, int], score: float = 0.5):
    """Nạp YuNet 1 lần (singleton) + cập nhật input size + SCORE mỗi lần gọi (fix bug
    cũ: singleton giữ score của lần tạo đầu -> đổi ngưỡng không có tác dụng)."""
    global _DETECTOR
    import cv2

    if _DETECTOR is None:
        if not _MODEL_PATH.exists():
            raise FileNotFoundError(f"YuNet model missing: {_MODEL_PATH}")
        _DETECTOR = cv2.FaceDetectorYN.create(str(_MODEL_PATH), "", input_size, score, 0.3, 50)
    _DETECTOR.setInputSize(input_size)
    try:
        _DETECTOR.setScoreThreshold(score)
    except Exception:  # noqa: BLE001
        pass
    return _DETECTOR


def _probe_duration(path: str) -> float:
    try:
        out = subprocess.run(
            [_ffbin("ffprobe"), "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", path],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
        )
        return float((out.stdout or "0").strip() or 0.0)
    except Exception:  # noqa: BLE001
        return 0.0


def detect_faces_in_range(
    media_path: str,
    in_sec: float | None = None,
    out_sec: float | None = None,
    sample_count: int = 9,
    score: float = 0.5,
) -> dict[str, object]:
    """Trả {has_face, frames_with_face, face_count, max_face_area_pct, sampled, decode_ok}.

    TÁCH FRAME BẰNG FFMPEG (vendor) — KHÔNG dùng cv2.VideoCapture (giới hạn codec ->
    'không tìm được mặt' trên máy có codec lạ). 9 mẫu đều trong [in,out], hạ ≤960px,
    YuNet score 0.5 -> bắt cả mặt mờ/góc lạ/hóa trang (đúng nội dung hành động).
    decode_ok=False khi ffmpeg KHÔNG tách được frame -> báo RÕ 'hỏng decode' thay vì
    lặng lẽ coi là 'không có mặt'.
    """
    path = Path(media_path)
    if not path.exists():
        raise FileNotFoundError(f"Media not found: {media_path}")
    import cv2

    if in_sec is not None and out_sec is not None and float(out_sec) > float(in_sec):
        start, dur = float(in_sec), float(out_sec) - float(in_sec)
    else:
        start, dur = 0.0, _probe_duration(str(path))
    n = max(3, int(sample_count))

    tmp = Path(tempfile.gettempdir()) / "dai_faces" / f"{os.getpid()}_{abs(hash(media_path)) % 1_000_000}"
    try:
        tmp.mkdir(parents=True, exist_ok=True)
        # ~n frame đều trong đoạn, hạ ≤960px (đủ cho YuNet, nhanh). fps=n/dur -> n mẫu.
        vf = "scale='min(960,iw)':-2"
        if dur > 0.04:
            vf = f"fps={n}/{dur:.4f}," + vf
        cmd = [_ffbin("ffmpeg"), "-y", "-ss", f"{start:.4f}", "-i", str(path)]
        if dur > 0.04:
            cmd += ["-t", f"{dur:.4f}"]
        cmd += ["-vf", vf, "-frames:v", str(n), str(tmp / "f%03d.png")]
        r = subprocess.run(cmd, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=120)
        frames = sorted(tmp.glob("*.png"))
        if not frames:
            log.warning("face_detect_decode_fail", rc=r.returncode, path=str(path))
            return {
                "media_path": str(path), "sampled": 0, "has_face": False,
                "frames_with_face": 0, "face_count": 0, "max_face_area_pct": 0.0,
                "decode_ok": False, "error": f"ffmpeg khong tach duoc frame (rc={r.returncode})",
            }

        max_area_pct = 0.0
        max_faces = 0
        frames_with_face = 0
        read = 0
        for fp in frames:
            img = cv2.imread(str(fp))
            if img is None:
                continue
            read += 1
            h, w = img.shape[:2]
            detector = _get_detector((w, h), score)
            try:
                _, faces = detector.detect(img)
            except Exception as e:  # 1 frame lỗi không làm hỏng cả lượt
                log.warning("face_detect_frame_fail", error=str(e))
                continue
            if faces is None or len(faces) == 0:
                continue
            frames_with_face += 1
            max_faces = max(max_faces, len(faces))
            fa = float(w * h)
            for f in faces:
                a = float(f[2] * f[3]) / fa * 100.0
                if a > max_area_pct:
                    max_area_pct = a
        result = {
            "media_path": str(path), "sampled": read,
            "has_face": frames_with_face > 0, "frames_with_face": frames_with_face,
            "face_count": int(max_faces), "max_face_area_pct": round(max_area_pct, 2),
            "decode_ok": True,
        }
        log.info("face_detect_done", has_face=result["has_face"],
                 area_pct=result["max_face_area_pct"], sampled=read)
        return result
    finally:
        import shutil

        shutil.rmtree(tmp, ignore_errors=True)
