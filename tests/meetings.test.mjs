import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable,PassThrough,Writable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {MeetingService,MEETING_UPLOAD_LIMIT,runMeetingPython} from '../src/meetings.mjs';
import {OfficeService} from '../src/office.mjs';

const NOW=Date.parse('2026-11-13T04:00:00Z'),transcript='JEF 明天发送周报。项目按计划进行。';
const memoryStore=initial=>({saved:structuredClone(initial??null),async load(){return structuredClone(this.saved);},async save(value){this.saved=structuredClone(value);}});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const summary=()=>({overview:'项目进度会议',topics:[{title:'周报',content:'确认发送时间'}],decisions:['按计划推进'],actions:[{id:'stable-action-a',title:'发送周报',owner:'JEF',due:'2026-11-14',evidence:'JEF 明天发送周报。'},{id:'stable-action-b',title:'核对项目进度',owner:'',due:'',evidence:'项目按计划进行。'}],risks:[],nextSteps:['跟进周报']});
const wav=()=>Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(4),Buffer.from('WAVEfmt '),Buffer.alloc(16)]);
const request=(chunks,headers={})=>Object.assign(Readable.from(chunks),{headers});
async function setup(t,options={}){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'jef-meetings-')),clock=()=>NOW,store=options.store||memoryStore(),models=memoryStore({apiKey:'synthetic-only-model-key',model:'synthetic-model'}),calls={transcribe:[],summary:[],protected:[]};
  const office=new OfficeService({directory,clock,monitor:false});
  const service=new MeetingService({root:process.cwd(),directory,clock,office,store,modelStore:models,protectDirectory:async value=>calls.protected.push(value),engineChecker:async()=>({ready:true}),transcriber:async(input,control)=>{calls.transcribe.push(input);control.onProgress(50);return {transcript,segments:[{start:0,end:2,text:transcript}],durationSeconds:2};},summarizer:async input=>{calls.summary.push(input);input.onProgress(50);return summary();},...options});
  await service.load();await service.checkEngine();
  t.after(async()=>{await service.stop();office.stop();assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('jef-meetings-'));await fs.rm(directory,{recursive:true,force:true});});
  const create=async extra=>(await service.action({action:'create',title:'合成会议',durationSeconds:2,...extra})).meeting;
  const upload=async meeting=>service.upload(meeting.id,request([wav()]),'audio/wav');
  const run=async(action,id)=>{await service.action({action,id});if(service.pending)await service.pending;return service.item(id);};
  return {service,directory,office,store,models,calls,clock,create,upload,run};
}

test('recording, transcription, summary, export and explicit action import form a durable local workflow',async t=>{
  const {service,directory,office,store,calls,create,upload,run}=await setup(t),meeting=await create();assert.equal(meeting.status,'draft');assert.equal(calls.protected.length,1);
  const recorded=await upload(meeting);assert.equal(recorded.status,'recorded');assert.equal(recorded.hasAudio,true);const source=await service.audio(meeting.id);assert.equal(source.size,wav().length);assert.equal(source.mime,'audio/wav');assert.ok(source.filename.startsWith(path.join(directory,'.jef-meetings','audio')+path.sep));
  const transcribed=await run('transcribe',meeting.id);assert.equal(transcribed.status,'transcribed');assert.equal(transcribed.transcript,transcript);assert.equal(calls.summary.length,0);
  const ready=await run('summarize',meeting.id);assert.equal(ready.status,'ready');assert.equal(calls.summary.length,1);assert.equal(calls.summary[0].transcript,'[00:00:00] '+transcript);assert.equal(calls.summary[0].audioPath,undefined);assert.equal(calls.summary[0].apiKey,'synthetic-only-model-key');
  const exported=await service.export(meeting.id,'markdown');assert.match(exported.text,/发送周报/);assert.match(exported.text,/逐字稿/);assert.ok(exported.name.endsWith('.md'));
  const imported=await service.action({action:'import-tasks',id:meeting.id,actionIds:['stable-action-a']});assert.equal(imported.added,1);await office.load();assert.equal(office.data.todos.length,1);assert.equal(office.data.todos[0].source,'会议');assert.equal(office.data.todos[0].reminderPlan,undefined);assert.equal(imported.meeting.summary.actions[1].importedTaskId,undefined);
  const again=await service.action({action:'import-tasks',id:meeting.id,actionIds:['stable-action-a']});assert.equal(again.added,0);assert.equal(office.data.todos.length,1);assert.equal(store.saved.items[0].status,'ready');
  const publicState=JSON.stringify(await service.snapshot());assert.ok(!publicState.includes('synthetic-only-model-key'));assert.ok(!publicState.includes(transcript));assert.equal((await fs.readdir(path.join(directory,'.jef-meetings'))).includes('transcript.json'),false);
});

test('only valid meeting IDs, audio MIME types, signatures and bounded streams are accepted',async t=>{
  const {service,create,upload,directory}=await setup(t,{uploadLimit:40}),meeting=await create();await upload(meeting);const original=await service.audio(meeting.id);
  await assert.rejects(service.item('../outside'),/编号无效/);await assert.rejects(service.audio('../../private'),/编号无效/);assert.throws(()=>service.audioPath('../../outside.wav'),/编号无效/);
  await assert.rejects(service.upload(meeting.id,request([wav()]),'text/html'),/支持/);await assert.rejects(service.upload(meeting.id,request([Buffer.from('<html>not audio</html>')]),'audio/wav'),/不匹配/);
  await assert.rejects(service.upload(meeting.id,request([wav()],{'content-length':String(MEETING_UPLOAD_LIMIT+1)}),'audio/wav'),/128 MB/);
  await assert.rejects(service.upload(meeting.id,request([wav(),Buffer.alloc(16)]),'audio/wav'),/128 MB/);
  assert.equal((await service.audio(meeting.id)).filename,original.filename);assert.equal((await fs.readdir(path.join(directory,'.jef-meetings','audio'))).length,1);
});

test('a failed upload archive save rolls back metadata and removes only the new file',async t=>{
  const {service,store,directory,create,upload}=await setup(t),meeting=await create();await upload(meeting);const original=await service.audio(meeting.id),save=store.save.bind(store);let fail=true;
  store.save=async value=>{if(fail){fail=false;throw new Error('synthetic private storage path');}return save(value);};await assert.rejects(upload(meeting),/原有资料已保留/);
  assert.equal((await service.audio(meeting.id)).filename,original.filename);assert.deepEqual(await fs.readdir(path.join(directory,'.jef-meetings','audio')),[path.basename(original.filename)]);
});

test('one global processing job runs at a time and cancellation preserves source audio',async t=>{
  const entered=deferred(),finished=deferred();
  const {service,create,upload}=await setup(t,{transcriber:async(input,{signal,onProgress})=>{entered.resolve();onProgress(42);await finished.promise;return {transcript,segments:[{start:0,end:2,text:transcript}],durationSeconds:2};}}),first=await create(),second=await create();await upload(first);await upload(second);
  await service.action({action:'transcribe',id:first.id});await entered.promise;const state=await service.snapshot();assert.equal(state.job.meetingId,first.id);assert.equal(state.job.progress,42);await assert.rejects(service.action({action:'transcribe',id:second.id}),/另一场会议/);
  const cancel=service.action({action:'cancel',id:first.id});await new Promise(resolve=>setImmediate(resolve));finished.resolve();await cancel;const result=await service.item(first.id);assert.equal(result.status,'cancelled');assert.equal(result.hasAudio,true);assert.equal(result.hasTranscript,false);assert.equal((await service.snapshot()).job,null);
});

test('processing failures expose safe messages, retain transcripts and allow retry',async t=>{
  let attempts=0;const secret='synthetic-private-provider-body';
  const {service,models,create}=await setup(t,{summarizer:async()=>{if(attempts++===0)throw Object.assign(new Error(secret),{code:'MEETING_ANALYSIS_RATE_LIMIT'});return summary();}}),meeting=await create();await service.action({action:'update',id:meeting.id,transcript,notes:'合成笔记'});
  await service.action({action:'summarize',id:meeting.id});if(service.pending)await service.pending;const failed=await service.item(meeting.id);assert.equal(failed.status,'error');assert.equal(failed.transcript,transcript);assert.match(failed.error,/限流/);assert.ok(!JSON.stringify(failed).includes(secret));
  await service.action({action:'retry',id:meeting.id});if(service.pending)await service.pending;assert.equal((await service.item(meeting.id)).status,'ready');assert.equal(attempts,2);
  models.saved={};await service.action({action:'settings',model:''});await assert.rejects(service.action({action:'summarize',id:meeting.id}),/配置已有/);
});

test('a missing local engine blocks transcription without reading audio or sending model content',async t=>{
  const {service,calls,create,upload}=await setup(t,{engineChecker:async()=>{throw Object.assign(new Error('synthetic-private-model-path'),{code:'MODEL_MISSING'});}}),meeting=await create();await upload(meeting);
  await assert.rejects(service.action({action:'transcribe',id:meeting.id}),/语音模型尚未准备/);assert.equal(calls.transcribe.length,0);assert.equal(calls.summary.length,0);const state=await service.snapshot();assert.equal(state.engine.ready,false);assert.ok(!JSON.stringify(state).includes('synthetic-private-model-path'));assert.equal((await service.item(meeting.id)).status,'recorded');
});

test('service restart marks interrupted work retryable without automatically transcribing or charging a model',async t=>{
  const {service,store,directory,office,models,clock,create}=await setup(t),meeting=await create();store.saved.items[0].status='summarizing';store.saved.items[0].transcript=transcript;store.saved.items[0].lastJob='summarize';await service.stop();let calls=0;
  const restored=new MeetingService({root:process.cwd(),directory,office,store,modelStore:models,clock,protectDirectory:async()=>{},engineChecker:async()=>({ready:true}),summarizer:async()=>{calls++;return summary();}});t.after(()=>restored.stop());const state=await restored.item(meeting.id);assert.equal(state.status,'error');assert.equal(state.transcript,transcript);assert.match(state.error,/已中断/);assert.equal(calls,0);
});

test('meeting imports recover idempotently when the meeting receipt save fails after the task was saved',async t=>{
  const {service,store,office,create,run}=await setup(t),meeting=await create();await service.action({action:'update',id:meeting.id,transcript});await run('summarize',meeting.id);const save=store.save.bind(store);let fail=true;
  store.save=async value=>{if(fail&&value.items[0].summary.actions[0].importedTaskId){fail=false;throw new Error('synthetic failed receipt save');}return save(value);};await assert.rejects(service.action({action:'import-tasks',id:meeting.id,actionIds:['stable-action-a']}));assert.equal(office.data.todos.length,1);
  // Restore the persisted meeting state to simulate a crash before its receipt.
  service.data=structuredClone(store.saved);const retried=await service.action({action:'import-tasks',id:meeting.id,actionIds:['stable-action-a']});assert.equal(retried.added,0);assert.equal(office.data.todos.length,1);assert.equal(retried.meeting.summary.actions[0].importedTaskId,office.data.todos[0].id);
});

test('all 300 validated summary actions remain visible and eligible for explicit import selection',async t=>{
  const large=summary();large.actions=Array.from({length:300},(_,n)=>({id:'stable-'+n,title:'合成行动 '+n,owner:'',due:'',evidence:'项目按计划进行。'}));
  const {service,office,create,run}=await setup(t,{summarizer:async()=>large}),meeting=await create();await service.action({action:'update',id:meeting.id,transcript});await run('summarize',meeting.id);assert.equal((await service.item(meeting.id)).summary.actions.length,300);
  const result=await service.action({action:'import-tasks',id:meeting.id,actionIds:large.actions.map(row=>row.id)});assert.equal(result.added,300);assert.equal(office.data.todos.length,300);await assert.rejects(service.action({action:'import-tasks',id:meeting.id,actionIds:['not-in-this-summary']}),/请选择/);
});

test('transcript editing clears stale summary and time segments while notes and bookmarks stay local',async t=>{
  const {service,calls,create,upload,run}=await setup(t),meeting=await create();await upload(meeting);await run('transcribe',meeting.id);await run('summarize',meeting.id);
  const update=await service.action({action:'update',id:meeting.id,transcript:'新的合成逐字稿',notes:'个人合成笔记',bookmarks:[{time:1,label:'关键时刻'}]});assert.equal(update.meeting.summary,null);assert.deepEqual(update.meeting.segments,[]);assert.equal(update.meeting.status,'transcribed');assert.equal(calls.summary.length,1);assert.equal(update.meeting.bookmarks[0].time,1);
  await assert.rejects(service.action({action:'update',id:meeting.id,bookmarks:[{time:-1,label:'bad'}]}));await assert.rejects(service.action({action:'update',id:meeting.id,transcript:'x'.repeat(100001)}));
});

test('deleting a meeting removes its isolated audio and archive entry',async t=>{
  const {service,store,create,upload}=await setup(t),meeting=await create();await upload(meeting);const audio=await service.audio(meeting.id);await service.action({action:'delete',id:meeting.id});await assert.rejects(fs.access(audio.filename));assert.equal(store.saved.items.length,0);await assert.rejects(service.item(meeting.id),/不存在/);
});

test('Python bridge passes only fixed executable arguments and bounded stdin config without shell or private logs',async()=>{
  const captures=[];let privateOutput='synthetic private decoder path';
  const spawnProcess=(command,args,options)=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};const chunks=[];child.stdin=new Writable({write(chunk,encoding,done){chunks.push(Buffer.from(chunk));done();},final(done){captures.push({command,args,options,input:JSON.parse(Buffer.concat(chunks).toString('utf8'))});done();queueMicrotask(()=>{child.stderr.write(privateOutput);child.stdout.write(JSON.stringify({type:'progress',progress:50})+'\n');child.stdout.write(JSON.stringify({type:'result',transcript,segments:[],durationSeconds:2})+'\n');child.emit('close',0);});}});return child;};
  const progress=[],result=await runMeetingPython({root:process.cwd(),action:'transcribe',audioRoot:'synthetic-root',audioPath:'synthetic-private-audio.wav',language:'zh'},{spawnProcess,onProgress:value=>progress.push(value)});assert.equal(result.transcript,transcript);assert.deepEqual(progress,[50]);assert.equal(captures[0].args.length,1);assert.ok(captures[0].args[0].endsWith('meeting-transcription.py'));assert.ok(!JSON.stringify(captures[0].args).includes('synthetic-private-audio'));assert.equal(captures[0].options.shell,undefined);assert.equal(captures[0].options.windowsHide,true);assert.equal(captures[0].input.audioPath,'synthetic-private-audio.wav');
});

test('cancelling the Python bridge terminates its worker and never returns a stale result',async()=>{
  const controller=new AbortController();let killed=false;
  const spawnProcess=()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{killed=true;queueMicrotask(()=>child.emit('close',1));};return child;};
  const result=runMeetingPython({root:process.cwd(),action:'transcribe',audioRoot:'synthetic',audioPath:'synthetic.wav',language:'zh'},{spawnProcess,signal:controller.signal});controller.abort();await assert.rejects(result,error=>error.code==='MEETING_CANCELLED');assert.equal(killed,true);
});
