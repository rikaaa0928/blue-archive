// Wait for actual queue progress instead of polling browser timers.
export function createEncoderBackpressure(encoder, pending, getFailure, queueDepth = 12) {
  let wake;
  return {
    notifyFailure() { wake?.(); },
    async wait() {
      if (getFailure()) throw getFailure();
      while (encoder.encodeQueueSize > queueDepth || pending.size > 4) {
        if (encoder.encodeQueueSize > queueDepth) {
          await new Promise(resolve => {
            wake = () => {
              encoder.removeEventListener('dequeue', wake);
              wake = undefined;
              resolve();
            };
            encoder.addEventListener('dequeue', wake, { once: true });
          });
        } else {
          await Promise.race([...pending]);
        }
        if (getFailure()) throw getFailure();
      }
    },
  };
}
