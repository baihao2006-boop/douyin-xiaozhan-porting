# Offline Audio Baking, `AudioShim` Traps & Lifecycle Audit

## 1. Offline MP3 Compliance (No Runtime Web Audio Synthesis)

Douyin Xiaozhan blocks runtime Web Audio synthesis (`common.runtime-audio`). All BGM and SFX must be baked or transcoded into **pack-local MP3s**.

### Critical Encoding Traps

1. **`lamejs` silent 24 kHz MPEG-2 downgrade**: encoding stereo MP3s at `64 kbps` silently drops sample rate to `MPEG-2 / 24000 Hz` (`96 kbps` stereo drops to `32000 Hz`). Mobile native hosts frequently play non-standard 24 kHz looping MP3s silently!
   - **Rule**: stereo MP3 must be **`>= 128 kbps`** at **`44100 Hz` (`MPEG-1 Layer III`)**.
2. **`lamejs` `MPEGMode is not defined` under Node ESM**: `lame.all.js` relies on non-strict globals; load it inside `node:vm` (implemented in `scripts/transcode-mp3.mjs`).
3. **Third-party MP3 bloat & distortion**: external music files are often `48000 Hz`, carry `~1 MB` ID3v2 cover-art tags, and peak above `0 dBFS`. Always transcode via `scripts/transcode-mp3.mjs` (4-point cubic resample → `44100 Hz`, strip ID3v2, gentle gain tame, click-free boundary fades) and verify with `scripts/verify-mp3.mjs`.
4. **Phone speaker audibility**: avoid double attenuation (low mastered peak × tiny runtime volume). Keep SFX normalized around `0.80–0.92` peak with crisp mid/high transients so small phone speakers don't lose low-frequency thuds beneath the BGM. Keep BGM quiet (`0.12–0.16` in runtime volume) and duck it further during voice/duel cues.
5. **Restrained tap/click SFX**: avoid triggering synthetic click/select SFX on every single tap unless the user explicitly likes it — frequent click sounds easily feel noisy on mobile. For minimalist puzzle/utility experiences, **error SFX + `dy.vibrateShort({ type: 'light' })`** alone is often cleaner.

## 2. `AudioShim` Runtime Contract Red Lines

Use [templates/audio-player.js](../templates/audio-player.js) directly or enforce all 4 rules:

1. **Dirty-check quantized `.volume`**: every write to `el.volume` crosses the native bridge and rewrites multiple native audio properties. Writing `.volume` every frame freezes or mutes looping BGM on real devices. Quantize to steps (e.g. `0.02`) and only write when changed.
2. **Bounded instance pool (`<= 8` total)**: e.g. `1` BGM + `1` priority cue/voice + up to `6` recycled SFX slots. Exhausting native audio slots silently drops sounds.
3. **Never write `currentTime = 0` on `fresh` or `ended` slots**: triggers `pendingSeek = 0` before `canplay` on native hosts and swallows `< 1s` SFX. Only seek/restart slots that are currently playing.
4. **Never read `el.ended`**: outside the Web SDK audio contract (`[Web SDK] Audio().ended → Member is outside the SDK contract`). Track idle state via `paused || now >= slot.busyUntil` plus an `ended` event listener that zeroes `busyUntil`.

## 3. Lifecycle & Common Logic Audit Checklist

Before running `gate` / uploading, verify these 5 frequently missed bugs:

1. **Pause simulation when returning to Feed**: `dy.onLifecycleChange` switching `scene` (`detail -> feed`) does **not** emit `visible: false`. `detail.unmount()` must pause the simulation and silence active duel/SFX cues — while preserving the player's **manual** pause flag so re-entering Detail doesn't unexpectedly unpause.
2. **Handle `hide` / `show` through one listener**: use a single `dy.onLifecycleChange(fn)` to pause `rAF` and audio on `hide`, resuming only the active scene on `show`.
3. **Match saved list length to rendered list length**: e.g. if cloud save keeps top 10 scores, do not hardcode `Math.min(8, list.length)` in rendering.
4. **Retry failed cloud-save reads**: don't just store a cooldown timestamp on read failure — schedule a retry timer so transient network blips still recover progress.
5. **Never inspect URL query flags at module top level**: parse debug flags after scene/app initialization, not when `activeScene` is still `null`.
6. **Reset completed runs on Feed → Detail re-entry**: in `detail.mount()`, preserve state only while in progress (`!state || state.stageStatus === 'passed'`), so returning from Feed via「重新开始」launches a fresh randomized run instead of reopening the old victory screen.
