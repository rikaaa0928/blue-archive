// Inject before page scripts. Loading uses wall time; capture explicitly switches
// every registered timer and rAF to the same monotonically advancing clock.
export function installVirtualClock() {
  const real = {
    now: Date.now.bind(Date), perf: performance.now.bind(performance),
    timeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window),
    raf: window.requestAnimationFrame.bind(window), cancelRaf: window.cancelAnimationFrame.bind(window),
  };
  const timers = new Map(), rafs = new Map(), animations = new Map();
  let id = 1, active = false, time = 0, epoch = 0, perf = 0;
  const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
  function schedule(callback, delay, interval, args) {
    if (typeof callback !== 'function') throw new Error('Offline clock does not support string timers');
    const key = id++;
    const period = Math.max(4, Number(delay) || 0);
    const timer = { callback, args, interval, period, due: (active ? time : real.perf()) + period, native: null };
    timers.set(key, timer);
    if (!active) {
      const run = () => {
        if (!timers.has(key)) return;
        if (interval) { timer.due = real.perf() + period; timer.native = real.timeout(run, period); }
        else timers.delete(key);
        callback(...args);
      };
      timer.native = real.timeout(run, period);
    }
    return key;
  }
  window.setTimeout = (fn, delay, ...args) => schedule(fn, delay, false, args);
  window.setInterval = (fn, delay, ...args) => schedule(fn, delay, true, args);
  window.clearTimeout = window.clearInterval = key => {
    const timer = timers.get(key);
    if (timer) { real.clearTimeout(timer.native); timers.delete(key); }
  };
  window.requestAnimationFrame = callback => {
    const key = id++;
    const entry = { callback, native: null };
    rafs.set(key, entry);
    if (!active) entry.native = real.raf(timestamp => { rafs.delete(key); callback(timestamp); });
    return key;
  };
  window.cancelAnimationFrame = key => {
    const entry = rafs.get(key);
    if (entry) { real.cancelRaf(entry.native); rafs.delete(key); }
  };
  function updateAnimations() {
    for (const animation of document.getAnimations()) {
      if (!animations.has(animation)) {
        if (animation.playState === 'paused' || animation.playState === 'finished') continue;
        animations.set(animation, { start: time, offset: Number(animation.currentTime) || 0 });
        animation.pause();
      }
      const state = animations.get(animation);
      animation.currentTime = state.offset + time - state.start;
    }
  }
  // Libraries cache Date.now/performance.now during module initialization.
  // Install delegating wrappers immediately, before loading GSAP and Spine.
  Date.now = () => active ? epoch + time : real.now();
  Object.defineProperty(performance, "now", { configurable: true, value: () => active ? perf + time : real.perf() });
  window.__OFFLINE_CLOCK__ = {
    get time() { return time; },
    activate() {
      if (active) throw new Error('Offline clock already active');
      epoch = real.now(); perf = real.perf(); active = true; seed = 11040;
      for (const timer of timers.values()) { real.clearTimeout(timer.native); timer.due = Math.max(0, timer.due - perf); }
      for (const entry of rafs.values()) real.cancelRaf(entry.native);
      updateAnimations();
    },
    async advance(target) {
      if (!active || !Number.isFinite(target) || target < time) throw new Error('Invalid offline clock advance');
      let calls = 0;
      for (;;) {
        let nextKey, next;
        for (const [key, timer] of timers) {
          if (timer.due <= target && (!next || timer.due < next.due)) { nextKey = key; next = timer; }
        }
        if (!next) break;
        if (++calls > 100000) throw new Error('Offline timer runaway');
        time = Math.max(time, next.due);
        if (next.interval) next.due += next.period;
        else timers.delete(nextKey);
        next.callback(...next.args);
        await flush();
      }
      time = target;
      const pending = [...rafs.values()]; rafs.clear();
      for (const entry of pending) { entry.callback(perf + time); await flush(); }
      updateAnimations();
      await flush();
      await window.__OFFLINE_AUDIO__?.settle();
      await flush();
    },
  };
  // Random effects must repeat identically between renders with the same seed.
  let seed = 11040;
  Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
}
