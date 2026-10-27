import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveContainerRuntime, containerRunArgs, containerProxyUrl } from './container-runtime.mjs';

test('falls back to Podman and preserves rootless bind-mount ownership and SELinux labels', () => {
  const seen = [];
  const runtime = resolveContainerRuntime({}, command => {
    seen.push(command);
    return command === 'docker' ? { error: new Error('ENOENT') } : { status: 0 };
  });
  assert.deepEqual(seen, ['docker', 'podman']);
  assert.equal(runtime, 'podman');
  const args = containerRunArgs(runtime, '/tmp/story data');
  assert.ok(args.includes('--userns=keep-id:uid=0,gid=0'));
  assert.ok(args.includes('/tmp/story data:/data:Z'));
  assert.ok(!containerRunArgs('docker', '/tmp/data').some(a => a.includes('keep-id')));
});

test('honors an explicit runtime and gives an actionable error when unavailable', () => {
  assert.equal(resolveContainerRuntime({ BA_CONTAINER_RUNTIME: '/usr/bin/podman' }, () => ({ status: 0 })), '/usr/bin/podman');
  assert.throws(() => resolveContainerRuntime({}, () => ({ status: 1 })), /No container runtime/);
  assert.equal(containerProxyUrl('http://localhost:8080'), 'http://host.docker.internal:8080');
  assert.equal(containerProxyUrl('socks5://127.0.0.1:30080'), 'socks5://host.docker.internal:30080');
  assert.equal(containerProxyUrl(''), '');
});
