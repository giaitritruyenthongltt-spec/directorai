/**
 * scene-probe — gọi THẲNG sidecar /scenes (PySceneDetect) lấy SỐ KHÁCH QUAN để
 * phân tích chất lượng tách cảnh, không cần panel/Premiere.
 *
 *   node tools/scene-probe.mjs "<video>" [detector] [threshold] [minLen]
 *   vd: node tools/scene-probe.mjs "E:/T11/7_nerf_full.mp4" adaptive 3 1
 *
 * In: fps · #cảnh · min/median/max/tổng độ dài · 8 cảnh đầu (start→dur).
 * thumbnails=false (chỉ cần số). Dùng để: so detector/ngưỡng + kiểm phân bố.
 */
const [, , path, detector = 'adaptive', thrRaw, minRaw] = process.argv;
if (!path) {
  console.error('cần <video path>');
  process.exit(1);
}
const threshold = thrRaw != null ? Number(thrRaw) : detector === 'adaptive' ? 3 : 27;
const minLen = minRaw != null ? Number(minRaw) : 1.0;

const body = {
  media_path: path,
  detector,
  min_scene_len_sec: minLen,
  thumbnails: false,
  group: false,
  semantic: false,
};
if (detector === 'adaptive') body.adaptive_threshold = threshold;
else body.threshold = threshold;

const t0 = Date.now();
const res = await fetch('http://127.0.0.1:8000/scenes', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).catch((e) => {
  console.error('SIDECAR_ERR ' + e.message);
  process.exit(1);
});
const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
if (!res.ok) {
  console.error(`HTTP ${res.status}: ${await res.text()}`);
  process.exit(1);
}
const r = await res.json();
const scenes = r.scenes ?? [];
const durs = scenes.map((s) => s.duration).sort((a, b) => a - b);
const med = durs.length ? durs[Math.floor(durs.length / 2)] : 0;
const sum = durs.reduce((a, b) => a + b, 0);
const r1 = (n) => Math.round(n * 10) / 10;
console.log(
  JSON.stringify(
    {
      file: path,
      detector: r.detector,
      threshold,
      minLen,
      fps: r.fps,
      sceneCount: scenes.length,
      durMin: r1(durs[0] ?? 0),
      durMedian: r1(med),
      durMax: r1(durs[durs.length - 1] ?? 0),
      totalSec: r1(sum),
      elapsedSec: Number(elapsed),
      first8: scenes
        .slice(0, 8)
        .map((s) => `#${s.index + 1} @${r1(s.start)}s ·${r1(s.duration)}s`),
    },
    null,
    2
  )
);
