import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMacNetwork,collectMacHardware} from '../src/macos-system.mjs';

test('macOS network totals use link counters without double-counting address rows',()=>{
  const result=parseMacNetwork(`Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
en0 1500 <Link#6> aa:bb:cc:dd:ee:ff 11 0 1234 13 0 456 0
en0 1500 192.168.1 192.168.1.3 11 - 1234 13 - 456 -
en1 1500 <Link#7> aa:bb:cc:dd:ee:fe 5 0 30 8 0 40 0
lo0 16384 <Link#1> 5 0 8888 5 0 8888 0`);
  assert.equal(result.received,1264);
  assert.equal(result.sent,496);
  assert.deepEqual(result.adapters.map(a=>a.id),['en0','en1']);
  assert.equal(parseMacNetwork('unavailable'),null);
});

test('on macOS, hardware collection reports actual filesystem capacity',{skip:process.platform!=='darwin'},async()=>{
  const snapshot=await collectMacHardware();
  assert.ok(snapshot.disks[0].total>0);
  assert.ok(snapshot.disks[0].free>=0);
  assert.equal(snapshot.sampling.platform,'darwin');
});
