// Serialized by Playwright; keep browser dependencies inside the function.
export async function renderBatch({ firstFrame, count, fps }) {
  const now = window.__OFFLINE_WALL_NOW__;
  const timings = { advanceSeconds: 0, directFrameCallSeconds: 0 };
  let frames = 0, ended = false;
  for (let index = firstFrame; index < firstFrame + count; index++) {
    let start = now();
    await window.__OFFLINE_CLOCK__.advance(index * 1000 / fps);
    await document.fonts.ready;
    // Keep a browser task boundary between clock updates and capture, as in
    // the original two evaluate calls. Let animation/codec events run promptly.
    if (window.scheduler?.yield) await window.scheduler.yield();
    else await new Promise(resolve => window.__OFFLINE_NATIVE_TIMEOUT__(resolve, 0));
    timings.advanceSeconds += (now() - start) / 1000;
    if (window.__OFFLINE_ERROR__) throw new Error(window.__OFFLINE_ERROR__);
    ended = !!window.__OFFLINE_ENDED__;
    start = now();
    await window.__OFFLINE_CANVAS__.frame(index);
    timings.directFrameCallSeconds += (now() - start) / 1000;
    frames++;
    if (ended) break;
  }
  return { frames, ended, timings };
}
