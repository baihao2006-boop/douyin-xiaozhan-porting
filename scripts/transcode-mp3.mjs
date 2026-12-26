#!/usr/bin/env node
// Transcode any MP3 to Douyin Xiaozhan compliant MPEG-1 / 44100 Hz / >=128 kbps stereo MP3.
// Requires optional packages in scripts/: npm install lamejs mpg123-decoder
// - 4-point Catmull-Rom cubic resampling (e.g., 48000 Hz -> 44100 Hz)
// - Automatically strips bloated ID3v2 cover-art tags
// - Applies gentle gain cap without boosting quiet tracks
// - Adds tiny boundary fades for click-free looping and verifies headers

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const SAMPLE_RATE = 44100;

function parseArgs(argv) {
  const pos = [];
  const opts = { peak: 0.65, rms: 0.141, kbps: 128, fadeInMs: 25, fadeOutMs: 35 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--peak' && argv[i + 1]) opts.peak = Number(argv[++i]);
    else if (a === '--rms' && argv[i + 1]) opts.rms = Number(argv[++i]);
    else if (a === '--kbps' && argv[i + 1]) opts.kbps = Math.max(128, Number(argv[++i]));
    else if (a === '--fade-in' && argv[i + 1]) opts.fadeInMs = Number(argv[++i]);
    else if (a === '--fade-out' && argv[i + 1]) opts.fadeOutMs = Number(argv[++i]);
    else pos.push(a);
  }
  return { input: pos[0], output: pos[1], opts };
}

function loadLamejs() {
  const lamePath = require.resolve('lamejs/lame.all.js');
  const code = fs.readFileSync(lamePath, 'utf8');
  const ctx = {
    console, Math, Int8Array, Uint8Array, Int16Array, Uint16Array,
    Int32Array, Uint32Array, Float32Array, Float64Array, ArrayBuffer, DataView,
  };
  ctx.window = ctx;
  ctx.global = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(code + '\n;lamejs();', ctx);
  if (typeof ctx.Mp3Encoder === 'function') return ctx.Mp3Encoder;
  if (ctx.lamejs && typeof ctx.lamejs.Mp3Encoder === 'function') return ctx.lamejs.Mp3Encoder;
  const ctx2 = { ...ctx };
  vm.createContext(ctx2);
  vm.runInContext(code, ctx2);
  const inst = {};
  ctx2.lamejs.call(inst);
  if (typeof inst.Mp3Encoder === 'function') return inst.Mp3Encoder;
  throw new Error('Could not locate Mp3Encoder in lamejs/lame.all.js');
}

function resampleCubic(input, srcRate, dstRate) {
  if (srcRate === dstRate) return Float32Array.from(input);
  const dstLen = Math.max(1, Math.round((input.length * dstRate) / srcRate));
  const out = new Float32Array(dstLen);
  const ratio = srcRate / dstRate;
  const last = input.length - 1;
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio;
    const i1 = Math.floor(pos);
    const t = pos - i1;
    const y0 = input[Math.max(0, i1 - 1)];
    const y1 = input[Math.min(last, i1)];
    const y2 = input[Math.min(last, i1 + 1)];
    const y3 = input[Math.min(last, i1 + 2)];
    const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const a2 = -0.5 * y0 + 0.5 * y2;
    out[i] = ((a0 * t + a1) * t + a2) * t + y1;
  }
  return out;
}

function measure(L, R) {
  let maxAbs = 0;
  let sumSq = 0;
  for (let i = 0; i < L.length; i++) {
    const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    if (a > maxAbs) maxAbs = a;
    sumSq += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  }
  const rms = Math.sqrt(sumSq / Math.max(1, L.length));
  return { maxAbs, rms, peakDb: 20 * Math.log10(maxAbs + 1e-12), rmsDb: 20 * Math.log10(rms + 1e-12) };
}

function floatToInt16(arr) {
  const out = new Int16Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const s = Math.max(-1, Math.min(1, arr[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

function verifyHeaders(buf, bitrate) {
  const brTable = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const parseAt = (off) => {
    if (off + 4 > buf.length || buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) return null;
    const ver = (buf[off + 1] >> 3) & 3;
    const layer = (buf[off + 1] >> 1) & 3;
    const bi = (buf[off + 2] >> 4) & 15;
    const si = (buf[off + 2] >> 2) & 3;
    const pad = (buf[off + 2] >> 1) & 1;
    const ch = (buf[off + 3] >> 6) & 3;
    if (ver !== 3 || layer !== 1 || si !== 0 || brTable[bi] !== bitrate || ch === 3) return null;
    const frameLen = Math.floor((144 * bitrate * 1000) / SAMPLE_RATE) + pad;
    return off + frameLen <= buf.length ? frameLen : null;
  };
  let pos = 0;
  let count = 0;
  while (pos + 4 <= buf.length) {
    const flen = parseAt(pos);
    if (!flen) break;
    count++;
    pos += flen;
  }
  if (count === 0) throw new Error(`No valid MPEG-1 44.1kHz ${bitrate}kbps stereo frame chain found`);
  return count;
}

async function main() {
  const { input, output, opts } = parseArgs(process.argv.slice(2));
  if (!input || !output) {
    console.error('Usage: node transcode-mp3.mjs <input.mp3> <output.mp3> [--peak 0.65] [--rms 0.141] [--kbps 128] [--fade-in 25] [--fade-out 35]');
    process.exit(2);
  }
  const { MPEGDecoder } = await import('mpg123-decoder');
  const Mp3Encoder = loadLamejs();

  const decoder = new MPEGDecoder();
  await decoder.ready;
  const decoded = decoder.decode(new Uint8Array(fs.readFileSync(path.resolve(input))));
  decoder.free();

  const srcL = decoded.channelData[0];
  const srcR = decoded.channelData.length > 1 ? decoded.channelData[1] : srcL;
  const resL = resampleCubic(srcL, decoded.sampleRate, SAMPLE_RATE);
  const resR = resampleCubic(srcR, decoded.sampleRate, SAMPLE_RATE);

  const st = measure(resL, resR);
  const gain = Math.min(
    1.0,
    st.maxAbs > 1e-6 ? opts.peak / st.maxAbs : 1.0,
    st.rms > 1e-6 ? opts.rms / st.rms : 1.0
  );
  for (let i = 0; i < resL.length; i++) {
    resL[i] *= gain;
    resR[i] *= gain;
  }

  const fi = Math.min(resL.length, Math.round((SAMPLE_RATE * opts.fadeInMs) / 1000));
  for (let i = 0; i < fi; i++) {
    const f = i / Math.max(1, fi);
    resL[i] *= f;
    resR[i] *= f;
  }
  const fo = Math.min(resL.length, Math.round((SAMPLE_RATE * opts.fadeOutMs) / 1000));
  for (let i = 0; i < fo; i++) {
    const f = 1 - i / Math.max(1, fo);
    resL[resL.length - fo + i] *= f;
    resR[resR.length - fo + i] *= f;
  }

  const outSt = measure(resL, resR);
  const l16 = floatToInt16(resL);
  const r16 = floatToInt16(resR);
  const enc = new Mp3Encoder(2, SAMPLE_RATE, opts.kbps);
  const chunks = [];
  for (let i = 0; i < l16.length; i += 1152) {
    const b = enc.encodeBuffer(l16.subarray(i, i + 1152), r16.subarray(i, i + 1152));
    if (b.length > 0) chunks.push(Buffer.from(b));
  }
  const tail = enc.flush();
  if (tail.length > 0) chunks.push(Buffer.from(tail));
  const full = Buffer.concat(chunks);
  verifyHeaders(full, opts.kbps);

  const outPath = path.resolve(output);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, full);

  console.log(JSON.stringify({
    ok: true,
    output: outPath,
    bytes: full.length,
    durationSec: Number((resL.length / SAMPLE_RATE).toFixed(2)),
    sourceSampleRate: decoded.sampleRate,
    outputFormat: `MPEG-1/44100Hz/${opts.kbps}kbps/stereo`,
    gainDb: Number((20 * Math.log10(gain)).toFixed(2)),
    peakDb: Number(outSt.peakDb.toFixed(2)),
    rmsDb: Number(outSt.rmsDb.toFixed(2)),
  }, null, 2));
}

main().catch((err) => {
  console.error('TRANSCODE FAILED:', err.message || err);
  process.exit(1);
});
