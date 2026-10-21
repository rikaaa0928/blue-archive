import { createRequire } from "node:module";
import { build } from "vite";

// Resolve Vite's own instance, including with pnpm's isolated dependencies.
const esbuild = createRequire(import.meta.resolve("vite"))("esbuild");

// Workbench serves static output after this one-shot build. Keeping esbuild
// alive for the HTTP server's lifetime only risks leaving it behind on exit.
export async function buildFrontend(options) {
  const onExit = () => { void esbuild.stop(); };
  const onSignal = signal => {
    onExit();
    removeListeners();
    process.kill(process.pid, signal);
  };
  const onInterrupt = () => onSignal("SIGINT");
  const onTerminate = () => onSignal("SIGTERM");
  const removeListeners = () => {
    process.off("exit", onExit);
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  };
  process.once("exit", onExit);
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  try {
    return await build(options);
  } finally {
    try {
      await esbuild.stop();
    } finally {
      removeListeners();
    }
  }
}
