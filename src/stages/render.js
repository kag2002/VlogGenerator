import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getFfmpegPath, getFfprobePath, getProjectDir } from '../utils/paths.js';
import { mapPool, runCmd } from '../utils/exec.js';
import { appendRun, markStageDone, readProjectState } from '../utils/state.js';
import { loadTheme, renderOverlaysToPngs } from '../overlays/render-overlays.js';

let _vtSupported = null;
function supportsVideoToolbox(ffmpeg) {
  if (process.env.VLOG_ENCODER === 'libx264') return false;
  if (process.platform !== 'darwin') return false;
  if (_vtSupported !== null) return _vtSupported;
  try {
    const out = execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    _vtSupported = out.includes('h264_videotoolbox');
  } catch {
    _vtSupported = false;
  }
  return _vtSupported;
}

function getVideoEncoderArgs(ffmpeg, { isFinal = false } = {}) {
  if (supportsVideoToolbox(ffmpeg)) {
    return ['-c:v', 'h264_videotoolbox', '-q:v', isFinal ? '70' : '78', '-allow_sw', '1', '-pix_fmt', 'yuv420p'];
  }
  return ['-c:v', 'libx264', '-preset', isFinal ? 'medium' : 'fast', '-crf', isFinal ? '19' : '16', '-pix_fmt', 'yuv420p'];
}

export function formatSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(rem, 3)}`;
}

export function formatMmSs(sec) {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function buildSrtAndTranscript(voiceTiming, edlOverlays = []) {
  const fps = voiceTiming.fps || 30;
  const captionOverlays = (edlOverlays || [])
    .filter((o) => o.type === 'Caption')
    .sort((a, b) => a.start - b.start);

  const srtBlocks = [];
  if (captionOverlays.length > 0) {
    captionOverlays.forEach((ov, i) => {
      const lines = ov.props?.lines?.length ? ov.props.lines : [ov.props?.text || ''];
      srtBlocks.push(
        `${i + 1}\n${formatSrtTime(ov.start / fps)} --> ${formatSrtTime(ov.end / fps)}\n${lines.join('\n')}`
      );
    });
  } else {
    let idx = 1;
    for (const c of voiceTiming.cues) {
      if (c.silent || !c.text) continue;
      srtBlocks.push(
        `${idx++}\n${formatSrtTime(c.startFrame / fps)} --> ${formatSrtTime((c.startFrame + c.speechFrames) / fps)}\n${c.text}`
      );
    }
  }

  const transcriptLines = [];
  for (const c of voiceTiming.cues) {
    if (c.silent || !c.text) continue;
    const t0 = formatMmSs(c.startFrame / fps);
    const t1 = formatMmSs((c.startFrame + c.speechFrames) / fps);
    transcriptLines.push(`${t0} - ${t1}: ${c.text.replace(/\[[^\]]+\]/g, '').replace(/\s+/g, ' ').trim()}`);
  }

  return {
    srt: srtBlocks.join('\n\n') + '\n',
    transcript: transcriptLines.join('\n') + '\n',
  };
}

export function buildClipVideoFilter({ media, clip, width, height, fps }) {
  const lenFrames = clip.end - clip.start;
  const speed = Number(clip.speed ?? 1.0);
  const [fx, fy] = clip.focus || [0.5, 0.45];
  const targetAR = width / height;
  const srcAR = media.width && media.height ? media.width / media.height : targetAR;
  const needsContainBlur = Math.abs(srcAR - targetAR) > 0.14;

  if (media.type === 'image') {
    const startScale = clip.kenBurns?.startScale ?? 1.0;
    const endScale = clip.kenBurns?.endScale ?? 1.06;
    const step = ((endScale - startScale) / Math.max(1, lenFrames)).toFixed(6);
    const xExpr = `max(0,min(iw-iw/zoom,${fx.toFixed(3)}*iw-(iw/zoom/2)))`;
    const yExpr = `max(0,min(ih-ih/zoom,${fy.toFixed(3)}*ih-(ih/zoom/2)))`;

    if (needsContainBlur) {
      // Zero-crop full-frame presentation + 2x supersampled zoompan to eliminate integer-pixel jitter
      const ssW = width * 2;
      const ssH = height * 2;
      return [
        `[0:v]split=2[bg][fg]`,
        `[bg]scale=${ssW}:${ssH}:force_original_aspect_ratio=increase,crop=${ssW}:${ssH},boxblur=40:4,eq=brightness=-0.16,setsar=1[bg2]`,
        `[fg]scale=${ssW}:${ssH}:force_original_aspect_ratio=decrease,setsar=1[fg2]`,
        `[bg2][fg2]overlay=(W-w)/2:(H-h)/2,zoompan=z='min(${startScale}+on*${step},${endScale})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${lenFrames}:s=${ssW}x${ssH}:fps=${fps},scale=${width}:${height}:flags=lanczos,setpts=PTS-STARTPTS,setsar=1,format=yuv420p[vout]`,
      ].join(';');
    }

    const baseW = width * 2;
    const baseH = height * 2;
    return [
      `scale=${baseW}:${baseH}:force_original_aspect_ratio=increase`,
      `crop=${baseW}:${baseH}`,
      `zoompan=z='min(${startScale}+on*${step},${endScale})':x='${xExpr}':y='${yExpr}':d=${lenFrames}:s=${baseW}x${baseH}:fps=${fps}`,
      `scale=${width}:${height}:flags=lanczos`,
      'setpts=PTS-STARTPTS',
      'setsar=1',
      'format=yuv420p',
    ].join(',');
  }

  const ptsExpr = speed === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${speed}`;
  const trimPart = `setpts=${ptsExpr},fps=${fps}`;

  if (needsContainBlur) {
    // Full-frame contain foreground over softly blurred background (zero unwanted crop, zero black bars)
    return [
      `[0:v]${trimPart},split=2[bg][fg]`,
      `[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=26:4,eq=brightness=-0.14,setsar=1[bg2]`,
      `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease,setsar=1[fg2]`,
      `[bg2][fg2]overlay=(W-w)/2:(H-h)/2,trim=end_frame=${lenFrames},setpts=PTS-STARTPTS,setsar=1,format=yuv420p[vout]`,
    ].join(';');
  }

  const cropX = `max(0,min(iw-${width},iw*${fx.toFixed(3)}-${width}/2))`;
  const cropY = `max(0,min(ih-${height},ih*${fy.toFixed(3)}-${height}/2))`;
  return `${trimPart},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:'${cropX}':'${cropY}',trim=end_frame=${lenFrames},setpts=PTS-STARTPTS,setsar=1,format=yuv420p`;
}

async function renderClipSegment({ clip, media, ingestItem, sourceRoot, width, height, fps, outVideo, outAudio }) {
  const ffmpeg = getFfmpegPath();
  const lenFrames = clip.end - clip.start;
  const durSec = lenFrames / fps;
  const speed = Number(clip.speed ?? 1.0);
  const absSrc = ingestItem?.proxyPath && fs.existsSync(ingestItem.proxyPath)
    ? ingestItem.proxyPath
    : path.join(sourceRoot, media.path);

  const filter = buildClipVideoFilter({ media, clip, width, height, fps });
  const isComplex = filter.includes('[vout]');

  const vArgs = ['-y'];
  if (media.type === 'image') {
    vArgs.push('-loop', '1', '-t', String(Math.ceil(durSec) + 1), '-i', absSrc);
  } else {
    const srcDur = durSec * speed + 0.35;
    vArgs.push('-ss', Number(clip.srcIn || 0).toFixed(3), '-t', srcDur.toFixed(3), '-i', absSrc);
  }

  if (isComplex) {
    vArgs.push('-filter_complex', filter, '-map', '[vout]');
  } else {
    vArgs.push('-vf', filter);
  }
  vArgs.push(
    '-frames:v', String(lenFrames),
    '-r', String(fps), '-vsync', 'cfr',
    '-an',
    ...getVideoEncoderArgs(ffmpeg, { isFinal: false }),
    outVideo
  );
  await runCmd(ffmpeg, vArgs);

  // Clip audio track (48kHz stereo WAV, exact durSec)
  const mode = clip.audio?.mode || 'mute';
  if (media.type === 'video' && media.hasAudio && mode !== 'mute') {
    const gainDb = mode === 'nat' ? 0 : Number(clip.audio?.gainDb ?? -20);
    const fadeSec = Math.min(0.3, durSec / 3);
    const fadeOutStart = Math.max(0, durSec - fadeSec);
    const aFilters = [];
    if (speed !== 1.0) aFilters.push(`atempo=${speed}`);
    aFilters.push(`volume=${gainDb}dB`);
    aFilters.push(`afade=t=in:st=0:d=${fadeSec.toFixed(3)}`);
    aFilters.push(`afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeSec.toFixed(3)}`);
    aFilters.push('aresample=48000', 'aformat=channel_layouts=stereo', `apad=whole_dur=${durSec.toFixed(6)}`);

    await runCmd(ffmpeg, [
      '-y',
      '-ss', Number(clip.srcIn || 0).toFixed(3),
      '-t', (durSec * speed + 0.15).toFixed(3),
      '-i', absSrc,
      '-vn',
      '-af', aFilters.join(','),
      '-t', durSec.toFixed(6),
      '-c:a', 'pcm_s16le',
      outAudio,
    ]);
  } else {
    await runCmd(ffmpeg, [
      '-y',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
      '-t', durSec.toFixed(6),
      '-c:a', 'pcm_s16le',
      outAudio,
    ]);
  }
}

async function applyOverlaysChunked(inVideo, overlayAssets, fps, workDir, outVideo) {
  if (!overlayAssets.length) {
    fs.copyFileSync(inVideo, outVideo);
    return;
  }
  const ffmpeg = getFfmpegPath();
  const CHUNK_SIZE = 18;
  let current = inVideo;

  for (let offset = 0; offset < overlayAssets.length; offset += CHUNK_SIZE) {
    const chunk = overlayAssets.slice(offset, offset + CHUNK_SIZE);
    const isLast = offset + CHUNK_SIZE >= overlayAssets.length;
    const nextOut = isLast ? outVideo : path.join(workDir, `ov-pass-${offset}.mp4`);

    const args = ['-y', '-i', current];
    for (const oa of chunk) args.push('-i', oa.pngPath);

    const filters = [];
    let prevLabel = '0:v';
    for (let i = 0; i < chunk.length; i++) {
      const oa = chunk[i];
      const nextLabel = `v${i + 1}`;
      filters.push(`[${prevLabel}][${i + 1}:v]overlay=0:0:enable='between(n,${oa.overlay.start},${oa.overlay.end - 1})'[${nextLabel}]`);
      prevLabel = nextLabel;
    }

    args.push(
      '-filter_complex', filters.join(';'),
      '-map', `[${prevLabel}]`,
      '-r', String(fps), '-vsync', 'cfr',
      ...getVideoEncoderArgs(ffmpeg, { isFinal: isLast }),
      '-an',
      nextOut
    );
    await runCmd(ffmpeg, args);
    current = nextOut;
  }
}

function buildBgmVolumeExpr(voiceTiming) {
  if (!voiceTiming || !Array.isArray(voiceTiming.cues)) return '0.14';
  const fps = voiceTiming.fps || 30;
  // Mute BGM during nat-audio cues (piano, live band, speech) and boost slightly during silent intro
  let expr = '0.22';
  const introCue = voiceTiming.cues[0];
  if (introCue?.silent && introCue.audio !== 'nat') {
    const tEnd = (introCue.frames / fps).toFixed(2);
    expr = `if(lt(t,${tEnd}),0.42,${expr})`;
  }
  for (const c of voiceTiming.cues) {
    if (c.silent && c.audio === 'nat') {
      const t0 = Math.max(0, c.startFrame / fps - 0.15).toFixed(2);
      const t1 = ((c.startFrame + c.frames) / fps + 0.15).toFixed(2);
      expr = `if(between(t,${t0},${t1}),0.0,${expr})`;
    }
  }
  return expr;
}

async function mixAndNormalizeAudio({ voiceWav, clipAudioTrack, musicPath, voiceTiming, totalSec, loudness = -14, workDir, outAudio }) {
  const ffmpeg = getFfmpegPath();
  const rawMix = path.join(workDir, 'mix-raw.wav');

  const inputs = ['-y', '-i', voiceWav, '-i', clipAudioTrack];
  const hasMusic = musicPath && musicPath !== 'none' && fs.existsSync(musicPath);
  if (hasMusic) {
    inputs.push('-stream_loop', '-1', '-i', musicPath);
  }

  let filter;
  if (hasMusic) {
    const volExpr = buildBgmVolumeExpr(voiceTiming);
    const fadeOutSt = Math.max(0, totalSec - 2.0).toFixed(2);
    filter = [
      `[0:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${totalSec.toFixed(6)},atrim=0:${totalSec.toFixed(6)}[va]`,
      `[1:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${totalSec.toFixed(6)},atrim=0:${totalSec.toFixed(6)}[ca]`,
      `[2:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${totalSec.toFixed(6)},volume='${volExpr}':eval=frame,afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutSt}:d=2.0[ma]`,
      '[va][ca][ma]amix=inputs=3:duration=first:normalize=0[mixed]',
    ].join(';');
  } else {
    filter = [
      `[0:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${totalSec.toFixed(6)},atrim=0:${totalSec.toFixed(6)}[va]`,
      `[1:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${totalSec.toFixed(6)},atrim=0:${totalSec.toFixed(6)}[ca]`,
      '[va][ca]amix=inputs=2:duration=first:normalize=0[mixed]',
    ].join(';');
  }

  await runCmd(ffmpeg, [...inputs, '-filter_complex', filter, '-map', '[mixed]', '-c:a', 'pcm_s16le', rawMix]);

  // Two-pass loudnorm to hit -14 LUFS +/- 1 LU, TP <= -1.0 dBTP (target -1.6 to leave AAC headroom)
  const pass1 = await runCmd(ffmpeg, [
    '-i', rawMix,
    '-af', `loudnorm=I=${loudness}:TP=-1.6:LRA=11:print_format=json`,
    '-f', 'null', '-',
  ]);
  const jsonMatch = pass1.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  let normFilter = `loudnorm=I=${loudness}:TP=-1.6:LRA=11`;
  if (jsonMatch) {
    const m = JSON.parse(jsonMatch[0]);
    if (m.input_i !== '-inf') {
      normFilter = `loudnorm=I=${loudness}:TP=-1.6:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
    }
  }

  await runCmd(ffmpeg, [
    '-y',
    '-i', rawMix,
    '-af', `${normFilter},aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${totalSec.toFixed(6)},atrim=0:${totalSec.toFixed(6)}`,
    '-t', totalSec.toFixed(6),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    outAudio,
  ]);
}

export async function inspectRenderedMp4(mp4Path, { expectedWidth, expectedHeight, expectedFps = 30, expectedDurationSec, targetLoudness = -14, qaFinalDir }) {
  const ffprobe = getFfprobePath();
  const ffmpeg = getFfmpegPath();

  const { stdout } = await runCmd(ffprobe, [
    '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', mp4Path,
  ]);
  const d = JSON.parse(stdout);
  const v = (d.streams || []).find((s) => s.codec_type === 'video');
  const a = (d.streams || []).find((s) => s.codec_type === 'audio');

  const vDur = parseFloat(v?.duration || d.format?.duration || 0);
  const aDur = parseFloat(a?.duration || d.format?.duration || 0);
  const driftFrames = Math.abs(vDur - expectedDurationSec) * expectedFps;
  const avSyncFrames = Math.abs(vDur - aDur) * expectedFps;

  // Measure loudness
  const ln = await runCmd(ffmpeg, ['-i', mp4Path, '-af', `loudnorm=I=${targetLoudness}:TP=-1.0:LRA=11:print_format=json`, '-f', 'null', '-']);
  const lnMatch = ln.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  const measured = lnMatch ? JSON.parse(lnMatch[0]) : {};
  const measuredLufs = parseFloat(measured.input_i);
  const measuredTp = parseFloat(measured.input_tp);

  // Blackdetect (> 0.5s black segments)
  const bd = await runCmd(ffmpeg, ['-i', mp4Path, '-vf', 'blackdetect=d=0.5:pix_th=0.10', '-an', '-f', 'null', '-']);
  const blackSegments = [...bd.stderr.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)].map((m) => ({
    start: parseFloat(m[1]),
    end: parseFloat(m[2]),
    duration: parseFloat(m[3]),
  }));

  // Extract 6 QA frames evenly across final MP4
  const finalFrames = [];
  if (qaFinalDir) {
    fs.mkdirSync(qaFinalDir, { recursive: true });
    for (let i = 0; i < 6; i++) {
      const ts = Math.max(0.1, Math.min(vDur - 0.1, ((i + 0.5) / 6) * vDur));
      const fOut = path.join(qaFinalDir, `frame-${String(i + 1).padStart(2, '0')}.png`);
      await runCmd(ffmpeg, ['-y', '-ss', ts.toFixed(3), '-i', mp4Path, '-frames:v', '1', fOut]);
      finalFrames.push(fOut);
    }
  }

  const errors = [];
  if (!v || v.width !== expectedWidth || v.height !== expectedHeight) {
    errors.push(`Độ phân giải sai: ${v?.width}x${v?.height} (kỳ vọng ${expectedWidth}x${expectedHeight}).`);
  }
  if (v?.codec_name !== 'h264') errors.push(`Codec video không phải h264 (${v?.codec_name}).`);
  if (v?.r_frame_rate !== `${expectedFps}/1`) errors.push(`FPS không phải ${expectedFps}/1 (${v?.r_frame_rate}).`);
  if (!a || a.codec_name !== 'aac') errors.push(`Thiếu audio AAC (${a?.codec_name || 'none'}).`);
  if (driftFrames > 1.2) errors.push(`Thời lượng lệch so với giọng ${driftFrames.toFixed(2)} frame (> 1 frame).`);
  if (avSyncFrames > 1.2) errors.push(`Lệch hình-tiếng ${avSyncFrames.toFixed(2)} frame (> 1 frame).`);
  if (!Number.isNaN(measuredLufs) && Math.abs(measuredLufs - targetLoudness) > 1.2) {
    errors.push(`Loudness ${measuredLufs} LUFS lệch khỏi ${targetLoudness} ± 1 LU.`);
  }
  if (!Number.isNaN(measuredTp) && measuredTp > -0.8) {
    errors.push(`True peak ${measuredTp} dBTP vượt -1 dBTP.`);
  }
  if (blackSegments.length > 0) {
    errors.push(`Phát hiện ${blackSegments.length} đoạn đen ngoài chủ ý (>= 0.5s).`);
  }

  return {
    ok: errors.length === 0,
    errors,
    width: v?.width,
    height: v?.height,
    fps: v?.r_frame_rate,
    vCodec: v?.codec_name,
    aCodec: a?.codec_name,
    vDur,
    aDur,
    driftFrames: Number(driftFrames.toFixed(3)),
    avSyncFrames: Number(avSyncFrames.toFixed(3)),
    measuredLufs,
    measuredTp,
    blackSegments,
    finalFrames,
  };
}

async function renderOneAspect({ id, aspect, edl, mediaIndex, ingestData, voiceTiming, sourceRoot, musicPath, noCaptions, loudness, styleId = null }) {
  const projectDir = getProjectDir(id);
  const fps = edl.fps || 30;
  const width = aspect === '9:16' ? 1080 : 1920;
  const height = aspect === '9:16' ? 1920 : 1080;
  const suffix = aspect === '9:16' ? '-9x16' : '';
  const outMp4 = path.join(projectDir, 'render', `${id}${suffix}.mp4`);
  const workDir = path.join(projectDir, 'render', `.work-${aspect.replace(':', 'x')}`);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const mediaMap = new Map(mediaIndex.media.map((m) => [m.id, m]));
  const ingestMap = new Map((ingestData.media || []).map((m) => [m.id, m]));
  const totalSec = edl.duration / fps;

  console.log(`[render ${aspect}] Render ${edl.clips.length} clip (${width}x${height} @ ${fps}fps)...`);
  const clipFiles = edl.clips.map((_, i) => ({
    v: path.join(workDir, `clip-${String(i).padStart(4, '0')}.mp4`),
    a: path.join(workDir, `clip-${String(i).padStart(4, '0')}.wav`),
  }));

  await mapPool(edl.clips, 4, async (clip, idx) => {
    const media = mediaMap.get(clip.media);
    await renderClipSegment({
      clip,
      media,
      ingestItem: ingestMap.get(clip.media),
      sourceRoot,
      width,
      height,
      fps,
      outVideo: clipFiles[idx].v,
      outAudio: clipFiles[idx].a,
    });
  });

  // Concat video clips and audio clips
  const vConcatList = path.join(workDir, 'vconcat.txt');
  const aConcatList = path.join(workDir, 'aconcat.txt');
  fs.writeFileSync(vConcatList, clipFiles.map((f) => `file '${f.v.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8');
  fs.writeFileSync(aConcatList, clipFiles.map((f) => `file '${f.a.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8');

  const ffmpeg = getFfmpegPath();
  const baseVideo = path.join(workDir, 'base.mp4');
  const clipAudioTrack = path.join(workDir, 'clips-audio.wav');

  await runCmd(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', vConcatList, '-c', 'copy', baseVideo]);
  await runCmd(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', aConcatList, '-c:a', 'pcm_s16le', clipAudioTrack]);

  // Render overlays & composite
  const overlays = (edl.overlays || []).filter((o) => !(noCaptions && o.type === 'Caption'));
  const overlayAssets = await renderOverlaysToPngs(overlays, { width, height, theme: loadTheme(null, styleId) });
  const overlaidVideo = path.join(workDir, 'overlaid.mp4');
  await applyOverlaysChunked(baseVideo, overlayAssets, fps, workDir, overlaidVideo);

  // Mix & normalize audio
  const mixedAudio = path.join(workDir, 'audio-final.m4a');
  await mixAndNormalizeAudio({
    voiceWav: path.join(projectDir, 'voice', 'voice.wav'),
    clipAudioTrack,
    musicPath,
    voiceTiming,
    totalSec,
    loudness,
    workDir,
    outAudio: mixedAudio,
  });

  // Mux final MP4
  await runCmd(ffmpeg, [
    '-y',
    '-i', overlaidVideo,
    '-i', mixedAudio,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'copy',
    '-movflags', '+faststart',
    '-t', totalSec.toFixed(6),
    outMp4,
  ]);

  // Post-render automated inspection
  const qaFinalDir = path.join(projectDir, 'qa', 'final', aspect.replace(':', 'x'));
  const check = await inspectRenderedMp4(outMp4, {
    expectedWidth: width,
    expectedHeight: height,
    expectedFps: fps,
    expectedDurationSec: totalSec,
    targetLoudness: loudness,
    qaFinalDir,
  });

  console.log(
    `[render ${aspect}] ${check.ok ? 'PASS' : 'FAIL'} | ${outMp4} | ${check.vDur}s | drift=${check.driftFrames}f | LUFS=${check.measuredLufs} | TP=${check.measuredTp}`
  );
  if (!check.ok) {
    for (const e of check.errors) console.error(`[render-check FAIL] ${e}`);
  }
  return { aspect, outMp4, check };
}

export async function runRenderStage(id, opts = {}) {
  const startedAt = new Date().toISOString();
  const state = readProjectState(id);
  const projectDir = getProjectDir(id);

  const edl = JSON.parse(fs.readFileSync(path.join(projectDir, 'edl.json'), 'utf8'));
  const mediaIndex = JSON.parse(fs.readFileSync(path.join(projectDir, 'media-index.json'), 'utf8'));
  const voiceTiming = JSON.parse(fs.readFileSync(path.join(projectDir, 'voice', 'voice.timing.json'), 'utf8'));
  const ingestPath = path.join(projectDir, 'ingest.json');
  const ingestData = fs.existsSync(ingestPath) ? JSON.parse(fs.readFileSync(ingestPath, 'utf8')) : { media: [] };

  const aspectOpt = opts.aspect || state.config.aspect || '16:9';
  const aspects = aspectOpt === 'both' ? ['16:9', '9:16'] : [aspectOpt];
  const musicOpt = opts.music ?? state.config.music ?? 'none';
  let musicPath = null;
  if (musicOpt && musicOpt !== 'none') {
    if (path.isAbsolute(musicOpt)) {
      musicPath = musicOpt;
    } else {
      const inProject = path.join(projectDir, musicOpt);
      musicPath = fs.existsSync(inProject) ? inProject : path.join(state.config.sourceRoot, musicOpt);
    }
  }
  const noCaptions = Boolean(opts['no-captions']);
  const loudness = Number(opts.loudness ?? -14);

  fs.mkdirSync(path.join(projectDir, 'render'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'deliver'), { recursive: true });

  // SRT + transcript from voice.timing.json
  const { srt, transcript } = buildSrtAndTranscript(voiceTiming, edl.overlays);
  const srtPath = path.join(projectDir, 'render', `${id}.srt`);
  const transcriptPath = path.join(projectDir, 'deliver', 'transcript.txt');
  fs.writeFileSync(srtPath, srt, 'utf8');
  fs.writeFileSync(transcriptPath, transcript, 'utf8');

  const outputs = [];
  for (const aspect of aspects) {
    const res = await renderOneAspect({
      id,
      aspect,
      edl,
      mediaIndex,
      ingestData,
      voiceTiming,
      sourceRoot: state.config.sourceRoot,
      musicPath,
      noCaptions,
      loudness,
      styleId: state.config?.style || null,
    });
    outputs.push(res);
  }

  const allOk = outputs.every((o) => o.check.ok);
  if (allOk) markStageDone(id, 'render');

  appendRun(id, {
    stage: 'render',
    actor: 'runner',
    startedAt,
    finishedAt: new Date().toISOString(),
    status: allOk ? 'ok' : 'error',
    checks: Object.fromEntries(outputs.map((o) => [o.aspect, {
      ok: o.check.ok,
      driftFrames: o.check.driftFrames,
      lufs: o.check.measuredLufs,
      tp: o.check.measuredTp,
      blackSegments: o.check.blackSegments.length,
    }])),
    artifacts: [
      ...outputs.map((o) => path.relative(projectDir, o.outMp4)),
      path.relative(projectDir, srtPath),
      path.relative(projectDir, transcriptPath),
    ],
  });

  if (!allOk) {
    throw new Error('Kiểm tra tự động sau render phát hiện lỗi. Xem log render-check.');
  }
  return { ok: true, outputs, srtPath, transcriptPath };
}
