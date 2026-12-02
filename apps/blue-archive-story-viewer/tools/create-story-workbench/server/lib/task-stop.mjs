export function taskCanStop(child) {
  return Boolean(child?.pid && child.exitCode === null && child.signalCode === null && !child.stopRequested);
}

export function forceStopTask(child) {
  if (child?.stopRequested) return;
  if (!taskCanStop(child)) throw new Error("任务已结束，或不由当前工作台管理");

  const signal = name => {
    if (process.platform === "win32") return child.kill(name);
    try {
      process.kill(-child.pid, name);
      return true;
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      return false;
    }
  };

  if (!signal("SIGTERM")) throw new Error("任务进程已退出");
  child.stopRequested = true;
  // Give tools such as Playwright a short chance to close their own resources.
  const killRemaining = () => signal("SIGKILL");
  const timer = setTimeout(killRemaining, 3000);
  timer.unref();
  child.once("close", () => {
    clearTimeout(timer);
    if (process.platform !== "win32") killRemaining();
  });
}
