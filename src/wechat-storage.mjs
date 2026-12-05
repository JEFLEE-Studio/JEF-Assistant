import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,createCipheriv,createDecipheriv,randomUUID} from 'node:crypto';

// A small Windows-protected key wraps the larger local chat archive without
// launching PowerShell for each background write.
export class EncryptedWechatData{
  constructor({directory,keyStore}){this.filename=path.join(directory,'.jef-wechat','data.encrypted');this.keyStore=keyStore;this.writes=Promise.resolve();}
  async key(){
    if(!this.keyPromise)this.keyPromise=(async()=>{
      const saved=await this.keyStore.load();
      if(saved){if(saved.kind!=='JEF.wechat.data-key.v1'||!/^[a-f0-9]{64}$/.test(saved.key||''))throw new Error('微信本机存档密钥无效，原文件已保留');return Buffer.from(saved.key,'hex');}
      try{await fs.access(this.filename);throw new Error('微信本机存档密钥缺失，原文件已保留');}catch(error){if(error.code!=='ENOENT')throw error;}
      const key=randomBytes(32);await this.keyStore.save({kind:'JEF.wechat.data-key.v1',key:key.toString('hex')});return key;
    })();return this.keyPromise;
  }
  async load(){
    let data;try{data=await fs.readFile(this.filename);}catch(error){if(error.code==='ENOENT')return null;throw new Error('微信本机存档暂时无法读取');}
    if(data.length<35||data.length>32000000||data.subarray(0,7).toString()!=='JEFWX01')throw new Error('微信本机存档格式无效，原文件已保留');
    try{const decipher=createDecipheriv('aes-256-gcm',await this.key(),data.subarray(7,19));decipher.setAAD(Buffer.from('JEF.wechat.archive.v1'));decipher.setAuthTag(data.subarray(19,35));return JSON.parse(Buffer.concat([decipher.update(data.subarray(35)),decipher.final()]).toString('utf8'));}
    catch(error){throw new Error('微信本机存档无法解密，原文件已保留');}
  }
  save(value){
    const plain=Buffer.from(JSON.stringify(value));if(plain.length>30000000)throw new Error('微信本机存档已达容量限制，请减少关注会话');
    const pending=this.writes.catch(()=>{}).then(async()=>{
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',await this.key(),iv);cipher.setAAD(Buffer.from('JEF.wechat.archive.v1'));
      const encrypted=Buffer.concat([cipher.update(plain),cipher.final()]),data=Buffer.concat([Buffer.from('JEFWX01'),iv,cipher.getAuthTag(),encrypted]);
      await fs.mkdir(path.dirname(this.filename),{recursive:true});const temporary=this.filename+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(temporary,data,{mode:0o600});await fs.rename(temporary,this.filename);}finally{await fs.unlink(temporary).catch(()=>{});}
    });this.writes=pending;return pending;
  }
}
