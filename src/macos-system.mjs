import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const execute=promisify(execFile);
export function macHelper(root){
  const installed=path.resolve(root,'../../MacOS/JEF Assistant');
  return fs.existsSync(installed)?installed:path.join(root,'build','jef-macos-helper');
}

export async function macSecretCodec(operation,input,filename,root){
  const account=createHash('sha256').update(path.dirname(filename)).digest('hex');
  let stdout;
  try{
    ({stdout}=await execute(macHelper(root),['--keychain-key',account,...(operation==='protect'?['--create']:[])],{timeout:15000,maxBuffer:256}));
  }catch(error){
    if(error.code==='ENOENT')throw Error('找不到 macOS 钥匙串助手。请从「应用程序」重新打开 JEF Assistant。');
    throw Error('无法访问 macOS 登录钥匙串。请解锁登录钥匙串，允许 JEF Assistant 在系统弹窗中访问，然后重试。');
  }
  const key=Buffer.from(stdout.trim(),'base64');
  if(key.length!==32)throw Error('无法解锁 macOS 钥匙串');
  const aad=Buffer.from(path.basename(filename));
  try{
    if(operation==='protect'){
      const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
      cipher.setAAD(aad);
      const encrypted=Buffer.concat([cipher.update(input,'utf8'),cipher.final()]);
      return 'mac1:'+Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64');
    }
    if(!input.startsWith('mac1:'))throw Error('不是此 Mac 的凭证文件');
    const value=Buffer.from(input.slice(5),'base64');
    const cipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
    cipher.setAAD(aad);
    cipher.setAuthTag(value.subarray(12,28));
    return Buffer.concat([cipher.update(value.subarray(28)),cipher.final()]).toString('base64');
  }finally{key.fill(0);}
}

export function parseMacNetwork(text){
  const [header='',...lines]=text.trim().split(/\r?\n/);
  const columns=header.trim().split(/\s+/),received=columns.indexOf('Ibytes'),sent=columns.indexOf('Obytes');
  const interfaces=new Map();
  if(received<0||sent<0)return null;
  for(const line of lines){
    const parts=line.trim().split(/\s+/),name=parts[0];
    if(!/^en\d+$/.test(name)||!/^<Link#\d+>$/.test(parts[2]))continue;
    // The hardware addresses are a single column. Account for empty address rows.
    const offset=parts.length-columns.length;
    const input=Number(parts[received+offset]),output=Number(parts[sent+offset]);
    if(Number.isSafeInteger(input)&&Number.isSafeInteger(output)&&input>=0&&output>=0)interfaces.set(name,{input,output});
  }
  if(!interfaces.size)return null;
  const entries=[...interfaces];
  return {time:Date.now(),adapters:entries.map(([id])=>({id,name:id,description:id})),received:entries.reduce((sum,[,v])=>sum+v.input,0),sent:entries.reduce((sum,[,v])=>sum+v.output,0)};
}

export async function collectMacHardware(){
  const command=async(file,args)=>{try{return (await execute(file,args,{timeout:2500,maxBuffer:1024*1024})).stdout;}catch{return '';}};
  const [network,power,disk]=await Promise.all([
    command('/usr/sbin/netstat',['-ibn']),command('/usr/bin/pmset',['-g','batt']),fs.promises.statfs(os.homedir()).catch(()=>null)
  ]);
  const percent=power.match(/(\d+)%/),charging=/;\s*charging\b/.test(power),connected=/'AC Power'/.test(power);
  return {
    network:parseMacNetwork(network),
    battery:percent?{percent:Number(percent[1]),status:charging?'charging':connected?'plugged':'discharging',plugged:connected}:null,
    disks:disk?[{name:'Macintosh',device:'/',total:disk.blocks*disk.bsize,free:disk.bavail*disk.bsize}]:[],
    sampling:{rankingAt:Date.now(),platform:'darwin'}
  };
}
