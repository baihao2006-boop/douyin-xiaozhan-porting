#!/usr/bin/env node
// Auto-scan a Douyin Xiaozhan project's source files and subset a CJK TTF font.
// Requires optional package in scripts/: npm install subset-font

import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.douyin-interact-bridge-cli', '.dy-lean-logs']);
const EXTS = new Set(['.js', '.mjs', '.json', '.html']);

function parseArgs(argv) {
  const pos = [];
  let extra = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--extra' && argv[i + 1]) extra += argv[++i];
    else pos.push(argv[i]);
  }
  return { projectDir: pos[0], srcFont: pos[1], outFont: pos[2], extra };
}

function collectChars(dir, set) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectChars(path.join(dir, entry.name), set);
    } else if (entry.isFile() && EXTS.has(path.extname(entry.name).toLowerCase())) {
      const text = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (cp >= 0x20 && cp <= 0x7e) set.add(ch);
        else if (cp >= 0x2000 && cp <= 0x2fff) set.add(ch); // punctuation & symbols
        else if (cp >= 0x3000 && cp <= 0x303f) set.add(ch); // CJK punctuation
        else if (cp >= 0x4e00 && cp <= 0x9fff) set.add(ch); // CJK unified ideographs
        else if (cp >= 0xff00 && cp <= 0xffef) set.add(ch); // fullwidth forms
      }
    }
  }
}

async function main() {
  const { projectDir, srcFont, outFont, extra } = parseArgs(process.argv.slice(2));
  if (!projectDir || !srcFont || !outFont) {
    console.error('Usage: node subset-font.mjs <project-dir> <source.ttf> <output.ttf> [--extra "..."]');
    process.exit(2);
  }
  const { default: subsetFont } = await import('subset-font');

  const chars = new Set();
  // Always include ASCII printable + common symbols
  for (let cp = 0x20; cp <= 0x7e; cp++) chars.add(String.fromCodePoint(cp));
  for (const ch of '·—…“”‘’，。！？：；、（）《》【】×÷→←↑↓★☆✓✕' + extra) chars.add(ch);
  collectChars(path.resolve(projectDir), chars);

  const uniqueText = [...chars].join('');
  const srcBuf = fs.readFileSync(path.resolve(srcFont));
  const outBuf = await subsetFont(srcBuf, uniqueText, { targetFormat: 'truetype' });

  const outPath = path.resolve(outFont);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, outBuf);

  console.log(JSON.stringify({
    ok: true,
    output: outPath,
    bytes: outBuf.length,
    kb: Number((outBuf.length / 1024).toFixed(1)),
    uniqueGlyphsRequested: chars.size,
  }, null, 2));
}

main().catch((err) => {
  console.error('SUBSET FAILED:', err.message || err);
  process.exit(1);
});
