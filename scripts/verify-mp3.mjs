#!/usr/bin/env node
// Zero-dependency MP3 compliance verifier for Douyin Xiaozhan mobile hosts.
// Checks ID3v2 tag bloat and start/mid/end MPEG frame headers (MPEG-1 / Layer III / 44100 Hz).

import fs from 'node:fs';
import path from 'node:path';

const BR_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BR_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR_V1 = [44100, 48000, 32000];
const SR_V2 = [22050, 24000, 16000];
const SR_V25 = [11025, 12000, 8000];

function parseArgs(argv) {
  let target = null;
  let minStereoKbps = 128;
  let maxId3Bytes = 16384;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--min-kbps' && argv[i + 1]) minStereoKbps = Number(argv[++i]);
    else if (argv[i] === '--max-id3-kb' && argv[i + 1]) maxId3Bytes = Number(argv[++i]) * 1024;
    else if (!argv[i].startsWith('--') && !target) target = argv[i];
  }
  return { target, minStereoKbps, maxId3Bytes };
}

function collectMp3Files(target) {
  const full = path.resolve(target);
  const st = fs.statSync(full);
  if (st.isFile()) return [full];
  const out = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const p = path.join(full, entry.name);
    if (entry.isDirectory()) out.push(...collectMp3Files(p));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.mp3')) out.push(p);
  }
  return out.sort();
}

function readId3v2Size(buf) {
  if (buf.length >= 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    const sz =
      ((buf[6] & 0x7f) << 21) |
      ((buf[7] & 0x7f) << 14) |
      ((buf[8] & 0x7f) << 7) |
      (buf[9] & 0x7f);
    return 10 + sz;
  }
  return 0;
}

function parseFrameAt(buf, offset) {
  if (offset + 4 > buf.length) return null;
  if (buf[offset] !== 0xff || (buf[offset + 1] & 0xe0) !== 0xe0) return null;
  const ver = (buf[offset + 1] >> 3) & 3;
  const layer = (buf[offset + 1] >> 1) & 3;
  const bi = (buf[offset + 2] >> 4) & 15;
  const si = (buf[offset + 2] >> 2) & 3;
  const pad = (buf[offset + 2] >> 1) & 1;
  const ch = (buf[offset + 3] >> 6) & 3;
  if (layer !== 1 || bi === 0 || bi === 15 || si >= 3 || ver === 1) return null;
  const verName = ver === 3 ? 'MPEG-1' : ver === 2 ? 'MPEG-2' : 'MPEG-2.5';
  const sr = ver === 3 ? SR_V1[si] : ver === 2 ? SR_V2[si] : SR_V25[si];
  const br = ver === 3 ? BR_V1[bi] : BR_V2[bi];
  const coeff = ver === 3 ? 144 : 72;
  const frameLen = Math.floor((coeff * br * 1000) / sr) + pad;
  if (frameLen < 24 || offset + frameLen > buf.length) return null;
  return { offset, ver, verName, layer: 'III', sr, br, isStereo: ch !== 3, frameLen };
}

function findFirstSync(buf, startOffset) {
  for (let i = startOffset; i < buf.length - 4; i++) {
    const f = parseFrameAt(buf, i);
    if (!f) continue;
    // Confirm next header aligns exactly at i + frameLen (when file has >= 2 frames)
    if (i + f.frameLen + 4 <= buf.length && !parseFrameAt(buf, i + f.frameLen)) continue;
    return f;
  }
  return null;
}

function walkFrames(buf, id3Offset) {
  const first = findFirstSync(buf, id3Offset);
  if (!first) return [];
  const frames = [first];
  let pos = first.offset + first.frameLen;
  while (pos + 4 <= buf.length) {
    const f = parseFrameAt(buf, pos);
    if (!f) break;
    frames.push(f);
    pos += f.frameLen;
  }
  return frames;
}

function inspectFile(file, minStereoKbps, maxId3Bytes) {
  const buf = fs.readFileSync(file);
  const id3 = readId3v2Size(buf);
  const frames = walkFrames(buf, id3);
  const issues = [];
  const warnings = [];

  if (frames.length === 0) {
    issues.push('No valid MP3 Layer III frame chain found');
  } else {
    const checkIndices = [0, Math.floor(frames.length * 0.5), frames.length - 1];
    for (const idx of new Set(checkIndices)) {
      const s = frames[idx];
      if (s.ver !== 3) issues.push(`Non-MPEG-1 header (${s.verName}) at frame #${idx} (offset ${s.offset})`);
      if (s.sr !== 44100) issues.push(`Sample rate ${s.sr} Hz != 44100 Hz at frame #${idx} (offset ${s.offset})`);
      if (s.isStereo && s.br < minStereoKbps) {
        issues.push(`Stereo bitrate ${s.br} kbps < ${minStereoKbps} kbps at frame #${idx} (offset ${s.offset})`);
      }
    }
    if (!frames[0].isStereo) warnings.push('Mono channel (fine for short SFX if MPEG-1 / 44.1kHz)');
    if (id3 > maxId3Bytes) {
      warnings.push(`Bloated ID3v2 tag: ${(id3 / 1024).toFixed(1)} KB (strip via transcode-mp3.mjs)`);
    }
  }

  const head = frames[0];
  return {
    file: path.basename(file),
    bytes: buf.length,
    id3Bytes: id3,
    frames: frames.length,
    format: head ? `${head.verName}/${head.sr}Hz/${head.br}kbps/${head.isStereo ? 'stereo' : 'mono'}` : 'unknown',
    ok: issues.length === 0,
    issues: [...new Set(issues)],
    warnings,
  };
}

const { target, minStereoKbps, maxId3Bytes } = parseArgs(process.argv.slice(2));
if (!target) {
  console.error('Usage: node verify-mp3.mjs <file-or-dir> [--min-kbps 128] [--max-id3-kb 16]');
  process.exit(2);
}

const files = collectMp3Files(target);
if (files.length === 0) {
  console.error('No .mp3 files found.');
  process.exit(2);
}

const results = files.map((f) => inspectFile(f, minStereoKbps, maxId3Bytes));
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({
  ok: failed.length === 0,
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  files: results,
}, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
