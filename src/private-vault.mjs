import {normalizeNoteBody,noteBodyText} from '../public/vault-note-document.js';
import {vaultPlainText} from '../public/vault-file.js';
import {validateVaultImages} from '../public/vault-images.js';
import {VaultDrafts} from './vault-drafts.mjs';
import {githubRepository} from '../public/vault-github.js';
import {randomBytes,randomUUID,scrypt as scryptCallback,createCipheriv,createDecipheriv,createHash} from 'node:crypto';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';import path from 'node:path';
export const VAULT_IDLE_MINUTES=[5,10,30,60,120];
const scrypt=promisify(scryptCallback),MAX_BYTES=32*1024*1024;
const derive=(password,salt)=>scrypt(password,Buffer.from(salt,'base64'),32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
const random=()=>randomBytes(16).toString('base64');
function seal(key,value,aad){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));const data=Buffer.concat([cipher.update(value),cipher.final()]);return {iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')};}
function open(key,value,aad){const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(value.iv,'base64'));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(Buffer.from(value.tag,'base64'));return Buffer.concat([decipher.update(Buffer.from(value.data,'base64')),decipher.final()]);}
function validateEnvelope(e){if(e?.format!=='jef-private-vault'||e.version!==1||typeof e.id!=='string'||!Number.isSafeInteger(e.revision)||e.revision<1)throw Error('加密备份格式无效');for(const salt of [e.salt,e.recoverySalt])if(typeof salt!=='string'||Buffer.from(salt,'base64').length!==16)throw Error('加密参数无效');for(const box of [e.wrap,e.recoveryWrap,e.payload])if(!box||typeof box.data!=='string'||Buffer.from(box.iv||'','base64').length!==12||Buffer.from(box.tag||'','base64').length!==16)throw Error('加密数据格式无效');return e;}
function password(value){if(typeof value!=='string'||value.length<6||value.length>256)throw Error('主密码需要6～256个字符，不要求字母、数字或符号组合');return value;}
const failure=()=>Error('密码或恢复密钥不正确，或加密文件已损坏');

export function normalizeVaultItem(v,{existing=null,now=Date.now()}={}){if(!v||!['tax','account','note','github'].includes(v.kind)||typeof v.title!=='string'||!v.title.trim())throw Error('请填写标题并选择资料类型');const item={id:existing?.id||randomUUID(),kind:v.kind,createdAt:existing?.createdAt??now,updatedAt:now,pinned:v.pinned===true};for(const k of ['title','company','taxId','username','secret','url','body','tags']){if(v[k]!==undefined&&typeof v[k]!=='string')throw Error('资料字段无效');item[k]=k==='body'?normalizeNoteBody(v[k]||''):k==='secret'?String(v[k]||''):String(v[k]||'').trim();if(item[k].length>(k==='body'?250000:k==='secret'?2048:500))throw Error('资料内容过长');}if(item.kind==='github'){
 const url=githubRepository(item.url);
 if(!url)throw Error('请输入有效的 GitHub 仓库链接');
 Object.assign(item,{url,company:'',taxId:'',username:'',secret:'',tags:''});
 item.images=[];
 return item;
}if(item.url&&!/^https?:\/\//i.test(item.url))throw Error('网址需以 https:// 或 http:// 开头');item.images=validateVaultImages(v.images??existing?.images??[]);return item;}
export class PrivateVault{
 constructor({directory,now=Date.now,monitorRequired=true}){this.directory=path.join(directory,'.jef-private');this.filename=path.join(this.directory,'vault.encrypted');this.drafts=new VaultDrafts(this.directory,{now});this.now=now;this.monitorRequired=monitorRequired;this.monitor={ready:!monitorRequired,locked:monitorRequired,at:now()};this.epoch=0;this.sessions=new Map();this.pending=Promise.resolve();this.failures=0;this.retryAt=0;this.idleMinutes=120;}
 serial(fn){const job=this.pending.catch(()=>{}).then(fn);this.pending=job;return job;}
 signal({locked,ready=true}){if(!ready||locked||!this.monitor.ready||this.now()-this.monitor.at>6000)this.lock();this.monitor={ready,locked:!!locked,at:this.now()};}
 healthy(){if(!this.monitorRequired)return true;if(!this.monitor.ready||this.monitor.locked||this.now()-this.monitor.at>6000){this.lock();return false;}return true;}
 lock(){this.drafts.lock();for(const s of this.sessions.values())s.key.fill(0);this.sessions.clear();this.epoch++;}
 sweep(){this.healthy();const hadSessions=this.sessions.size;for(const [token,s]of this.sessions)if(this.now()-s.lastView>=this.idleMinutes*60000){s.key.fill(0);this.sessions.delete(token);}if(hadSessions&&!this.sessions.size)this.drafts.lock();}
 status(){const available=this.healthy(),protection={ready:!this.monitorRequired||(this.monitor.ready&&this.now()-this.monitor.at<=6000),locked:this.monitor.locked};return fs.stat(this.filename).then(()=>({configured:true,available,protection}),e=>{if(e.code==='ENOENT')return {configured:false,available,protection};throw Error('私密资料文件暂时无法读取');});}
 async read(){try{return validateEnvelope(JSON.parse(await fs.readFile(this.filename,'utf8')));}catch(e){if(e.code==='ENOENT')throw Error('请先创建私密资料库');throw Error('加密资料无法读取，原文件已保留，请使用加密备份恢复');}}
 async write(e){const text=JSON.stringify(e);if(Buffer.byteLength(text)>MAX_BYTES)throw Error('资料库容量超过32MB，请减少内容');await fs.mkdir(this.directory,{recursive:true,mode:0o700});const temporary=path.join(this.directory,randomUUID()+'.tmp');try{await fs.writeFile(temporary,text,{mode:0o600,flag:'wx'});await fs.rename(temporary,this.filename);}finally{await fs.unlink(temporary).catch(()=>{});}}
 withData(envelope,key,data){
  const bytes=Buffer.from(JSON.stringify(data));
  try{return {...envelope,revision:envelope.revision+1,payload:seal(key,bytes,envelope.id+':payload')};}
  finally{bytes.fill(0);}
 }
 session(token,{touch=false}={}){if(!this.healthy())throw Error('电脑已锁定或锁屏监测暂不可用，请重新解锁');const s=this.sessions.get(token);if(!s||this.now()-s.lastView>=this.idleMinutes*60000){if(s)s.key.fill(0);this.sessions.delete(token);if(!this.sessions.size)this.drafts.lock();throw Error('资料已锁定，请重新输入主密码');}if(touch)s.lastView=this.now();return s;}
 issue(key){const token=randomBytes(32).toString('base64url');if(this.sessions.size>=8)this.lock();this.sessions.set(token,{key:Buffer.from(key),lastView:this.now()});return token;}
 async data(e,key){try{const d=JSON.parse(open(key,e.payload,e.id+':payload').toString('utf8'));if(d.version!==1||!Array.isArray(d.items))throw Error();this.idleMinutes=VAULT_IDLE_MINUTES.includes(d.settings?.idleMinutes)?d.settings.idleMinutes:120;return d;}catch{throw failure();}}
 async wrapKey(key,pw,id){const salt=random(),derived=await derive(password(pw),salt);try{return {salt,wrap:seal(derived,key,id+':password')};}finally{derived.fill(0);}}
 async recovery(key,id){const recoveryKey=randomBytes(32).toString('base64url'),recoverySalt=random(),derived=await derive(recoveryKey,recoverySalt);try{return {recoveryKey,recoverySalt,recoveryWrap:seal(derived,key,id+':recovery')};}finally{derived.fill(0);}}
 async action(input,token){if(input?.action==='draft-put')return this.drafts.put(input,token);if(input?.action==='draft-release')return this.drafts.release(token);return this.serial(async()=>{if(!this.healthy())throw Error('锁屏监测正在连接或电脑已锁定，请稍后重试');const epoch=this.epoch;let authorizedSession;const guard=()=>{if(!this.healthy()||epoch!==this.epoch)throw Error('电脑状态已变化，请重新解锁');if(authorizedSession&&this.session(token)!==authorizedSession)throw Error('资料已锁定，请重新解锁');};
 const action=input?.action;if(action==='password'&&this.now()<this.retryAt)throw Error('尝试次数较多，请稍后再试');
 if(['setup','unlock','recover','restore'].includes(action)){
  if(this.now()<this.retryAt)throw Error('尝试次数较多，请稍后再试（最多等待5分钟）');
  if(action==='setup'){
   if((await this.status()).configured)throw Error('资料库已存在，请解锁');const id=randomUUID(),key=randomBytes(32);try{const wrapping=await this.wrapKey(key,input.password,id),recovery=await this.recovery(key,id);guard();const e={format:'jef-private-vault',version:1,id,revision:1,...wrapping,recoverySalt:recovery.recoverySalt,recoveryWrap:recovery.recoveryWrap,payload:seal(key,Buffer.from(JSON.stringify({version:1,items:[],settings:{idleMinutes:120}})),id+':payload')};await this.write(e);guard();this.failures=0;return {token:this.issue(key),recoveryKey:recovery.recoveryKey};}finally{key.fill(0);}
  }
  if(action==='restore'){
   if((await this.status()).configured)throw Error('本机已有资料库，禁止覆盖；请先保留现有文件并使用恢复密钥');const e=validateEnvelope(input.backup),derived=await derive(password(input.password),e.salt);let key;try{key=open(derived,e.wrap,e.id+':password');const restored=await this.data(e,key);if(restored.items.length>1000)throw Error('资料条目过多');const restoredIds=new Set();for(const item of restored.items){if(typeof item.id!=='string'||restoredIds.has(item.id))throw Error('资料标识无效');restoredIds.add(item.id);normalizeVaultItem(item);}guard();await this.write(e);guard();return {token:this.issue(key)};}catch(e){this.badAttempt();throw failure();}finally{derived.fill(0);key?.fill(0);}
  }
  const e=await this.read(),recover=action==='recover';if(recover&&(typeof input.recoveryKey!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(input.recoveryKey)))throw failure();const secret=recover?input.recoveryKey:password(input.password),derived=await derive(secret,recover?e.recoverySalt:e.salt);let key;
  try{try{key=open(derived,recover?e.recoveryWrap:e.wrap,e.id+(recover?':recovery':':password'));await this.data(e,key);}catch{this.badAttempt();throw failure();}guard();let recovery;
   if(recover){const wrapping=await this.wrapKey(key,input.newPassword,e.id);recovery=await this.recovery(key,e.id);guard();await this.write({...e,...wrapping,recoverySalt:recovery.recoverySalt,recoveryWrap:recovery.recoveryWrap,revision:e.revision+1});guard();this.lock();}
   this.failures=0;this.retryAt=0;return {token:this.issue(key),...(recovery?{recoveryKey:recovery.recoveryKey}:{})};
  }finally{derived.fill(0);key?.fill(0);}
 }
 if(action==='lock'){this.lock();return {locked:true};}
 const session=this.session(token,{touch:input.viewing===true}),e=await this.read(),d=await this.data(e,session.key);authorizedSession=session;guard();
 if(action==='list'){const query=String(input.query||'').normalize('NFKC').toLowerCase().trim().slice(0,100),match=text=>{let n=0;for(const c of text.normalize('NFKC').toLowerCase())if(c===query[n])n++;return n===query.length;};return {autoLockMinutes:this.idleMinutes,items:d.items.filter(i=>!query||match([i.title,i.company,i.taxId,i.username,i.url,noteBodyText(i.body),i.tags].join(' '))).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt-a.updatedAt).map(({id,kind,title,company,taxId,username,url,body,tags,pinned,updatedAt})=>({id,kind,title,company,taxId,username,url,preview:['note','github'].includes(kind)?noteBodyText(body).replace(/\s+/g,' ').trim().slice(0,80):'',tags,pinned,updatedAt})),total:d.items.length};}
 if(action==='detail'){const item=d.items.find(i=>i.id===input.id);if(!item)throw Error('资料不存在');return {item};}
 if(action==='draft-open'){const result=await this.drafts.issue(session.key,e.id,input.id);guard();return result;}
 if(action==='draft-list'){const result=await this.drafts.list(session.key,e.id);guard();return result;}
 if(action==='draft-delete'){await this.drafts.remove(session.key,e.id,input.id);guard();return {deleted:true};}
 if(action==='backup')return {backup:e};
 if(action==='export-jef')return {backup:e,count:d.items.length};
 if(action==='export-txt')return {text:vaultPlainText(d.items),count:d.items.length};
 if(action==='password'){const derived=await derive(password(input.password),e.salt);try{open(derived,e.wrap,e.id+':password').fill(0);}catch{this.badAttempt();throw failure();}finally{derived.fill(0);}const wrapping=await this.wrapKey(session.key,input.newPassword,e.id);guard();await this.write({...e,...wrapping,revision:e.revision+1});this.lock();return {locked:true};}
 if(action==='settings'){
  if(!VAULT_IDLE_MINUTES.includes(input.autoLockMinutes))throw Error('请选择5、10、30、60或120分钟');
  d.settings={...(d.settings||{}),idleMinutes:input.autoLockMinutes};guard();await this.write({...e,revision:e.revision+1,payload:seal(session.key,Buffer.from(JSON.stringify(d)),e.id+':payload')});guard();this.idleMinutes=input.autoLockMinutes;return {saved:true,autoLockMinutes:this.idleMinutes};
 }
 if(action==='import-jef'){
  if(this.now()<this.retryAt)throw Error('尝试次数较多，请稍后再试');
  const source=validateEnvelope(input.backup);if(Buffer.byteLength(JSON.stringify(source))>MAX_BYTES)throw Error('加密备份容量超过32MB');
  const derived=await derive(password(input.password),source.salt);let key,clear,sourceData;
  try{try{key=open(derived,source.wrap,source.id+':password');clear=open(key,source.payload,source.id+':payload');sourceData=JSON.parse(clear.toString('utf8'));if(sourceData.version!==1||!Array.isArray(sourceData.items)||sourceData.items.length>1000)throw Error();}catch{this.badAttempt();throw failure();}}finally{derived.fill(0);key?.fill(0);clear?.fill(0);}
  guard();this.failures=0;this.retryAt=0;
  const validDate=value=>Number.isSafeInteger(value)&&value>=0&&value<=8640000000000000;
  const imported=sourceData.items.map(v=>normalizeVaultItem(v,{existing:{id:randomUUID(),createdAt:validDate(v.createdAt)?v.createdAt:this.now()},now:validDate(v.updatedAt)?v.updatedAt:this.now()}));
  const signature=i=>createHash('sha256').update(JSON.stringify([...['kind','title','company','taxId','username','secret','url','body','tags'].map(k=>i[k]||''),!!i.pinned,(i.images||[]).map(({mime,data})=>({mime,data}))])).digest('base64');
  const known=new Set(d.items.map(signature)),added=[];let skipped=0;
  for(const item of imported){const mark=signature(item);if(known.has(mark)){skipped++;continue;}known.add(mark);added.push(item);}
  if(d.items.length+added.length>1000)throw Error('导入后将超过1000条，当前资料未更改');
  if(added.length){d.items.push(...added);guard();await this.write({...e,revision:e.revision+1,payload:seal(session.key,Buffer.from(JSON.stringify(d)),e.id+':payload')});guard();}
  return {imported:added.length,skipped,ids:added.map(i=>i.id)};
 }
 let savedId;
 if(action==='save'){
  const v=input.item,old=v?.id?d.items.find(i=>i.id===v.id):null;if(v?.id&&!old)throw Error('资料不存在');if(!old&&d.items.length>=1000)throw Error('最多保存1000条资料');const item=normalizeVaultItem(v,{existing:old,now:this.now()});if(old)d.items[d.items.indexOf(old)]=item;else d.items.push(item);savedId=item.id;
 }else if(action==='delete'){if(!d.items.some(i=>i.id===input.id))throw Error('资料不存在');d.items=d.items.filter(i=>i.id!==input.id);}else throw Error('不支持的私密资料操作');
 guard();await this.write({...e,revision:e.revision+1,payload:seal(session.key,Buffer.from(JSON.stringify(d)),e.id+':payload')});guard();if((savedId||action==='delete')&&input.draftId){await this.drafts.remove(session.key,e.id,input.draftId,action==='save'&&input.keepDraftWriter===true,input.draftSequence);guard();}return {saved:true,...(savedId?{id:savedId}:{})};
 });}
 badAttempt(){this.failures++;this.retryAt=this.now()+Math.min(300000,1000*2**Math.min(9,this.failures-1));}
}
