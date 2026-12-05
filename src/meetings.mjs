import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setPriority,constants as osConstants} from 'node:os';
import {meetingTranscript,meetingMindmap,meetingHighlights,speakerStats,subtitleText} from '../public/meeting-content.js';
import {transcribeCloudChunk,cloudEndpoint} from './meeting-cloud.mjs';
import {importMeetingLink,normalizeImportedMeeting,plainMeetingContent} from './meeting-import.mjs';
import {renderMeetingPdf,renderMeetingHtml} from './meeting-export.mjs';
import {summarizeMeeting} from './meeting-analysis.mjs';
import {protectReaderDirectory} from './wechat-reader.mjs';

export const MEETING_UPLOAD_LIMIT=128*1024*1024;
const TYPES=new Map([['audio/webm','webm'],['video/webm','webm'],['audio/wav','wav'],['audio/x-wav','wav'],['audio/wave','wav'],['audio/mpeg','mp3'],['audio/mp4','m4a'],['video/mp4','m4a'],['audio/ogg','ogg'],['audio/flac','flac'],['audio/x-flac','flac'],['audio/aac','aac'],['audio/x-aiff','aiff'],['audio/aiff','aiff'],['audio/opus','ogg'],['audio/x-ms-wma','wma']]);
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TEMPLATES=new Set(['general','project','interview']),LANGUAGES=new Set(['zh','en','auto']);
const clean=(value,max)=>typeof value==='string'?value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,' ').trim().slice(0,max):'';
const fail=(message,code='MEETING_INVALID')=>Object.assign(new Error(message),{code});
const aborted=()=>fail('会议处理已取消，原资料已保留','MEETING_CANCELLED');
const jobErrors={IMPORT_DOCUMENT:'文件未能读取，请使用含可选择文字的PDF、DOCX或TXT文件。',RUNTIME_MISSING:'本机转写组件尚未准备好，请先完成转写引擎准备。',MODEL_MISSING:'本机语音模型尚未准备好，请先准备转写引擎。',INVALID_AUDIO:'录音文件无法读取，请检查格式后重新上传。',TRANSCRIPT_LIMIT:'会议文字超过 10 万字限制，原录音已保留，请拆分处理。',DIARIZATION_MISSING:'本机说话人分离模型未就绪，请检查引擎或关闭说话人分离后重试。',DIARIZATION_DURATION:'本机说话人分离支持最长4小时，请分段处理或使用云端。',CLOUD_CONFIG:'请先设置云转写地址、模型及API Key。',CLOUD_AUTH:'云转写授权失败，请检查该转写服务的API Key。',CLOUD_RATE_LIMIT:'云转写受到限流，原音频及已有结果已保留，可稍后重试。',CLOUD_PROVIDER:'云转写服务不支持当前模型或返回错误，请核对接口与响应格式。',CLOUD_NETWORK:'云转写连接失败，音频保留，可重试。',CLOUD_RESPONSE:'云转写未返回有效文本，原资料已保留。',CLOUD_SIZE:'云转写分片超出25MB，请使用本机转写。',TRANSCRIPTION_FAILED:'本机录音转写未完成，原录音已保留，可稍后重试。',MEETING_CANCELLED:'会议处理已取消，原资料已保留。'};
function safeError(error,stage){
  if(Object.hasOwn(jobErrors,error?.code))return jobErrors[error.code];
  if(error?.code==='WECHAT_ANALYSIS_AUTH'||error?.code==='MEETING_ANALYSIS_AUTH')return '会议模型调用授权未通过，请检查已有 CoolStart 配置。';
  if(error?.code==='WECHAT_ANALYSIS_RATE_LIMIT'||error?.code==='MEETING_ANALYSIS_RATE_LIMIT')return '会议模型调用受到限流，逐字稿已保留，请稍后重试。';
  return stage==='transcribe'?'本机录音转写未完成，原资料已保留，可稍后重试。':'会议纪要未能生成，逐字稿已保留，可稍后重试。';
}
function mimeType(value){const type=typeof value==='string'?value.split(';')[0].trim().toLowerCase():'';if(!TYPES.has(type))throw fail('支持 WebM、WAV、MP3、MP4、OGG 和 FLAC 录音');return type;}
function text(value,max,label){if(typeof value!=='string'||value.length>max)throw fail(`${label}最多 ${max} 字`);return clean(value,max);}
function duration(value){if(!Number.isFinite(value)||value<0||value>86400)throw fail('录音时长无效');return value;}
function signature(buffer,type){
  const ext=TYPES.get(type);return ext==='aac'?buffer[0]===0xff&&(buffer[1]&0xf6)===0xf0:ext==='aiff'?buffer.toString('ascii',0,4)==='FORM'&&['AIFF','AIFC'].includes(buffer.toString('ascii',8,12)):ext==='wma'?buffer.subarray(0,4).equals(Buffer.from([0x30,0x26,0xb2,0x75])):ext==='webm'?buffer.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])):ext==='wav'?buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WAVE':ext==='mp3'?buffer.toString('ascii',0,3)==='ID3'||buffer[0]===0xff&&(buffer[1]&0xe0)===0xe0:ext==='m4a'?buffer.toString('ascii',4,8)==='ftyp':ext==='ogg'?buffer.toString('ascii',0,4)==='OggS':ext==='flac'&&buffer.toString('ascii',0,4)==='fLaC';
}
function validateTranscript(result){
  const transcript=text(result?.transcript,100000,'会议逐字稿');if(!Array.isArray(result.segments)||result.segments.length>20000)throw fail('转写时间轴格式无效');
  let previous=-1;const segments=result.segments.map(row=>{if(!Number.isFinite(row.start)||!Number.isFinite(row.end)||row.start<0||row.end<row.start||row.end>86400||row.start<previous)throw fail('转写时间轴格式无效');previous=row.start;return {start:row.start,end:row.end,text:text(row.text,10000,'转写片段'),...(row.speaker?{speaker:text(row.speaker,100,'发言人标识')}:{}),...(row.overlap?{overlap:true}:{})};});
  return {transcript,segments,durationSeconds:duration(result.durationSeconds),...(result.diarization?{diarization:result.diarization}:{})};
}

export function runMeetingPython({root,action,audioRoot,audioPath,language,...config},{signal,onProgress=()=>{},spawnProcess=spawn}={}){
  const python=process.platform==='darwin' ? path.join(process.env.PULSE_DATA_DIR||root,'audio-runtime','bin','python3') : path.join(root,'.meeting-runtime','python.exe'),script=path.join(root,'src','meeting-transcription.py');
  return new Promise((resolve,reject)=>{
    let child,settled=false,line='',outputBytes=0,result,reportedError;
    const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);error?reject(error):resolve(result);};
    const cancel=()=>{child?.kill();finish(aborted());};
    const timer=setTimeout(()=>{child?.kill();finish(fail('本机转写处理超时','TRANSCRIPTION_FAILED'));},action==='check'?30000:2*3600000);timer.unref();
    if(signal?.aborted){finish(aborted());return;}
    signal?.addEventListener('abort',cancel,{once:true});
    try{child=spawnProcess(python,[script],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,OMP_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'2',HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',TEMP:process.env.TMPDIR||process.env.TEMP,TMP:process.env.TMPDIR||process.env.TMP}});}
    catch{finish(fail('本机转写组件不可用','RUNTIME_MISSING'));return;}
    if(child.pid)try{setPriority(child.pid,osConstants.priority.PRIORITY_BELOW_NORMAL);}catch{}
    child.on('error',()=>finish(fail('本机转写组件不可用','RUNTIME_MISSING')));child.stdin.on('error',()=>{});child.stderr.on('data',()=>{});
    const parse=value=>{if(!value.trim())return;let event;try{event=JSON.parse(value);}catch{reportedError=fail('本机转写返回格式无效','TRANSCRIPTION_FAILED');return;}if(event.type==='progress'&&Number.isFinite(event.progress))onProgress(Math.max(0,Math.min(99,event.progress)));else if(event.type==='result'||event.type==='ready')result=event;else if(event.type==='error')reportedError=fail('本机转写未完成',Object.hasOwn(jobErrors,event.code)?event.code:'TRANSCRIPTION_FAILED');};
    child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{outputBytes+=Buffer.byteLength(chunk);if(outputBytes>8000000){child.kill();finish(fail('转写文字过长','TRANSCRIPT_LIMIT'));return;}line+=chunk;let split;while((split=line.indexOf('\n'))>=0){parse(line.slice(0,split));line=line.slice(split+1);}});
    child.on('close',code=>{parse(line);if(signal?.aborted)finish(aborted());else if(code!==0||reportedError||!result)finish(reportedError||fail('本机转写未完成','TRANSCRIPTION_FAILED'));else finish();});
    child.stdin.end(JSON.stringify({action,audioRoot,audioPath,language,...config}),'utf8');
  });
}

export class MeetingService{
  constructor({root,directory,modelStore,office,store,clock=Date.now,transcriber,engineChecker,summarizer=summarizeMeeting,protectDirectory=protectReaderDirectory,uploadLimit=MEETING_UPLOAD_LIMIT,cloudTranscriber=transcribeCloudChunk,pythonRunner=runMeetingPython}){
    Object.assign(this,{root:path.resolve(root),directory:path.resolve(directory),modelStore,office,store,clock,summarizer});this.cloudTranscriber=cloudTranscriber;this.pythonRunner=pythonRunner;this.base=path.join(this.directory,'.jef-meetings');this.audioDirectory=path.join(this.base,'audio');
    this.transcriber=transcriber||((input,options)=>runMeetingPython({root:this.root,action:'transcribe',...input},options));this.engineChecker=engineChecker||(options=>runMeetingPython({root:this.root,action:'check'},options));
    this.protectDirectory=protectDirectory;this.uploadLimit=Number.isSafeInteger(uploadLimit)&&uploadLimit>0&&uploadLimit<=MEETING_UPLOAD_LIMIT?uploadLimit:MEETING_UPLOAD_LIMIT;
    this.engine={diarizationReady:null,ready:false,installing:false,name:'faster-whisper',error:''};this.job=null;this.pending=null;this.controller=null;this.actions=Promise.resolve();this.uploads=new Map();this.closed=false;this.generation=0;this.modelAt=null;this.credentials={};
  }
  async load(){
    if(!this.loading)this.loading=(async()=>{
      if(!this.store?.load||!this.store?.save)throw fail('本机会议加密存档尚未配置');
      for(const directory of [this.base,this.audioDirectory]){await fs.mkdir(directory,{recursive:true,mode:0o700});const stat=await fs.lstat(directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('会议录音目录无效');if(directory===this.base)await this.protectDirectory(directory);}
      const saved=await this.store.load();if(saved&&(saved.kind!=='JEF.meetings.v1'||!Array.isArray(saved.items)||saved.items.some(item=>!ID.test(item.id))))throw fail('会议存档格式无效，原资料已保留');
      this.data=saved||{kind:'JEF.meetings.v1',settings:{language:'zh',template:'general',model:''},items:[]};let changed=false;
      this.data.settings={transcriptionMode:'local',diarize:true,numSpeakers:0,cloud:{endpoint:'https://api.openai.com/v1/audio/transcriptions',model:'whisper-1',diarized:false},...this.data.settings};
      for(const item of this.data.items)if(['transcribing','summarizing'].includes(item.status)){item.status='error';item.error='上次会议处理已中断，可重试；原录音和已有文字已保留。';changed=true;}
      if(changed)await this.save();await this.modelCredentials();if(!this.closed)this.checkEngine().catch(()=>{});
    })();return this.loading;
  }
  save(){return this.store.save(this.data);}
  async modelCredentials(force=false){
    if(!force&&this.modelAt!==null&&this.clock()-this.modelAt<60000)return this.credentials;
    try{this.credentials=await this.modelStore?.load()||{};}catch{this.credentials={};}this.modelAt=this.clock();return this.credentials;
  }
  async checkEngine(){
    if(this.checking)return this.checking;this.engine.installing=true;this.checkController=new AbortController();
    const pending=(async()=>{try{const result=await Promise.resolve().then(()=>this.engineChecker({signal:this.checkController.signal}));this.engine.ready=result?.ready===true;this.engine.diarizationReady=result?.diarizationReady??null;this.engine.error=this.engine.ready?'':'本机转写模型尚未准备好。';}catch(error){this.engine.ready=false;this.engine.error=safeError(error,'transcribe');}finally{this.engine.installing=false;if(this.checking===pending)this.checking=null;}return this.engine;})();this.checking=pending;return pending;
  }
  requireItem(id){if(!ID.test(id||''))throw fail('会议编号无效');const item=this.data.items.find(item=>item.id===id);if(!item)throw fail('这场会议已不存在');return item;}
  detail(item){const {audio,...rest}=item;return {...structuredClone(rest),hasAudio:!!audio,hasTranscript:!!item.transcript};}
  async snapshot(){await this.load();const credentials=await this.modelCredentials();return {items:this.data.items.map(item=>({id:item.id,title:item.title,createdAt:item.createdAt,updatedAt:item.updatedAt,durationSeconds:item.durationSeconds,status:item.status,hasAudio:!!item.audio,hasTranscript:!!item.transcript,template:item.template,error:item.error||''})),settings:{...this.data.settings,cloud:{...this.data.settings.cloud,apiKey:undefined,hasKey:!!this.data.settings.cloud?.apiKey},model:this.data.settings.model||credentials.model||'',hasModelKey:!!credentials.apiKey},engine:{...this.engine},job:this.job?{...this.job}:null};}
  async item(id){await this.load();return this.detail(this.requireItem(id));}
  action(input){const pending=this.actions.catch(()=>{}).then(()=>this.perform(input));this.actions=pending;return pending;}
  async perform(input){
    await this.load();if(this.closed)throw fail('会议服务已关闭');const action=input?.action;
    if(action==='settings'){const previousSettings=this.data.settings,settings=structuredClone(previousSettings);
      if(this.pending&&['transcriptionMode','diarize','numSpeakers','cloud'].some(k=>input[k]!==undefined))throw fail('请等待当前处理完成后再修改转写配置');
      if(input.transcriptionMode!==undefined&&!['local','cloud'].includes(input.transcriptionMode))throw fail('转写模式无效');if(input.diarize!==undefined&&typeof input.diarize!=='boolean'||input.numSpeakers!==undefined&&(!Number.isInteger(input.numSpeakers)||input.numSpeakers<0||input.numSpeakers>30))throw fail('说话人配置无效');
      if(input.cloud!==undefined){const c=input.cloud;if(!c||typeof c!=='object'||Array.isArray(c))throw fail('云转写配置无效');const next={...settings.cloud};if(c.endpoint!==undefined)next.endpoint=cloudEndpoint(c.endpoint);if(c.model!==undefined)next.model=text(c.model,200,'云转写模型');if(c.apiKey!==undefined){if(typeof c.apiKey!=='string'||c.apiKey.length>4096||/[\r\n]/.test(c.apiKey))throw fail('云转写密钥无效');if(c.apiKey)next.apiKey=c.apiKey;}if(c.clearKey===true)delete next.apiKey;if(c.diarized!==undefined){if(typeof c.diarized!=='boolean')throw fail('云说话人配置无效');next.diarized=c.diarized;}settings.cloud=next;}
      if(input.language!==undefined&&!LANGUAGES.has(input.language)||input.template!==undefined&&!TEMPLATES.has(input.template))throw fail('会议偏好设置无效');
      if(input.model!==undefined&&(typeof input.model!=='string'||input.model.length>200||/[\u0000-\u001f]/.test(input.model)))throw fail('会议模型名称无效');
      for(const key of ['language','template','model','transcriptionMode','diarize','numSpeakers'])if(input[key]!==undefined)settings[key]=typeof input[key]==='string'?input[key].trim():input[key];this.data.settings=settings;try{await this.save();}catch(error){this.data.settings=previousSettings;throw error;}await this.modelCredentials(true);return this.snapshot();
    }
    if(action==='setup-engine'){await this.checkEngine();return this.snapshot();}
    if(action==='import-link'||action==='import-document'){
      if(input.analyze!==undefined&&typeof input.analyze!=='boolean'||input.addTasks!==undefined&&typeof input.addTasks!=='boolean')throw fail('导入选项无效');
      let imported;
      if(action==='import-link')imported=await importMeetingLink(input.url);
      else if(input.base64!==undefined){
        if(typeof input.base64!=='string'||input.base64.length>9*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(input.base64))throw fail('导入文件格式或大小无效');const format=String(input.filename||'').split('.').at(-1).toLowerCase();if(!['pdf','docx'].includes(format))throw fail('二进制文件仅支持PDF和DOCX');const bytes=Buffer.from(input.base64,'base64');if(bytes.length>6*1024*1024)throw fail('文件最大6MB');const workRoot=path.join(this.base,'tmp',randomUUID());
        try{await fs.mkdir(workRoot,{recursive:true,mode:0o700});const filename=path.join(workRoot,'input.'+format);await fs.writeFile(filename,bytes,{mode:0o600});const result=await this.pythonRunner({root:this.root,action:'import-document',audioRoot:this.audioDirectory,audioPath:filename,workRoot,format});imported=normalizeImportedMeeting({title:input.title||input.filename,content:result.text});}finally{bytes.fill(0);await fs.rm(workRoot,{recursive:true,force:true});}
      }else{let content=input.content;if(typeof content!=='string')throw fail('请输入或选择纪要正文');if(input.format==='json')try{content=plainMeetingContent(JSON.parse(content));}catch{throw fail('JSON纪要无法识别');}imported=normalizeImportedMeeting({title:input.title||input.filename,content});}
      let item=this.data.items.find(i=>i.importSource?.hash===imported.source.hash);
      const duplicate=!!item;
      if(!item){if(this.data.items.length>=50)throw fail('已保存50份会议，请先导出并清理不需要的记录');const now=this.clock();const related=this.data.items.find(i=>i.audio&&Math.abs((i.durationSeconds||0)-imported.durationSeconds)<5&&String(i.title).replace(/\D/g,'').slice(0,14).length===14&&String(i.title).replace(/\D/g,'').slice(0,14)===imported.title.replace(/\D/g,'').slice(0,14));
        item={id:randomUUID(),title:imported.title,createdAt:imported.createdAt||now,updatedAt:now,durationSeconds:imported.durationSeconds,template:'general',language:'zh',status:'transcribed',audio:null,transcript:imported.content,segments:[],summary:null,bookmarks:[],notes:'',error:'',importSource:{...imported.source,importedAt:now,...(related?{relatedMeetingId:related.id}:{})}};this.data.items.unshift(item);try{await this.save();}catch(error){this.data.items=this.data.items.filter(i=>i!==item);throw error;}}
      if(input.analyze!==false){item.autoImportTasks=input.addTasks!==false;if(item.summary){if(item.autoImportTasks)await this.importSummaryTasks(item,item.summary.actions.map(a=>a.id));}else if(this.job?.meetingId!==item.id)await this.startJob(item,'summarize');}
      return {meeting:this.detail(item),duplicate};
    }
    if(action==='create'){
      if(this.data.items.length>=50)throw fail('已保存 50 场会议，请先导出并清理旧会议');
      const template=input.template??this.data.settings.template,language=input.language??this.data.settings.language;if(!TEMPLATES.has(template)||!LANGUAGES.has(language))throw fail('会议模板或语言无效');if(input.mimeType)mimeType(input.mimeType);
      const now=this.clock(),item={id:randomUUID(),title:input.title===undefined?'新会议':text(input.title,200,'会议标题')||'新会议',createdAt:now,updatedAt:now,durationSeconds:duration(input.durationSeconds??0),template,language,status:'draft',audio:null,transcript:'',segments:[],summary:null,bookmarks:[],notes:'',error:''};
      this.data.items.unshift(item);try{await this.save();}catch(error){this.data.items=this.data.items.filter(row=>row!==item);throw error;}return {meeting:this.detail(item)};
    }
    const item=this.requireItem(input.id);
    if(action==='cancel'){await this.cancel(item.id);return {meeting:this.detail(item)};}
    if(action==='delete'){
      await this.cancel(item.id);const index=this.data.items.indexOf(item);this.data.items.splice(index,1);try{await this.save();}catch(error){this.data.items.splice(index,0,item);throw error;}if(item.audio){await fs.unlink(this.audioPath(item.audio.file)).catch(()=>{});await fs.unlink(path.join(this.base,'playback',item.audio.file)).catch(()=>{});await fs.unlink(path.join(this.base,'playback',item.audio.file+'.timeline')).catch(()=>{});}return {deleted:true};
    }
    if(this.job?.meetingId===item.id)throw fail('这场会议正在处理中，请完成或取消后修改');
    if(action==='speaker-names'){if(!input.names||typeof input.names!=='object'||Array.isArray(input.names))throw fail('发言人名称无效');const valid=new Set((item.segments||[]).map(s=>s.speaker).filter(Boolean));const names={};for(const [id,name]of Object.entries(input.names)){if(!valid.has(id))throw fail('请选择已有发言人');names[id]=text(name,80,'发言人名称');}item.speakerNames=names;item.summary=null;item.status=item.transcript?'transcribed':item.status;item.updatedAt=this.clock();await this.save();return {meeting:this.detail(item)};}
    if(action==='update'){
      const changes={};for(const [key,max,label] of [['title',200,'会议标题'],['notes',10000,'会议笔记'],['transcript',100000,'会议逐字稿']])if(input[key]!==undefined)changes[key]=text(input[key],max,label);
      if(input.durationSeconds!==undefined)changes.durationSeconds=duration(input.durationSeconds);
      if(input.template!==undefined){if(!TEMPLATES.has(input.template))throw fail('会议模板无效');changes.template=input.template;}
      if(input.bookmarks!==undefined){if(!Array.isArray(input.bookmarks)||input.bookmarks.length>500)throw fail('会议书签最多 500 个');changes.bookmarks=input.bookmarks.map(mark=>{if(!Number.isFinite(mark.time)||mark.time<0||mark.time>86400)throw fail('会议书签时间无效');return {time:mark.time,label:text(mark.label,120,'书签标题')};});}
      const previous=structuredClone(item);Object.assign(item,changes);if(changes.transcript!==undefined){item.segments=[];item.speakerNames={};item.diarization=null;item.summary=null;}if(changes.template!==undefined&&changes.template!==previous.template)item.summary=null;item.status=item.summary?'ready':item.transcript?'transcribed':item.audio?'recorded':'draft';item.updatedAt=this.clock();item.error='';try{await this.save();}catch(error){Object.assign(item,previous);throw error;}return {meeting:this.detail(item)};
    }
    if(action==='import-tasks'){
      if(!Array.isArray(input.actionIds)||input.actionIds.length>300||input.actionIds.some(id=>typeof id!=='string'||!item.summary?.actions?.some(row=>row.id===id)))throw fail('请选择纪要中需要加入待办的行动项');
      const added=await this.importSummaryTasks(item,input.actionIds);return {meeting:this.detail(item),added};
    }
    if(action==='retry'&&item.autoImportTasks&&item.summary){const added=await this.importSummaryTasks(item,item.summary.actions.map(a=>a.id));item.status='ready';item.error='';await this.save();return {meeting:this.detail(item),added};}
    if(['transcribe','summarize','retry','process'].includes(action)){
      const stage=action==='retry'?(item.lastJob||(item.transcript?'summarize':'transcribe')):action;await this.startJob(item,stage);return {meeting:this.detail(item)};
    }
    throw fail('不支持的会议操作');
  }
  audioPath(filename){
    if(typeof filename!=='string'||!/^([0-9a-f-]{36})-([0-9a-f-]{36})\.(webm|wav|mp3|m4a|ogg|flac|aac|aiff|wma)$/.test(filename))throw fail('录音文件编号无效');const resolved=path.resolve(this.audioDirectory,filename);if(!resolved.startsWith(this.audioDirectory+path.sep))throw fail('录音文件路径无效');return resolved;
  }
  async audio(id){await this.load();const item=this.requireItem(id);if(!item.audio)throw fail('这场会议还没有录音文件');const filename=this.audioPath(item.audio.file),stat=await fs.lstat(filename);if(!stat.isFile()||stat.isSymbolicLink())throw fail('录音文件无效');return {filename,mime:item.audio.mime,size:stat.size,name:clean(item.title,80).replace(/[<>:"/\\|?*\r\n]/g,'-')+'.'+TYPES.get(item.audio.mime)};}
  async upload(id,req,mime){
    await this.load();const item=this.requireItem(id);if(this.closed||this.job?.meetingId===id||this.uploads.has(id))throw fail('这场会议正在处理中，请稍后上传');const type=mimeType(mime),declared=Number(req.headers?.['content-length']);if(Number.isFinite(declared)&&declared>this.uploadLimit)throw fail('录音文件最大 128 MB');
    const filename=id+'-'+randomUUID()+'.'+TYPES.get(type),target=this.audioPath(filename),temporary=target+'.upload';let handle,size=0,header=Buffer.alloc(0),committed=false;
    this.uploads.set(id,req);
    try{
      handle=await fs.open(temporary,'wx',0o600);for await(const value of req){const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);size+=chunk.length;if(size>this.uploadLimit)throw fail('录音文件最大 128 MB');if(header.length<16)header=Buffer.concat([header,chunk.subarray(0,16-header.length)]);let offset=0;while(offset<chunk.length){const written=await handle.write(chunk,offset,chunk.length-offset);if(!written.bytesWritten)throw fail('录音写入未完成');offset+=written.bytesWritten;}}
      if(!size||!signature(header,type))throw fail('录音内容与文件类型不匹配，请重新选择录音文件');await handle.sync();await handle.close();handle=null;if(this.closed||!this.data.items.includes(item)||this.uploads.get(id)!==req)throw aborted();await fs.rename(temporary,target);
      const previous=structuredClone(item);item.audio={file:filename,mime:type,size};item.transcript='';item.segments=[];item.summary=null;item.status='recorded';item.error='';item.updatedAt=this.clock();
      try{await this.save();}catch(error){Object.assign(item,previous);await fs.unlink(target).catch(()=>{});throw error;}committed=true;if(previous.audio)await fs.unlink(this.audioPath(previous.audio.file)).catch(()=>{});return this.detail(item);
    }catch(error){throw error?.code==='MEETING_INVALID'||error?.code==='MEETING_CANCELLED'?error:fail('录音上传未完成，原有资料已保留，请重试');}
    finally{if(handle)await handle.close().catch(()=>{});await fs.unlink(temporary).catch(()=>{});if(!committed)await fs.unlink(target).catch(()=>{});if(this.uploads.get(id)===req)this.uploads.delete(id);}
  }
  async startJob(item,stage){
    const pipeline=stage==='process';if(pipeline)stage='transcribe';
    if(this.pending)throw fail('正在处理另一场会议，请等待完成或先取消');if(!['transcribe','summarize'].includes(stage))throw fail('会议处理类型无效');
    let credentials;if(pipeline){credentials=await this.modelCredentials(true);if(!credentials.apiKey||!(this.data.settings.model||credentials.model))throw fail('请先配置CoolStart纪要模型，或单独转写');}if(stage==='transcribe'){if(this.data.settings.transcriptionMode==='cloud'){const c=this.data.settings.cloud;if(!c?.apiKey||!c?.model)throw fail(jobErrors.CLOUD_CONFIG,'CLOUD_CONFIG');}if(!item.audio)throw fail('请先录制或上传会议音频');const engine=this.data.settings.transcriptionMode==='cloud'?{ready:true}:await this.checkEngine();if(this.data.settings.transcriptionMode!=='cloud'&&this.data.settings.diarize&&engine.diarizationReady===false)throw fail(jobErrors.DIARIZATION_MISSING,'DIARIZATION_MISSING');if(!engine.ready)throw fail(engine.error||'请先准备本机转写引擎');}
    else{if(!item.transcript.trim())throw fail('请先完成录音转写或填写逐字稿');credentials=await this.modelCredentials(true);if(!credentials.apiKey||!(this.data.settings.model||credentials.model))throw fail('请先在微信管理中配置已有 CoolStart 模型 API');}
    const generation=++this.generation,controller=new AbortController();this.controller=controller;this.job={meetingId:item.id,stage,progress:0};item.resultError??=item.error||'';item.lastJob=pipeline?'process':stage;item.status=stage==='transcribe'?'transcribing':'summarizing';item.error='';item.updatedAt=this.clock();
    try{await this.save();}catch(error){this.job=null;this.controller=null;item.status='error';item.error='会议处理状态暂时无法保存，本次未开始处理。';throw error;}
    const onProgress=progress=>{if(this.job?.meetingId===item.id&&generation===this.generation&&Number.isFinite(progress))this.job.progress=Math.max(0,Math.min(99,Math.round(progress)));};
    const pending=(async()=>{
      try{
        if(stage==='transcribe'){
          const source=await this.audio(item.id),result=validateTranscript(await (this.data.settings.transcriptionMode==='cloud'?this.cloudTranscribe(item,source,{signal:controller.signal,onProgress}):this.transcriber({audioRoot:this.audioDirectory,audioPath:source.filename,language:item.language,diarize:this.data.settings.diarize,numSpeakers:this.data.settings.numSpeakers},{signal:controller.signal,onProgress})));
          if(controller.signal.aborted||generation!==this.generation||this.closed)throw aborted();Object.assign(item,result,{speakerNames:{},summary:null,status:'transcribed'});
        }else{
          const summary=await this.summarizer({apiKey:credentials.apiKey,model:this.data.settings.model||credentials.model,title:item.title,transcript:meetingTranscript(item),template:item.template,notes:item.notes,createdAt:item.createdAt,clock:this.clock,signal:controller.signal,onProgress});
          if(controller.signal.aborted||generation!==this.generation||this.closed)throw aborted();item.summary=summary;item.status='ready';
        }
        if(pipeline){if(controller.signal.aborted||generation!==this.generation||this.closed)throw aborted();this.job.stage='summarize';this.job.progress=0;item.lastJob='summarize';item.status='summarizing';await this.save();const summary=await this.summarizer({apiKey:credentials.apiKey,model:this.data.settings.model||credentials.model,title:item.title,transcript:meetingTranscript(item),template:item.template,notes:item.notes,createdAt:item.createdAt,clock:this.clock,signal:controller.signal,onProgress});if(controller.signal.aborted||generation!==this.generation||this.closed)throw aborted();item.summary=summary;item.status='ready';}
        item.error='';item.resultError='';item.updatedAt=this.clock();item.resultUpdatedAt=item.updatedAt;await this.save();if(item.autoImportTasks&&item.summary)await this.importSummaryTasks(item,item.summary.actions.map(a=>a.id));
      }catch(error){if(this.data.items.includes(item)){item.status=controller.signal.aborted?'cancelled':'error';item.error=controller.signal.aborted?jobErrors.MEETING_CANCELLED:safeError(error,this.job?.stage||stage);item.resultError=item.error;item.updatedAt=this.clock();item.resultUpdatedAt=item.updatedAt;await this.save().catch(()=>{});}}
      finally{if(this.pending===pending){this.pending=null;this.job=null;this.controller=null;}}
    })();this.pending=pending;
  }
  async cancel(id){const upload=this.uploads.get(id);if(upload){this.uploads.delete(id);upload.destroy?.();}if(this.job?.meetingId===id){this.generation++;this.controller?.abort();if(this.pending)await this.pending;}}
  async importSummaryTasks(item,ids){let added=0;for(const id of new Set(ids)){const proposal=item.summary.actions.find(row=>row.id===id);if(!proposal||proposal.importedTaskId)continue;const result=await this.office.addMeetingTask({meetingId:item.id,actionId:id,title:proposal.title,due:proposal.due,notes:[proposal.owner?'负责人：'+proposal.owner:'',proposal.evidence?'依据：'+proposal.evidence:'',item.importSource?'来源：外部AI纪要 · '+item.title:'',item.importSource?.url||''].filter(Boolean).join('\n')});proposal.importedTaskId=result.id;if(result.created)added++;item.updatedAt=this.clock();await this.save();}return added;}
  async cloudTranscribe(item,source,{signal,onProgress}){
    const workRoot=path.join(this.base,'tmp',randomUUID()),config={...this.data.settings.cloud};
    try{
      const prepared=await this.pythonRunner({root:this.root,action:'prepare-cloud',audioRoot:this.audioDirectory,audioPath:source.filename,workRoot},{signal,onProgress:p=>onProgress(Math.min(15,p))});
      if(!Array.isArray(prepared.chunks)||!prepared.chunks.length||prepared.chunks.length>150)throw fail('音频分片无效');let segments=[],texts=[];
      for(const [i,chunk]of prepared.chunks.entries()){
        if(signal.aborted)throw aborted();if(!/^part-\d{4}\.wav$/.test(chunk.file)||!Number.isFinite(chunk.offset)||chunk.offset<0)throw fail('音频分片无效');
        const result=await this.cloudTranscriber({filename:path.join(workRoot,chunk.file),endpoint:config.endpoint,apiKey:config.apiKey,model:config.model,language:item.language,diarized:config.diarized,signal});texts.push(result.transcript);
        const rows=result.segments?.length?result.segments:[{start:0,end:chunk.durationSeconds,text:result.transcript}];
        segments.push(...rows.map(row=>({...row,start:row.start+chunk.offset,end:row.end+chunk.offset,...(row.speaker?{speaker:'part_'+(i+1)+'_'+row.speaker}:{})})));onProgress(15+Math.round(75*(i+1)/prepared.chunks.length));
      }
      if(!config.diarized&&this.data.settings.diarize){
        const result=await this.pythonRunner({root:this.root,action:'diarize',audioRoot:this.audioDirectory,audioPath:source.filename,numSpeakers:this.data.settings.numSpeakers},{signal,onProgress:p=>onProgress(90+Math.round(p/5))});
        if(!Array.isArray(result.turns)||result.turns.length>100000)throw fail('本地说话人分离结果无效');
        segments=segments.map(row=>{const overlaps=new Map();for(const turn of result.turns){if(!Number.isFinite(turn.start)||!Number.isFinite(turn.end)||typeof turn.speaker!=='string')throw fail('本地说话人分离结果无效');const length=Math.max(0,Math.min(row.end,turn.end)-Math.max(row.start,turn.start));if(length)overlaps.set(turn.speaker,(overlaps.get(turn.speaker)||0)+length);}const ranked=[...overlaps].sort((a,b)=>b[1]-a[1]);return {...row,...(ranked.length?{speaker:ranked[0][0]}:{}),...(ranked[1]?.[1]>(row.end-row.start)*.35?{overlap:true}:{})};});
        return {transcript:texts.join('\n'),segments,durationSeconds:prepared.durationSeconds,diarization:{enabled:true,engine:'cloud-asr+sherpa-onnx',parts:prepared.chunks.length,alignment:'segment'}};
      }
      // Cloud speaker IDs are scoped to each request; never invent cross-chunk identity.
      return {transcript:texts.join('\n'),segments,durationSeconds:prepared.durationSeconds,diarization:{enabled:!!config.diarized,engine:'cloud',chunkScoped:prepared.chunks.length>1,parts:prepared.chunks.length}};
    }finally{await fs.rm(workRoot,{recursive:true,force:true});}
  }
  async exportAudio(id,format='original'){
    const source=await this.audio(id);if(format==='original')return {...source,cleanup:async()=>{}};
    if(!['wav','mp3','m4a','flac','ogg'].includes(format))throw fail('请选择原始格式、WAV、MP3、M4A、FLAC或OGG');if(this.exporting)throw fail('已有音频正在转换，请稍后重试');
    const workRoot=path.join(this.base,'tmp',randomUUID()),controller=new AbortController();this.exporting=controller;
    try{const result=await this.pythonRunner({root:this.root,action:'convert-audio',audioRoot:this.audioDirectory,audioPath:source.filename,workRoot,format},{signal:controller.signal});if(result.file!=='recording.'+format)throw fail('音频转换结果无效');const filename=path.join(workRoot,result.file),stat=await fs.lstat(filename);if(!stat.isFile()||stat.isSymbolicLink())throw fail('音频转换结果无效');return {filename,size:stat.size,mime:{wav:'audio/wav',mp3:'audio/mpeg',m4a:'audio/mp4',flac:'audio/flac',ogg:'audio/ogg'}[format],name:source.name.replace(/\.[^.]+$/,'.'+format),cleanup:()=>fs.rm(workRoot,{recursive:true,force:true})};}
    catch(error){await fs.rm(workRoot,{recursive:true,force:true});throw error;}finally{if(this.exporting===controller)this.exporting=null;}
  }
  async playback(id){
    const source=await this.audio(id);if(!['audio/webm','video/webm'].includes(source.mime))return source;
    const cache=path.join(this.base,'playback'),filename=path.join(cache,path.basename(source.filename));
    const original=await fs.stat(source.filename),fresh=async()=>{try{const cached=await fs.lstat(filename);if(cached.isFile()&&!cached.isSymbolicLink()&&cached.size>0&&cached.mtimeMs>=original.mtimeMs&&(await fs.readFile(filename+'.timeline','utf8').catch(()=>''))==='continuous-v2')return {...source,filename,size:cached.size};}catch{}return null;};
    const existing=await fresh();if(existing)return existing;
    this.playbackJobs??=new Map();if(this.playbackJobs.has(id))return this.playbackJobs.get(id);
    const workRoot=path.join(this.base,'tmp',randomUUID());
    const pending=(async()=>{try{await fs.mkdir(cache,{recursive:true,mode:0o700});const result=await this.pythonRunner({root:this.root,action:'remux-playback',audioRoot:this.audioDirectory,audioPath:source.filename,workRoot});if(result.file!=='seekable.webm')throw fail('播放副本生成失败，原始音频已保留');await fs.rename(path.join(workRoot,result.file),filename);await fs.writeFile(filename+'.timeline','continuous-v2',{mode:0o600});return {...source,filename,size:(await fs.stat(filename)).size};}finally{await fs.rm(workRoot,{recursive:true,force:true});this.playbackJobs.delete(id);}})();this.playbackJobs.set(id,pending);return pending;
  }
  async export(id,format='markdown',section='all'){
    await this.load();const item=this.requireItem(id),name=clean(item.title,80).replace(/[<>:"/\\|?*\r\n]/g,'-')||'会议纪要';
    if(format==='pdf')return {text:await renderMeetingPdf(item,section),name:name+'.pdf',type:'application/pdf'};
    if(format==='html')return {text:renderMeetingHtml(item),name:name+'.html',type:'text/html; charset=utf-8'};
    if(format==='srt')return {text:subtitleText(item),name:name+'.srt',type:'text/plain; charset=utf-8'};
    if(format==='mindmap')return {text:JSON.stringify(meetingMindmap(item),null,2),name:name+'-思维导图.json',type:'application/json; charset=utf-8'};
    if(format==='json')return {text:JSON.stringify(this.detail(item),null,2),name:name+'.json',type:'application/json; charset=utf-8'};
    if(!['markdown','md','text','txt'].includes(format))throw fail('支持导出 Markdown、文本和 JSON');
    const summary=item.summary,lines=[format==='text'||format==='txt'?item.title:'# '+item.title,''];if(summary){lines.push('会议概览',summary.overview||'','');for(const topic of summary.topics||[])lines.push(topic.title,topic.content,'');for(const [label,rows] of [['决策',summary.decisions],['行动项',(summary.actions||[]).map(row=>[row.title,row.owner?'负责人：'+row.owner:'',row.due?'截止：'+row.due:''].filter(Boolean).join('；'))],['风险',summary.risks],['下一步',summary.nextSteps]])if(rows?.length)lines.push(label,...rows.map(row=>'- '+row),'');}if(item.notes)lines.push('个人笔记',item.notes,'');lines.push('逐字稿',meetingTranscript(item)||'尚未转写');return {text:lines.join('\n'),name:name+(format==='text'||format==='txt'?'.txt':'.md'),type:'text/plain; charset=utf-8'};
  }
  async stop(){this.closed=true;this.generation++;this.controller?.abort();this.exporting?.abort();this.checkController?.abort();for(const req of this.uploads.values())req.destroy?.();this.uploads.clear();if(this.pending)await this.pending;if(this.checking)await this.checking;}
}
