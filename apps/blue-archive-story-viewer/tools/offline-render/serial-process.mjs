import { spawn } from 'node:child_process';

export function createSerialProcessRunner() {
  let previous = Promise.resolve();
  return function run(binary, args) {
    const work = previous.then(() => new Promise((resolve, reject) => {
      const child = spawn(binary, args, { stdio: 'inherit' });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`${binary} failed (${signal || code})`));
      });
    }));
    previous = work.catch(() => {});
    return work;
  };
}
