// Drop-in AudioShim-safe pre-baked MP3 player for Douyin Xiaozhan.
// Enforces:
//   - Zero Web Audio API synthesis
//   - Bounded concurrency pool (1 BGM + 1 priority voice/cue + max 6 SFX <= 8)
//   - Quantized .volume dirty-checking (never writes native properties per frame)
//   - Never writes currentTime = 0 on fresh/ended slots (prevents pendingSeek drop)
//   - Never reads el.ended (tracks busyUntil + 'ended' event listener instead)

export function createAudioPlayer(config = {}) {
  const base = config.base ?? 'audio/';
  const bgmFile = config.bgmFile ?? 'bgm.mp3';
  const duelFile = config.duelFile ?? null;
  const sfxMap = config.sfxMap ?? {};
  const maxSfxPool = Math.min(6, config.maxSfxPool ?? 6);
  const volStep = config.volStep ?? 0.02;
  const bgmVolumes = {
    feed: config.bgmFeedVol ?? 0.12,
    detail: config.bgmDetailVol ?? 0.16,
    duckFeed: config.bgmDuckFeedVol ?? 0.06,
    duckDetail: config.bgmDuckDetailVol ?? 0.08,
  };
  const duelGapMs = config.duelGapMs ?? 450;
  const retryGapMs = config.retryGapMs ?? 1500;

  let muted = false;
  let suspended = false;
  let unlocked = false;
  let needsGesture = false;
  let inDetail = false;
  let ducked = false;

  let bgmEl = null;
  let bgmVol = -1;
  let duelEl = null;
  let duelFresh = true;
  let duelVol = -1;
  let duelBusyUntil = 0;
  let lastDuelAt = 0;
  let lastRetryAt = 0;

  const sfxPool = [];
  const lastSfxAt = Object.create(null);

  const quantizeVol = (v) => {
    const c = Math.max(0, Math.min(1, v));
    return Math.round(c / volStep) * volStep;
  };

  const isSlotIdle = (slot, now) => !slot.el || slot.el.paused || now >= slot.busyUntil;

  function makeAudio(file, loop, volume) {
    if (typeof Audio !== 'function') return null;
    try {
      const a = new Audio(base + file);
      a.loop = !!loop;
      a.volume = quantizeVol(volume);
      return a;
    } catch {
      return null;
    }
  }

  function applyVol(el, target, prev) {
    if (!el) return prev;
    const q = quantizeVol(target);
    if (prev < 0 || Math.abs(q - prev) >= volStep - 1e-6) {
      try { el.volume = q; } catch {}
      return q;
    }
    return prev;
  }

  function safePlay(el, forceNow) {
    if (!el || muted || suspended) return;
    const now = performance.now();
    if (!forceNow && (needsGesture || now - lastRetryAt < retryGapMs)) return;
    if (!forceNow) lastRetryAt = now;
    try {
      const res = el.play();
      if (res && typeof res.then === 'function') {
        res.then(() => { needsGesture = false; }).catch(() => { needsGesture = true; });
      } else {
        needsGesture = false;
      }
    } catch {
      needsGesture = true;
    }
  }

  function targetBgmVol() {
    if (muted || suspended) return 0;
    if (ducked) return inDetail ? bgmVolumes.duckDetail : bgmVolumes.duckFeed;
    return inDetail ? bgmVolumes.detail : bgmVolumes.feed;
  }

  function syncBgm(forcePlay) {
    if (!unlocked) return;
    const t = targetBgmVol();
    if (t > 0 && !bgmEl) {
      bgmEl = makeAudio(bgmFile, true, t);
      bgmVol = quantizeVol(t);
      if (bgmEl) safePlay(bgmEl, true);
      return;
    }
    if (!bgmEl) return;
    bgmVol = applyVol(bgmEl, t, bgmVol);
    if (t > 0) {
      if (bgmEl.paused) safePlay(bgmEl, forcePlay);
    } else if (!bgmEl.paused) {
      try { bgmEl.pause(); } catch {}
    }
  }

  function attachEnded(el, cb) {
    if (typeof el.addEventListener === 'function') el.addEventListener('ended', cb);
    else if (typeof el.onEnded === 'function') el.onEnded(cb);
  }

  return {
    unlock() {
      if (typeof Audio !== 'function') return;
      unlocked = true;
      needsGesture = false;
      syncBgm(true);
    },
    setScene(scene) {
      inDetail = scene === 'detail';
      if (unlocked) syncBgm(false);
    },
    setSuspended(flag) {
      const next = !!flag;
      if (suspended === next) return;
      suspended = next;
      if (suspended) {
        try { bgmEl?.pause(); } catch {}
        try { duelEl?.pause(); } catch {}
        ducked = false;
        for (let i = 0; i < sfxPool.length; i++) {
          try { sfxPool[i].el?.pause(); } catch {}
        }
      } else if (unlocked && !muted) {
        syncBgm(true);
      }
    },
    setMuted(flag) {
      muted = !!flag;
      if (muted) {
        try { bgmEl?.pause(); } catch {}
        try { duelEl?.pause(); } catch {}
        ducked = false;
      } else {
        unlocked = true;
        needsGesture = false;
        syncBgm(true);
      }
    },
    playSfx(key) {
      if (muted || suspended) return;
      if (!unlocked) { unlocked = true; needsGesture = false; syncBgm(true); }
      const spec = sfxMap[key];
      if (!spec) return;
      const now = performance.now();
      if (now - (lastSfxAt[key] || 0) < (spec.gap ?? 80)) return;
      lastSfxAt[key] = now;

      let slot =
        sfxPool.find((s) => s.file === spec.file && isSlotIdle(s, now)) ||
        sfxPool.find((s) => isSlotIdle(s, now));

      if (!slot && sfxPool.length < maxSfxPool) {
        const el = makeAudio(spec.file, false, spec.vol ?? 0.85);
        if (!el) return;
        slot = { el, file: spec.file, usedAt: now, fresh: true, vol: quantizeVol(spec.vol ?? 0.85), busyUntil: 0 };
        attachEnded(el, () => { slot.busyUntil = 0; });
        sfxPool.push(slot);
      }
      if (!slot && sfxPool.length > 0) {
        slot = sfxPool.reduce((old, cur) => (cur.usedAt < old.usedAt ? cur : old), sfxPool[0]);
      }
      if (!slot || !slot.el) return;

      const idle = isSlotIdle(slot, now);
      slot.usedAt = now;
      const el = slot.el;
      try {
        if (slot.fresh) {
          slot.fresh = false;
        } else if (slot.file !== spec.file) {
          if (!idle) el.pause();
          el.src = base + spec.file;
          slot.file = spec.file;
        } else if (!idle && typeof el.seek === 'function') {
          el.seek(0);
        } else if (!idle) {
          el.pause();
          el.src = base + spec.file;
        }
        slot.busyUntil = now + (spec.busyMs ?? 300);
        slot.vol = applyVol(el, spec.vol ?? 0.85, slot.vol);
        const res = el.play();
        if (res && typeof res.catch === 'function') res.catch(() => { slot.busyUntil = 0; });
      } catch {
        slot.busyUntil = 0;
      }
    },
    playCue(vol = 0.92, busyMs = 3200) {
      if (!duelFile || muted || suspended) return;
      if (!unlocked) { unlocked = true; needsGesture = false; syncBgm(true); }
      const now = performance.now();
      if (now - lastDuelAt < duelGapMs) return;
      lastDuelAt = now;
      ducked = true;
      syncBgm(false);
      try {
        if (!duelEl) {
          duelEl = makeAudio(duelFile, false, vol);
          duelVol = quantizeVol(vol);
          duelFresh = true;
          if (duelEl) {
            attachEnded(duelEl, () => {
              ducked = false;
              duelBusyUntil = 0;
              syncBgm(false);
            });
          }
        }
        if (!duelEl) return;
        const idle = duelEl.paused || now >= duelBusyUntil;
        if (duelFresh) {
          duelFresh = false;
        } else if (!idle) {
          if (typeof duelEl.seek === 'function') duelEl.seek(0);
          else { duelEl.pause(); duelEl.src = base + duelFile; }
        }
        duelBusyUntil = now + busyMs;
        duelVol = applyVol(duelEl, vol, duelVol);
        const res = duelEl.play();
        if (res && typeof res.catch === 'function') {
          res.catch(() => { ducked = false; duelBusyUntil = 0; syncBgm(false); });
        }
      } catch {
        ducked = false;
        duelBusyUntil = 0;
        syncBgm(false);
      }
    },
    stopCue() {
      ducked = false;
      if (duelEl) {
        try { if (!duelEl.paused) duelEl.pause(); } catch {}
      }
      syncBgm(false);
    },
  };
}
