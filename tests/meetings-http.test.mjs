import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

function syntheticWav(){const samples=Buffer.alloc(16000*2),header=Buffer.alloc(44);header.write('RIFF');header.writeUInt32LE(36+samples.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(samples.length,40);return Buffer.concat([header,samples]);}
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}

test('isolated meeting HTTP routes enforce origin, methods, ranges and private-path boundaries',{skip:process.platform!=='win32',timeout:60000},async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'jef-meetings-http-')),port=await freePort(),base='http://127.0.0.1:'+port,token=randomUUID(),guard=path.join(directory,'network-disabled.mjs');
  await fs.writeFile(guard,"globalThis.fetch=async()=>{throw new Error('External requests disabled for isolated HTTP verification');};\n");
  const child=spawn(process.execPath,['--import',pathToFileURL(guard).href,'server.mjs'],{cwd:process.cwd(),windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,JEF_NEWS_MONITOR:"0",PULSE_DATA_DIR:directory,PULSE_PORT:String(port),PULSE_PARENT_PID:String(process.pid),PULSE_DESKTOP_TOKEN:token}});
  let startupError='';child.stdout.on('data',()=>{});child.stderr.on('data',chunk=>{startupError=(startupError+chunk).slice(-4000);});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  const get=(route,options={})=>fetch(base+route,{signal:AbortSignal.timeout(20000),...options});
  const post=(value,headers={Origin:base})=>get('/api/meetings/action',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
  try{
    let ready=false;for(let n=0;n<200;n++){try{const response=await get('/');if(response.ok){ready=true;break;}}catch{}if(child.exitCode!==null)break;await new Promise(resolve=>setTimeout(resolve,100));}assert.ok(ready,'isolated server started: '+startupError);
    const state=await (await get('/api/meetings')).json();assert.deepEqual(state.items,[]);assert.equal(state.settings.hasModelKey,false);
    assert.equal((await post({action:'create',title:'blocked'},{})).status,403);assert.equal((await post({action:'create',title:'blocked'},{Origin:'https://outside.example'})).status,403);
    assert.equal((await get('/api/meetings',{headers:{Origin:'https://outside.example'}})).status,403);assert.equal((await get('/api/meetings',{method:'PUT',headers:{Origin:base}})).status,405);assert.equal((await get('/api/meetings',{method:'OPTIONS'})).status,405);
    const creation=await post({action:'create',title:"JEF's 合成会议",durationSeconds:1});assert.equal(creation.status,200);const {meeting}=await creation.json();
    const wav=syntheticWav(),upload=await get('/api/meetings/audio?id='+meeting.id,{method:'POST',headers:{Origin:base,'Content-Type':'audio/wav'},body:wav});assert.equal(upload.status,200);assert.equal((await upload.json()).meeting.hasAudio,true);
    const route='/api/meetings/audio?id='+meeting.id,full=await get(route);assert.equal(full.status,200);assert.equal(full.headers.get('content-type'),'audio/wav');assert.equal(full.headers.get('accept-ranges'),'bytes');assert.deepEqual(Buffer.from(await full.arrayBuffer()),wav);assert.match(full.headers.get('content-disposition'),/JEF%27s/);
    for(const [range,start,end] of [['bytes=0-7',0,7],['bytes=40-',40,wav.length-1],['bytes=-4',wav.length-4,wav.length-1]]){const response=await get(route,{headers:{Range:range}});assert.equal(response.status,206);assert.equal(response.headers.get('content-range'),`bytes ${start}-${end}/${wav.length}`);assert.deepEqual(Buffer.from(await response.arrayBuffer()),wav.subarray(start,end+1));}
    for(const range of ['bytes=999999-','bytes=-0','bytes=4-1','bytes=0-1,3-4','units=0-1']){const response=await get(route,{headers:{Range:range}});assert.equal(response.status,416);assert.equal(response.headers.get('content-range'),'bytes */'+wav.length);}
    const head=await get(route,{method:'HEAD',headers:{Range:'bytes=0-7'}});assert.equal(head.status,206);assert.equal(head.headers.get('content-length'),'8');assert.equal((await head.arrayBuffer()).byteLength,0);
    const exportResponse=await get('/api/meetings/export?id='+meeting.id+'&format=md');assert.equal(exportResponse.status,200);assert.match(exportResponse.headers.get('content-disposition'),/JEF%27s/);assert.match(await exportResponse.text(),/逐字稿/);
    const original=await get('/api/meetings/audio-export?id='+meeting.id+'&format=original');assert.equal(original.status,200);assert.match(original.headers.get('content-disposition'),/attachment/);assert.deepEqual(Buffer.from(await original.arrayBuffer()),wav);
    let hasRuntime=false;try{await fs.access(path.join(process.cwd(),'.meeting-runtime','python.exe'));hasRuntime=true;}catch{}
    if(hasRuntime){
    const converted=await get('/api/meetings/audio-export?id='+meeting.id+'&format=wav');assert.equal(converted.status,200);assert.equal(converted.headers.get('content-type'),'audio/wav');assert.equal(Buffer.from(await converted.arrayBuffer()).subarray(0,4).toString(),'RIFF');
    }else{const unavailable=await get('/api/meetings/audio-export?id='+meeting.id+'&format=wav');assert.equal(unavailable.status,400);assert.match((await unavailable.json()).error,/组件|转写|音频/); }
    const pdf=await get('/api/meetings/export?id='+meeting.id+'&format=pdf&section=all');assert.equal(pdf.status,200);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
    const html=await get('/api/meetings/export?id='+meeting.id+'&format=html');assert.equal(html.status,200);assert.match(await html.text(),/核心预览/);
    for(const asset of ['/','/meetings.js','/meetings.css']){const response=await get(asset);assert.equal(response.status,200);assert.equal(response.headers.get('x-content-type-options'),'nosniff');}
    const audioFiles=await fs.readdir(path.join(directory,'.jef-meetings','audio'));
    for(const route of ['/src/meetings.mjs','/.jef-meetings/data.encrypted','/.jef-meetings/audio/'+audioFiles[0],'/.meeting-runtime/Scripts/python.exe','/.pulse-wechat-model.encrypted'])assert.equal((await get(route)).status,404);
    assert.equal((await get('/api/meetings/audio?id=..%2F..%2Foutside')).status,400);
    const archive=await fs.readFile(path.join(directory,'.jef-meetings','data.encrypted'));assert.equal(archive.subarray(0,7).toString(),'JEFWX01');assert.ok(!archive.includes(Buffer.from("JEF's 合成会议")));
    assert.equal((await post({action:'delete',id:meeting.id})).status,200);assert.equal((await get(route)).status,400);assert.equal((await fs.readdir(path.join(directory,'.jef-meetings','audio'))).length,0);
    const entries=await fs.readdir(directory);assert.ok(!entries.includes('.pulse-wechat-reader.encrypted'));assert.ok(!entries.includes('.pulse-wechat-model.encrypted'));assert.ok(!entries.includes('.pulse-office.encrypted'));
  }finally{
    try{await get('/api/desktop/shutdown',{method:'POST',headers:{Origin:base,'x-pulse-token':token}});}catch{}
    let shutdownTimer;await Promise.race([exited,new Promise(resolve=>{shutdownTimer=setTimeout(resolve,5000);})]);clearTimeout(shutdownTimer);if(child.exitCode===null){child.kill();await exited;}
    assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('jef-meetings-http-'));await fs.rm(directory,{recursive:true,force:true});
  }
});
