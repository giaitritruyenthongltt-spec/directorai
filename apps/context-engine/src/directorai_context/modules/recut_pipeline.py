"""Lane B (headless) — cỗ máy chống-trùng: Demucs tách audio + FFmpeg dedup render.

Premiere dở ở set-param effect + không headless. Lane B chạy NGOÀI Premiere bằng
FFmpeg (flip/crop/color/grain — tầm thường) + Demucs (tách/bỏ/thay nhạc nền —
đòn chống-trùng số 1, vì YouTube Content-ID là audio-first). Tham chiếu bot cũ
``D:\\CODE AI\\AUTOCUT-VIDEO\\Cut_only ver2``.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from directorai_context.config import get_settings
from directorai_context.logger import log

# B1 — registry tiến trình ffmpeg đang chạy theo job_id để HỦY giữa-render.
# cancel_job() terminate proc + đánh dấu _CANCELLED (chặn cả pha sau Demucs).
_JOBS: dict[str, subprocess.Popen] = {}
_CANCELLED: set[str] = set()


def _run_ffmpeg(cmd: list[str], job_id: str | None) -> tuple[int, str]:
    """Chạy ffmpeg qua Popen, đăng ký theo job_id để hủy được. Trả (rc, stderr)."""
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         text=True, encoding="utf-8", errors="replace")
    if job_id:
        _JOBS[job_id] = p
    try:
        _, err = p.communicate()
    finally:
        if job_id:
            _JOBS.pop(job_id, None)
    return p.returncode, err or ""


def _is_cancelled(job_id: str | None) -> bool:
    return bool(job_id) and job_id in _CANCELLED


def cancel_job(job_id: str) -> bool:
    """B1 — Hủy 1 job render: đánh dấu + terminate ffmpeg đang chạy (nếu có)."""
    _CANCELLED.add(job_id)
    p = _JOBS.get(job_id)
    if p is not None and p.poll() is None:
        with contextlib.suppress(Exception):
            p.terminate()
        return True
    return False


def _parse_fps(rate: str | None) -> float:
    """'30000/1001' → 29.97; '30' → 30.0; lỗi → 0.0."""
    if not rate:
        return 0.0
    try:
        if "/" in rate:
            num, den = rate.split("/", 1)
            d = float(den)
            return float(num) / d if d else 0.0
        return float(rate)
    except (ValueError, ZeroDivisionError):
        return 0.0


def _ffprobe(video: str) -> dict:
    """Đọc duration + width/height + fps + có audio không qua ffprobe."""
    out = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries",
            "stream=index,codec_type,width,height,r_frame_rate:format=duration",
            "-of", "json", video,
        ],
        capture_output=True, text=True, encoding="utf-8", errors="replace", check=True,
    )
    data = json.loads(out.stdout)
    streams = data.get("streams") or []
    vid = next((s for s in streams if s.get("codec_type") == "video"), {})
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    dur = float((data.get("format") or {}).get("duration", 0) or 0)
    return {
        "width": int(vid.get("width", 0)),
        "height": int(vid.get("height", 0)),
        "fps": _parse_fps(vid.get("r_frame_rate")),
        "duration": dur,
        "has_audio": has_audio,
    }


def probe_media(video: str) -> dict:
    """Public probe: {width,height,fps,duration,has_audio}. Cho cut-list FCPXML."""
    src = Path(video)
    if not src.exists():
        raise FileNotFoundError(video)
    return _ffprobe(str(src))


def _torch_device() -> str:
    try:
        import torch  # type: ignore

        return "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"


def _stems_base_dir(src: Path) -> Path:
    """Thư mục stems = ~/.directorai/cache/recut_stems/<hash-abspath>. B3 — KHÔNG
    ghi vào thư mục input của user (tránh rác kho gốc 3000 tập); hash theo abspath
    để 2 file cùng tên ở 2 thư mục khác nhau (S1/ep01, S2/ep01) không đè stems."""
    h = hashlib.sha1(str(src.resolve()).encode("utf-8")).hexdigest()[:12]
    return get_settings().cache_dir / "recut_stems" / h


def _stems_fresh(stem_dir: Path, src: Path) -> bool:
    """Stems còn dùng được nếu mọi .wav mới HƠN (>=) file nguồn."""
    try:
        smt = src.stat().st_mtime
        wavs = list(stem_dir.glob("*.wav"))
        return bool(wavs) and all(w.stat().st_mtime >= smt for w in wavs)
    except OSError:
        return False


def separate_audio(
    media_path: str,
    model: str = "htdemucs",
    mode: str = "vocals",
    out_dir: str | None = None,
) -> dict:
    """Tách stem bằng Demucs. mode='vocals' → 2 stem (vocals + no_vocals).

    Trả {ok, out_dir, stems:{vocals,no_vocals}, device, elapsed_ms, cached}.
    Có CACHE: nếu stems đã tồn tại và mới hơn nguồn → tái dùng (Demucs ~26s/clip).
    """
    t0 = time.time()
    src = Path(media_path)
    if not src.exists():
        raise FileNotFoundError(media_path)
    base = Path(out_dir) if out_dir else _stems_base_dir(src)
    base.mkdir(parents=True, exist_ok=True)
    stem_dir = base / model / src.stem

    # CACHE hit — đủ stem cần + còn tươi.
    if stem_dir.exists():
        cached = {w.stem: str(w) for w in stem_dir.glob("*.wav")}
        need = {"vocals", "no_vocals"} if mode == "vocals" else set(cached.keys())
        if cached and need.issubset(cached.keys()) and _stems_fresh(stem_dir, src):
            elapsed = int((time.time() - t0) * 1000)
            log.info("demucs_cache_hit", stems=list(cached.keys()))
            return {
                "ok": True, "out_dir": str(stem_dir), "stems": cached,
                "device": "cache", "elapsed_ms": elapsed, "cached": True,
            }

    device = _torch_device()
    # sys.executable = interpreter venv đang chạy sidecar (đảm bảo có demucs).
    cmd = [sys.executable, "-m", "demucs", "-n", model, "-o", str(base), "--device", device]
    if mode == "vocals":
        cmd += ["--two-stems", "vocals"]
    cmd += [str(src)]
    log.info("demucs_start", media=str(src), device=device, model=model)
    proc = subprocess.run(cmd, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise RuntimeError(f"demucs exit {proc.returncode}: {proc.stderr[-400:]}")

    stems: dict[str, str] = {}
    for wav in stem_dir.glob("*.wav"):
        stems[wav.stem] = str(wav)
    elapsed = int((time.time() - t0) * 1000)
    log.info("demucs_done", stems=list(stems.keys()), elapsed_ms=elapsed)
    return {
        "ok": bool(stems), "out_dir": str(stem_dir), "stems": stems,
        "device": device, "elapsed_ms": elapsed, "cached": False,
    }


def _run_stream(cmd: list[str]) -> tuple[int, str]:
    """Chạy lệnh DÀI (demucs) qua Popen, DRAIN stderr theo dòng → KHÔNG deadlock
    pipe khi tiến trình in nhiều (bài học từ bot cũ: capture_output=True treo)."""
    p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                         text=True, encoding="utf-8", errors="replace")
    tail: list[str] = []
    assert p.stderr is not None
    for line in p.stderr:
        tail.append(line)
        if len(tail) > 40:
            tail.pop(0)
    p.wait()
    return p.returncode, "".join(tail)


def _demucs_4stem(in_wav: Path, out_base: Path, model: str, device: str) -> Path:
    """Demucs 4-stem (vocals/drums/bass/other) qua `sys.executable -c` (cùng venv).
    PATCH torchaudio.save → soundfile (phòng torchaudio ≥2.10 + torchcodec hỏng trên
    Windows; bọc try/except → torchaudio 2.5.1 cũ vẫn chạy bình thường). Stream stderr."""
    patch_and_run = (
        "try:\n"
        "    import soundfile as sf, torchaudio\n"
        "    def _sf_save(uri, src, sample_rate=44100, channels_first=True, **kw):\n"
        "        data = src.cpu().numpy().T if channels_first else src.cpu().numpy()\n"
        "        sf.write(str(uri), data, sample_rate, subtype='PCM_16')\n"
        "    torchaudio.save = _sf_save\n"
        "except Exception:\n"
        "    pass\n"
        "import sys; sys.argv = {argv!r}\n"
        "from demucs.separate import main; main()\n"
    ).format(argv=["demucs", "-n", model, "-o", str(out_base), "--device", device, str(in_wav)])
    rc, err = _run_stream([sys.executable, "-c", patch_and_run])
    if rc != 0:
        raise RuntimeError(f"demucs exit {rc}: {err[-400:]}")
    stem_dir = out_base / model / in_wav.stem
    if not stem_dir.exists():
        subs = [p for p in (out_base / model).iterdir() if p.is_dir()] if (out_base / model).exists() else []
        stem_dir = subs[0] if subs else stem_dir
    return stem_dir


def _ff_to_48k(srcs: list[Path], dst: Path) -> None:
    """1 hoặc nhiều WAV → 1 WAV 48k stereo. Nhiều nguồn = amix (normalize=0 giữ mức)."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    inputs: list[str] = []
    for s in srcs:
        inputs += ["-i", str(s)]
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *inputs]
    if len(srcs) > 1:
        fc = "".join(f"[{i}:a]" for i in range(len(srcs)))
        fc += f"amix=inputs={len(srcs)}:normalize=0[a]"
        cmd += ["-filter_complex", fc, "-map", "[a]"]
    cmd += ["-ac", "2", "-ar", "48000", str(dst)]
    rc, err = _run_ffmpeg(cmd, None)
    if rc != 0:
        raise RuntimeError(f"ffmpeg mix {dst.name}: {err[-300:]}")


def separate_to_tracks(media_path: str, model: str = "htdemucs", out_dir: str | None = None) -> dict:
    """Tách audio nguồn → 3 dòng cho timeline (htdemucs 4-stem + map):
      voice = vocals · sfx (tiếng động) = drums · music (nhạc nền) = other + bass.
    Chạy 1 LẦN trên cả file. Trả {ok, voice, sfx, music, device, elapsed_ms, cached}.
    Cache theo (path, mtime) — tái dùng nếu đủ 3 file + còn tươi (Demucs ~vài phút).
    """
    t0 = time.time()
    src = Path(media_path)
    if not src.exists():
        raise FileNotFoundError(media_path)
    base = Path(out_dir) if out_dir else _stems_base_dir(src)
    tracks_dir = base / "tracks"
    voice, sfx, music = tracks_dir / "voice.wav", tracks_dir / "sfx.wav", tracks_dir / "music.wav"
    if all(p.exists() for p in (voice, sfx, music)) and _stems_fresh(tracks_dir, src):
        return {
            "ok": True, "cached": True, "device": "cache",
            "voice": str(voice), "sfx": str(sfx), "music": str(music),
            "elapsed_ms": int((time.time() - t0) * 1000),
        }
    tracks_dir.mkdir(parents=True, exist_ok=True)
    # 1) trích audio 48k stereo (khớp SR sequence)
    full = base / "_full_audio.wav"
    rc, err = _run_ffmpeg(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(src),
         "-vn", "-ac", "2", "-ar", "48000", str(full)], None
    )
    if rc != 0:
        raise RuntimeError(f"extract audio: {err[-300:]}")
    # 2) Demucs 4-stem
    device = _torch_device()
    log.info("separate_tracks_start", media=str(src), device=device, model=model)
    stem_dir = _demucs_4stem(full, base, model, device)
    have = {w.stem: w for w in stem_dir.glob("*.wav")} if stem_dir.exists() else {}
    for need in ("vocals", "drums", "bass", "other"):
        if need not in have:
            raise RuntimeError(f"demucs thiếu stem '{need}' (có: {list(have.keys())})")
    # 3) map → 3 dòng (48k stereo)
    _ff_to_48k([have["vocals"]], voice)
    _ff_to_48k([have["drums"]], sfx)
    _ff_to_48k([have["other"], have["bass"]], music)
    elapsed = int((time.time() - t0) * 1000)
    log.info("separate_tracks_done", elapsed_ms=elapsed, device=device)
    return {
        "ok": True, "cached": False, "device": device,
        "voice": str(voice), "sfx": str(sfx), "music": str(music),
        "elapsed_ms": elapsed,
    }


def recut_render(
    video_path: str,
    out_path: str | None,
    recipe: dict,
    use_nvenc: bool = True,
    job_id: str | None = None,
) -> dict:
    """Render video chống-trùng bằng FFmpeg theo recipe. Trả report.

    job_id (B1): đăng ký tiến trình ffmpeg để hủy giữa-render qua cancel_job().
    """
    t0 = time.time()
    src = Path(video_path)
    if not src.exists():
        raise FileNotFoundError(video_path)
    out = Path(out_path) if out_path else src.with_name(f"{src.stem}_recut.mp4")
    # B9 — chặn ghi đè CHÍNH file nguồn (đọc+ghi cùng path → hỏng file).
    if out.resolve() == src.resolve():
        out = src.with_name(f"{src.stem}_recut.mp4")
        if out.resolve() == src.resolve():
            raise ValueError("out_path trùng video nguồn")
    probe = _ffprobe(str(src))
    W, H = probe["width"], probe["height"]
    has_audio = probe.get("has_audio", False)
    applied: list[str] = []

    # ── Video filter chain ───────────────────────────────────────────────
    vf: list[str] = []
    if recipe.get("flip"):
        vf.append("hflip")
        applied.append("flip")
    cp = float(recipe.get("crop_pct") or 0)
    if cp > 0 and W and H:
        f = cp / 100.0
        crop_w, crop_h = int(W * (1 - 2 * f)), int(H * (1 - 2 * f))
        center = None
        if recipe.get("reframe"):
            # A1 — đặt cửa sổ crop quanh CHỦ THỂ (YOLO) thay vì giữa khung.
            from directorai_context.modules.reframe import subject_center

            center = subject_center(str(src))
        if center:
            cx, cy = center
            x = min(max(int(cx * W - crop_w / 2), 0), W - crop_w)
            y = min(max(int(cy * H - crop_h / 2), 0), H - crop_h)
            vf.append(f"crop={crop_w}:{crop_h}:{x}:{y},scale={W}:{H}")
            applied.append(f"reframe{cp:g}%({cx:.2f},{cy:.2f})")
        else:
            vf.append(f"crop={crop_w}:{crop_h},scale={W}:{H}")  # giữa khung (mặc định)
            applied.append(f"crop{cp:g}%")
    # A5 — màu: eq (contrast/brightness/saturation/gamma) + hue shift riêng.
    sat = float(recipe.get("saturation") or 1.0)
    bri = float(recipe.get("brightness") or 0.0)
    con = float(recipe.get("contrast") or 1.0)
    gam = float(recipe.get("gamma") or 1.0)
    if (
        abs(sat - 1.0) > 1e-3
        or abs(bri) > 1e-3
        or abs(con - 1.0) > 1e-3
        or abs(gam - 1.0) > 1e-3
    ):
        vf.append(f"eq=contrast={con}:brightness={bri}:saturation={sat}:gamma={gam}")
        applied.append("color")
    hue_deg = float(recipe.get("hue_deg") or 0.0)
    if abs(hue_deg) > 1e-3:
        vf.append(f"hue=h={hue_deg}")
        applied.append(f"hue{hue_deg:g}")
    grain = float(recipe.get("grain") or 0)
    if grain > 0:
        vf.append(f"noise=alls={int(grain)}:allf=t")
        applied.append("grain")

    # ── Audio (đòn chống-trùng số 1) ─────────────────────────────────────
    bgm = recipe.get("bgm", "keep")
    audio_changed = False
    audio_inputs: list[str] = []  # extra -i sau video gốc (index 1,2,…)
    base_alabel = "0:a"  # nhãn audio nền
    extra_chain = ""  # đoạn filter sinh nhãn [abase] (vd amix)

    demucs_error: str | None = None
    if bgm in ("strip", "replace") and has_audio:
        try:
            sep = separate_audio(str(src))
        except Exception as e:  # degrade mềm: vẫn render visual
            demucs_error = str(e)[-200:]
            log.warning("demucs_unavailable_degrade", error=demucs_error)
            sep = {"stems": {}}
        vocals = sep["stems"].get("vocals")
        if vocals:
            audio_inputs += ["-i", vocals]  # input 1 = vocals
            audio_changed = True
            new_bgm = recipe.get("new_bgm_path")
            new_bgm_ok = bool(new_bgm) and Path(str(new_bgm)).exists()
            if bgm == "replace" and new_bgm_ok:
                audio_inputs += ["-i", str(new_bgm)]  # input 2 = nhạc mới
                gain = float(recipe.get("bgm_gain_db") or -6.0)
                extra_chain = (
                    f"[2:a]volume={gain}dB[bg];[1:a][bg]amix=inputs=2:duration=first[abase]"
                )
                base_alabel = "abase"
                applied.append("replace_bgm")
            else:
                # strip, HOẶC replace nhưng thiếu/sai file nhạc → AN TOÀN: bỏ nhạc
                # (giữ giọng) thay vì im lặng giữ nguyên audio gốc (đòn dedup hỏng).
                base_alabel = "1:a"
                if bgm == "replace":
                    applied.append("replace_no_bgm→strip")
                else:
                    applied.append("strip_bgm")

    # Chỉ xử lý audio khi video CÓ audio stream (clip ghép có thể không có).
    has_audio_work = has_audio and audio_changed

    # ── Lắp filtergraph + map (chung cho mọi codec) ──────────────────────
    fc: list[str] = []
    if vf:
        fc.append(f"[0:v]{','.join(vf)}[vout]")
    vmap = "[vout]" if vf else "0:v"

    amap = "0:a?"
    if has_audio_work:
        if extra_chain:
            fc.append(extra_chain)  # → [abase]
            amap = "[abase]"  # replace_bgm
        else:
            amap = base_alabel  # strip: '1:a' (map thẳng, không qua filter)

    # B12/16 — ghi ATOMIC: render ra .part.<ext> rồi rename. FFmpeg bị kill giữa
    # chừng KHÔNG để lại file _recut.mp4 hỏng (mà skip-existing tưởng đã xong).
    # GIỮ đuôi gốc (.mp4) để ffmpeg suy ra muxer — '.part' trơ → "Unable to
    # choose output format".
    tmp_out = out.with_suffix(f".part{out.suffix}")

    # A7 — metadata: xoá nguồn (-map_metadata -1) + gắn title/comment riêng → chống
    # "reused content" (YouTube đối chiếu cả metadata, không chỉ pixel/audio).
    meta_args: list[str] = []
    if recipe.get("strip_metadata", True):
        meta_args += ["-map_metadata", "-1"]
        applied.append("strip_meta")
    if recipe.get("title"):
        meta_args += ["-metadata", f"title={recipe['title']}"]
    if recipe.get("comment"):
        meta_args += ["-metadata", f"comment={recipe['comment']}"]

    def assemble(vcodec_args: list[str]) -> list[str]:
        cmd = ["ffmpeg", "-y", "-i", str(src), *audio_inputs]
        if fc:
            cmd += ["-filter_complex", ";".join(fc)]
        cmd += ["-map", vmap, "-map", amap, *vcodec_args]
        cmd += ["-c:a", "aac", "-b:a", "192k", *meta_args, str(tmp_out)]
        return cmd

    # B17 — bitrate theo ĐỘ PHÂN GIẢI (8M cứng làm 4K vỡ, 480p phí). x264 dùng
    # CRF (đã độc-lập-độ-phân-giải). NVENC dùng -b:v scale theo chiều cao.
    def _target_bitrate(h: int) -> str:
        if h >= 2000:
            return "40M"  # 4K
        if h >= 1300:
            return "18M"  # 1440p
        if h >= 1000:
            return "10M"  # 1080p
        if h >= 700:
            return "6M"  # 720p
        return "3M"  # ≤480p

    vbit = _target_bitrate(H) if H else "8M"
    nvenc_args = [
        "-c:v", "h264_nvenc", "-preset", "p4",
        "-b:v", vbit, "-maxrate", vbit, "-bufsize", vbit,
    ]
    x264_args = ["-c:v", "libx264", "-crf", "20", "-preset", "medium"]

    # B1 — bị hủy trong lúc Demucs (trước ffmpeg)? Bỏ luôn, không encode.
    def _cancelled_result() -> dict:
        with contextlib.suppress(OSError):
            tmp_out.unlink(missing_ok=True)
        _CANCELLED.discard(job_id or "")
        return {
            "ok": False, "out_path": str(out), "duration_sec": probe["duration"],
            "audio_changed": audio_changed, "applied": applied,
            "elapsed_ms": int((time.time() - t0) * 1000),
            "cancelled": True, "error": "cancelled",
        }

    if _is_cancelled(job_id):
        return _cancelled_result()

    log.info("recut_ffmpeg", applied=applied, nvenc=use_nvenc, job_id=job_id)
    encoder = "nvenc" if use_nvenc else "x264"
    rc, err = _run_ffmpeg(assemble(nvenc_args if use_nvenc else x264_args), job_id)
    if _is_cancelled(job_id):
        return _cancelled_result()
    # B1(cũ) — NVENC fail (driver/không có/đầy session) → fallback CPU libx264.
    if rc != 0 and use_nvenc:
        log.warning("nvenc_failed_fallback_x264", err=err[-300:])
        encoder = "x264(fallback)"
        applied.append("cpu_fallback")
        rc, err = _run_ffmpeg(assemble(x264_args), job_id)
        if _is_cancelled(job_id):
            return _cancelled_result()

    if rc != 0:
        with contextlib.suppress(OSError):
            tmp_out.unlink(missing_ok=True)
        return {
            "ok": False, "out_path": str(out), "duration_sec": probe["duration"],
            "audio_changed": audio_changed, "applied": applied,
            "elapsed_ms": int((time.time() - t0) * 1000),
            "error": err[-600:],
        }

    # rename atomic .part → out
    try:
        os.replace(str(tmp_out), str(out))
    except OSError as e:
        return {
            "ok": False, "out_path": str(out), "duration_sec": probe["duration"],
            "audio_changed": audio_changed, "applied": applied,
            "elapsed_ms": int((time.time() - t0) * 1000),
            "error": f"rename .part lỗi: {e}",
        }

    out_dur = _ffprobe(str(out))["duration"] if out.exists() else 0.0
    _CANCELLED.discard(job_id or "")  # B1 — dọn cờ hủy sau khi xong
    applied.append(f"enc:{encoder}")
    if demucs_error:
        applied.append("bgm_skipped(demucs_unavailable)")
    # B2 — dọn stems Demucs sau render (tránh phình cache ~50MB/clip x 3000 tập).
    if recipe.get("cleanup_stems") and bgm in ("strip", "replace"):
        shutil.rmtree(_stems_base_dir(src), ignore_errors=True)
        applied.append("stems_cleaned")
    return {
        "ok": True, "out_path": str(out), "duration_sec": out_dur,
        "audio_changed": audio_changed, "applied": applied,
        "elapsed_ms": int((time.time() - t0) * 1000),
        "error": (f"demucs degrade: {demucs_error}" if demucs_error else None),
    }


def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None
