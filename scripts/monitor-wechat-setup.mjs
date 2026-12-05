import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {encryptedSessionStore} from '../src/coolstart.mjs';
import {readerBinary} from '../src/wechat-reader.mjs';
import {SetupMonitor,isConnected,isExcluded} from '../src/wechat-setup-monitor.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),directory=path.resolve(process.env.PULSE_DATA_DIR||root),base=path.join(directory,'.jef-wechat');
const config=JSON.parse(process.env.JEF_SETUP_WEB_CONFIG||'{}');delete process.env.JEF_SETUP_WEB_CONFIG;
if(!/^[a-f0-9-]{36}$/.test(config.runId||'')||!Number.isSafeInteger(config.ownerPid)||config.ownerPid<=0||!Number.isFinite(config.deadline)||config.deadline>Date.now()+1800000)throw Error('Invalid monitor request');
const cancelFile=path.join(base,'monitor-'+config.runId+'.cancel'),statusFile=path.join(base,'monitor-'+config.runId+'.json');
const run=promisify(execFile),controller=new AbortController();let child,writeQueue=Promise.resolve(),last={completed:0,failed:0},monitor;
const cancelled=async()=>{try{await fs.access(cancelFile);return true;}catch{}try{process.kill(config.ownerPid,0);}catch{return true;}return false;};
const report=data=>{last={...last,...data};const text=JSON.stringify({runId:config.runId,...last,updatedAt:Date.now()});writeQueue=writeQueue.then(async()=>{const temp=statusFile+'.tmp';await fs.writeFile(temp,text,{mode:0o600});await fs.rename(temp,statusFile);});return writeQueue;};
const stop=()=>controller.abort();process.on('SIGINT',stop);process.on('SIGTERM',stop);
const guard=setInterval(async()=>{if(Date.now()>=config.deadline||await cancelled()){controller.abort();await fs.writeFile(cancelFile,'stop',{mode:0o600}).catch(()=>{});}},250);guard.unref();
const connectionStore=encryptedSessionStore(directory,'.pulse-wechat-reader.encrypted'),settingsStore=encryptedSessionStore(directory,'.pulse-private-tools.encrypted');
let saved=await connectionStore.load(),exclusions=(await settingsStore.load())?.exclusions||[],lastSettings=Date.now();
const roots=new Set(['D:/WeChat/xwechat_files',path.join(process.env.USERPROFILE||'','Documents','xwechat_files')].map(v=>path.resolve(v)));
for(const c of [saved?.config,...Object.values(saved?.accounts||{})]){const p=c?.profiles?.[c.current_profile||'default'];if(typeof p?.db_path==='string')roots.add(path.resolve(p.db_path));}
try{const {stdout}=await run(readerBinary(root),['--json','db','detect'],{windowsHide:true,timeout:15000,maxBuffer:65536});for(const c of JSON.parse(stdout)?.data?.candidates||[])if(c.exists&&typeof c.path==='string')roots.add(path.resolve(c.path));}catch{}
async function scan(){
 const {stdout}=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Get-CimInstance Win32_Process -Filter "Name='Weixin.exe' OR Name='WeChat.exe'" | Where-Object { $_.CommandLine -notmatch '--type=|--app-path=|--user-lib-dir=' } | ForEach-Object { [pscustomobject]@{pid=$_.ProcessId;createdAt=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()} } | ConvertTo-Json -Compress`],{windowsHide:true,timeout:10000,maxBuffer:4096});
 const raw=stdout.trim()?JSON.parse(stdout):[],processes=(Array.isArray(raw)?raw:[raw]).filter(p=>Number.isSafeInteger(p.pid)&&p.pid>0);if(processes.length!==1||processes[0].createdAt<config.startedAt)return [];const pids=[processes[0].pid];
 // Arm on process start, before any database-write activity; otherwise login's key window is already gone.
 return [{directory:[...roots][0],wxid:'pending_login',pid:pids[0],changedAt:config.startedAt,auto:true,roots:[...roots]}];
}
async function connect(account,signal){
 if(signal.aborted)return false;
 // Recheck exclusions immediately before accessing a new account.
 exclusions=(await settingsStore.load())?.exclusions||[];if(isExcluded(exclusions,account))return false;
 const env={...process.env,JEF_SETUP_WEB_CONFIG:JSON.stringify({...account,runId:config.runId,cancelFile,timeout:Math.max(1,Math.min(90,Math.floor((config.deadline-Date.now())/1000)))}),PULSE_DATA_DIR:directory};
 child=spawn(process.execPath,[path.join(root,'scripts','configure-wechat.mjs')],{cwd:root,env,windowsHide:true,stdio:'ignore'});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);}).finally(()=>{child=null;});saved=await connectionStore.load();let phase={};try{phase=JSON.parse(await fs.readFile(path.join(base,'setup-status.json'),'utf8'));}catch{}if(signal.aborted){await report({cancelledConnect:true});return false;}if(code!==0){await report({lastReason:['key_timeout','database_failed','version_incompatible','permissions','cleanup_failed'].includes(phase.reason)?phase.reason:'command_failed'});return false;}if(['existing_connection','no_candidate'].includes(phase.reason)){await report({lastReason:phase.reason});return {skipped:true};}await report({lastReason:'none'});return {connected:phase.state==='complete'&&phase.step==='complete'};
}
try{
 if(controller.signal.aborted||Date.now()>=config.deadline||await cancelled())controller.abort();
 await report({state:'watching'});monitor=new SetupMonitor({scan,connect,loadConnections:async()=>saved,loadExclusions:async()=>{if(Date.now()-lastSettings>10000){exclusions=(await settingsStore.load())?.exclusions||[];lastSettings=Date.now();}return exclusions;},report,deadline:config.deadline,startedAt:config.startedAt});
 while(!controller.signal.aborted){const state=await monitor.tick(controller.signal);if(state==='timeout')break;await new Promise(resolve=>{const done=()=>{clearTimeout(timer);controller.signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,2000);controller.signal.addEventListener('abort',done,{once:true});if(controller.signal.aborted)done();});}
 await report({state:Date.now()>=config.deadline?'timeout':'stopped',completed:monitor.completed,failed:monitor.failed,skipped:monitor.skipped});
}catch{await report({state:'failed',completed:monitor?.completed||0,failed:monitor?.failed||0});process.exitCode=1;}
finally{clearInterval(guard);await writeQueue;process.off('SIGINT',stop);process.off('SIGTERM',stop);}
