import {encodeNoteDocument,parseNoteBody} from '../public/vault-note-document.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {webcrypto} from 'node:crypto';
import http from 'node:http';
import {PrivateVault} from '../src/private-vault.mjs';
import {privateVaultHttp} from '../src/private-vault-http.mjs';
import {createVaultDraftClient} from '../public/vault-draft-client.js';
import {validateVaultImages,VAULT_IMAGE_LIMIT} from '../public/vault-images.js';
import {vaultLinks,vaultLinkParts} from '../public/vault-note-format.js';
const password='synthetic-draft-password';

test('existing autosaves update encrypted records, retire recovered drafts and retain write-only emergency protection',()=>fixture(async({vault,client,request,directory})=>{
 const item={kind:'note',title:'自动保存合成资料',body:'initial'};
 const {id}=await request({action:'save',item});await client.open();
 client.changed({...item,id,body:'recovered change'});await client.flush();assert.equal((await request({action:'draft-list'})).drafts.length,1);
 const body=encodeNoteDocument({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'encrypted autosave marker'}]},{type:'horizontalRule'},{type:'paragraph',content:[]}]});
 await request({action:'save',item:{...item,id,body},draftId:client.id,keepDraftWriter:true});assert.equal((await request({action:'draft-list'})).drafts.length,0);assert.equal((await request({action:'detail',id})).item.body,body);
 assert(!(await fs.readFile(vault.filename,'utf8')).includes('encrypted autosave marker'));
 client.changed({...item,id,body:'pending edit at lock'});await client.lock();assert.equal((await request({action:'draft-list'})).drafts[0].item.body,'pending edit at lock');
}));

test('an older autosave cannot delete a newer emergency draft at the lock boundary',()=>fixture(async({vault,client,request})=>{
 const item={kind:'note',title:'合成竞态',body:'old'};const {id}=await request({action:'save',item});await client.open();const sequence=client.sequence;
 client.changed({...item,id,body:'newer unsaved edit'});await client.flush();await request({action:'save',item:{...item,id},draftId:client.id,keepDraftWriter:true,draftSequence:sequence});
 assert.equal((await request({action:'draft-list'})).drafts[0].item.body,'newer unsaved edit');assert.equal((await request({action:'detail',id})).item.body,'old');
}));
const image={id:'synthetic-image',mime:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBLsAAAAASUVORK5CYII='};
async function fixture(fn){const directory=await fs.mkdtemp(path.join(os.tmpdir(),'vault-draft-'));let now=10000;const vault=new PrivateVault({directory,now:()=>now,monitorRequired:false});let token=(await vault.action({action:'setup',password})).token;const request=input=>vault.action(input,token);const client=createVaultDraftClient({request,put:(input,ticket)=>vault.action(input,ticket),cryptoApi:webcrypto,delay:60000});try{await fn({vault,client,request,directory,advance:ms=>now+=ms,unlock:async()=>{token=(await vault.action({action:'unlock',password})).token;return token;}});}finally{client.forget();vault.lock();await vault.drafts.pending.catch(()=>{});await fs.rm(directory,{recursive:true,force:true});}}

test('an unfinished new record and screenshot survive immediate lock, restart and password change, with no plaintext on disk',()=>fixture(async({vault:v,client,request,directory,unlock})=>{
 await client.open();const id=client.id,item={kind:'account',title:'',body:encodeNoteDocument(parseNoteBody('- [x] unsaved private body\n→ 箭头事项\n1. 数字事项\n**加粗** [color=#00ff00]颜色[/color]')),secret:'synthetic-private-secret',username:'draft-user',images:[image]};client.changed(item);
 v.lock();await client.lock();assert.equal(client.id,undefined);await assert.rejects(request({action:'draft-list'}));
 const files=await fs.readdir(v.drafts.directory);assert.equal(files.length,1);const stored=await fs.readFile(path.join(v.drafts.directory,files[0]),'utf8');for(const secret of [item.body,item.secret,item.username,image.data,password])assert(!stored.includes(secret));
 await unlock();assert.deepEqual((await request({action:'draft-list'})).drafts[0].item,item);assert.equal((await request({action:'list'})).total,0);
 await request({action:'password',password,newPassword:'new-draft-password'});const restarted=new PrivateVault({directory,monitorRequired:false});try{const {token}=await restarted.action({action:'unlock',password:'new-draft-password'});const drafts=await restarted.action({action:'draft-list'},token);assert.equal(drafts.drafts[0].id,id);assert.deepEqual(drafts.drafts[0].item,item);}finally{restarted.lock();}
}));

test('draft writer is write-only, expires after lock, rejects traversal and stale packets, and encrypted tampering is retained but unreadable',()=>fixture(async({vault:v,request,advance,unlock})=>{
 const info=await request({action:'draft-open'});await assert.rejects(v.action({action:'list'},info.ticket));await assert.rejects(v.action({action:'draft-open'},info.ticket));
 const box={iv:Buffer.alloc(12).toString('base64'),tag:Buffer.alloc(16).toString('base64'),data:Buffer.from('encrypted-fixture').toString('base64')};
 await assert.rejects(v.action({action:'draft-put',id:'../vault',sequence:1,box},info.ticket));await assert.rejects(v.action({action:'draft-put',id:info.id,sequence:1,box},'unknown-ticket'));
 await v.action({action:'draft-put',id:info.id,sequence:2,box},info.ticket);assert.equal((await v.action({action:'draft-put',id:info.id,sequence:1,box},info.ticket)).superseded,true);
 assert.equal((await request({action:'draft-list'})).unreadable,1);assert.equal((await fs.readdir(v.drafts.directory)).length,1);
 v.lock();advance(15001);await assert.rejects(v.action({action:'draft-put',id:info.id,sequence:3,box},info.ticket));await unlock();assert.equal((await request({action:'draft-list'})).unreadable,1);
}));

test('formal save removes its encrypted draft, saved image survives backup restore, and no image appears in list previews',()=>fixture(async({vault:v,client,request})=>{
 await client.open();const item={kind:'note',title:'Synthetic image note',body:'https://example.test/a-long-private-link',images:[image]};client.changed(item);await client.flush();
 const result=await request({action:'save',item,draftId:client.id});client.forget();assert.equal((await request({action:'draft-list'})).drafts.length,0);assert.deepEqual((await request({action:'detail',id:result.id})).item.images,[image]);assert(!JSON.stringify(await request({action:'list'})).includes(image.data));
 const {backup}=await request({action:'backup'});assert(!JSON.stringify(backup).includes(image.data));
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'vault-images-restore-')),restored=new PrivateVault({directory,monitorRequired:false});try{const {token}=await restored.action({action:'restore',backup,password});assert.deepEqual((await restored.action({action:'detail',id:result.id},token)).item.images,[image]);}finally{restored.lock();await fs.rm(directory,{recursive:true,force:true});}
 await client.open();client.changed({...item,id:result.id,body:'changed before explicit delete'});await client.flush();await request({action:'delete',id:result.id,draftId:client.id});client.forget();assert.equal((await request({action:'draft-list'})).drafts.length,0);assert.equal((await request({action:'list'})).total,0);
}));

test('client drains earlier changes in order, retries encrypted failed writes, and ignores a late draft-open after locking',async()=>{
 let infoResolve,stored=[],fail=true;const key=Buffer.alloc(32,7).toString('base64');const request=async()=>({id:'draft-id',vaultId:'vault-id',ticket:'writer',key});
 const client=createVaultDraftClient({request,cryptoApi:webcrypto,delay:60000,put:async input=>{if(input.action==='draft-release')return;if(fail){fail=false;throw Error('synthetic offline');}stored.push(input);}});
 try{await client.open();client.changed({kind:'note',title:'',body:'first'});await assert.rejects(client.flush());await client.flush();client.changed({kind:'note',title:'',body:'second'});await client.lock();assert.deepEqual(stored.map(s=>s.sequence),[1,2]);assert.equal(client.id,undefined);}finally{client.forget();}
 const late=createVaultDraftClient({request:()=>new Promise(r=>infoResolve=r),cryptoApi:webcrypto,put:async()=>{}});const opening=late.open();await new Promise(r=>setImmediate(r));await late.lock();infoResolve(await request());await assert.rejects(opening,/锁定/);assert.equal(late.id,undefined);
});

test('raster image validation rejects executable formats, forged MIME, duplicates and oversized images',()=>{
 assert.deepEqual(validateVaultImages([image]),[image]);assert.throws(()=>validateVaultImages([{...image,mime:'image/svg+xml'}]));assert.throws(()=>validateVaultImages([{...image,data:Buffer.from('<svg onload="alert(1)"/>').toString('base64')}]));assert.throws(()=>validateVaultImages([image,image]));assert.throws(()=>validateVaultImages([{...image,data:'A'.repeat(Math.ceil(VAULT_IMAGE_LIMIT/3)*4+4)}]));
});

test('private note URLs retain full targets while shortening labels and rejecting executable or credential-bearing addresses',()=>{
 const url='https://example.test/'+ 'a-long-segment/'.repeat(15)+'?q=one&next=two';const links=vaultLinks('网址 '+url+'\n重复 '+url+'\n参考 (https://example.test/other). www.example.test/path');
 assert.equal(links.length,3);assert.equal(links[0].href,url);assert.equal(links[0].label.length,61);assert(links[0].label.endsWith('…'));assert.equal(links[1].href,'https://example.test/other');assert.equal(links[2].href,'https://www.example.test/path');
 assert.deepEqual(vaultLinks('javascript:alert(1) file:///C:/secret https://user:password@example.test'),[]);
 assert.equal(vaultLinks('https://example.test/中文').length,1);
});

test('inline note links preserve every original character, repeated links, punctuation and unsafe text without interpreting HTML',()=>{
 const url='https://example.test/'+ 'very-long-path/'.repeat(12)+'?next=a&keep=b#section',body='第一行\n  ('+url+').\n重复 '+url+'。<img src=x onerror=alert(1)>\nhttps://user:pass@example.test/ secret\nwww.example.test/a\n';
 const parts=vaultLinkParts(body);assert.equal(parts.map(p=>p.text).join(''),body);const links=parts.filter(p=>p.type==='link');assert.equal(links.length,3);assert.equal(links[0].text,url);assert.equal(links[0].href,url);assert.equal(links[1].href,url);assert.equal(links[2].href,'https://www.example.test/a');assert(parts.some(p=>p.type==='text'&&p.text.includes('<img src=x onerror=alert(1)>')));assert(parts.some(p=>p.type==='text'&&p.text.includes('https://user:pass@example.test/')));
 assert.deepEqual(vaultLinkParts(''),[]);assert.deepEqual(vaultLinkParts('  普通正文\n'),[{type:'text',text:'  普通正文\n'}]);
});

test('HTTP permits only a scoped encrypted final write after lock; its ticket cannot unlock or read and cross-origin writes fail',()=>fixture(async({vault:v,request})=>{
 const info=await request({action:'draft-open'}),server=http.createServer((req,res)=>privateVaultHttp(req,res,new URL(req.url,'http://localhost'),v));await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const post=(input,origin=base)=>fetch(base+'/api/private-vault/action',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+info.ticket},body:JSON.stringify(input)});
 try{v.lock();const input={action:'draft-put',id:info.id,sequence:1,box:{iv:Buffer.alloc(12).toString('base64'),tag:Buffer.alloc(16).toString('base64'),data:Buffer.from('ciphertext-only').toString('base64')}};assert.equal((await post(input,'https://other.invalid')).status,403);const written=await post(input);assert.equal(written.status,200);assert.equal(written.headers.get('cache-control'),'no-store');assert.equal((await post({action:'draft-list'})).status,400);const status=await(await fetch(base+'/api/private-vault/status',{headers:{Authorization:'Bearer '+info.ticket}})).json();assert.equal(status.authenticated,false);assert.equal('key' in status,false);assert.equal('drafts' in status,false);await post({action:'draft-release'});assert.equal(v.drafts.writers.size,0);}finally{await new Promise(r=>server.close(r));}
}));
