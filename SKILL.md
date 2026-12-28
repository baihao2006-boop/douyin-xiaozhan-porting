---
name: douyin-xiaozhan-porting
description: >-
  Token-efficient workflow, lean CLI wrapper, offline asset tooling, and real-device
  pitfall guide for porting H5, Canvas 2D, and WebGL2 games to Douyin Xiaozhan
  (抖音小站) mobile interactive content. Use alongside douyin-interact-bridge-cli
  to avoid 100KB+ JSON dumps, skip redundant full selftests during iteration,
  and prevent real-device GPU, audio, layout, and DPR bugs on the first pass.
---

# Douyin Xiaozhan Porting (Token-Efficient Companion Skill)

Companion layer on top of the official `douyin-interact-bridge-cli` (does not modify the binary and survives CLI auto-updates). Defaults live in [config/cli-profile.json](./config/cli-profile.json).

> **Token rule**: NEVER pipe raw `douyin-interact-bridge-cli --json` directly into agent context. Always invoke it through [scripts/dy-cli-lean.mjs](./scripts/dy-cli-lean.mjs), which saves full raw logs to a temp dir outside your game project and prints a 1–2 KB structured summary (92%–97% smaller).

## 3-Tier Verification Workflow

| Tier | When to Use | Command | Runs Headless Selftest? |
| --- | --- | --- | --- |
| **1. `fast`** | Routine tweaks (UI, palette, copy, volume, tuning) | `node scripts/dy-cli-lean.mjs fast <project> --out <out.zip>` | No (`check + pack` only) |
| **2. `selftest`** | Debugging a layout, input, scene, or DPR issue | `node scripts/dy-cli-lean.mjs selftest <zip> --scene feed --dpr 1 --actions <actions.json>` | Single DPR (`--dpr 1`) |
| **3. `gate`** | **Once** before `upload` or major milestone delivery | `node scripts/dy-cli-lean.mjs gate <zip> --actions <actions.json>` | Full `--dpr both` + Detail cold-start |

After `fast`, launch or refresh the persistent local simulator for human playtest:

```bash
douyin-interact-bridge-cli preview <out.zip> --scene feed --no-open
```

Only read raw logs on disk when `ok: false` or an unexpected error occurs. See [references/workflow-and-cli.md](./references/workflow-and-cli.md).

### Anti-Loop Selftest Circuit-Breaker (Max 2 Retries)

1. **Inspect before retrying**: on the **1st** selftest failure, read `rawLog` STDERR and the failure screenshot immediately — never guess coordinates or tweak animations blind.
2. **Separate code bugs from headless Edge stalls**: if `diagnostics.hasDispatchTimeout` or `diagnostics.hiddenEvents > 0` appears (common on Windows Headless Edge without Chrome), run at most **1** diagnostic `selftest --dpr 1` **without `--evidence`** (or compare against a known-good reference ZIP).
3. **Hard stop after 2 retries on the same error**: verify logic unit tests + `fast` (`check + pack`) + Detail cold-start, report exact passed vs blocked/not-covered items honestly, and hand off the ZIP + persistent local preview for human/real-device verification. Never ignore `hide`, never downgrade `touch` to `mouse`, never fake-pass.

## 12 One-Pass Porting Rules

1. **Migrate from original source only**: never hack base64 single-file HTML bundles; keep the original repo read-only.
2. **Split `scenes/feed.js` and `scenes/detail.js` with dynamic subpackage**: use dynamic `import('./scenes/detail.js')` (no static imports) and move Detail-only images into `detail/assets/` so Feed stays tiny and avoids `h5.convert` errors. Feed allows independent single taps only (no drag, swipe, double-tap, long-press, popups, Toast, or free-text input).
3. **WebGL2 anti-corruption baseline**: main canvas renders WebGL2 directly + offscreen 2D HUD uploaded via `texImage2D`; context `{ desynchronized: false, preserveDrawingBuffer: true }`; ban default FBO `SCISSOR_TEST` and `clearBufferfv`; ban non-zero `UNPACK_ROW_LENGTH`/`SKIP_*` and cross-round `texSubImage2D` pool reuse; keep `UNPACK_ALIGNMENT = 1` globally.
4. **Tall-screen framing (9:19.5–20)**: ban `cover: true` (~18% side crop) and naive `alignY: 1` (Feed→Detail drops world ~83pt). Fit 100% logic width, anchor top with fixed `topPadWorld`, and place controls in a bottom dead-zone clearing the native bottom-right speaker icon (`🔊`) and `44pt` gesture bar.
5. **Canvas 2D DPR 2 & cold-start baseline**: initialize `view` to zeros `{ dpr: 0, cssW: 0, cssH: 0 }` (never `{ dpr: 1, cssW: 390, cssH: 844 }`, which skips Detail cold-start scaling); read `.width`/`.height` (not `.w`/`.h`) from `safe-layout.js`; drive short UI transitions by wall-clock time; memoize `drawFittedText`, sleep `rAF` on static screens, dirty-check `pointermove`, and avoid `shadowBlur`, `clip()`, per-frame gradients, and `canvas2d-gradient-alpha-bleed`.
6. **DOM → Canvas 2D UI in one pass**: screenshot every original UI state and copy exact CSS dimensions/colors before coding; use a unified zero-`shadowBlur` tactile keycap helper.
7. **Offline audio compliance**: bake/transcode every MP3 to `MPEG-1 Layer III / 44100 Hz / >= 128 kbps` stereo (beware `lamejs` silently downgrading 64 kbps stereo to 24 kHz MPEG-2, and third-party 48 kHz / bloated ID3v2 cover art). Verify with `scripts/verify-mp3.mjs`.
8. **`AudioShim` contract safety**: dirty-check quantized `.volume` (never write every frame), keep bounded pool `<= 8`, never write `currentTime = 0` on fresh/ended slots, **never read `el.ended`** (track `busyUntil` + `ended` event instead). Reuse [templates/audio-player.js](./templates/audio-player.js).
9. **CJK font subsetting**: auto-scan project `.js`/`.html`/`.json` files and subset a TTF font (`missing=0`, ~200 KB) — no `.woff2` and no missing tofu boxes.
10. **SDK contract, lifecycle & state hygiene**: call `const ready = dy.deferFeedReady()` synchronously at top level; `dy.watchSafeArea()` returns `{ supportsChanges, unsubscribe() }` (never call it as a function); `dy.exitDetail()` does not exist; `detail.unmount()` must pause simulation on `detail -> feed` while preserving manual pause; reset completed run state on Feed→Detail re-entry; retry failed cloud-save reads and match UI slice length to saved list length.
11. **Cover art & package hygiene**: PNG/JPG `< 10 MB` stored **outside** the project directory; for `9:16` (`1080×1920`), keep title and subject inside the central `3:4` crop safe zone (`y = 240..1680`).
12. **Draft, publish & selftest boundaries**: reuse existing drafts explicitly with `--task <task_id>` (never accidental `--new` or `--lane`); NEVER auto-run `publish` without explicit user instruction; stop looping after 2 failed headless retries on the same error (`diagnostics` circuit-breaker). Simulator pass does not replace real-device verification.

## Scripts Cheat Sheet

```bash
# 1. Zero-dep lean CLI proxy (fast / check / pack / selftest / gate / profile)
node scripts/dy-cli-lean.mjs fast <project-dir> --out <out.zip>
node scripts/dy-cli-lean.mjs selftest <zip> --scene detail --dpr 1
node scripts/dy-cli-lean.mjs gate <zip> --actions <actions.json>

# 2. Zero-dep MP3 header & ID3v2 compliance check
node scripts/verify-mp3.mjs <audio-dir-or-file>

# 3. Optional transcode (48kHz -> 44.1kHz cubic, strip ID3v2, gentle gain, 128kbps stereo)
node scripts/transcode-mp3.mjs <input.mp3> <output.mp3> --peak 0.65 --rms 0.141

# 4. Optional CJK TTF font subsetting (auto-scans project source, verifies missing=0)
node scripts/subset-font.mjs <project-dir> <source.ttf> <output.ttf>
```

Note: `transcode-mp3.mjs` and `subset-font.mjs` require optional packages (`npm install` inside `scripts/`). `dy-cli-lean.mjs` and `verify-mp3.mjs` require **zero dependencies** (Node 20+).

## References & Templates (Load Only What You Need)

| Topic | File |
| --- | --- |
| 3-tier workflow, `cli-profile.json`, CLI quirks, Windows/sandbox/cover specs | [references/workflow-and-cli.md](./references/workflow-and-cli.md) |
| WebGL2 real-device black-screen, tearing, OOM, HUD upload & tall-screen fixes | [references/webgl2-pitfalls.md](./references/webgl2-pitfalls.md) |
| DOM→Canvas 2D UI, DPR 2 perf, tactile keycaps, sprite-atlas baking, font subsetting | [references/canvas2d-and-ui.md](./references/canvas2d-and-ui.md) |
| Offline MP3 baking, `AudioShim` rules, lifecycle & logic audit checklist | [references/audio-and-lifecycle.md](./references/audio-and-lifecycle.md) |
| Drop-in `AudioShim`-safe audio manager | [templates/audio-player.js](./templates/audio-player.js) |
| Portrait self-drawn entry `--actions` skeleton | [templates/actions.template.json](./templates/actions.template.json) |
