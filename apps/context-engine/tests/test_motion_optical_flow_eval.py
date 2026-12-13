"""P4a+4d — EVAL ĐO ĐƯỢC: optical-flow motion vs mean-diff baseline.

Nguyên tắc Phase 4: nâng cấp CHỈ được nhận khi có SỐ ĐO cải thiện vs baseline,
không "cảm tính tốt hơn". Test này dựng 4 chuỗi frame TỔNG HỢP (deterministic,
không cần media/ffmpeg → CI nhanh) với mức motion BIẾT TRƯỚC + 1 confounder
(nhấp-nháy độ-sáng) rồi đo:

  ground-truth motion thật:   static ≈ flicker  <  slow_pan  <  fast_motion
  (flicker = ĐỨNG YÊN nhưng độ-sáng dao động mạnh → KHÔNG có chuyển động thật)

Kết quả cần chứng minh (numeric):
  1. CẢ HAI xếp đúng real-motion: static < slow < fast.
  2. optical-flow BỀN với flicker: flow(flicker) ~ static (thấp).
  3. mean-diff BỊ LỪA: meandiff(flicker) CAO (> slow) — đọc nhầm flicker = động.
  → optical-flow xếp confounder ĐÚNG nơi mean-diff SAI = cải thiện đo-được.
"""

from __future__ import annotations

import numpy as np
import pytest

from directorai_context.modules.scene_class import _motion_score, _motion_score_flow

H, W, N = 240, 320, 8
BOX = 40


def _static() -> list[np.ndarray]:
    return [np.full((H, W), 100, np.uint8) for _ in range(N)]


def _moving(px_per_frame: int) -> list[np.ndarray]:
    """Hộp trắng trên nền xám, dịch px_per_frame mỗi frame (chuyển động THẬT)."""
    frames = []
    for i in range(N):
        f = np.full((H, W), 100, np.uint8)
        x = 20 + px_per_frame * i
        f[100 : 100 + BOX, x : x + BOX] = 255
        frames.append(f)
    return frames


def _flicker_static() -> list[np.ndarray]:
    """Hộp ĐỨNG YÊN nhưng NỀN nhấp-nháy sáng 60<->140 mỗi frame (confounder:
    không chuyển động thật, nhưng đổi cường độ mạnh)."""
    frames = []
    for i in range(N):
        bg = 60 if i % 2 == 0 else 140
        f = np.full((H, W), bg, np.uint8)
        f[100 : 100 + BOX, 140 : 140 + BOX] = 255  # vị trí CỐ ĐỊNH
        frames.append(f)
    return frames


def test_optical_flow_ranks_real_motion_monotonic() -> None:
    """CỔNG 1: cả 2 phương pháp xếp ĐÚNG theo real-motion (static<slow<fast)."""
    s = _static()
    slow = _moving(2)
    fast = _moving(20)
    for fn in (_motion_score, _motion_score_flow):
        assert fn(s) < fn(slow) < fn(fast), fn.__name__


def test_optical_flow_robust_to_brightness_flicker() -> None:
    """CỔNG 2 (cải thiện CHÍNH): flicker = đứng yên. optical-flow đọc THẤP (đúng);
    mean-diff đọc CAO (sai). Đây là chỗ optical-flow hơn baseline — đo bằng số."""
    flicker = _flicker_static()
    slow = _moving(2)

    flow_flicker = _motion_score_flow(flicker)
    flow_slow = _motion_score_flow(slow)
    md_flicker = _motion_score(flicker)
    md_slow = _motion_score(slow)

    # optical-flow: flicker ~ static (gần 0), CHẮC CHẮN < slow (có chuyển động thật).
    assert flow_flicker < flow_slow, f"flow flicker={flow_flicker} phải < slow={flow_slow}"
    assert flow_flicker < 0.05, f"flow flicker={flow_flicker} phải ~0 (không động thật)"

    # mean-diff BỊ LỪA: flicker (đứng yên) đọc CAO hơn slow (động thật) → SAI thứ tự.
    assert md_flicker > md_slow, "mean-diff đáng lẽ bị lừa bởi flicker (đọc cao hơn slow)"

    # KẾT LUẬN đo-được: trên confounder, flow xếp đúng (thấp) nơi mean-diff sai (cao).
    # tỉ lệ lừa của mean-diff vs độ-bền của flow:
    assert (md_flicker / max(md_slow, 1e-6)) > 2.0  # mean-diff lua >=2x sai
    assert (flow_flicker / max(flow_slow, 1e-6)) < 0.5  # flow ben: flicker < nua slow


def test_optical_flow_score_in_range() -> None:
    """Score luôn trong [0,1] (kể cả fast-motion) — dùng được cho phân-bố P2."""
    for frames in (_static(), _moving(2), _moving(40), _flicker_static()):
        v = _motion_score_flow(frames)
        assert 0.0 <= v <= 1.0


@pytest.mark.parametrize("n", [0, 1])
def test_too_few_frames_returns_zero(n: int) -> None:
    frames = [np.full((H, W), 100, np.uint8) for _ in range(n)]
    assert _motion_score_flow(frames) == 0.0
