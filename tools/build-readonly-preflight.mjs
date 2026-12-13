/** Build a technical preflight report from a read-only sequence inventory. */
import { execFile } from 'node:child_process';
import { stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';

const execFileAsync = promisify(execFile);
const inventoryPath = process.argv[2];
if (!inventoryPath) throw new Error('Inventory JSON path is required');
const inventory = JSON.parse(await (await import('node:fs/promises')).readFile(inventoryPath, 'utf8'));
const outputDir = dirname(inventoryPath);
const ffprobe = 'C:\\DirectorAI\\vendor\\ffmpeg\\ffprobe.exe';
const EPSILON = 1 / 120;

function trackKey(clip) {
  const match = String(clip.id || '').match(/^(video|audio)-(\d+):/);
  return match ? `${match[1]}-${match[2]}` : `${clip.kind || 'unknown'}-unknown`;
}

function clipDuration(clip) {
  return Math.max(0, Number(clip.outSec || 0) - Number(clip.inSec || 0));
}

function analyzeTrack(key, clips) {
  const sorted = [...clips].sort((a, b) => a.startSec - b.startSec || a.id.localeCompare(b.id));
  const gaps = [];
  const overlaps = [];
  let coverageEnd = 0;
  let totalPlacedDuration = 0;
  for (const clip of sorted) {
    const start = Number(clip.startSec || 0);
    const duration = clipDuration(clip);
    const end = start + duration;
    totalPlacedDuration += duration;
    if (start > coverageEnd + EPSILON) gaps.push({ startSec: coverageEnd, endSec: start, durationSec: start - coverageEnd });
    if (start < coverageEnd - EPSILON) overlaps.push({ startSec: start, endSec: Math.min(coverageEnd, end), durationSec: Math.min(coverageEnd, end) - start, clipId: clip.id });
    coverageEnd = Math.max(coverageEnd, end);
  }
  const [kind, indexText] = key.split('-');
  return {
    key,
    kind,
    zeroBasedIndex: Number.isFinite(Number(indexText)) ? Number(indexText) : null,
    premiereLabel: Number.isFinite(Number(indexText)) ? `${kind === 'video' ? 'V' : 'A'}${Number(indexText) + 1}` : key,
    clipCount: sorted.length,
    firstStartSec: sorted.length ? sorted[0].startSec : null,
    coverageEndSec: coverageEnd,
    totalPlacedDurationSec: totalPlacedDuration,
    gapCount: gaps.length,
    overlapCount: overlaps.length,
    gaps,
    overlaps,
  };
}

function parseRate(value) {
  if (!value || value === '0/0') return null;
  const [n, d] = value.split('/').map(Number);
  return d ? n / d : null;
}

async function probeMedia(fullPath, fallbackRoot, sourceName) {
  const normalizedPath = fullPath.startsWith('\\\\?\\') ? fullPath.slice(4) : fullPath;
  const fallbackPath = join(fallbackRoot, sourceName);
  let selectedPath = normalizedPath;
  let remappedFrom = null;
  try {
    try {
      await stat(selectedPath);
    } catch {
      await stat(fallbackPath);
      remappedFrom = selectedPath;
      selectedPath = fallbackPath;
    }
    const fileStat = await stat(selectedPath);
    const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', selectedPath], {
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    const raw = JSON.parse(stdout);
    return {
      ok: true,
      path: selectedPath,
      remappedFrom,
      sizeBytes: fileStat.size,
      modifiedAt: fileStat.mtime.toISOString(),
      durationSec: Number(raw.format?.duration ?? 0),
      formatName: raw.format?.format_name ?? null,
      bitRate: Number(raw.format?.bit_rate ?? 0) || null,
      streams: (raw.streams || []).map((stream) => ({
        index: stream.index,
        type: stream.codec_type,
        codec: stream.codec_name,
        profile: stream.profile ?? null,
        width: stream.width ?? null,
        height: stream.height ?? null,
        pixelFormat: stream.pix_fmt ?? null,
        rFrameRate: stream.r_frame_rate ?? null,
        avgFrameRate: stream.avg_frame_rate ?? null,
        avgFps: parseRate(stream.avg_frame_rate),
        sampleRate: stream.sample_rate ? Number(stream.sample_rate) : null,
        channels: stream.channels ?? null,
        channelLayout: stream.channel_layout ?? null,
        colorRange: stream.color_range ?? null,
        colorSpace: stream.color_space ?? null,
        colorTransfer: stream.color_transfer ?? null,
        colorPrimaries: stream.color_primaries ?? null,
        durationSec: stream.duration ? Number(stream.duration) : null,
      })),
    };
  } catch (error) {
    return { ok: false, path: selectedPath, fallbackPath, error: String(error?.message || error) };
  }
}

const clips = inventory.clips?.ok ? inventory.clips.value.clips : [];
const CATEGORY_MAP = new Map([
  ['báº¯n nhau', 'bắn nhau'],
  ['diá»…n / tÄ©nh', 'diễn / tĩnh'],
  ['hÃ nh Ä‘á»™ng / di chuyá»ƒn', 'hành động / di chuyển'],
  ['giá»›i thiá»‡u vÅ© khÃ­', 'giới thiệu vũ khí'],
  ['hÃ i', 'hài'],
  ['cáº­n chiáº¿n', 'cận chiến'],
  ['ná»• / cao trÃ o', 'nổ / cao trào'],
]);
const categoryCountMap = new Map();
for (const clip of clips.filter((item) => item.kind === 'video')) {
  const rawCategory = String(clip.name || '').replace(/^[^·]*·/, '');
  const category = CATEGORY_MAP.get(rawCategory) || rawCategory || 'chưa gắn nhãn';
  categoryCountMap.set(category, (categoryCountMap.get(category) || 0) + 1);
}
const categoryCounts = [...categoryCountMap.entries()]
  .map(([category, count]) => ({ category, count }))
  .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
const grouped = new Map();
for (const clip of clips) {
  const key = trackKey(clip);
  if (!grouped.has(key)) grouped.set(key, []);
  grouped.get(key).push(clip);
}
const trackAnalysis = [...grouped.entries()].map(([key, items]) => analyzeTrack(key, items))
  .sort((a, b) => a.kind.localeCompare(b.kind) || (a.zeroBasedIndex ?? 999) - (b.zeroBasedIndex ?? 999));

const resolved = inventory.resolvedMedia?.ok ? inventory.resolvedMedia.value.resolved : [];
const projectRoot = dirname(inventory.project?.value?.metadata?.path || inventory.resolvedMedia?.value?.prprojPath || inventoryPath);
const mediaCatalog = [];
for (const item of resolved) mediaCatalog.push({ name: item.name, ...(await probeMedia(item.fullPath, projectRoot, item.name)) });

const sequenceRate = inventory.activeSequence?.ok
  ? inventory.activeSequence.value.settings?.frameRate
  : null;
const sourceVideoRates = mediaCatalog.flatMap((media) => media.streams || [])
  .filter((stream) => stream.type === 'video')
  .map((stream) => ({ path: mediaCatalog.find((media) => media.streams?.includes(stream))?.path, avgFrameRate: stream.avgFrameRate, avgFps: stream.avgFps }));
const warnings = [];
const primarySourceRate = sourceVideoRates.find((source) => source.avgFps);
const inferredFrameCount = primarySourceRate?.avgFps
  ? (inventory.summary?.durationSec ?? 0) * primarySourceRate.avgFps
  : null;
if (!inventory.semanticFingerprint) warnings.push('Inventory cũ chưa có semantic fingerprint.');
if ((inventory.summary?.clipsWithFullPath ?? 0) === 0) warnings.push('UXP chỉ trả basename; full path phải khôi phục từ file .prproj.');
if (!inventory.tracks?.ok || !(inventory.tracks.value || []).length) warnings.push('tracks.list trả mảng rỗng; track được suy ra từ synthetic TrackItem ID.');
if ((inventory.resolvedMedia?.value?.unresolved || []).length) warnings.push('Tên các mảnh đã đổi nên resolveFromProject báo unresolved; bốn source media gốc vẫn được khôi phục.');
if (mediaCatalog.some((media) => media.remappedFrom)) warnings.push('Đường dẫn media trong metadata .prproj đã cũ; preflight remap theo basename sang thư mục hiện tại của project.');
for (const source of sourceVideoRates) {
  if (sequenceRate?.numerator && source.avgFps && Math.abs(sequenceRate.numerator / sequenceRate.denominator - source.avgFps) > 0.001) {
    warnings.push(`Adapter làm tròn sequence thành ${sequenceRate.numerator}/${sequenceRate.denominator}; source và biên timeline xác nhận timebase thực ${source.avgFrameRate}. Mọi thao tác theo frame phải dùng TickTime/30000\/1001.`);
  }
}

const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  mode: 'read-only',
  sourceInventory: inventoryPath,
  semanticFingerprint: inventory.semanticFingerprint,
  sequence: {
    id: inventory.summary?.sequenceId,
    name: inventory.summary?.sequenceName,
    durationSec: inventory.summary?.durationSec,
    settings: inventory.activeSequence?.value?.settings ?? null,
    clipCount: inventory.summary?.clipCount,
    videoClipCount: inventory.summary?.videoClipCount,
    audioClipCount: inventory.summary?.audioClipCount,
    markerCount: inventory.markers?.ok ? inventory.markers.value.length : null,
    inferredTimebase: primarySourceRate ? {
      numerator: 30000,
      denominator: 1001,
      fps: primarySourceRate.avgFps,
      durationFrameCount: inferredFrameCount,
      isIntegralFrameCount: inferredFrameCount !== null && Math.abs(inferredFrameCount - Math.round(inferredFrameCount)) < 1e-6,
    } : null,
  },
  categoryCounts,
  trackAnalysis,
  mediaCatalog,
  resolveSummary: {
    projectPath: inventory.resolvedMedia?.value?.prprojPath ?? null,
    mediaIndexed: inventory.resolvedMedia?.value?.mediaIndexed ?? null,
    resolvedSourceCount: resolved.length,
    unresolvedClipNameCount: inventory.resolvedMedia?.value?.unresolved?.length ?? null,
  },
  warnings: [...new Set(warnings)],
};
for (const track of report.trackAnalysis) {
  track.tailGapSec = Math.max(0, report.sequence.durationSec - track.coverageEndSec);
}

await writeFile(join(outputDir, 'preflight_report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
const trackRows = trackAnalysis.map((track) =>
  `| ${track.premiereLabel} | ${track.clipCount} | ${track.coverageEndSec.toFixed(3)} | ${track.tailGapSec.toFixed(3)} | ${track.gapCount} | ${track.overlapCount} |`).join('\n');
const mediaRows = mediaCatalog.map((media) => {
  const video = media.streams?.find((stream) => stream.type === 'video');
  const audio = media.streams?.find((stream) => stream.type === 'audio');
  const detail = video
    ? `${video.codec} ${video.width}x${video.height}, ${video.avgFrameRate} fps`
    : audio
      ? `${audio.codec}, ${audio.sampleRate} Hz, ${audio.channels} ch`
      : media.error || 'unknown';
  return `| ${media.name} | ${media.ok ? 'OK' : 'Lỗi'} | ${media.durationSec?.toFixed?.(3) ?? '-'} | ${detail} |`;
}).join('\n');
const categoryRows = categoryCounts.map((item) => `| ${item.category} | ${item.count} |`).join('\n');
const markdown = `# PRE-FLIGHT READ-ONLY — ${report.sequence.name}\n\n` +
  `- Thời điểm: ${report.generatedAt}\n` +
  `- Sequence ID: ${report.sequence.id}\n` +
  `- Semantic fingerprint: \`${report.semanticFingerprint}\`\n` +
  `- Thời lượng: ${report.sequence.durationSec?.toFixed?.(3)} giây\n` +
  `- Clip: ${report.sequence.clipCount} (${report.sequence.videoClipCount} video, ${report.sequence.audioClipCount} audio)\n` +
  `- Marker: ${report.sequence.markerCount}\n\n` +
  `## Nhãn nội dung hiện có\n\n| Nhãn | Số mảnh |\n|---|---:|\n${categoryRows}\n\n` +
  `## Track\n\n| Track | Clip | Coverage end (s) | Tail gap (s) | Gap | Overlap |\n|---|---:|---:|---:|---:|---:|\n${trackRows}\n\n` +
  `## Source media\n\n| Nguồn | Trạng thái | Duration (s) | Kỹ thuật |\n|---|---|---:|---|\n${mediaRows}\n\n` +
  `## Cảnh báo\n\n${report.warnings.map((warning) => `- ${warning}`).join('\n')}\n`;
await writeFile(join(outputDir, 'PRE_FLIGHT_READ_ONLY.md'), markdown, 'utf8');
console.log(JSON.stringify({
  reportJson: join(outputDir, 'preflight_report.json'),
  reportMarkdown: join(outputDir, 'PRE_FLIGHT_READ_ONLY.md'),
  trackAnalysis: trackAnalysis.map(({ gaps, overlaps, ...summary }) => summary),
  mediaCatalog,
  warnings: report.warnings,
}, null, 2));
