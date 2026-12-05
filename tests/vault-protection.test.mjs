import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const source=await fs.readFile(new URL('../public/private-vault.js',import.meta.url),'utf8');
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};

async function fixture(t){
 const dom=new JSDOM('<main id="overview" data-view="vault"><div id="vaultRoot"></div></main>',
  {url:'http://127.0.0.1:4783',runScripts:'outside-only',pretendToBeVisual:true});
 t.after(()=>dom.window.close());
 const w=dom.window;
 let now=100000,sequence=0,poll;
 const timers=new Map(),actions=[],requests=[];
 const state={configured:true,available:true,authenticated:true,autoLockMinutes:5,protection:{ready:true,locked:false}};
 let protection=()=>Promise.resolve({ok:true,json:async()=>structuredClone(state)});
 w.Date=class extends Date{static now(){return now;}};
 w.setTimeout=(fn,ms)=>{const id=++sequence;timers.set(id,{at:now+ms,fn});return id;};
 w.clearTimeout=id=>timers.delete(id);
 w.setInterval=fn=>{poll=fn;return 1;};
 w.AbortSignal={timeout(ms){
  const controller=new AbortController();
  w.setTimeout(()=>controller.abort(new DOMException('Timeout','TimeoutError')),ms);
  return controller.signal;
 }};
 w.fetch=async(url,options={})=>{
  if(url.endsWith('/status')){
   requests.push(options);
   return protection(options);
  }
  const input=JSON.parse(options.body);
  actions.push(input.action);
  const data=input.action==='unlock'?{token:'synthetic-session'}:
   input.action==='list'?{items:[],total:0}:input.action==='draft-list'?{drafts:[]}:{};
  return {ok:true,json:async()=>data};
 };
 w.createJefPrivateTools=()=>Object.fromEntries(['show','hide','clear'].map(name=>[name,()=>{}]));
 w.eval(source);
 await settle();
 w.document.getElementById('vaultMaster').value='synthetic-password';
 await w.document.getElementById('vaultUnlockForm').onsubmit({preventDefault(){}});
 await settle();
 assert.equal(w.document.getElementById('vaultGate').hidden,true);
 const detail=w.document.getElementById('vaultDetail');
 const text=w.document.createElement('textarea');
 text.value='unsaved edit must survive a short delay';
 detail.append(text);detail.hidden=false;
 return {
  w,text,state,actions,requests,
  poll:()=>poll(),
  verify:()=>w.dispatchEvent(new w.Event('focus')),
  setProtection:fn=>{protection=fn;},
  stall:()=>{protection=({signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));},
  async advance(ms){
   const target=now+ms;
   for(;;){
    const next=[...timers].filter(([,timer])=>timer.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;
    now=next[1].at;timers.delete(next[0]);next[1].fn();await settle();
   }
   now=target;await settle();
  }
 };
}

test('a 7.5-second successful protection check obscures briefly and preserves ongoing edits',async t=>{
 const f=await fixture(t);
 let respond;
 f.setProtection(()=>new Promise(resolve=>{respond=resolve;}));
 f.verify();
 await f.advance(6500);f.poll();await settle();
 assert(f.w.document.getElementById('vaultRoot').classList.contains('vault-obscured'));
 assert(f.text.isConnected);
 await f.advance(1000);
 respond({ok:true,json:async()=>structuredClone(f.state)});
 await settle();
 assert(!f.w.document.getElementById('vaultRoot').classList.contains('vault-obscured'));
 assert(f.text.isConnected);
 assert.equal(f.text.value,'unsaved edit must survive a short delay');
 assert(!f.actions.includes('lock'));
});

test('a timed-out first request can recover on retry without clearing the editor',async t=>{
 const f=await fixture(t);
 f.stall();
 f.verify();
 await f.advance(10000);
 assert.match(f.w.document.getElementById('vaultNotice').textContent,/重新验证/);
 f.setProtection(()=>Promise.resolve({ok:true,json:async()=>structuredClone(f.state)}));
 await f.advance(150);
 assert(f.text.isConnected);
 assert(!f.w.document.getElementById('vaultRoot').classList.contains('vault-obscured'));
 assert.match(f.w.document.getElementById('vaultNotice').textContent,/恢复/);
 assert(!f.actions.includes('lock'));
});

test('persistent communication failure still locks, clears rendered text and notifies the backend',async t=>{
 const f=await fixture(t);
 f.stall();f.verify();
 await f.advance(20150);
 assert.equal(f.w.document.getElementById('vaultGate').hidden,false);
 assert(!f.text.isConnected);
 assert(f.actions.includes('lock'));
 assert.match(f.w.document.getElementById('vaultNotice').textContent,/重试未恢复/);
});

test('confirmed system lock, monitor failure and expired sessions lock immediately on response',async t=>{
 for(const status of [
  {authenticated:false,protection:{ready:true,locked:true}},
  {authenticated:false,protection:{ready:false,locked:false}},
  {authenticated:false,protection:{ready:true,locked:false}}
 ]){
  await t.test(JSON.stringify(status),async child=>{
   const f=await fixture(child);
   Object.assign(f.state,status);
   f.verify();await settle();
   assert(!f.text.isConnected);
   assert.equal(f.w.document.getElementById('vaultGate').hidden,false);
  });
 }
});

test('a stuck request has a bounded watchdog and a late success cannot unlock cleared contents',async t=>{
 const f=await fixture(t);
 let respond;
 f.setProtection(()=>new Promise(resolve=>{respond=resolve;}));
 f.verify();
 await f.advance(23000);f.poll();await settle();
 assert(!f.text.isConnected);
 assert(f.actions.includes('lock'));
 respond({ok:true,json:async()=>structuredClone(f.state)});
 await settle();
 assert.equal(f.w.document.getElementById('vaultGate').hidden,false);
});
