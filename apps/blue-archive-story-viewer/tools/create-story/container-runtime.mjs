import { spawnSync } from "node:child_process";

export function resolveContainerRuntime(env = process.env, probe = spawnSync) {
  const candidates = env.BA_CONTAINER_RUNTIME ? [env.BA_CONTAINER_RUNTIME] : ["docker", "podman"];
  for (const command of candidates) {
    const result = probe(command, ["--version"], { stdio: "ignore" });
    if (!result.error && result.status === 0) return command;
  }
  throw new Error("No container runtime found; install Docker or Podman, or set BA_CONTAINER_RUNTIME");
}

export function containerRunArgs(runtime, dataDir) {
  const podman = /(?:^|\/)podman$/u.test(runtime);
  return [
    "run", "--rm",
    ...(podman ? ["--userns=keep-id:uid=0,gid=0"] : []),
    "--add-host=host.docker.internal:host-gateway",
    "-v", `${dataDir}:/data${podman ? ":Z" : ""}`,
  ];
}

export function containerProxyUrl(proxy = "") {
  return proxy.replace(
    /^((?:https?|socks5h?):\/\/)(?:127\.0\.0\.1|localhost)(?=[:/]|$)/iu,
    "$1host.docker.internal",
  );
}
