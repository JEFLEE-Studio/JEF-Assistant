#!/usr/bin/env bash
set -Eeuo pipefail
app="$1"
root="$app/Contents/Resources/app"
node="$app/Contents/Resources/node"
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/jef-macos-test.XXXXXX")
pid=''
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
port=14988
token=mac-build-smoke
env PULSE_DATA_DIR="$work/data" PULSE_PORT="$port" PULSE_DESKTOP_TOKEN="$token" JEF_NEWS_MONITOR=0 JEF_DISTRIBUTION_TEST=1 "$node" "$root/server.mjs" > "$work/server.log" 2>&1 &
pid=$!
for _ in {1..80}; do
  if curl -fsS "http://127.0.0.1:$port/" -o "$work/index.html" 2>/dev/null; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then cat "$work/server.log"; exit 1; fi
  sleep 0.2
done
grep -q 'distribution-client.js' "$work/index.html"
BASE="http://127.0.0.1:$port" TOKEN="$token" "$node" --input-type=module <<'JS'
import assert from 'node:assert/strict';
const base=process.env.BASE;
const get=route=>fetch(base+route,{signal:AbortSignal.timeout(22000)});
const metrics=await (await get('/api/metrics?refresh=1')).json();
assert.equal(metrics.platform,'darwin');
assert.equal(metrics.collector.status,'live');
assert.ok(metrics.cpu.threads>0&&metrics.memory.total>0);
assert.ok(metrics.hardware.disks[0].total>0);
const response=await get('/api/distribution');
assert.equal(response.status,200);
const capabilities=await response.json();
assert.equal(capabilities.platform,'darwin');
assert.equal(capabilities.statistics,false);
assert.equal(capabilities.setup.available,false);
assert.equal(capabilities.releaseNotice.version,capabilities.version);
assert.equal((await get('/api/private-vault/tools/status')).status,404);
assert.equal((await get('/api/private-vault/album/status')).status,404);
assert.equal((await get('/api/distribution?host=1')).status,403);
assert.equal((await fetch(base+'/api/distribution?host=1',{headers:{'X-Pulse-Token':process.env.TOKEN}})).status,200);
const mutation=async action=>fetch(base+'/api/distribution',{method:'POST',headers:{Origin:base},body:JSON.stringify({action})});
assert.equal((await mutation('setup')).status,400);
assert.equal((await mutation('ack-release')).status,200);
assert.equal((await (await get('/api/distribution')).json()).releaseNotice,null);
console.log('macOS bundle boot, loopback, hardware, release notice and excluded routes verified');
JS
