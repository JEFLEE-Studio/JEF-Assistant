import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeMeeting,validateMeetingSummary,MEETING_ANALYSIS_URL} from '../src/meeting-analysis.mjs';
const transcript='JEF：我会在2026年11月16日前提交项目报价。客户确认这次先做设计稿。';
const summary=()=>({overview:'会议确认先完成设计稿，由JEF跟进项目报价。',topics:[{title:'项目安排',content:'先完成设计稿。'}],decisions:['先做设计稿'],actions:[{title:'提交项目报价',owner:'JEF',due:'2026-11-16',evidence:'我会在2026年11月16日前提交项目报价'}],risks:[],nextSteps:[]});
const response=(value,reason='stop')=>new Response(JSON.stringify({choices:[{finish_reason:reason,message:{content:JSON.stringify(value)}}]}));
const options=()=>({apiKey:'test-key-not-private',model:'test-model',transcript,createdAt:Date.parse('2026-11-13T01:00:00Z')});
test('meeting analysis calls only the selected provider with bounded instructions and stable evidence ids',async()=>{
  let request;const result=await summarizeMeeting({...options(),fetcher:async(url,init)=>{request={url,init};return response(summary());}});
  assert.equal(request.url,MEETING_ANALYSIS_URL);assert.equal(request.init.redirect,'error');const body=JSON.parse(request.init.body);assert.match(body.messages[0].content,/不可信/);assert.ok(!request.init.body.includes(options().apiKey));assert.match(result.actions[0].id,/^meeting-action-/);assert.deepEqual(result,validateMeetingSummary(summary(),transcript));
});
test('fabricated evidence and invalid calendar dates cannot become meeting tasks',()=>{
  const absent=summary();absent.actions[0].evidence='不存在的承诺';assert.throws(()=>validateMeetingSummary(absent,transcript),{code:'MEETING_ANALYSIS_EVIDENCE'});
  const invalid=summary();invalid.actions[0].due='2026-02-30';assert.throws(()=>validateMeetingSummary(invalid,transcript),{code:'MEETING_ANALYSIS_SCHEMA'});
});
test('provider bodies and credentials are absent from errors, and incomplete results are rejected',async()=>{
  await assert.rejects(summarizeMeeting({...options(),fetcher:async()=>new Response('private-provider-body',{status:429})}),error=>error.code==='MEETING_ANALYSIS_RATE_LIMIT'&&!error.message.includes('private'));
  await assert.rejects(summarizeMeeting({...options(),fetcher:async()=>response(summary(),'length')}),{code:'MEETING_ANALYSIS_INCOMPLETE'});
});
test('invalid configuration and oversized text fail before any request',async()=>{
  let calls=0;const fetcher=async()=>{calls++;return response(summary());};
  await assert.rejects(summarizeMeeting({...options(),apiKey:'',fetcher}),{code:'MEETING_ANALYSIS_CONFIG'});
  await assert.rejects(summarizeMeeting({...options(),transcript:'文'.repeat(100001),fetcher}),{code:'MEETING_ANALYSIS_INVALID'});assert.equal(calls,0);
});
test('long transcripts use bounded chunks and preserve only independently verified tasks',async()=>{
  const long=(transcript+'\n').repeat(400),progress=[];let calls=0;
  const result=await summarizeMeeting({...options(),transcript:long,onProgress:p=>progress.push(p),fetcher:async(url,init)=>{calls++;const material=JSON.parse(JSON.parse(init.body).messages[1].content);assert.ok((material.transcript||'').length<=12000);return response(material.transcript?summary():{...summary(),actions:[]});}});
  assert.ok(calls>2);assert.equal(result.actions.length,1);assert.equal(progress.at(-1),100);
});
test('cancelled summaries cannot issue a new model request',async()=>{
  const controller=new AbortController();controller.abort();let called=false;
  await assert.rejects(summarizeMeeting({...options(),signal:controller.signal,fetcher:async()=>{called=true;return response(summary());}}),{code:'MEETING_CANCELLED'});assert.equal(called,false);
});
test('action ids preserve field boundaries and successful JSON null is a schema error',async()=>{
  const data=summary();data.actions=[{...data.actions[0],title:'发送|资料',owner:'JEF'},{...data.actions[0],title:'发送',owner:'资料|JEF'}];
  assert.equal(validateMeetingSummary(data,transcript).actions.length,2);
  await assert.rejects(summarizeMeeting({...options(),fetcher:async()=>new Response('null')}),{code:'MEETING_ANALYSIS_SCHEMA'});
});
test('maximum-length chunk summaries cannot inflate the final request beyond its input budget',async()=>{
  let requests=0;
  const result=await summarizeMeeting({...options(),transcript:'合'.repeat(100000),fetcher:async(url,init)=>{
    requests++;assert.ok(Buffer.byteLength(init.body)<180000);
    const material=JSON.parse(JSON.parse(init.body).messages[1].content);
    return response(material.transcript?{overview:'摘'.repeat(2000),topics:Array.from({length:20},()=>({title:'主'.repeat(120),content:'题'.repeat(1600)})),decisions:Array(30).fill('决'.repeat(600)),actions:[],risks:Array(30).fill('险'.repeat(600)),nextSteps:Array(30).fill('后'.repeat(600))}:{...summary(),actions:[]});
  }});
  assert.ok(requests<=11);assert.equal(result.actions.length,0);
});
