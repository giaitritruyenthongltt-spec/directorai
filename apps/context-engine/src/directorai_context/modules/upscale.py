"""
upscale.py — Upscale video AI offline bằng Real-ESRGAN NCNN-Vulkan (subprocess).

Khác handoff gốc (upload+queue): ở đây NGUỒN là 1 clip trong sequence -> chỉ upscale
ĐOẠN in/out của clip, xuất `<file goc>_1080p.mp4` cạnh file gốc (Q11=B), để panel
overwrite clip tại chỗ.

- Engine NCNN chạy subprocess RIÊNG (không đụng torch của sidecar).
- 2 preset: fast=general-x4v3 (~1GB VRAM), quality=x4plus (~10-15GB → KHÓA trên card nhỏ).
- Autotune theo VRAM thật (nvidia-smi). Progress = đếm PNG. Hủy = kill process (job registry).
- Giữ AR/FPS gốc, CHỈ video (audio để panel giữ nguyên trên clip).
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

logger = logging.getLogger(__name__)


# ── Đường dẫn root / engine ──────────────────────────────────────────────────
def _install_root() -> Path:
    env = os.environ.get("DIRECTORAI_HOME")
    if env and Path(env).is_dir():
        return Path(env)
    # .../apps/context-engine/src/directorai_context/modules/upscale.py -> root = parents[5]
    return Path(__file__).resolve().parents[5]


def _engine_dir() -> Path:
    return _install_root() / "vendor" / "upscale" / "engine"


def _exe() -> Path:
    return _engine_dir() / "realesrgan-ncnn-vulkan.exe"


def _ffbin(name: str) -> str:
    """ffmpeg/ffprobe: UU TIEN ban bundle vendor/ffmpeg (luon co trong ban cai + da
    kiem chung), KHONG dua vao PATH — vi may co the co ffmpeg he thong KHAC/HONG
    (vd C:\\ffmpeg) khien tach frame that bai. Thieu bundle -> fallback PATH."""
    cand = _install_root() / "vendor" / "ffmpeg" / f"{name}.exe"
    return str(cand) if cand.is_file() else name


# ── Preset → model (BSD-3, đã benchmark) ─────────────────────────────────────
PRESET_MODEL = {
    # WDN = Weak-DeNoise: GIỮ texture da/grain (bản x4v3 thường denoise MẠNH -> mặt nhựa/
    # "bệt"). Cùng tốc độ, tự nhiên hơn. (Đã so sánh ảnh thực tế: x4v3 da nhựa nhất.)
    "fast": "realesr-general-wdn-x4v3",
    "quality": "realesrgan-x4plus",   # nét/chi tiết tốt nhất, cần VRAM lớn hơn
}
ENGINE_SCALE = 4

# Quality (x4plus): x4plus dùng VRAM theo TILE² -> tiling nhỏ cho card 6GB (2060) vẫn
# chạy được (chậm hơn Fast nhưng NÉT hơn). >=12GB = full-speed (tile 512); 6-12GB = cho
# phép tile nhỏ + cảnh báo chậm; <6GB = khóa (quá chậm/rủi ro).
_QUALITY_MIN_TOTAL_MB = 12000   # ngưỡng FULL-SPEED (tile 512)
_QUALITY_ALLOW_TOTAL_MB = 4000  # ngưỡng CHO PHÉP Quality — card 4GB (1650...) rảnh vẫn chạy
                                # (tile 64-128, chậm); quyết định thật dựa VRAM TRỐNG runtime


class UpscaleError(RuntimeError):
    """Lỗi nghiệp vụ upscale (thiếu engine, GPU không đủ, engine fail…)."""


# ── Job registry (hủy) ───────────────────────────────────────────────────────
_JOBS: dict[str, subprocess.Popen] = {}
_CANCELLED: set[str] = set()
_PROGRESS: dict[str, dict[str, object]] = {}
_NCNN_ERR: dict[str, str] = {}  # stderr NCNN cuối (Vulkan/OOM) -> báo lỗi rõ cho panel


def get_progress(job_id: str) -> dict[str, object]:
    """Tiến độ 1 job để panel POLL trong lúc upscale (pct 0..100 + frame done/total)."""
    return _PROGRESS.get(job_id, {"phase": "", "pct": 0, "done": 0, "total": 0})


def cancel(job_id: str) -> bool:
    """Hủy 1 job upscale: kill process NCNN/ffmpeg đang chạy + chặn pha sau."""
    _CANCELLED.add(job_id)
    p = _JOBS.get(job_id)
    if p and p.poll() is None:
        try:
            p.kill()
        except Exception:  # noqa: BLE001
            pass
        return True
    return False


def _is_cancelled(job_id: str) -> bool:
    return job_id in _CANCELLED


# ── Engine + GPU ─────────────────────────────────────────────────────────────
_ENGINE_URL = (os.environ.get("DIRECTORAI_UPDATE_URL", "https://lttstudios.com/directorai")
               + "/upscale-engine.zip")


def check_engine() -> bool:
    return _exe().is_file() and (_engine_dir() / "models").is_dir()


def ensure_engine(retries: int = 3, force: bool = False) -> bool:
    """Máy CŨ update qua web KHÔNG có vendor -> thiếu engine. Lần chạy đầu tự TẢI
    upscale-engine.zip từ host + giải nén vào vendor/upscale/. Trả True nếu sẵn sàng.
    (Máy mới cài từ bộ cài đã có sẵn engine -> hàm này chỉ trả True ngay.)
    force=True: TẢI LẠI dù đã có engine (để BỔ SUNG model còn thiếu, vd WDN, vào engine cũ).

    Bền: User-Agent giống trình duyệt (một số WAF chặn 'Python-urllib') + RETRY có
    backoff (host có thể rate-limit tạm thời khi nhiều máy tải cùng lúc -> 403)."""
    if not force and check_engine():
        return True
    import tempfile
    import time as _t
    import urllib.request
    import zipfile
    dest = _install_root() / "vendor" / "upscale"
    dest.mkdir(parents=True, exist_ok=True)
    tmp_zip = Path(tempfile.gettempdir()) / "dai-upscale-engine.zip"
    req = urllib.request.Request(
        _ENGINE_URL,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DirectorAI-Updater"},
    )
    for attempt in range(1, retries + 1):
        try:
            logger.info("[upscale] tai engine (lan %d/%d) %s", attempt, retries, _ENGINE_URL)
            with urllib.request.urlopen(req, timeout=120) as r, open(tmp_zip, "wb") as f:
                shutil.copyfileobj(r, f)
            with zipfile.ZipFile(str(tmp_zip)) as z:
                z.extractall(str(dest))
            if check_engine():
                return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("[upscale] tai engine lan %d loi: %s", attempt, exc)
            if attempt < retries:
                _t.sleep(3 * attempt)  # backoff: 3s, 6s
        finally:
            try:
                tmp_zip.unlink()
            except OSError:
                pass
    logger.error("[upscale] tai engine that bai sau %d lan.", retries)
    return False


def _query_vram() -> tuple[int, int]:
    """(total_mb, free_mb). Fallback thận trọng nếu nvidia-smi lỗi."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total,memory.free",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=8,
        ).stdout.strip().splitlines()[0]
        total, free = (int(x.strip()) for x in out.split(","))
        return total, free
    except Exception as exc:  # noqa: BLE001
        logger.warning("[upscale] nvidia-smi lỗi (%s) -> fallback", exc)
        return 6000, 3000


def _free_gpu() -> None:
    """Trả VRAM CACHE của torch về driver TRƯỚC khi chạy ncnn (process RIÊNG cần VRAM
    riêng). Đòn bẩy CHỐT cho card 4-6GB: sidecar giữ torch (CLIP/scene…) ghim cache ->
    giải phóng giúp ncnn có chỗ. Best-effort: không torch / không CUDA -> bỏ qua êm."""
    try:
        import torch  # noqa: PLC0415
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:  # noqa: BLE001
        pass


# VRAM (MB) ~cần theo TILE cho mỗi model (ước lượng thận trọng ncnn-vulkan fp16: base
# model+runtime + activation~tile²). Chọn tile LỚN NHẤT vừa VRAM TRỐNG. Sắp giảm dần.
_FAST_TILE_VRAM = [   # general-x4v3/wdn (cùng kiến trúc): NHẸ
    (512, 2600), (384, 1650), (320, 1250), (256, 950),
    (192, 700), (160, 560), (128, 470), (96, 400), (64, 340),
]
_TILE_VRAM = {
    "realesr-general-x4v3": _FAST_TILE_VRAM,
    "realesr-general-wdn-x4v3": _FAST_TILE_VRAM,
    "realesrgan-x4plus": [      # Quality: NẶNG
        (512, 9200), (448, 6800), (384, 5000), (320, 3500), (256, 2300),
        (192, 1500), (160, 1150), (128, 900), (96, 620), (64, 440),
    ],
}


def gpu_caps() -> dict[str, object]:
    """Cho panel: engine? tổng/free VRAM? Quality khả thi (đủ VRAM cho ≥ tile nhỏ nhất)?"""
    _free_gpu()
    total, free = _query_vram()
    # đủ VRAM trống cho tile nhỏ nhất x4plus + margin (KHỚP _pick_tune: need + margin 700)
    q_floor = _TILE_VRAM["realesrgan-x4plus"][-1][1] + 700
    # CHẨN ĐOÁN TỐC ĐỘ: torch chạy GPU hay CPU? có nhiều GPU (iGPU) không?
    torch_cuda = False
    torch_dev = ""
    try:
        import torch  # noqa: PLC0415
        torch_cuda = bool(torch.cuda.is_available())
        torch_dev = torch.cuda.get_device_name(0) if torch_cuda else "CPU"
    except Exception:  # noqa: BLE001
        torch_dev = "?"
    gid = _pick_gpu() if check_engine() else -1  # dò Vulkan (cache); cần engine
    return {
        "engine": check_engine(),
        "total_mb": total,
        "free_mb": free,
        "quality_available": total >= _QUALITY_ALLOW_TOTAL_MB and free >= q_floor,
        "quality_fast": total >= _QUALITY_MIN_TOTAL_MB,
        # --- chẩn đoán hiệu năng (panel cảnh báo nếu chậm) ---
        "torch_cuda": torch_cuda,           # False = torch chạy CPU -> feature AI RẤT chậm
        "torch_device": torch_dev,
        "gpu_count": len(_VULKAN_DEVS),
        "gpu_forced": gid,                  # >=0 = đã ép card rời (né iGPU)
        "gpus": [nm for _i, nm in _VULKAN_DEVS],
    }


_MODEL_FETCH_TRIED: set[str] = set()


def _resolve_model(model: str) -> str:
    """Model có mặt -> dùng. THIẾU (máy có engine CŨ chưa có WDN) -> TẢI LẠI engine zip
    (chứa MỌI model) để BỔ SUNG, rồi kiểm lại. Vẫn thiếu (mạng lỗi / host thiếu) -> FALLBACK
    model có sẵn để KHÔNG vỡ Fast. Chỉ thử tải 1 lần/model/tiến-trình (né lặp chờ mạng)."""
    mdir = _engine_dir() / "models"
    if (mdir / f"{model}.bin").is_file():
        return model
    if model not in _MODEL_FETCH_TRIED:
        _MODEL_FETCH_TRIED.add(model)
        logger.warning("[upscale] model %s THIẾU -> tải lại engine để bổ sung...", model)
        try:
            ensure_engine(force=True)
        except Exception as exc:  # noqa: BLE001
            logger.warning("[upscale] tải lại engine lỗi: %s", exc)
        if (mdir / f"{model}.bin").is_file():
            logger.info("[upscale] đã tải bổ sung model %s", model)
            return model
    for alt in ("realesr-general-x4v3", "realesr-general-wdn-x4v3", "realesrgan-x4plus"):
        if (mdir / f"{alt}.bin").is_file():
            logger.warning("[upscale] model %s vẫn thiếu -> fallback %s", model, alt)
            return alt
    return model  # thực sự không có -> _run_ncnn sẽ báo lỗi rõ


def _threads_for(tile: int) -> str:
    if tile >= 384:
        return "4:4:4"
    if tile >= 160:
        return "2:2:2"
    return "1:2:2"


def _pick_tune(preset: str, w: int, h: int) -> dict[str, object]:
    """CƠ CHẾ LINH ĐỘNG — chọn (model, tile, threads) theo VRAM TRỐNG THẬT cho MỌI card:
      1) giải phóng cache torch -> đo free chuẩn.
      2) chọn TILE lớn nhất vừa (free - margin) theo bảng VRAM/model.
      3) OOM lúc chạy -> _run_ncnn tự HẠ TILE (fallback tới 64).
    Fast: gần như không khóa (model nhẹ, tile hạ tới 64 — chạy được cả card 4GB). Quality:
    cần đủ VRAM cho tile nhỏ nhất, không đủ -> KHÓA + hướng dẫn (đóng app / Fast)."""
    _free_gpu()
    total, free = _query_vram()
    is_quality = (preset == "quality")
    model = _resolve_model(PRESET_MODEL.get(preset, PRESET_MODEL["fast"]))
    table = _TILE_VRAM.get(model, _TILE_VRAM["realesr-general-x4v3"])

    if is_quality and total < _QUALITY_ALLOW_TOTAL_MB:
        raise UpscaleError(
            f"Quality (x4plus) cần GPU ≥ ~{_QUALITY_ALLOW_TOTAL_MB // 1000}GB VRAM "
            f"(máy này {total}MB). Dùng preset Fast.")

    margin = 700 if is_quality else 450   # x4plus dao động VRAM lớn hơn -> margin rộng hơn
    avail = max(0, free - margin)
    tile = 0
    for t, need in table:
        if avail >= need:
            tile = t
            break
    if tile == 0:  # không đủ VRAM trống cho cả tile nhỏ nhất
        if is_quality:
            raise UpscaleError(
                f"GPU chỉ còn {free}MB trống — chưa đủ cho Quality (x4plus). Đóng app đang "
                f"chiếm GPU (trình duyệt/game) rồi thử lại, hoặc dùng preset Fast.")
        tile = 64  # Fast nhẹ: vẫn thử tile bé nhất, fallback lo tiếp

    full_speed = tile >= (384 if is_quality else 256)
    warn = ""
    if is_quality and not full_speed:
        warn = (f"Quality trên GPU {total}MB (trống {free}MB -> tile {tile}): CHẬM hơn Fast "
                f"nhiều nhưng NÉT hơn. Đóng app khác để nhanh hơn.")
        logger.warning("[upscale] %s", warn)
    return {"model": model, "tile": tile, "threads": _threads_for(tile),
            "fast_path": full_speed, "warning": warn, "free_mb": free, "budget_mb": avail}


# ── ffmpeg helpers ───────────────────────────────────────────────────────────
def _ffprobe(path: str) -> dict:
    # encoding="utf-8": ffprobe in JSON có TÊN FILE gốc (tiếng Trung/Nhật...) dạng UTF-8.
    # Nếu để text=True mặc định -> Python decode theo locale (cp1252 trên Windows) ->
    # UnicodeDecodeError -> stdout rỗng -> w=0 -> "Không đọc được luồng video nguồn"
    # DÙ FILE HOÀN TOÀN BÌNH THƯỜNG. errors="replace" để không bao giờ vỡ vì 1 byte lạ.
    out = subprocess.run(
        [_ffbin("ffprobe"), "-v", "error", "-print_format", "json",
         "-show_format", "-show_streams", path],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    if out.returncode != 0:
        raise UpscaleError(f"ffprobe lỗi: {out.stderr[:200]}")
    import json
    data = json.loads(out.stdout or "{}")
    w = h = 0
    fps = 0.0
    fps_str = "24/1"
    best_area = -1
    for s in data.get("streams", []):
        if s.get("codec_type") != "video":
            continue
        # BỎ cover-art/thumbnail (mp3-style attached_pic) — nếu không sẽ lấy nhầm ảnh bìa
        # nhỏ làm 'video' -> sai độ phân giải/fps.
        if int((s.get("disposition") or {}).get("attached_pic", 0) or 0):
            continue
        sw = int(s.get("width", 0) or 0)
        sh = int(s.get("height", 0) or 0)
        if sw * sh <= best_area:  # chọn stream video LỚN NHẤT (video thật, không phải thumbnail)
            continue
        best_area = sw * sh
        w, h = sw, sh

        # FPS THẬT: ưu tiên avg_frame_rate. r_frame_rate = LCD của frame-duration ->
        # SAI với VFR / fps khai-báo-sai (vd video AI 'dreamina' khai 60/1 nhưng thực
        # ~24fps: 361 frame / 15.02s) -> round(dur*60) đếm dư gấp ~2.5x -> extract chạm
        # cuối nguồn -> clip upscale NGẮN HẲN. avg_frame_rate = tổng-frame/thời-lượng =
        # rate TRUNG BÌNH thật. Fallback: nb_frames/duration -> r_frame_rate.
        def _rate(x: str) -> float:
            try:
                nn, dd = str(x).split("/")
                return float(nn) / float(dd) if float(dd) else 0.0
            except Exception:  # noqa: BLE001
                return 0.0
        afr = str(s.get("avg_frame_rate", "0/0") or "0/0")
        rfr = str(s.get("r_frame_rate", "24/1") or "24/1")
        fps = _rate(afr)
        if fps <= 0:  # avg N/A -> nb_frames/duration
            try:
                _nb = float(s.get("nb_frames") or 0)
                _du = float(s.get("duration") or 0)
                fps = (_nb / _du) if (_nb > 0 and _du > 0) else 0.0
            except Exception:  # noqa: BLE001
                fps = 0.0
        if fps <= 0:
            fps = _rate(rfr)
        # fps_str cho -framerate lúc encode: dùng CHÍNH rate thật (fraction avg neu hop le,
        # else thap phan 5 so) -> duration output khop nguon.
        fps_str = afr if _rate(afr) > 0 else (f"{fps:.5f}" if fps > 0 else rfr)
    return {"w": w, "h": h, "fps": fps, "fps_str": fps_str}


def _extract_range(src: str, in_sec: float, n_frames: int, fps: float,
                   out_dir: str, job_id: str) -> int:
    """Tách CHÍNH XÁC n_frames frame BẮT ĐẦU từ in_sec -> out_dir/f%05d.png.
    FRAME-EXACT: -i src -ss {in} (seek chính xác) + -frames:v N. KHÔNG dùng -t theo
    giây (làm tròn -> rớt/dư frame ở biên = 'cắt frame cuối'). LÙI NỬA FRAME
    (in - 0.5/fps) vì accurate-seek có thể BỎ QUA frame tại đúng in (floating point)
    -> 'mất frame đầu'. Lùi nửa frame => luôn bắt frame tại in làm frame đầu tiên."""
    os.makedirs(out_dir, exist_ok=True)
    ss = max(0.0, float(in_sec) - 0.5 / max(1.0, float(fps)))
    # TWO-STAGE SEEK: input-seek THÔ (-ss trước -i, nhảy keyframe ≤ ss-2s, NHANH — không
    # decode từ 0) + output-seek TINH (-copyts -ss ss, chính xác tới frame). Đã kiểm md5:
    # cho ĐÚNG frame byte-identical như accurate-seek nhưng nhanh tới 2x+ khi in-point sâu
    # trong source dài (accurate-only phải decode từ 0). ss-2s: đủ trùm 1 keyframe.
    coarse = max(0.0, ss - 2.0)
    cmd = [_ffbin("ffmpeg"), "-y", "-ss", f"{coarse:.5f}", "-i", src, "-copyts",
           "-ss", f"{ss:.5f}", "-frames:v", str(int(n_frames)), "-fps_mode", "passthrough",
           os.path.join(out_dir, "f%05d.png")]
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    _JOBS[job_id] = p
    _, err = p.communicate()
    _JOBS.pop(job_id, None)
    n = sum(1 for f in os.scandir(out_dir) if f.name.endswith(".png"))
    if _is_cancelled(job_id):
        return n  # bị Hủy (kill từ ngoài) -> KHÔNG ném lỗi; caller thấy _is_cancelled -> cancelled
    if p.returncode != 0 or n == 0:
        raise UpscaleError(f"Tách frame thất bại (rc={p.returncode}, n={n}): "
                           f"{(err or b'').decode(errors='replace')[-160:]}")
    return n


def _count_png(d: str) -> int:
    try:
        return sum(1 for f in os.scandir(d) if f.name.endswith(".png"))
    except FileNotFoundError:
        return 0


_GPU_ID: int | None = None       # cache: None=chưa dò, -1=auto (1 GPU), >=0 = ép device
_VULKAN_DEVS: list[tuple[int, str]] = []


def _enum_vulkan_devices() -> list[tuple[int, str]]:
    """Liệt kê GPU Vulkan mà engine thấy (parse dòng '[idx TÊN]  queueC...' từ -v). Chạy
    binary trên ảnh 8x8 (nhanh ~1-2s)."""
    import re  # noqa: PLC0415
    tmp = Path(tempfile.gettempdir()) / "dai_gpuprobe"
    tmp.mkdir(parents=True, exist_ok=True)
    src, out = str(tmp / "p.png"), str(tmp / "po.png")
    try:
        subprocess.run([_ffbin("ffmpeg"), "-y", "-f", "lavfi", "-i",
                        "color=c=black:s=8x8:d=0.04", "-frames:v", "1", src],
                       capture_output=True, timeout=15)
        p = subprocess.run(
            [str(_exe()), "-i", src, "-o", out, "-n", "realesr-general-wdn-x4v3",
             "-s", "4", "-m", "models", "-v"],
            cwd=str(_engine_dir()), capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=40)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[upscale] dò GPU lỗi: %s", exc)
        return []
    devs: dict[int, str] = {}
    for m in re.finditer(r"\[(\d+)\s+([^\]]+?)\]\s+queueC", p.stderr or ""):
        devs[int(m.group(1))] = m.group(2).strip()
    return sorted(devs.items())


def _pick_gpu() -> int:
    """Chọn GPU MẠNH (card rời NVIDIA/AMD) thay vì iGPU tích hợp (Intel UHD/Iris/Vega).
    Máy có iGPU thường để iGPU = Vulkan device 0 -> engine 'auto' chọn nó -> CHẬM DÙ CÓ
    CARD RỜI mạnh (đúng ca 'máy nhân viên mạnh mà chậm'). 1 GPU -> auto (-1, không ép).
    Dò 1 LẦN/tiến-trình (cache)."""
    global _GPU_ID, _VULKAN_DEVS
    if _GPU_ID is not None:
        return _GPU_ID
    _GPU_ID = -1
    _VULKAN_DEVS = _enum_vulkan_devices()
    if len(_VULKAN_DEVS) <= 1:
        return _GPU_ID  # 1 device -> auto đúng rồi

    def _score(name: str) -> int:
        n = name.lower()
        if any(k in n for k in ("nvidia", "geforce", "rtx", "gtx", "quadro", "tesla")):
            return 3
        if any(k in n for k in ("radeon", "amd", "rx ")):
            return 2
        if any(k in n for k in ("intel", "uhd", "iris", "vega", "integrated", "microsoft")):
            return 0  # iGPU / phần mềm -> TRÁNH
        return 1

    idx, name = max(_VULKAN_DEVS, key=lambda d: _score(d[1]))
    if _score(name) >= 2:  # có card rời -> ép dùng nó
        _GPU_ID = idx
        logger.warning("[upscale] %d GPU Vulkan -> ÉP device %d (%s) né iGPU: %s",
                       len(_VULKAN_DEVS), idx, name,
                       ", ".join(f"[{i} {nm}]" for i, nm in _VULKAN_DEVS))
    return _GPU_ID


_PERF_LOGGED = False


def perf_report() -> dict[str, object]:
    """Chẩn đoán TỐC ĐỘ đầy đủ (vì sao máy mạnh mà chậm): torch GPU/CPU, GPU Vulkan (iGPU?),
    NVENC, driver, Windows power plan. Dùng cho panel/log."""
    rep: dict[str, object] = {}
    try:
        import torch  # noqa: PLC0415
        rep["torch_version"] = torch.__version__
        rep["torch_cuda"] = bool(torch.cuda.is_available())
        rep["torch_device"] = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    except Exception as exc:  # noqa: BLE001
        rep["torch_err"] = str(exc)
    rep["vulkan_gpus"] = [f"[{i}] {nm}" for i, nm in (_VULKAN_DEVS or _enum_vulkan_devices())]
    rep["gpu_forced"] = _pick_gpu()
    total, free = _query_vram()
    rep["vram_total_mb"], rep["vram_free_mb"] = total, free
    # NVENC còn dùng được không (Premiere hay chiếm session -> phải libx264 CPU chậm)
    try:
        t = subprocess.run(
            [_ffbin("ffmpeg"), "-hide_banner", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.1",
             "-c:v", "h264_nvenc", "-f", "null", "-"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20)
        rep["nvenc_ok"] = (t.returncode == 0)
    except Exception:  # noqa: BLE001
        rep["nvenc_ok"] = False
    # Windows power plan (Power Saver/Balanced có thể ghìm xung)
    try:
        pw = subprocess.run(["powercfg", "/getactivescheme"], capture_output=True,
                            text=True, encoding="utf-8", errors="replace", timeout=8)
        rep["power_plan"] = (pw.stdout or "").strip()[:120]
    except Exception:  # noqa: BLE001
        rep["power_plan"] = "?"
    return rep


def _run_ncnn(in_dir: str, out_dir: str, tune: dict, n: int, job_id: str,
              on_prog=None, _allow_fallback: bool = True) -> str:
    """Upscale PNG in_dir -> out_dir. Trả 'done'|'cancelled'|'error'. Fallback hạ tile khi OOM."""
    os.makedirs(out_dir, exist_ok=True)
    args = [str(_exe()), "-i", in_dir, "-o", out_dir,
            "-n", str(tune["model"]), "-s", "4", "-m", "models", "-f", "png",
            "-t", str(tune["tile"]), "-j", str(tune["threads"])]
    gid = _pick_gpu()
    if gid >= 0:  # nhiều GPU -> ÉP dùng card rời (né iGPU chậm mà 'auto' hay chọn nhầm)
        args += ["-g", str(gid)]
    # stderr -> TEMP FILE (KHÔNG PIPE): realesrgan ghi progress ra stderr; pipe 64KB có
    # thể ĐẦY -> deadlock treo trên clip dài. File không giới hạn buffer -> an toàn, và
    # vẫn đọc lại được để chẩn đoán Vulkan/OOM.
    err_f = tempfile.TemporaryFile()
    try:
        p = subprocess.Popen(args, cwd=str(_engine_dir()),
                             stdout=subprocess.DEVNULL, stderr=err_f)
        _JOBS[job_id] = p
        while p.poll() is None:
            if _is_cancelled(job_id):
                try:
                    p.kill()
                except Exception:  # noqa: BLE001
                    pass
                _JOBS.pop(job_id, None)
                return "cancelled"
            if on_prog:
                on_prog(_count_png(out_dir))
            time.sleep(0.5)
        _JOBS.pop(job_id, None)
        # GIỮ stderr NCNN (Vulkan/OOM) -> báo lỗi RÕ thay vì "xem log sidecar".
        try:
            err_f.seek(0)
            err_tail = err_f.read().decode(errors="replace").strip()[-300:]
        except Exception:  # noqa: BLE001
            err_tail = ""
    finally:
        err_f.close()
    if err_tail.strip():
        _NCNN_ERR[job_id] = err_tail.strip()
    # cancel() có thể KILL p từ ngoài -> vòng lặp thoát qua p.poll() (không qua nhánh
    # _is_cancelled) -> phải chặn ở đây, KHÔNG rơi vào fallback re-run (spawn lại NCNN).
    if _is_cancelled(job_id):
        return "cancelled"
    done = _count_png(out_dir)
    if on_prog:
        on_prog(done)
    if p.returncode == 0 and done >= n:
        return "done"
    # FALLBACK HẠ TILE tới sàn 64 (đệ quy từng cấp: 512->256->128->64) — để card NHỎ
    # (Quality tile 128/192) OOM vẫn CỨU được, không chỉ card lớn. Giữ _allow_fallback=True
    # để hạ tiếp; dừng khi tile<=64 (sàn) hoặc chạy xong. Không OOM (Vulkan/khác) thì hạ
    # tile cũng vô ích nhưng chỉ tốn tối đa ~3 lần rồi trả error (kèm hint từ _NCNN_ERR).
    cur = int(tune["tile"])
    if _allow_fallback and cur > 64:
        smaller = max(64, cur // 2)
        logger.warning("[upscale] rc=%s done=%d/%d -> fallback tile %d->%d",
                       p.returncode, done, n, cur, smaller)
        return _run_ncnn(in_dir, out_dir, {**tune, "tile": smaller}, n, job_id,
                         on_prog, _allow_fallback=(smaller > 64))
    return "error"


def _blend_texture(up_dir: str, in_dir: str, texture: float, job_id: str) -> None:
    """KHÔI PHỤC texture thật: trộn frame GỐC (bicubic phóng lên) vào frame AI theo tỉ lệ
    `texture` (0..0.4) -> giảm 'bệt/nhựa' do model GAN làm mịn. Grain/texture của NGUỒN là
    thật (không hallucinate). Làm TẠI CHỖ trên up_dir (encode đọc up_dir như cũ). cv2
    addWeighted mỗi frame (CPU, nhanh)."""
    if texture <= 0:
        return
    import cv2  # noqa: PLC0415
    a_ai = 1.0 - float(texture)
    for f in os.scandir(up_dir):
        if _is_cancelled(job_id):
            return
        if not f.name.endswith(".png"):
            continue
        src_p = os.path.join(in_dir, f.name)
        if not os.path.isfile(src_p):
            continue
        up = cv2.imread(f.path)
        src = cv2.imread(src_p)
        if up is None or src is None:
            continue
        if (src.shape[1], src.shape[0]) != (up.shape[1], up.shape[0]):
            src = cv2.resize(src, (up.shape[1], up.shape[0]), interpolation=cv2.INTER_CUBIC)
        cv2.imwrite(f.path, cv2.addWeighted(up, a_ai, src, float(texture), 0.0))


_COMMON_RATES = [
    (24000 / 1001, "24000/1001"), (30000 / 1001, "30000/1001"),
    (60000 / 1001, "60000/1001"), (24.0, "24"), (25.0, "25"), (30.0, "30"),
    (48.0, "48"), (50.0, "50"), (60.0, "60"), (23.976, "24000/1001"),
    (29.97, "30000/1001"), (59.94, "60000/1001"),
]


def _fps_to_str(f: float) -> str:
    """FPS float -> chuỗi ffmpeg. Snap các rate chuẩn về PHÂN SỐ chính xác (23.976 ->
    24000/1001) để không lệch tích luỹ; còn lại dùng thập phân 5 số."""
    for k, v in _COMMON_RATES:
        if abs(f - k) < 0.02:
            return v
    return f"{f:.5f}"


def _encode_1080p(frames_dir: str, out_path: str, src_fps_str: str, src_fps: float,
                  seq_fps: float, m_frames: int, job_id: str) -> tuple[int, int]:
    """Ghép frame upscaled -> MP4 1080p, ÉP đúng m_frames. CHỈ video (audio do panel giữ).
    - same-rate (seq<=0 hoặc ≈ src): encode @ src_fps, -frames:v m_frames (=N_src).
    - cross-rate (footage khác fps sequence): RESAMPLE @ seq_fps (-vf fps=) + -frames:v M
      -> clip chiếm ĐÚNG số seq-frame của clip gốc (không lệch vị trí trên timeline khác fps).
    Thử NVENC (GPU, nhanh) truoc; hong (NVENC ban/het session/lech driver) -> fallback
    libx264 (CPU, luon chay)."""
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    cross = bool(seq_fps) and abs(float(seq_fps) - float(src_fps)) > 0.01
    tgt_str = _fps_to_str(float(seq_fps)) if cross else src_fps_str
    vf = (f"fps={tgt_str},scale=-2:1080:flags=lanczos" if cross
          else "scale=-2:1080:flags=lanczos")
    base = [_ffbin("ffmpeg"), "-y", "-framerate", src_fps_str,
            "-i", os.path.join(frames_dir, "f%05d.png"),
            "-vf", vf, "-r", tgt_str, "-frames:v", str(int(m_frames)),
            "-pix_fmt", "yuv420p"]
    encoders = [
        (["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "19"], "h264_nvenc"),
        (["-c:v", "libx264", "-preset", "medium", "-crf", "18"], "libx264"),
    ]
    last_err = ""
    for enc_args, enc_name in encoders:
        if _is_cancelled(job_id):  # Hủy -> KHÔNG thử encoder tiếp (tránh libx264 chạy tới hết)
            raise UpscaleError("Đã hủy khi encode.")
        p = subprocess.Popen(base + enc_args + [out_path],
                             stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        _JOBS[job_id] = p
        _, err = p.communicate()
        _JOBS.pop(job_id, None)
        if p.returncode == 0 and os.path.isfile(out_path) and os.path.getsize(out_path) > 0:
            info = _ffprobe(out_path)
            return info["w"], info["h"]
        last_err = (err or b"").decode(errors="replace")[-250:]
        logger.warning("[upscale] encode %s that bai -> thu encoder khac. %s", enc_name, last_err[-120:])
    raise UpscaleError(f"Encode 1080p that bai (ca nvenc lan libx264): {last_err}")


# ── API chính ────────────────────────────────────────────────────────────────
def upscale_clip(source_path: str, in_sec: float, out_sec: float,
                 preset: str = "fast", job_id: str = "",
                 seq_fps: float = 0.0,
                 texture: float | None = None,
                 target_frames: int = 0) -> dict[str, object]:
    """
    Upscale đoạn [in_sec, out_sec] của source_path lên 1080p.
    seq_fps = FPS của sequence (panel gửi). Khi footage khác fps với sequence
    (vd clip 24fps trên timeline 30fps) thì clip upscale phải encode @ seq_fps để
    chiếm ĐÚNG số seq-frame của clip gốc -> overwrite không lệch vị trí. seq_fps<=0
    hoặc ≈ src_fps -> giữ nguyên src_fps.
    Trả {ok, out_path, out_w, out_h, frames, model, fast_path, warning}.
    """
    job_id = job_id or f"up_{int(time.time() * 1000)}"
    _CANCELLED.discard(job_id)
    if not check_engine():
        _PROGRESS[job_id] = {"phase": "engine", "pct": 0, "done": 0, "total": 0}
    if not ensure_engine():
        raise UpscaleError(
            "Thiếu engine upscale và KHÔNG tải được từ host "
            "(kiểm tra mạng / upscale-engine.zip đã lên host chưa).")
    if not os.path.isfile(source_path):
        raise UpscaleError(f"Không thấy file nguồn: {source_path}")

    tmp = Path(tempfile.gettempdir()) / "dai_upscale" / job_id
    in_dir, up_dir = str(tmp / "in"), str(tmp / "up")
    try:
        _PROGRESS[job_id] = {"phase": "probe", "pct": 1, "done": 0, "total": 0}
        info = _ffprobe(source_path)
        if info["w"] == 0:
            raise UpscaleError("Không đọc được luồng video nguồn.")
        # GUARD: nguồn ĐÃ ≥1080p -> KHÔNG upscale. Engine x4 CỐ ĐỊNH: nếu source đã HD/4K
        # thì x4 sinh frame khổng lồ (vd 4K -> ~8640p PNG) -> OOM/treo/RẤT chậm mà vô ích
        # (chỉ để scale ngược về 1080). Bỏ qua sạch + báo rõ (multi-clip vẫn chạy tiếp).
        short_edge = min(int(info["w"]), int(info["h"]))
        if short_edge >= 1080:
            return {"ok": False, "skipped": True,
                    "message": f"Clip đã {info['w']}x{info['h']} (≥1080p) — không cần upscale.",
                    "src_w": info["w"], "src_h": info["h"]}
        # Thư mục nguồn PHẢI ghi được (file _1080p đặt cạnh nguồn). Ổ chỉ-đọc/mạng -> thử-ghi
        # để BÁO RÕ + FAIL SỚM (trước khi chạy GPU tốn phút), thay vì OSError khô khan lúc encode.
        out_dir_src = os.path.dirname(source_path) or "."
        try:
            _wtest = os.path.join(out_dir_src, f".dai_wtest_{os.getpid()}.tmp")
            with open(_wtest, "w"):
                pass
            os.remove(_wtest)
        except OSError:
            raise UpscaleError(
                f"Thư mục nguồn KHÔNG ghi được (ổ chỉ-đọc / mạng?): {out_dir_src}. "
                f"Copy clip về ổ ghi được rồi thử lại.")
        fps = info["fps"] or 24.0
        dur = float(out_sec) - float(in_sec)
        if dur <= 0:  # chọn lỗi (out ≤ in) -> KHÔNG tạo clip 1-frame lặng lẽ
            raise UpscaleError(f"Đoạn không hợp lệ: out ({out_sec:.3f}s) ≤ in ({in_sec:.3f}s).")
        # FRAME-EXACT theo thời lượng clip gốc (KHÔNG round(out*fps)-round(in*fps) — lệch 1
        # tuỳ phần thập phân in/out). N_src = số frame nguồn của đoạn.
        n_src = max(1, round(dur * fps))
        # M = số frame CLIP UPSCALE phải có để chiếm ĐÚNG span của clip gốc trên timeline.
        # same-rate: M @ src_fps = N_src. cross-rate: M = round(dur*seq_fps) @ seq_fps.
        seq_eff = float(seq_fps) if seq_fps and float(seq_fps) > 0 else fps
        # m_frames = số frame CLIP UPSCALE phải có. ƯU TIÊN target_frames (panel gửi = SỐ
        # SEQ-FRAME clip CHIẾM THẬT trên timeline = round(end*seqFps)-round(start*seqFps)).
        # Chính xác hơn round(dur*seqFps) vì (out-in) là giây NGUỒN, khác span timeline khi
        # cross-rate (24fps trên 30fps) -> tránh dư/thiếu 1 frame -> overwrite KHÍT clip kế.
        if target_frames and int(target_frames) > 0:
            m_frames = int(target_frames)
        else:
            m_frames = max(1, round(dur * seq_eff))

        # Extract N_src + 1 (HEADROOM 1 frame): đảm bảo đủ frame nguồn để resample lên
        # seq_fps (cross-rate) sinh ĐỦ M frame; -frames:v M lúc encode cắt về đúng M.
        # Same-rate: frame dư bị -frames:v N_src cắt -> vô hại.
        _PROGRESS[job_id] = {"phase": "extract", "pct": 3, "done": 0, "total": 0}
        # Số frame NGUỒN cần tách: đủ để resample lên seq_eff sinh ĐỦ m_frames.
        # Cross-rate (vd 24->30): cần ~ m_frames*src_fps/seq_eff frame nguồn (+2 headroom).
        # Same-rate: = m_frames+2. Thay headroom cố định "+1" (thiếu khi tỉ lệ fps lớn).
        n_want = max(n_src, int(m_frames * fps / max(1e-6, seq_eff)) + 2)
        n = _extract_range(source_path, float(in_sec), n_want, fps, in_dir, job_id)
        if _is_cancelled(job_id):
            return {"ok": False, "cancelled": True}

        tune = _pick_tune(preset, info["w"], info["h"])  # có thể raise UpscaleError (Quality khóa)

        def _prog(done: int) -> None:
            _PROGRESS[job_id] = {"phase": "upscale", "done": done, "total": n,
                                 "pct": round(5 + 83 * (done / max(n, 1)), 1)}

        status = _run_ncnn(in_dir, up_dir, tune, n, job_id, on_prog=_prog)
        if status == "cancelled":
            return {"ok": False, "cancelled": True}
        if status == "done":
            # GIỮ TEXTURE: trộn ngược frame gốc (giảm 'bệt'). texture None -> mặc định theo
            # preset (Quality 15% vì x4plus + blend là cấu hình chất lượng nhất; Fast dùng
            # WDN đã đỡ nên 0%). Clamp 0..0.4.
            tex = float(texture) if texture is not None else (0.15 if preset == "quality" else 0.0)
            tex = max(0.0, min(0.4, tex))
            if tex > 0:
                _PROGRESS[job_id] = {"phase": "blend", "pct": 89, "done": n, "total": n}
                _blend_texture(up_dir, in_dir, tex, job_id)
                if _is_cancelled(job_id):
                    return {"ok": False, "cancelled": True}
        if status != "done":
            err = _NCNN_ERR.get(job_id, "")
            low = err.lower()
            if "vulkan" in low or "vkcreate" in low or "no device" in low or "gpu" in low:
                hint = ("GPU KHÔNG hỗ trợ Vulkan hoặc thiếu driver — cập nhật driver GPU "
                        "(NVIDIA/AMD/Intel) rồi thử lại.")
            elif "out of" in low or "vkallocate" in low or "memory" in low:
                hint = "GPU HẾT VRAM khi upscale — đóng app đang chiếm GPU / dùng preset Fast."
            else:
                hint = "Engine upscale thất bại."
            raise UpscaleError(f"{hint}" + (f" [{err[-140:]}]" if err else ""))

        _PROGRESS[job_id] = {"phase": "encode", "pct": 90, "done": n, "total": n}
        stem = os.path.splitext(os.path.basename(source_path))[0]
        # Tên DUY NHẤT theo range (in-out) -> KHÔNG clobber giữa các đoạn khác nhau của
        # cùng file nguồn, và import LUÔN tươi (tránh Premiere tái dùng ProjectItem cũ stale
        # -> overwrite sai độ dài/để lại đuôi thừa). 3 SỐ LẺ khớp keyOfSeg panel (toFixed(3))
        # -> 2 đoạn cách <0.01s KHÔNG còn trùng tên file mà đè lên nhau.
        tag = f"{float(in_sec):.3f}-{float(out_sec):.3f}".replace(".", "_")
        out_path = os.path.join(os.path.dirname(source_path), f"{stem}_1080p_{tag}s.mp4")
        try:
            ow, oh = _encode_1080p(up_dir, out_path, info["fps_str"], fps,
                                   seq_eff, m_frames, job_id)
        except UpscaleError:
            if _is_cancelled(job_id):  # Hủy lúc encode -> báo cancelled, không phải lỗi
                return {"ok": False, "cancelled": True}
            raise

        _PROGRESS[job_id] = {"phase": "done", "pct": 100, "done": n, "total": n}
        logger.info("[upscale %s] DONE -> %s (%dx%d, src=%.3ffps seq=%.3ffps, "
                    "N_src=%d M=%d frames, %s tile=%s free=%sMiB)",
                    job_id, out_path, ow, oh, fps, seq_eff, n_src, m_frames,
                    tune["model"], tune["tile"], tune.get("free_mb"))
        return {"ok": True, "out_path": out_path,
                "src_w": info["w"], "src_h": info["h"], "out_w": ow, "out_h": oh,
                "frames": m_frames, "model": tune["model"], "tile": tune["tile"],
                "free_mb": tune.get("free_mb", 0), "fast_path": tune["fast_path"],
                "warning": tune.get("warning", "")}
    finally:
        _PROGRESS.pop(job_id, None)
        _CANCELLED.discard(job_id)  # không để cờ hủy đọng -> lần chạy sau cùng job_id vẫn sạch
        _NCNN_ERR.pop(job_id, None)
        _JOBS.pop(job_id, None)
        shutil.rmtree(tmp, ignore_errors=True)
