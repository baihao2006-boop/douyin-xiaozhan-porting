# douyin-xiaozhan-porting

[简体中文](./README.zh-CN.md) | **English**

A **token-efficient Agent Skill + zero-dependency lean CLI wrapper** for porting H5, Canvas 2D, and WebGL2 games to **Douyin Xiaozhan (抖音小站)** mobile interactive content.

Built as a companion layer on top of the official `douyin-interact-bridge-cli` — it **does not patch the official binary** and **survives CLI auto-updates** untouched.

## Why This Exists

The official `douyin-interact-bridge-cli` catches real compatibility issues, but out of the box it burns a massive number of LLM tokens during iteration:

- `check --json` / `pack --json` dump **~25 KB** of inventory, API matrices, and sampling logs every run.
- `preview --json --dpr both` dumps **130 KB+** of NDJSON + a **1,280+ line** `selftest-report.json`.
- Running dual-DPR headless selftests on every tiny tweak (color, volume, copy) wastes time and context.
- Official docs are heavy (~80 KB main `SKILL.md` + 15+ reference files), while critical **real-device** GPU/audio/layout bugs still slip past the browser simulator.

This skill wraps the official CLI with a lean Node.js proxy, introduces a **3-tier verification workflow** (with an **anti-loop headless Edge diagnostic circuit-breaker**), and distills hard-won real-device fixes from shipping a **WebGL2 pixel-lighting game**, a **Canvas 2D puzzle game**, and a **Canvas 2D multi-stage interactive challenge**.

### Measured Output Savings

| Step | Official Raw `--json` | `dy-cli-lean.mjs` Summary | Reduction |
| --- | --- | --- | --- |
| `check` / `pack` | ~25 KB | ~1.0–1.5 KB | **~94%** |
| `preview --scene detail --dpr 1` | ~26 KB | ~0.9 KB | **~96%** |
| `preview --dpr both --actions` | ~130 KB+ | ~1.5–2.0 KB | **~98%** |
| Routine UI / audio tweak loop | Full dual-DPR every round | `fast` (`check + pack` only) | **~10× faster** |

Full raw stdout/stderr logs are always preserved in your OS temp directory (outside your game folder, never polluting your ZIP) so you can inspect details only when something fails.

## Repository Structure

```text
douyin-xiaozhan-porting/
├── SKILL.md                        # Concise progressive-disclosure skill (~5 KB)
├── README.md                       # English documentation
├── README.zh-CN.md                 # Simplified Chinese documentation
├── config/
│   └── cli-profile.json            # Editable CLI workflow & audio thresholds
├── scripts/
│   ├── package.json                # Optional deps note (core scripts need 0 deps)
│   ├── dy-cli-lean.mjs             # Lean wrapper: fast / check / pack / selftest / gate
│   ├── verify-mp3.mjs              # Zero-dep MPEG-1 / 44.1kHz / ID3v2 header auditor
│   ├── transcode-mp3.mjs           # Cubic 48→44.1kHz transcoder + ID3v2 stripper + gain tame
│   └── subset-font.mjs             # Auto-scan project source & subset CJK TTF (missing=0)
├── references/
│   ├── workflow-and-cli.md         # 3-tier workflow, profile config, CLI & cover specs
│   ├── webgl2-pitfalls.md          # Real-device GPU tearing, OOM, HUD upload, tall-screen
│   ├── canvas2d-and-ui.md          # DOM→Canvas 2D, DPR 2 perf, tactile buttons, atlases
│   └── audio-and-lifecycle.md      # AudioShim traps, lamejs 24kHz trap, lifecycle audit
└── templates/
    ├── audio-player.js             # Drop-in AudioShim-safe ES module player
    └── actions.template.json       # Skeleton --actions file for portrait self-drawn entry
```

## Installation

### Antigravity / Workspace Discovery (Recommended)

Clone into `.agents/skills/` inside your porting workspace (never overwritten by CLI auto-updates):

```bash
git clone https://github.com/baihao2006-boop/douyin-xiaozhan-porting.git .agents/skills/douyin-xiaozhan-porting
```

### Global Install (All Workspaces)

- **Antigravity**: `~/.gemini/config/skills/douyin-xiaozhan-porting`
- **Codex / Cursor**: copy or clone into your agent's configured `skills/` directory (e.g. `~/.agents/skills/douyin-xiaozhan-porting`).

### Prerequisites

- Official `douyin-interact-bridge-cli` installed and logged in
- **Node.js 20+** (for `dy-cli-lean.mjs` and `verify-mp3.mjs` — zero `npm install` required)
- Optional (only for `transcode-mp3.mjs` and `subset-font.mjs`):

```bash
cd scripts && npm install lamejs mpg123-decoder subset-font
```

## Quick Start

### 1. Configure Defaults (`config/cli-profile.json`)

```json
{
  "cliBinary": "douyin-interact-bridge-cli",
  "iterateMode": "fast",
  "debugSelftestDpr": "1",
  "releaseGateDpr": "both",
  "releaseGateDetailColdStart": true,
  "saveRawLogsDir": "auto-temp",
  "maxWarningsShown": 10,
  "maxLargestFilesShown": 5,
  "audio": {
    "sampleRate": 44100,
    "stereoMinKbps": 128,
    "maxId3Bytes": 16384,
    "targetBgmPeak": 0.65,
    "targetBgmRms": 0.141
  }
}
```

### 2. Run the 3-Tier CLI Workflow

```bash
# Tier 1 — Fast iteration (check + pack, no headless selftest)
node scripts/dy-cli-lean.mjs fast ./my-game --out ./my-game-v2.zip

# Tier 2 — Targeted single-DPR debug selftest
node scripts/dy-cli-lean.mjs selftest ./my-game-v2.zip --scene feed --dpr 1 --actions ./actions.json

# Tier 3 — Release gate before upload (dual-DPR Feed + Detail cold-start)
node scripts/dy-cli-lean.mjs gate ./my-game-v2.zip --actions ./actions.json
```

### 3. Audio & Font Tooling

```bash
# Audit all MP3s (zero dependencies)
node scripts/verify-mp3.mjs ./my-game/audio

# Transcode 48kHz / loud / cover-art-bloated MP3 → clean 44.1kHz 128kbps stereo
node scripts/transcode-mp3.mjs "./Calm Song.mp3" ./my-game/audio/bgm.mp3 --peak 0.65 --rms 0.141

# Subset a CJK TTF font by auto-scanning all project text
node scripts/subset-font.mjs ./my-game ./NotoSansSC.ttf ./my-game/fonts/NotoSansSC-Subset.ttf
```

## License

MIT + NO CLAUDE License (MITNC-1.0) (`LicenseRef-MITNC-1.0`) — see [LICENSE](./LICENSE) (upstream: [the-shop/mitnc](https://github.com/the-shop/mitnc)).
