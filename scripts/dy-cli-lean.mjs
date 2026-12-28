#!/usr/bin/env node
// Zero-dependency token-saving wrapper around douyin-interact-bridge-cli.
// Saves full raw stdout/stderr outside the game project and prints compact JSON summaries.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROFILE_PATH = path.resolve(__dirname, '../config/cli-profile.json');

const BUILTIN_DEFAULTS = {
  cliBinary: 'douyin-interact-bridge-cli',
  iterateMode: 'fast',
  debugSelftestDpr: '1',
  releaseGateDpr: 'both',
  releaseGateDetailColdStart: true,
  saveRawLogsDir: 'auto-temp',
  maxWarningsShown: 10,
  maxLargestFilesShown: 5,
};

function usage() {
  console.error(`Usage:
  node dy-cli-lean.mjs profile [--profile <path>]
  node dy-cli-lean.mjs check <dir> [--profile <path>] [--logs-dir <dir>]
  node dy-cli-lean.mjs pack <dir> [--out <zip>] [--profile <path>] [--logs-dir <dir>]
  node dy-cli-lean.mjs fast <dir> --out <zip> [--profile <path>] [--logs-dir <dir>]
  node dy-cli-lean.mjs selftest <target> [--scene feed|detail] [--dpr 1|2|both] [--actions <file>] [--evidence <dir>] [--profile <path>] [--logs-dir <dir>]
  node dy-cli-lean.mjs gate <zip> --actions <file> [--evidence-base <dir>] [--profile <path>] [--logs-dir <dir>]`);
  process.exit(2);
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { cmd: positionals[0], args: positionals.slice(1), flags };
}

function loadProfile(profileFlag) {
  const p = profileFlag ? path.resolve(profileFlag) : DEFAULT_PROFILE_PATH;
  let loaded = {};
  if (fs.existsSync(p)) {
    loaded = JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  return { path: p, config: { ...BUILTIN_DEFAULTS, ...loaded } };
}

function resolveLogsDir(cfg, logsDirFlag) {
  if (logsDirFlag) return path.resolve(logsDirFlag);
  if (!cfg.saveRawLogsDir || cfg.saveRawLogsDir === 'auto-temp') {
    return path.join(os.tmpdir(), 'dy-lean-logs');
  }
  return path.resolve(cfg.saveRawLogsDir);
}

function saveRawLog(logsDir, label, stdout, stderr) {
  fs.mkdirSync(logsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(logsDir, `${label}-${stamp}.log`);
  const content = [
    `=== STDOUT (${stdout.length} chars) ===`,
    stdout,
    stderr ? `\n=== STDERR (${stderr.length} chars) ===\n${stderr}` : '',
  ].join('\n');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

function extractTrailingJson(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const lastBrace = text.lastIndexOf('}');
  if (lastBrace < 0) return null;

  // Fast path: find rightmost line starting at column 0 with '{' that parses cleanly
  const starts = [];
  if (text[0] === '{') starts.push(0);
  for (let i = 0; i < lastBrace; i++) {
    if (text[i] === '\n' && text[i + 1] === '{') starts.push(i + 1);
  }
  for (let k = starts.length - 1; k >= 0; k--) {
    const slice = text.slice(starts[k], lastBrace + 1);
    try {
      const obj = JSON.parse(slice);
      if (obj && typeof obj === 'object') return obj;
    } catch {
      // Keep scanning earlier starts
    }
  }

  // Fallback: direct JSON.parse
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function runCli(binary, cliArgs) {
  const res = spawnSync(binary, cliArgs, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  return {
    exitCode: typeof res.status === 'number' ? res.status : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    spawnError: res.error ? String(res.error.message || res.error) : null,
  };
}

function slimWarnings(list, limit) {
  if (!Array.isArray(list)) return { count: 0, items: [] };
  const items = list.slice(0, limit).map((w) => {
    if (typeof w === 'string') return w;
    return {
      rule: w.rule,
      file: w.file,
      line: w.line,
      message: w.message,
    };
  });
  return { count: list.length, items, truncated: Math.max(0, list.length - items.length) };
}

function slimErrors(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 12).map((e) => {
    if (typeof e === 'string') return e;
    return {
      rule: e.rule,
      file: e.file,
      line: e.line,
      message: e.message,
      fix: e.fix,
    };
  });
}

function summarizeCheck(data, exitCode, rawBytes, rawLog, cfg) {
  if (!data) {
    return { ok: false, exitCode, parseError: 'Failed to extract JSON from CLI output', rawBytes, rawLog };
  }
  const pkg = data.package || {};
  const main = pkg.main || {};
  const largest = (main.largest_files || []).slice(0, cfg.maxLargestFilesShown).map((f) => ({
    path: f.path,
    bytes: f.unpacked_bytes,
  }));
  const subpackages = (pkg.subpackages || []).map((s) => ({
    name: s.name,
    unpackedBytes: s.unpacked_bytes,
  }));
  const warns = slimWarnings(data.warnings, cfg.maxWarningsShown);
  return {
    ok: !!data.ok && exitCode === 0,
    exitCode,
    command: 'check',
    name: data.name,
    engine: data.engine,
    orientation: data.orientation,
    feedOrientation: data.feed_orientation,
    zipBytes: pkg.zip_bytes ?? null,
    mainUnpackedBytes: main.unpacked_bytes ?? null,
    mainCompressedBytes: main.compressed_bytes ?? null,
    subpackages,
    largestFiles: largest,
    codeSha256: data.language_compatibility?.code_sha256 ?? null,
    errors: slimErrors(data.errors),
    warningCount: warns.count,
    warnings: warns.items,
    warningsTruncated: warns.truncated,
    rawBytes,
    rawLog,
  };
}

function summarizePack(data, exitCode, rawBytes, rawLog, cfg) {
  if (!data) {
    return { ok: false, exitCode, parseError: 'Failed to extract JSON from CLI output', rawBytes, rawLog };
  }
  const pkg = data.package || {};
  const main = pkg.main || {};
  const warns = slimWarnings(data.warnings, cfg.maxWarningsShown);
  return {
    ok: !!data.ok && exitCode === 0,
    exitCode,
    command: 'pack',
    zip: data.zip ?? null,
    bytes: data.bytes ?? pkg.zip_bytes ?? null,
    files: data.files ?? null,
    sha256: data.sha256 ?? null,
    largestFiles: (main.largest_files || []).slice(0, cfg.maxLargestFilesShown).map((f) => ({
      path: f.path,
      bytes: f.unpacked_bytes,
    })),
    errors: slimErrors(data.errors),
    warningCount: warns.count,
    warnings: warns.items,
    warningsTruncated: warns.truncated,
    rawBytes,
    rawLog,
  };
}

function summarizeSelftest(data, exitCode, rawBytes, rawLog, scene, dpr, stderr = '') {
  if (!data) {
    return { ok: false, exitCode, scene, dpr, parseError: 'Failed to extract JSON from CLI output', rawBytes, rawLog };
  }
  const rep = data.report || {};
  const st = data.selftest || {};
  const runs = Array.isArray(st.pixel_ratio_runs) ? st.pixel_ratio_runs : [st];
  const failedSteps = [];
  const stepCounts = {};
  const keyScreenshots = [];

  for (const r of runs) {
    const label = `dpr-${r.device_pixel_ratio ?? dpr}`;
    const steps = Array.isArray(r.steps) ? r.steps : [];
    const passed = steps.filter((s) => s.status === 'passed').length;
    stepCounts[label] = { passed, total: steps.length };
    for (const s of steps) {
      if (s.status !== 'passed') {
        failedSteps.push({ dpr: label, id: s.id, status: s.status, stage: s.stage, error: s.error_code || s.error });
      }
    }
    const ev = Array.isArray(r.evidence) ? r.evidence : [];
    for (const p of ev) {
      const base = path.basename(p);
      if (
        base.includes('first-screen') ||
        base.includes('detail-init') ||
        base.includes('-detail-') ||
        base.includes('action-04') ||
        base.includes('action-05')
      ) {
        keyScreenshots.push(p);
      }
    }
  }

  const firstScreen = keyScreenshots.find((p) => path.basename(p) === 'dpr-1-feed-first-screen.png') || null;
  const dprChecks = (st.dpr_visual_checks || []).map((c) => ({
    stage: c.stage,
    meanDiff: c.mean_diff,
    mismatch: c.dpr_layout_mismatch,
  }));

  const ok = !!data.ok && exitCode === 0;
  const callsText = Array.isArray(rep.calls) ? rep.calls.join('\n') : '';
  const hiddenMatches = String(stderr || callsText).match(/visibilitychange[^\n]*hidden/gi);
  const hiddenEvents = hiddenMatches ? hiddenMatches.length : 0;
  const hasDispatchTimeout =
    failedSteps.some((s) => s.error === 'dispatch_failed') ||
    String(st.error || '').includes('dispatchTouchEvent');
  const browser = st.environment?.browser ?? null;

  const summary = {
    ok,
    exitCode,
    command: 'selftest',
    scene: scene || 'feed',
    dpr: dpr || '1',
    startup: st.startup ?? null,
    roundTrip: st.round_trip ?? null,
    actions: st.actions ?? null,
    stability: st.stability ?? null,
    scene7001Mode: rep.scene_7001_mode ?? null,
    selftestError: st.error ?? null,
    errors: slimErrors(rep.errors),
    warnings: slimWarnings(rep.warnings, 10).items,
    unsupportedApi: rep.unsupported_api ?? [],
    stepCounts,
    failedSteps,
    dprVisualChecks: dprChecks,
    firstScreenForUpload: firstScreen,
    keyScreenshots: [...new Set(keyScreenshots)].slice(0, 8),
    rawBytes,
    rawLog,
  };

  if (!ok && (hasDispatchTimeout || hiddenEvents > 0)) {
    summary.diagnostics = {
      browser,
      hiddenEvents,
      hasDispatchTimeout,
      hint: 'Detected visibilitychange:hidden / Input.dispatchTouchEvent timeout (common on Windows Headless Edge + --evidence or idle rAF). Do NOT retry blindly: inspect rawLog STDERR, run at most 1 single-DPR selftest without --evidence (or compare a known-good ZIP); if it persists, stop looping and hand off ZIP + local preview for human/real-device verification.',
    };
  }

  return summary;
}

function main() {
  const { cmd, args, flags } = parseArgs(process.argv.slice(2));
  if (!cmd) usage();

  const { path: profilePath, config: cfg } = loadProfile(flags.profile);
  const logsDir = resolveLogsDir(cfg, flags['logs-dir']);

  if (cmd === 'profile') {
    console.log(JSON.stringify({ profilePath, resolvedLogsDir: logsDir, config: cfg }, null, 2));
    return;
  }

  if (cmd === 'check') {
    const dir = args[0] || '.';
    const r = runCli(cfg.cliBinary, ['check', dir, '--json']);
    const rawLog = saveRawLog(logsDir, 'check', r.stdout, r.stderr);
    if (r.spawnError) {
      console.log(JSON.stringify({ ok: false, exitCode: r.exitCode, spawnError: r.spawnError, rawLog }, null, 2));
      process.exit(r.exitCode || 1);
    }
    const summary = summarizeCheck(extractTrailingJson(r.stdout), r.exitCode, r.stdout.length, rawLog, cfg);
    console.log(JSON.stringify(summary, null, 2));
    process.exit(r.exitCode);
  }

  if (cmd === 'pack') {
    const dir = args[0] || '.';
    const cliArgs = ['pack', dir];
    if (flags.out) cliArgs.push('--out', flags.out);
    cliArgs.push('--json');
    const r = runCli(cfg.cliBinary, cliArgs);
    const rawLog = saveRawLog(logsDir, 'pack', r.stdout, r.stderr);
    if (r.spawnError) {
      console.log(JSON.stringify({ ok: false, exitCode: r.exitCode, spawnError: r.spawnError, rawLog }, null, 2));
      process.exit(r.exitCode || 1);
    }
    const summary = summarizePack(extractTrailingJson(r.stdout), r.exitCode, r.stdout.length, rawLog, cfg);
    console.log(JSON.stringify(summary, null, 2));
    process.exit(r.exitCode);
  }

  if (cmd === 'fast') {
    const dir = args[0] || '.';
    if (!flags.out) {
      console.error('Error: fast requires --out <output.zip>');
      process.exit(2);
    }
    const rc = runCli(cfg.cliBinary, ['check', dir, '--json']);
    const checkLog = saveRawLog(logsDir, 'fast-check', rc.stdout, rc.stderr);
    const checkSum = summarizeCheck(extractTrailingJson(rc.stdout), rc.exitCode, rc.stdout.length, checkLog, cfg);
    if (!checkSum.ok) {
      console.log(JSON.stringify({ ok: false, stage: 'check', check: checkSum }, null, 2));
      process.exit(rc.exitCode || 1);
    }
    const rp = runCli(cfg.cliBinary, ['pack', dir, '--out', flags.out, '--json']);
    const packLog = saveRawLog(logsDir, 'fast-pack', rp.stdout, rp.stderr);
    const packSum = summarizePack(extractTrailingJson(rp.stdout), rp.exitCode, rp.stdout.length, packLog, cfg);
    console.log(JSON.stringify({
      ok: packSum.ok,
      command: 'fast',
      zip: packSum.zip,
      bytes: packSum.bytes,
      sha256: packSum.sha256,
      errors: packSum.errors,
      warningCount: packSum.warningCount,
      warnings: packSum.warnings,
      largestFiles: packSum.largestFiles,
      rawSavedBytes: checkSum.rawBytes + packSum.rawBytes,
      rawLogs: { check: checkLog, pack: packLog },
      previewCmd: `${cfg.cliBinary} preview "${flags.out}" --scene feed --no-open`,
    }, null, 2));
    process.exit(rp.exitCode);
  }

  if (cmd === 'selftest') {
    const target = args[0];
    if (!target) usage();
    const scene = flags.scene || 'feed';
    const dpr = flags.dpr || cfg.debugSelftestDpr || '1';
    const cliArgs = [
      'preview', target,
      '--json', '--no-open', '--port', '0',
      '--selftest-browser', 'auto',
      '--scene', scene,
      '--dpr', String(dpr),
    ];
    if (flags.actions) cliArgs.push('--actions', flags.actions);
    if (flags.evidence) cliArgs.push('--evidence', flags.evidence);
    const r = runCli(cfg.cliBinary, cliArgs);
    const rawLog = saveRawLog(logsDir, `selftest-${scene}-dpr${dpr}`, r.stdout, r.stderr);
    if (r.spawnError) {
      console.log(JSON.stringify({ ok: false, exitCode: r.exitCode, spawnError: r.spawnError, rawLog }, null, 2));
      process.exit(r.exitCode || 1);
    }
    const summary = summarizeSelftest(extractTrailingJson(r.stdout), r.exitCode, r.stdout.length, rawLog, scene, dpr, r.stderr);
    console.log(JSON.stringify(summary, null, 2));
    process.exit(r.exitCode);
  }

  if (cmd === 'gate') {
    const target = args[0];
    if (!target || !flags.actions) {
      console.error('Error: gate requires <zip> --actions <actions.json>');
      process.exit(2);
    }
    const evBase = flags['evidence-base']
      ? path.resolve(flags['evidence-base'])
      : path.join(os.tmpdir(), 'dy-gate-evidence', new Date().toISOString().replace(/[:.]/g, '-'));
    const feedEv = path.join(evBase, 'feed');
    const detailEv = path.join(evBase, 'detail');
    const gateDpr = String(cfg.releaseGateDpr || 'both');

    const rf = runCli(cfg.cliBinary, [
      'preview', target,
      '--json', '--no-open', '--port', '0',
      '--selftest-browser', 'auto',
      '--scene', 'feed',
      '--dpr', gateDpr,
      '--actions', flags.actions,
      '--evidence', feedEv,
    ]);
    const feedLog = saveRawLog(logsDir, 'gate-feed', rf.stdout, rf.stderr);
    const feedSum = summarizeSelftest(extractTrailingJson(rf.stdout), rf.exitCode, rf.stdout.length, feedLog, 'feed', gateDpr, rf.stderr);

    let detailSum = null;
    if (feedSum.ok && cfg.releaseGateDetailColdStart) {
      const rd = runCli(cfg.cliBinary, [
        'preview', target,
        '--json', '--no-open', '--port', '0',
        '--selftest-browser', 'auto',
        '--scene', 'detail',
        '--dpr', '1',
        '--evidence', detailEv,
      ]);
      const detailLog = saveRawLog(logsDir, 'gate-detail', rd.stdout, rd.stderr);
      detailSum = summarizeSelftest(extractTrailingJson(rd.stdout), rd.exitCode, rd.stdout.length, detailLog, 'detail', '1', rd.stderr);
    }

    const ok = feedSum.ok && (!detailSum || detailSum.ok);
    console.log(JSON.stringify({
      ok,
      command: 'gate',
      target,
      evidenceBase: evBase,
      firstScreenForUpload: feedSum.firstScreenForUpload,
      feed: feedSum,
      detailColdStart: detailSum,
    }, null, 2));
    process.exit(ok ? 0 : (detailSum && !detailSum.ok ? detailSum.exitCode : feedSum.exitCode) || 1);
  }

  usage();
}

main();
