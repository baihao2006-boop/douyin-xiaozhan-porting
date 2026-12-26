# Canvas 2D, DOM→Canvas UI & DPR 2 Performance

## 1. DOM → Canvas 2D Migration (Zero Rework)

Douyin mobile interactive containers have **no HTML/CSS DOM**. All popups, buttons, badges, cards, shadows, and SVG icons must be painted onto Canvas 2D.

- **Before writing UI code**: screenshot every state of the original web app (start, HUD, bottom dock, overlays, win/lose cards, leaderboard) and copy exact layout ratios, font weights, colors, and button positions directly from CSS.
- **Keep coordinate systems unified**: draw rectangles and hit-test rectangles must come from the exact same layout object. Use standard `clientX/Y` minus `canvas.getBoundingClientRect()` (never read non-contract `event.canvasX/Y`).
- **Prevent long-press selection menus in web preview**:
  ```css
  html, body, canvas {
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    touch-action: none;
  }
  ```

## 2. Clean Tactile Buttons (Zero `shadowBlur`, Zero `clip()`)

Avoid `ctx.shadowBlur`, `ctx.clip()`, `ctx.letterSpacing`, and allocating `CanvasGradient` inside the render loop — they hurt mobile frame times and trigger compatibility issues.

Instead, build a **layered physical keycap** using plain rounded rects:
1. Soft contact shadow rect (omitted when pressed)
2. Darker bottom lip rect (creates 3D keycap thickness)
3. Matte top face rect shifted down by `sink` when pressed
4. Thin top bevel highlight (`rgba(255,255,255,0.14–0.90)`) and bottom shade (`rgba(0,0,0,0.12–0.20)`)

Unify on a restrained ceramic/sand + deep-ink palette with semantic muted accents instead of loud rainbow buttons.

## 3. Fixing DPR 2 Touch Timeouts (`Input.dispatchTouchEvent`)

On DPR 2 (2× pixel count), CPU-heavy Canvas 2D frames saturate the main thread and cause touch dispatches in headless tests (and low-end phones) to stall or time out. Three fixes eliminate it:

1. **Memoize text-fitting layouts** (`drawFittedText` wrapping & binary font-size search): cache `{ fontSize, lines }` by `(text, w, h, font, maxLines, lineHeight)` so 60fps draws skip repeated `measureText` loops.
2. **Sleep `rAF` on static screens**: when showing a rules overlay, pause screen, or unchanged board with zero active particles/animations, return `false` from `update()` / stop requesting frames until the next pointer event or `invalidate()`.
3. **Dirty-check `pointermove`**: during drag interactions, only call `invalidate()` when the discrete snapped state (e.g. target direction/cell) actually changes — not on every sub-pixel move.

## 4. Common Canvas 2D Validator Traps

- **15 unsupported blend modes** (`canvas2d.unsupported-advanced-blend-mode`): blocks `check`/`pack`. Stick to standard `source-over` (or safe basics).
- **Sustained offscreen canvas allocation** (`container.offscreen-canvas-sustained-allocation`): creating offscreen canvases for 30 consecutive frames blocks `check`/`pack`. Cache and reuse persistent offscreen layers.
- **`canvas2d-gradient-alpha-bleed`**: Android/iOS native 2D hosts can leak global/fill alpha into subsequent `CanvasGradient` fills. Draw all opaque gradients **before** semi-transparent fills (or pre-bake gradients to an offscreen canvas).
- **Native bottom-right speaker icon (`🔊`) clearance**: on detail screens, reserve bottom clearance (`dockBottomGap >= 112` on a `720×1560` design grid, or right margin `>= 56pt`) so dock buttons never collide with the native audio toggle.

## 5. Offline Sprite-Atlas Baking & CJK Font Subsetting

- **Complex procedural vector art / sprites**: bake them once offline into PNG sprite atlases using headless Chrome/Edge (`--headless=new --user-data-dir=<temp> --no-first-run --disable-extensions`), then draw with fast `drawImage` slices at runtime. Keep source baking scripts outside the game directory.
- **Chinese / CJK fonts**: never ship `.woff2` (unsupported/stripped) or huge 10 MB+ `.ttf` files. Use `scripts/subset-font.mjs` to auto-scan every `.js`/`.mjs`/`.json`/`.html` file in the game project and emit a `~200 KB` TTF subset with `missing=0`. Re-run after adding any new UI copy or symbols (like `(` `)` or new labels).
