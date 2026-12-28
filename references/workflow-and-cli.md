# 3-Tier CLI Workflow, Config & Platform Quirks

## 1. Why 3 Tiers?

Running `douyin-interact-bridge-cli preview --dpr both --actions ...` on every tiny tweak wastes 30–60 seconds and floods the agent context with ~130 KB of NDJSON and screenshots. Split verification by risk level:

| Tier | Command | What It Checks | When to Run |
| --- | --- | --- | --- |
| **1. `fast`** | `dy-cli-lean.mjs fast <dir> --out <zip>` | `check` + `pack`, error/warning counts, package size, SHA-256 | Routine UI, palette, copy, volume, audio swap, balancing tweaks |
| **2. `selftest`** | `dy-cli-lean.mjs selftest <zip> --scene feed\|detail --dpr 1` | Real touch dispatch, scene load, zero runtime errors at DPR 1 | Debugging layout, hitboxes, scene transitions, or a failed action |
| **3. `gate`** | `dy-cli-lean.mjs gate <zip> --actions <actions.json>` | Dual-DPR Feed + actions + round-trip + Detail cold-start (serial) | First converted version, major render/input/SDK edits, and **once before `upload`** |

## 2. `config/cli-profile.json` Reference

Override per run with `--profile <path/to/profile.json>`.

| Key | Default | Meaning |
| --- | --- | --- |
| `cliBinary` | `"douyin-interact-bridge-cli"` | CLI executable name or full path |
| `iterateMode` | `"fast"` | Default workflow mode hint |
| `debugSelftestDpr` | `"1"` | Default DPR for `selftest` |
| `releaseGateDpr` | `"both"` | DPR used by `gate` on Feed |
| `releaseGateDetailColdStart` | `true` | Whether `gate` also runs `--scene detail --dpr 1` |
| `saveRawLogsDir` | `"auto-temp"` | `"auto-temp"` saves to `<os.tmpdir()>/dy-lean-logs` (never inside your game folder!) |
| `maxWarningsShown` | `10` | Cap on warnings printed in summary JSON |
| `maxLargestFilesShown` | `5` | Cap on largest package entries printed |
| `audio.*` | `44100 / 128 / 16384 / 0.65 / 0.141` | Compliance & mastering defaults read by `verify-mp3.mjs` & `transcode-mp3.mjs` |

> Never store raw CLI logs inside your game source folder — `pack` bundles everything in that folder into the ZIP.

## 3. Official CLI Quirks & Operational Rules

- **First-screen screenshot reuse**: `gate` outputs `firstScreenForUpload` (`dpr-1-feed-first-screen.png`). Pass it to `upload --first-screen <path>` so the CLI skips booting a second headless browser during upload.
- **Serial selftests**: Never run Feed and Detail headless `preview` commands in parallel — run them serially (which `gate` does automatically).
- **Draft reuse vs new draft**: Always pass `--task <task_id>` when updating an existing unpublished draft. Do **not** pass `--new` accidentally (creates duplicate drafts) or `--lane`.
- **Unpublished drafts URL**: Unpublished drafts do not appear in the standard "作品管理" list; inspect them via `https://creator.douyin.com/doubridge/?task_id=<task_id>`.
- **Publish red line**: Each draft can be published **once** and cannot be updated afterward. Never auto-run `publish` without explicit user instruction.
- **Cover art specs**: PNG or JPG (no `.webp`), `< 10 MB`, stored **outside** the game directory. Supply `9:16` (`1080×1920`), keeping title, logo, and focal subject strictly inside the central `3:4` crop safe zone (`y = 240..1680`) so search/grid/profile crops never clip them.
- **Environment notes**:
  - Windows PowerShell 5.1: use `;` + `$LASTEXITCODE` checks instead of `&&` / `||`.
  - Network/auth commands (`auth status`, `upload`, `real-device-preview`, `check`, `pack`, `preview`) may need to run outside restricted sandboxes.
  - Real-device preview (`real-device-preview <task_id> --mode preview --json`) requires Douyin app `41.6.0+` signed into the same account as the CLI.
  - Windows iPhone USB debugging requires `iOS 17.4+` plus **Apple USB drivers + Apple Mobile Device Service** (otherwise `gamedock devices` fails with `code: 9`).
- **Disclaimer**: Browser simulator pass does not guarantee real-device parity — always verify first screen, round-2 restart, tall-screen margins, BGM, and short SFX on a real phone.

## 4. Anti-Loop Playbook & Windows Edge Headless Pitfalls

### Why Agents Loop on Headless Selftests

When `douyin-interact-bridge-cli preview --actions ...` fails on Windows machines that only have **Microsoft Edge 159** (no Chrome), two symptoms look deceptively like broken game hitboxes:
- `visibilitychange → {"state":"hidden"}` fires ~6–8 s after launch (with no matching `show`) when `--evidence` screenshots overlap an idle `rAF` loop, pausing a well-behaved game mid-animation.
- `Chrome Input.dispatchTouchEvent 超时或已取消: context deadline exceeded` (`dispatch_failed`).

`dy-cli-lean.mjs` detects both automatically and emits a `diagnostics` block whenever `!ok && (hasDispatchTimeout || hiddenEvents > 0)`.

### 2-Retry Circuit-Breaker

1. **Failure #1 — Read facts before editing**: open `rawLog` STDERR and the failure screenshot immediately. Look for `visibilitychange: hidden`, `dispatch_failed`, NaN hitboxes, or `onPointer` not exported. Never tweak coordinates or animation speed blind.
2. **Failure #2 — Isolate browser vs code (max 1 diagnostic run)**: run `selftest --dpr 1 --actions ...` **without `--evidence`** (or test a known-good reference ZIP with a 1-step tap).
   - If the reference ZIP also hits `visibilitychange: hidden` / `dispatch_failed`, it is a headless browser environment issue — **stop retrying immediately**.
3. **Hand off cleanly**: ensure unit tests (e.g. Node logic verification), `fast` (`check + pack`), and Detail cold-start (`--scene detail --dpr 1`) pass; report exact passed vs blocked/not-covered items honestly; deliver the ZIP and persistent local preview for human/real-device verification. Never ignore `hide`, never downgrade `touch` to `mouse`, never fake-pass.

### Additional Windows PowerShell 5.1 Traps

- **UTF-8 BOM breaks CLI JSON parsing**: `Set-Content -Encoding UTF8` writes a BOM that breaks `--actions` parsing. Write JSON with `node -e "fs.writeFileSync(...)"` or file-write tools instead.
- **`npm.ps1` ExecutionPolicy block**: call `npm.cmd` instead of `npm` inside PowerShell 5.1.
- **Strict `actions.json` schema**: do not add unknown keys like `"version"` or `"wait_ms"`; copy `templates/actions.template.json` verbatim.
