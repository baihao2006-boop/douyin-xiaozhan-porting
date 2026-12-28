# douyin-xiaozhan-porting

**简体中文** | [English](./README.md)

一个用于将 H5、Canvas 2D 和 WebGL2 互动项目移植到 **抖音小站（Douyin Xiaozhan）** 移动端的**省 Token Agent Skill + 零依赖精简 CLI 包装层**。

作为官方 `douyin-interact-bridge-cli` 的独立伴生层运行——**不修改官方二进制文件**，**官方 CLI 自动升级时也不会被覆盖**。

## 为什么需要它？

官方 `douyin-interact-bridge-cli` 能很好地捕获兼容性问题，但在日常高频迭代中非常消耗大模型 Token：

- `check --json` / `pack --json` 每次都会吐出约 **25 KB** 的文件清单、API 兼容矩阵与采样日志。
- `preview --json --dpr both` 单次输出高达 **130 KB+** NDJSON，外加 **1,280+ 行** 的 `selftest-report.json`。
- 改个颜色、调个音量、改个文案也每轮跑双 DPR 无头自检，既慢又浪费上下文。
- 官方文档体量大（主 `SKILL.md` 近 80 KB + 十几个参考文档），而不少**真机独有**的 GPU / 音频 / 布局坑在浏览器模拟器里根本复现不出来。

本 Skill 通过精简 Node.js 代理包装官方 CLI，引入**三档验收工作流**（内置**无头 Edge 异常循环熔断诊断**），并沉淀了来自 **WebGL2 像素光影游戏**、**Canvas 2D 益智游戏** 与 **Canvas 2D 多关卡互动挑战** 三个实战移植项目的真机避坑方案。

### 实测输出体积缩减对比

| 步骤 | 官方原始 `--json` | `dy-cli-lean.mjs` 摘要 | 缩减幅度 |
| --- | --- | --- | --- |
| `check` / `pack` | ~25 KB | ~1.0–1.5 KB | **~94%** |
| `preview --scene detail --dpr 1` | ~26 KB | ~0.9 KB | **~96%** |
| `preview --dpr both --actions` | ~130 KB+ | ~1.5–2.0 KB | **~98%** |
| 日常 UI / 音频微调循环 | 每轮跑双 DPR 全量自检 | `fast`（仅 `check + pack`） | **快约 10 倍** |

完整的原始 stdout / stderr 日志会自动保存到系统临时目录（位于游戏工程目录之外，不会污染打包 ZIP），仅在报错排查时按需读取。

## 目录结构

```text
douyin-xiaozhan-porting/
├── SKILL.md                        # 精简渐进式披露主 Skill（约 6.8 KB）
├── README.md                       # 英文说明文档
├── README.zh-CN.md                 # 简体中文说明文档
├── config/
│   └── cli-profile.json            # 可编辑的 CLI 工作流与音频阈值配置
├── scripts/
│   ├── package.json                # 可选依赖说明（核心脚本零依赖）
│   ├── dy-cli-lean.mjs             # 精简 CLI 代理：fast / check / pack / selftest / gate
│   ├── verify-mp3.mjs              # 零依赖 MP3 帧链检查（MPEG-1 / 44.1kHz / ID3v2）
│   ├── transcode-mp3.mjs           # 三次样条 48→44.1kHz 转码、剥离封面标签、柔和峰值控制
│   └── subset-font.mjs             # 自动扫描项目文本并子集化中文字体 TTF（缺字 0）
├── references/
│   ├── workflow-and-cli.md         # 三档工作流、配置文件说明、CLI 与封面规范
│   ├── webgl2-pitfalls.md          # 真机花屏/撕裂/OOM/HUD 上传/长屏画幅修复
│   ├── canvas2d-and-ui.md          # DOM→Canvas 2D、DPR 2 性能、质感按钮、图集烘焙
│   └── audio-and-lifecycle.md      # AudioShim 禁区、lamejs 24kHz 坑、生命周期审计
└── templates/
    ├── audio-player.js             # 开箱即用的 AudioShim 安全播放器模块
    └── actions.template.json       # 竖屏自绘入口的 --actions 测试用例骨架
```

## 安装方式

### Antigravity / 工作区安装（推荐）

克隆到你的移植工作区的 `.agents/skills/` 目录下（工作区优先级最高，不会被官方 CLI 自动更新覆盖）：

```bash
git clone https://github.com/baihao2006-boop/douyin-xiaozhan-porting.git .agents/skills/douyin-xiaozhan-porting
```

### 全局安装（所有工作区通用）

- **Antigravity**：放到 `~/.gemini/config/skills/douyin-xiaozhan-porting`
- **Codex / Cursor**：复制或克隆到对应 Agent 的 `skills/` 目录（例如 `~/.agents/skills/douyin-xiaozhan-porting`）。

### 前置条件

- 已安装并登录官方 `douyin-interact-bridge-cli`
- **Node.js 20+**（`dy-cli-lean.mjs` 与 `verify-mp3.mjs` **无需 `npm install`，零依赖直接运行**）
- 可选依赖（仅在使用 `transcode-mp3.mjs` 和 `subset-font.mjs` 时安装）：

```bash
cd scripts && npm install lamejs mpg123-decoder subset-font
```

## 快速上手

### 1. 修改默认配置（`config/cli-profile.json`）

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

### 2. 三档 CLI 工作流

```bash
# 第一档：高频微调（只跑 check + pack，跳过无头自检）
node scripts/dy-cli-lean.mjs fast ./my-game --out ./my-game-v2.zip

# 第二档：排障定位（单 DPR 无头自检）
node scripts/dy-cli-lean.mjs selftest ./my-game-v2.zip --scene feed --dpr 1 --actions ./actions.json

# 第三档：上传前终检（串行双 DPR Feed + 详情页冷启动）
node scripts/dy-cli-lean.mjs gate ./my-game-v2.zip --actions ./actions.json
```

### 3. 音频与字体工具

```bash
# 校验目录下全部 MP3 帧头与 ID3v2 大小（零依赖）
node scripts/verify-mp3.mjs ./my-game/audio

# 将 48kHz / 偏响 / 含大封面标签的 MP3 转为合规 44.1kHz 128kbps 立体声
node scripts/transcode-mp3.mjs "./Calm Song.mp3" ./my-game/audio/bgm.mp3 --peak 0.65 --rms 0.141

# 自动扫描工程源码并生成精简中文字体 TTF 子集
node scripts/subset-font.mjs ./my-game ./NotoSansSC.ttf ./my-game/fonts/NotoSansSC-Subset.ttf
```

## 开源协议

MIT + NO CLAUDE License (MITNC-1.0)（`LicenseRef-MITNC-1.0`）— 详见 [LICENSE](./LICENSE)（来源：[the-shop/mitnc](https://github.com/the-shop/mitnc)）。
