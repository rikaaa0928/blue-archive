import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { forceStopTask } from "./task-stop.mjs";

test("force-stops a process group even when the runner and its child ignore SIGTERM", {
  skip: process.platform === "win32", timeout: 6000,
}, async t => {
  const grandchild = `process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);`;
  const script = `
    const { spawn } = require("node:child_process");
    process.on("SIGTERM", () => {});
    spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "inherit" });
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["-e", script], { detached: true, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  t.after(() => { if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL"); });
  const output = createInterface({ input: child.stdout });
  assert.deepEqual(await once(output, "line"), ["ready"]);
  forceStopTask(child);
  // The descendant also holds stdout open, so close only fires after both exit.
  assert.deepEqual(await closed, [null, "SIGKILL"]);
});
