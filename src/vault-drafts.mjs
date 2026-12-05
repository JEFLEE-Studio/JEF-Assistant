import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,randomUUID,hkdfSync,createDecipheriv} from 'node:crypto';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function vaultDraftKey(key,vaultId){return Buffer.from(hkdfSync('sha256',key,Buffer.from(vaultId),Buffer.from('JEF private draft v1'),32));}
export class VaultDrafts{
 constructor(directory,{now=Date.now}={}){this.directory=path.join(directory,'drafts');this.now=now;this.writers=new Map();this.pending=Promise.resolve();}
 filename(id){if(!uuid.test(id||''))throw Error('草稿标识无效');return path.join(this.directory,id+'.encrypted');}
 lock(){for(const writer of this.writers.values())writer.expires=Math.min(writer.expires,this.now()+15000);}
 release(ticket){this.writers.delete(ticket);return {released:true};}
 async files(){try{return (await fs.readdir(this.directory)).filter(n=>uuid.test(n.replace(/\.encrypted$/,''))&&n.endsWith('.encrypted'));}catch(e){if(e.code==='ENOENT')return [];throw e;}}
 async issue(key,vaultId,id){
  await this.pending.catch(()=>{});
  if(id){await this.read(key,vaultId,id);}else{if((await this.files()).length>=30)throw Error('最多保留30份草稿，请先保存或丢弃旧草稿');id=randomUUID();}
  for(const [ticket,w]of this.writers)if(w.id===id||w.expires<this.now())this.writers.delete(ticket);
  if(this.writers.size>=64)throw Error('草稿编辑窗口过多，请重新解锁');
  const ticket=randomBytes(32).toString('base64url');this.writers.set(ticket,{id,vaultId,sequence:0,expires:this.now()+86400000});
  const derived=vaultDraftKey(key,vaultId);try{return {id,ticket,key:derived.toString('base64'),vaultId};}finally{derived.fill(0);}
 }
 put(input,ticket){const job=this.pending.catch(()=>{}).then(()=>this.write(input,ticket));this.pending=job;return job;}
 async write(input,ticket){
  const w=this.writers.get(ticket);if(!w||this.now()>w.expires){this.writers.delete(ticket);throw Error('草稿写入授权已失效，请重新解锁');}
  if(input.id!==w.id||!Number.isSafeInteger(input.sequence)||input.sequence<1)throw Error('草稿写入参数无效');
  const box=input.box;if(!box||!['iv','tag','data'].every(k=>typeof box[k]==='string'&&/^[A-Za-z0-9+/]*={0,2}$/.test(box[k]))||Buffer.from(box.iv,'base64').length!==12||Buffer.from(box.tag,'base64').length!==16||Buffer.from(box.data,'base64').length>18*1024*1024)throw Error('加密草稿格式无效');
  if(input.sequence<=w.sequence)return {saved:true,superseded:true};
  try{await fs.stat(this.filename(w.id));}catch(e){if(e.code!=='ENOENT')throw e;if((await this.files()).length>=30)throw Error('最多保留30份草稿，请先保存或丢弃旧草稿');}
  const envelope={format:'jef-private-draft',version:1,id:w.id,vaultId:w.vaultId,updatedAt:this.now(),box:{iv:box.iv,tag:box.tag,data:box.data}};
  await fs.mkdir(this.directory,{recursive:true,mode:0o700});const temporary=path.join(this.directory,randomUUID()+'.tmp');
  try{await fs.writeFile(temporary,JSON.stringify(envelope),{flag:'wx',mode:0o600});await fs.rename(temporary,this.filename(w.id));w.sequence=input.sequence;}finally{await fs.unlink(temporary).catch(()=>{});}
  return {saved:true};
 }
 async read(key,vaultId,id){
  const e=JSON.parse(await fs.readFile(this.filename(id),'utf8'));if(e.format!=='jef-private-draft'||e.version!==1||e.id!==id||e.vaultId!==vaultId)throw Error('草稿不属于当前资料库');
  const derived=vaultDraftKey(key,vaultId);let clear;
  try{const decipher=createDecipheriv('aes-256-gcm',derived,Buffer.from(e.box.iv,'base64'));decipher.setAAD(Buffer.from(vaultId+':draft:'+id));decipher.setAuthTag(Buffer.from(e.box.tag,'base64'));clear=Buffer.concat([decipher.update(Buffer.from(e.box.data,'base64')),decipher.final()]);const item=JSON.parse(clear.toString('utf8'));if(!['tax','account','note'].includes(item.kind)||typeof item.title!=='string'||typeof item.body!=='string')throw Error('草稿内容无效');return {id,item,updatedAt:e.updatedAt};}finally{derived.fill(0);clear?.fill(0);}
 }
 async list(key,vaultId){await this.pending.catch(()=>{});const drafts=[];let unreadable=0;for(const file of await this.files()){try{drafts.push(await this.read(key,vaultId,file.slice(0,-10)));}catch{unreadable++;}}return {drafts:drafts.sort((a,b)=>b.updatedAt-a.updatedAt),unreadable};}
 remove(key,vaultId,id,keepWriter=false,maxSequence){const job=this.pending.catch(()=>{}).then(async()=>{if(keepWriter&&Number.isSafeInteger(maxSequence)&&[...this.writers.values()].some(w=>w.id===id&&w.sequence>maxSequence))return;try{await this.read(key,vaultId,id);}catch(e){if(e.code==='ENOENT')return;throw e;}if(!keepWriter)for(const [ticket,w]of this.writers)if(w.id===id)this.writers.delete(ticket);await fs.unlink(this.filename(id));});this.pending=job;return job;}
}
