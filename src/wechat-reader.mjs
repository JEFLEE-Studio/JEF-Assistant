import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,randomUUID,createHash} from 'node:crypto';

const runFile=promisify(execFile);
const VERSION='6.0.0';
const SESSION_READS=new Set(['/api/chat/sessions','/api/chat/messages']);
const ALLOWED_READS=new Set([...SESSION_READS,'/api/chat/counts','/api/chat/date-counts','/api/chat/contacts']);
const clean=(value,max=8000)=>typeof value==='string'?value.replace(/\u0000/g,'').slice(0,max):'';
const readerError=(message,code='READER_UNAVAILABLE')=>Object.assign(new Error(message),{code});

export function readerBinary(root){
  return path.join(path.resolve(root),'vendor','weflow-6.0.0','weflow-v6.0.0-windows-x64','weflow.exe');
}

export function readerConfig(config,{cachePath}={}){
  const profile=config?.profiles?.[config?.current_profile||'default'];
  if(!profile||typeof profile.db_path!=='string'||!path.isAbsolute(profile.db_path)||typeof profile.wxid!=='string'||!profile.wxid.trim()||profile.wxid.length>256||typeof profile.decrypt_key!=='string'||!/^[a-f0-9]{64}$/i.test(profile.decrypt_key))throw readerError('请先完成微信首次连接','UNCONFIGURED');
  return {
    current_profile:'default',lang:'zh',
    serve:{host:'127.0.0.1',max_tasks:1,max_reads:2,max_media:1,log_requests:false,insight:false,image_auto_download:false,open_browser:false},
    profiles:{default:{db_path:profile.db_path,wxid:profile.wxid,decrypt_key:profile.decrypt_key,...(Number.isInteger(profile.image_xor_key)&&profile.image_xor_key>=0&&profile.image_xor_key<=255?{image_xor_key:profile.image_xor_key}:{}),...(typeof profile.image_aes_key==='string'&&[16,32].includes(profile.image_aes_key.length)&&!/[\u0000-\u001f]/.test(profile.image_aes_key)?{image_aes_key:profile.image_aes_key}:{}),...(cachePath?{cache_path:cachePath}:{}),extra:{}}},extra:{}
  };
}

// Give temporary connection material only to this Windows user and LocalSystem.
export async function protectReaderDirectory(directory){
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const stat=await fs.lstat(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw readerError('微信连接目录无效，请检查本机文件夹');
  if(process.platform!=='win32'){await fs.chmod(directory,0o700);return;}
  let sid;
  try{
    const {stdout}=await runFile('whoami.exe',['/user','/fo','csv','/nh'],{windowsHide:true,maxBuffer:8192,timeout:10000});
    sid=stdout.match(/S-1-5-\d+(?:-\d+)+/)?.[0];
    if(!sid)throw new Error();
    await runFile('icacls.exe',[directory,'/reset','/Q'],{windowsHide:true,maxBuffer:8192,timeout:10000});
    await runFile('icacls.exe',[directory,'/inheritance:r','/grant:r',`*${sid}:(OI)(CI)F`,'*S-1-5-18:(OI)(CI)F','/Q'],{windowsHide:true,maxBuffer:8192,timeout:10000});
  }catch{throw readerError('无法保护微信本机连接资料，请以当前 Windows 用户重新启动');}
}

export async function clearReaderConfig(directory){
  let entries;try{entries=await fs.readdir(directory,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return;throw error;}
  for(const entry of entries){
    if((entry.isFile()||entry.isSymbolicLink())&&(entry.name==='config.json'||entry.name==='config_path'||/^config\.json\.[A-Za-z0-9.-]+\.tmp$/.test(entry.name)))await fs.unlink(path.join(directory,entry.name));
  }
}

export function normalizeReaderSession(row){
  const id=clean(row?.username,256);if(!id)return null;
  const count=row.messageCountHint,time=Number(row.lastTimestamp);
  return {id,name:clean(row.displayName,180)||id,type:id.endsWith('@chatroom')?'group':id.startsWith('gh_')?'official':'private',...(Number.isSafeInteger(count)&&count>=0?{messageCount:count}:{}),lastMessageAt:Number.isFinite(time)&&time>0?Math.trunc(time<1e12?time*1000:time):null,selfWxid:clean(row.selfWxid,256)};
}

export function normalizeReaderMessage(row){
  const serverId=typeof row?.serverId==='string'&&/^\d+$/.test(row.serverId)?row.serverId:'';
  const localId=Number.isSafeInteger(row?.localId)?row.localId:null,time=Number(row?.createTime);
  const timestamp=Number.isFinite(time)&&time>0?Math.trunc(time<1e12?time*1000:time):0;
  const id=serverId&&serverId!=='0'?serverId:clean(row?.messageKey,512)||(localId!==null?`local:${Number(row.shard)||0}:${localId}:${timestamp}`:'');
  if(!id)return null;
  const quotedContent=clean(row.quotedContent,4000),quotedSender=clean(row.quotedSender,180),senderName=clean(row.senderName,180);
  const text=row.parsedContent??row.content;
  return {id,serverId,localId,cursor:clean(row._cursor,2000),timestamp,sender:clean(row.senderUsername??row.sender,256),...(senderName?{senderName}:{}),isSelf:row.isSend===true||row.isSend===1,text:clean(text,6000),textTruncated:typeof text==='string'&&text.length>6000,...(quotedContent?{quotedContent,quote:{sender:quotedSender,content:quotedContent}}:{}),...(quotedSender?{quotedSender}:{})};
}

export class WeFlowReader{
  constructor({directory,root,store,port=18108,runtimeName='reader-runtime'}={}){
    if(!directory||!root||!Number.isInteger(port)||port<1024||port>65535)throw new Error('微信读取服务配置无效');
    this.directory=path.resolve(directory);this.root=path.resolve(root);this.store=store;this.port=port;
    if(!['reader-runtime','private-reader-runtime'].includes(runtimeName))throw Error('读取目录无效');
    this.runtime=path.join(this.directory,'.jef-wechat',runtimeName);this.binary=readerBinary(this.root);
    this.child=null;this.starting=null;this.stopping=null;this.cleaning=null;this.ready=false;this.token=null;this.generation=0;this.lock=null;this.controller=null;this.readQueue=Promise.resolve();
    Object.defineProperty(this,'token',{value:null,writable:true,enumerable:false});
  }
  async probe(){
    let available=false;try{available=(await fs.stat(this.binary)).isFile();}catch{}
    if(!available)return {available:false,initialized:false,version:VERSION,reason:'missing_binary'};
    try{
      const saved=await this._saved();if(saved?.kind!=='JEF.wechat.reader.v1')return {available:true,initialized:false,version:VERSION,reason:'unconfigured'};
      const config=readerConfig(saved.config),accountId=createHash('sha256').update(config.profiles.default.wxid).digest('hex');
      if(this.activeAccountId&&this.activeAccountId!==accountId&&this.child)await this.stop();
      return {available:true,initialized:true,version:VERSION,accountId,reason:this.ready?'ready':'configured'};
    }catch{return {available:true,initialized:false,version:VERSION,reason:'unconfigured'};}
  }
  async _saved(){
    let stamp='';try{const stat=await fs.stat(path.join(this.directory,'.pulse-wechat-reader.encrypted'));stamp=`${stat.mtimeMs}:${stat.size}:${stat.ino}`;}catch{}
    if(stamp&&stamp===this.savedStamp&&this.savedConfig)return this.savedConfig;
    const saved=await this.store?.load();this.savedStamp=stamp;this.savedConfig=saved;return saved;
  }
  async _claim(){
    const base=path.join(this.directory,'.jef-wechat');
    await fs.mkdir(base,{recursive:true,mode:0o700});
    if((await fs.lstat(base)).isSymbolicLink())throw readerError('微信连接目录无效，请检查本机文件夹');
    await fs.mkdir(this.runtime,{recursive:true,mode:0o700});
    if((await fs.lstat(this.runtime)).isSymbolicLink())throw readerError('微信连接目录无效，请检查本机文件夹');
    const filename=path.join(this.runtime,'reader.lock');
    for(let attempt=0;attempt<2;attempt++){
      try{const handle=await fs.open(filename,'wx',0o600);await handle.writeFile(JSON.stringify({pid:process.pid,id:randomUUID()}));this.lock={handle,filename};return;}
      catch(error){
        if(error.code!=='EEXIST')throw error;
        let pid;try{pid=JSON.parse(await fs.readFile(filename,'utf8')).pid;}catch{}
        if(Number.isSafeInteger(pid)&&pid>0){try{process.kill(pid,0);throw readerError('另一个 JEF assistant 正在使用微信连接，请先关闭重复面板','READER_BUSY');}catch(check){if(check.code!=='ESRCH')throw check;}}
        else throw readerError('微信连接锁暂时无法核对，请关闭重复面板后重试','READER_BUSY');
        await fs.unlink(filename).catch(error=>{if(error.code!=='ENOENT')throw error;});
      }
    }
    throw readerError('微信连接正在启动，请稍后重试','READER_BUSY');
  }
  async start(){
    if(this.stopping)await this.stopping;
    if(this.cleaning)await this.cleaning;
    if(this.ready&&this.child?.exitCode===null)return {ready:true};
    if(this.starting)return this.starting;
    const generation=++this.generation;
    const pending=this._start(generation).finally(()=>{if(this.starting===pending)this.starting=null;});this.starting=pending;return pending;
  }
  async _start(generation){
    const probe=await this.probe();
    if(!probe.available)throw readerError('微信读取程序尚未准备好，请运行读取程序准备脚本','MISSING_BINARY');
    if(!probe.initialized)throw readerError('请先双击“微信首次连接”完成本机连接','UNCONFIGURED');
    try{
      const saved=await this._saved(),config=readerConfig(saved?.config,{cachePath:path.join(this.runtime,'cache')});
      this.activeAccountId=createHash('sha256').update(config.profiles.default.wxid).digest('hex');
      await this._claim();await clearReaderConfig(this.runtime);await protectReaderDirectory(this.runtime);
      if(path.basename(this.runtime)==='private-reader-runtime'){
        if(process.platform!=='win32')throw readerError('私密备份连接暂仅支持 Windows 加密目录','PRIVATE_RUNTIME_UNAVAILABLE');
        try{await runFile('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(this.root,'scripts','protect-private-reader.ps1'),'-Directory',this.runtime],{windowsHide:true,timeout:20000,maxBuffer:8192});}
        catch{throw readerError('Windows 加密连接目录未就绪，已停止备份，未写入连接密钥','PRIVATE_RUNTIME_UNAVAILABLE');}
      }
      if(generation!==this.generation)throw readerError('微信连接已停止','STOPPED');
      await fs.writeFile(path.join(this.runtime,'config.json'),JSON.stringify(config),{mode:0o600});
      if(path.basename(this.runtime)==='private-reader-runtime'&&!config.profiles.default.image_aes_key){
        // Optional local kvcomm derivation, never a paid service or a plaintext export.
        try{const {stdout}=await runFile(this.binary,['--json','key','image','--scan-budget','10000'],{cwd:this.root,env:{...process.env,WEFLOW_HOME:this.runtime,WEFLOW_LANG:'zh'},windowsHide:true,timeout:45000,maxBuffer:1024*1024});const result=JSON.parse(stdout),keys=result.data||result;const candidate=readerConfig({profiles:{default:{...config.profiles.default,image_aes_key:keys.image_aes_key??keys.imageAesKey,image_xor_key:keys.image_xor_key??keys.imageXorKey}}});if(candidate.profiles.default.image_aes_key){Object.assign(config.profiles.default,candidate.profiles.default);await fs.writeFile(path.join(this.runtime,'config.json'),JSON.stringify(config),{mode:0o600});await this.store?.save?.({kind:'JEF.wechat.reader.v1',config:candidate});}}catch{/* Missing keys are reported per media item; text backup remains usable. */}
      }
      this.token=randomBytes(32).toString('hex');this.controller=new AbortController();
      const env={...process.env,WEFLOW_HOME:this.runtime,WEFLOW_HTTP_TOKEN:this.token,WEFLOW_LANG:'zh'};
      delete env.WEFLOW_CANCEL_ON_STDIN;
      const child=this._spawnServe(env);
      this.child=child;let failed=false;
      child.once('error',()=>{failed=true;});
      child.once('exit',()=>{if(this.child===child){this.child=null;this.ready=false;this.controller?.abort();this._cleanup().catch(()=>{});}});
      const deadline=Date.now()+20000;
      while(Date.now()<deadline){
        if(generation!==this.generation)throw readerError('微信连接已停止','STOPPED');
        if(failed||child.exitCode!==null)break;
        try{
          const health=await this._request('/health',{},2500);
          if(health.status==='ok'&&health.apiVersion==='2'&&String(health.version).startsWith(VERSION)){
            const test=await this._request('/api/db/test',{},10000);
            if(test?.success===true&&test.data?.connected===true&&child.exitCode===null&&generation===this.generation){this.ready=true;return {ready:true};}
            throw readerError('微信数据库尚未连接，请重新完成首次连接','DATABASE_UNAVAILABLE');
          }
        }catch(error){if(error.code==='DATABASE_UNAVAILABLE')throw error;}
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      throw readerError('微信读取服务启动未成功，请检查首次连接或端口占用','START_FAILED');
    }catch(error){
      this.ready=false;const child=this.child;this.child=null;this.controller?.abort();this.token=null;
      if(child?.exitCode===null){child.kill();await new Promise(resolve=>{const timer=setTimeout(resolve,3000);child.once('exit',()=>{clearTimeout(timer);resolve();});});}
      await this._cleanup().catch(()=>{});
      if(['UNCONFIGURED','STOPPED','READER_BUSY','DATABASE_UNAVAILABLE','START_FAILED','PRIVATE_RUNTIME_UNAVAILABLE'].includes(error.code))throw error;
      throw readerError('微信本机读取暂时无法启动，请重新完成首次连接','START_FAILED');
    }
  }
  _spawnServe(env){
    return spawn(this.binary,['--json','serve','--api-only','--host','127.0.0.1','--port',String(this.port),'--max-reads','2','--max-media','1','--max-tasks','1'],{cwd:this.root,env,windowsHide:true,stdio:['ignore','ignore','ignore']});
  }
  async _request(route,query={},timeout=15000,signal){
    if(!['/health','/api/db/test',...ALLOWED_READS].includes(route))throw readerError('不支持这项微信读取操作','INVALID_READ');
    const url=new URL(route,`http://127.0.0.1:${this.port}`);url.search=new URLSearchParams(query).toString();
    let response;
    try{response=await fetch(url,{headers:this.token?{Authorization:'Bearer '+this.token}:{},signal:AbortSignal.any([AbortSignal.timeout(timeout),...(this.controller?[this.controller.signal]:[]),...(signal?[signal]:[])]),redirect:'error'});}
    catch{throw readerError(signal?.aborted?'微信统计已停止':'微信本机读取服务暂时无法连接',signal?.aborted?'STOPPED':'CONNECTION_FAILED');}
    const chunks=[];let length=0;
    for await(const chunk of response.body){length+=chunk.length;if(length>4*1024*1024)throw readerError('微信返回内容过多，请缩小读取范围','RESPONSE_TOO_LARGE');chunks.push(chunk);}
    let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw readerError('微信读取服务返回格式暂不可用','INVALID_RESPONSE');}
    if(!response.ok||body?.success===false)throw readerError('微信数据库暂时无法读取，请检查首次连接','DATABASE_UNAVAILABLE');
    return body;
  }
  async _readData(route,query={},options={}){
    // Statistics and ordinary polling share one reader lane. Each explicit
    // statistics batch therefore adds no parallel database scan to polling.
    const pending=this.readQueue.catch(()=>{}).then(async()=>{
      if(options.signal?.aborted)throw readerError('微信统计已停止','STOPPED');
      await this.start();
      if(options.signal?.aborted)throw readerError('微信统计已停止','STOPPED');
      try{return (await this._request(route,query,options.timeout||15000,options.signal)).data;}
      catch(error){if(['DATABASE_UNAVAILABLE','CONNECTION_FAILED'].includes(error.code))await this.stop();throw error;}
    });
    this.readQueue=pending;return pending;
  }
  async get(route,query={}){
    if(!SESSION_READS.has(route))throw readerError('不支持这项微信读取操作','INVALID_READ');
    const data=await this._readData(route,query);
    if(!Array.isArray(data))throw readerError('微信记录格式暂不可用','INVALID_RESPONSE');return data;
  }
  async read(route,query={}){return this.get(route,query);}
  async sessions(){
    const rows=await this.get('/api/chat/sessions',{limit:'0'});
    return rows.map(normalizeReaderSession).filter(row=>row&&!row.id.toLowerCase().includes('placeholder_foldgroup'));
  }
  async exportPage(sessionId,{before,signal}={}){
    if(typeof sessionId!=='string'||!sessionId||sessionId.length>256||/[\u0000-\u001f]/.test(sessionId))throw Error('微信会话无效');
    if(before!==undefined&&(typeof before!=='string'||before.length>2000))throw Error('微信游标无效');
    const rows=await this._readData('/api/chat/messages',{'session-id':sessionId,limit:'100',parsed:'true',...(before?{before}:{})},{signal,timeout:30000});
    if(!Array.isArray(rows))throw Error('微信导出数据格式无效');return rows;
  }
  async exportContacts(signal){const rows=await this._readData('/api/chat/contacts',{parsed:'true'},{signal,timeout:30000});if(!Array.isArray(rows))throw Error('联系人数据格式无效');return rows;}
  async exportMedia(kind,sessionId,row,{signal,stream=false}={}){
    if(!['image','voice','video'].includes(kind))throw Error('媒体类型无效');
    await this.start();const url=new URL(`/api/chat/${kind}-data`,`http://127.0.0.1:${this.port}`);
    url.search=new URLSearchParams({'session-id':sessionId,'msg-id':String(row.localId),'create-time':String(row.createTime),...(kind==='voice'?{'server-id':String(row.serverId||'0'),sender:String(row.senderUsername||row.sender||'')}:{})});
    const response=await fetch(url,{headers:{Authorization:'Bearer '+this.token},redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(3600000),...(signal?[signal]:[])])});
    if(!response.ok)throw Error('媒体未下载、密钥未就绪或媒体暂不可读');const type=(response.headers.get('content-type')||'').split(';')[0];
    if(!/^(image\/(jpeg|png|gif|webp)|audio\/wav|video\/mp4)$/.test(type))throw Error('媒体格式暂不支持');
    if(stream)return {type,stream:response.body};const chunks=[];for await(const chunk of response.body)chunks.push(chunk);return {type,bytes:Buffer.concat(chunks)};
  }
  async counts(sessionIds,{signal}={}){
    if(!Array.isArray(sessionIds)||!sessionIds.length||sessionIds.length>12||sessionIds.some(value=>typeof value!=='string'||!value.trim()||value.length>256||/[\u0000-\u001f]/.test(value)))throw readerError('每批最多统计 12 个已读取的会话','INVALID_READ');
    const requested=[...new Set(sessionIds)],query=requested.map(value=>['sessions',value]);
    const data=await this._readData('/api/chat/counts',query,{signal,timeout:8000});
    if(!data||typeof data!=='object'||Array.isArray(data))throw readerError('微信统计格式暂不可用','INVALID_RESPONSE');
    return requested.filter(value=>Object.hasOwn(data,value)).map(value=>{
      if(!Number.isSafeInteger(data[value])||data[value]<0)throw readerError('微信统计格式暂不可用','INVALID_RESPONSE');
      return {id:value,messageCount:data[value]};
    });
  }
  async dateCounts(sessionId,{signal}={}){
    if(typeof sessionId!=='string'||!sessionId.trim()||sessionId.length>256||/[\u0000-\u001f]/.test(sessionId))throw readerError('微信会话无效','INVALID_READ');
    const data=await this._readData('/api/chat/date-counts',{'session-id':sessionId},{signal,timeout:8000});
    if(!data||data.sessionId!==sessionId||!data.counts||typeof data.counts!=='object'||Array.isArray(data.counts)||Object.entries(data.counts).some(([day,n])=>!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isSafeInteger(n)||n<0))throw readerError('微信日期统计格式暂不可用','INVALID_RESPONSE');
    return {sessionId,counts:Object.fromEntries(Object.entries(data.counts))};
  }
  async messages(sessionId,{limit=100,before,after,since}={}){
    if(typeof sessionId!=='string'||!sessionId.trim()||sessionId.length>256||/[\u0000-\u001f]/.test(sessionId)||!Number.isInteger(limit)||limit<1||limit>500)throw readerError('微信会话或读取范围无效','INVALID_READ');
    if([before,after,since].filter(value=>value!==undefined&&value!==null).length>1)throw readerError('请只指定一种微信历史翻页方式','INVALID_READ');
    const query={'session-id':sessionId,limit:String(limit),parsed:'true',fields:'localId,serverId,localType,createTime,sortSeq,isSend,senderUsername,parsedContent,quotedContent,quotedSender,messageKey,_cursor'};
    for(const [key,value] of [['before',before],['after',after]])if(value!==undefined&&value!==null){if(typeof value!=='string'||!value||value.length>2000)throw readerError('微信历史游标无效','INVALID_READ');query[key]=value;}
    if(since!==undefined&&since!==null){if(!Number.isSafeInteger(since)||since<0)throw readerError('微信历史起始时间无效','INVALID_READ');query.since=String(since>=1e12?Math.floor(since/1000):since);}
    return (await this.get('/api/chat/messages',query)).map(normalizeReaderMessage).filter(Boolean);
  }
  async _cleanup(){
    if(this.cleaning)return this.cleaning;
    const lock=this.lock;if(!lock)return;this.lock=null;
    const pending=(async()=>{
      try{await clearReaderConfig(this.runtime);}
      finally{await lock.handle.close().catch(()=>{});await fs.unlink(lock.filename).catch(error=>{if(error.code!=='ENOENT')throw error;});}
    })().finally(()=>{if(this.cleaning===pending)this.cleaning=null;});this.cleaning=pending;return pending;
  }
  async stop(){
    if(this.stopping)return this.stopping;
    ++this.generation;this.ready=false;this.controller?.abort();this.token=null;
    const pending=(async()=>{
      const child=this.child;this.child=null;
      if(child?.exitCode===null){child.kill();await new Promise(resolve=>{const timer=setTimeout(resolve,3000);child.once('exit',()=>{clearTimeout(timer);resolve();});});}
      if(this.starting)await this.starting.catch(()=>{});
      await this._cleanup();
    })().finally(()=>{if(this.stopping===pending)this.stopping=null;});this.stopping=pending;return pending;
  }
}
