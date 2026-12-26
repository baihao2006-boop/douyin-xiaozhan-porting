# WebGL2 Real-Device Pitfalls & Fixes

The Douyin mobile container runs a stripped mini-game-style WebGL2 bridge. Several critical GPU bugs **never reproduce in the desktop browser simulator** and must be prevented upfront.

## 1. High-DPR Feedback OOM & Crash

- **Symptom**: Works in simulator; freezes or crashes immediately on 2x/3x DPR phones.
- **Root cause**: Renderer auto-scale fighting the host adapter multiplies offscreen canvas dimensions each frame, combined with synchronous offscreen WebGL2 → main 2D canvas `drawImage` readbacks and duplicate `requestAnimationFrame` loops.
- **Fix**:
  - Render **WebGL2 directly to the main screen canvas**.
  - Draw UI/HUD onto a **persistent offscreen 2D canvas** and upload on dirty state via `gl.texImage2D`.
  - Lock a sensible DPR cap, disable feedback scaling loops, and keep exactly **one** `rAF` loop (paused on `hide`).

## 2. First-Screen Striped Noise & Tearing

- **Symptom**: Real-device first screen shows full-screen stripes or uninitialized garbage blocks (especially when letterboxing/aspect fitting).
- **Root cause**: `gl.SCISSOR_TEST` combined with `gl.clearBufferfv` on the default framebuffer (`null`) leaves uninitialized tile memory on mobile TBDR GPUs and native WebGL2 bridges.
- **Fix**:
  - On the default framebuffer, **remove `gl.SCISSOR_TEST` and `gl.clearBufferfv`**.
  - Clear with standard `gl.clearColor(...)` + `gl.clear(gl.COLOR_BUFFER_BIT)`.
  - Pass border/letterbox fill color as a `uniform vec3` into your present fragment shader so a **single unclipped fullscreen triangle overwrites 100% of pixels**.

## 3. Round-2 Restart Texture Corruption

- **Symptom**: First round looks okay (or slightly noisy); restarting round 2 causes large corrupted blocks.
- **Root cause**:
  - Sparse sub-rect uploads using non-zero `UNPACK_ROW_LENGTH`, `UNPACK_SKIP_PIXELS`, or `UNPACK_SKIP_ROWS`.
  - Reusing pooled textures across rounds via `texSubImage2D`.
  - Another pass resetting `UNPACK_ALIGNMENT` back to `4`, corrupting later byte-aligned uploads.
- **Fix**:
  - Keep `gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)` globally across the entire pipeline — never restore it to `4`.
  - Before every texture create/upload, explicitly call `gl.activeTexture(gl.TEXTURE0)` and reset `UNPACK_ROW_LENGTH`, `UNPACK_SKIP_PIXELS`, `UNPACK_SKIP_ROWS` to `0` (plus `UNPACK_IMAGE_HEIGHT` and `UNPACK_SKIP_IMAGES` for 3D textures).
  - Replace non-zero-stride sub-rect uploads and cross-round pooled `texSubImage2D` with a CPU-side `packSubRect(...)` tight buffer + fresh `gl.texImage2D`.

## 4. Context Flags & Headless "False Black Screen"

- **Required flags**: `{ desynchronized: false, preserveDrawingBuffer: true }`.
- **Why both matter**:
  - `desynchronized: true` causes swapchain tearing stripes on mobile devices.
  - `desynchronized: false` with `preserveDrawingBuffer: false` clears the drawing buffer right after swap, causing the CLI headless probe to read empty pixels and fail with `"screen is a single solid color"` even when saved PNGs look normal.

## 5. Offscreen 2D HUD Upload & Post-Processing Hygiene

- Do **not** use 7-arg `texSubImage2D` for uploading 2D `<canvas>` textures — reset `activeTexture(TEXTURE0)`, `UNPACK_*`, and `colorMask(true,true,true,true)`, then use standard `gl.texImage2D`.
- Dirty-flag HUD redraws and throttle pulsing animations to avoid uploading every frame.
- Never pass negative coordinates to 2D `fillRect` (use non-negative pixel rects).
- Prefer `RGBA16F` (fallback `RGBA8`) over `R11F_G11F_B10F` for Bloom/post-processing, and explicitly clear all offscreen FBOs/history targets at init.
- Declare `precision highp sampler3D;` when sampling 3D textures in GLSL 300 es.
- Do not call `advanceFrame()` twice during cold-start boot.

## 6. Tall-Screen Framing (9:19.5–20 Phones)

For a `9:16` logical game viewport (e.g. `360×640`):

- **Never use `cover: true`**: zooms to fill tall height and crops ~18% of horizontal playfield (hiding side buildings/spawns).
- **Never use naive `alignY: 1` (bottom-pinned)**: Feed viewport is shorter than Detail viewport (`~390×761` vs `~390×844`), so entering Detail makes the world suddenly drop `~83pt`, and bottom buttons cover the spawn zone and the native bottom-right speaker icon (`🔊`).
- **Recommended layout**:
  - Fit **100% of logical width** (zero horizontal cropping).
  - Anchor the top using a fixed world offset (`topPadWorld`, e.g. `y = min(extraH, topPadWorld * scale)`) so Feed and Detail share identical world height without jumping.
  - Place controls inside an independent **bottom dead-zone** below `worldBottom`, clearing the right-side native `🔊` icon (`>= 56pt`) and bottom `44pt` home gesture area, and reject non-button touches where `world.y > WORLD_H`.
