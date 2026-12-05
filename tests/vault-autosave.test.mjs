import test from 'node:test';
import assert from 'node:assert/strict';
import {createVaultAutoSave} from '../public/vault-draft-client.js';
const tick=()=>new Promise(resolve=>setTimeout(resolve,15));
test('existing edits debounce, serialize in-flight updates and preserve the newest contents',async()=>{
 const writes=[];let release;const states=[];const client=createVaultAutoSave({delay:5,save:async value=>{writes.push(value);if(writes.length===1)await new Promise(r=>release=r);},onState:text=>states.push(text)});
 client.changed({id:'existing',body:'one'});client.changed({id:'existing',body:'two'});await tick();assert.equal(writes.length,1);assert.equal(writes[0].body,'two');client.changed({id:'existing',body:'three'});release();await client.flush();assert.deepEqual(writes.map(v=>v.body),['two','three']);assert.equal(client.dirty,false);assert.equal(states.at(-1),'已自动加密保存');client.dispose();
});
test('failed saves remain retryable and closing preserves only dirty data via the encrypted backup callback',async()=>{
 let fail=true;const backups=[];const client=createVaultAutoSave({delay:10000,save:async()=>{if(fail)throw Error('synthetic failure');},backup:value=>backups.push(value)});client.changed({id:'existing',body:'pending'});await assert.rejects(client.flush());assert.equal(client.dirty,true);fail=false;await client.flush();client.dispose();assert.equal(backups.length,0);
 const other=createVaultAutoSave({delay:10000,save:async()=>assert.fail('closed editor must not save'),backup:value=>backups.push(value)});other.changed({id:'existing',body:'unsent'});other.dispose();await other.flush();assert.equal(backups[0].body,'unsent');assert.equal(other.dirty,false);
});
