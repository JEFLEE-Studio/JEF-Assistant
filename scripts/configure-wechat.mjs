import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {encryptedSessionStore} from '../src/coolstart.mjs';
import {readerBinary,readerConfig,protectReaderDirectory,clearReaderConfig} from '../src/wechat-reader.mjs';
import {classifySetupFailure,createSetupDiagnostics} from './wechat-setup-diagnostics.mjs';

let webConfig=null;if(process.env.JEF_SETUP_WEB_CONFIG){try{webConfig=JSON.parse(process.env.JEF_SETUP_WEB_CONFIG);if(typeof webConfig.directory!=='string'||!path.isAbsolute(webConfig.directory)||typeof webConfig.wxid!=='string'||!/^[a-zA-Z0-9_@.-]{3,160}$/.test(webConfig.wxid))throw Error();}catch{throw Error('Invalid web setup request');}delete process.env.JEF_SETUP_WEB_CONFIG;if(webConfig.auto&&(!Array.isArray(webConfig.roots)||!webConfig.roots.length||webConfig.roots.length>32||webConfig.roots.some(v=>typeof v!=='string'||!path.isAbsolute(v)||v.length>4096)))throw Error('Invalid roots');if(webConfig.pid!==undefined&&(!Number.isSafeInteger(webConfig.pid)||webConfig.pid<=0))throw Error('Invalid process');}
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const directory=process.env.PULSE_DATA_DIR?path.resolve(process.env.PULSE_DATA_DIR):root;
const setup=path.join(directory,'.jef-wechat','setup'),binary=readerBinary(root);
const controller=new AbortController();let cancellationTimer;let child=null,keyRunning=false,rl=null,lock=null;
const diagnostics=createSetupDiagnostics(directory);let step='prepare',lastKeyPhase='',outcome=null;
const stage=async(next,state='running',extra={})=>{step=next;await diagnostics.update({step,state,reason:'none',...extra});};
const say=message=>console.log(message);
const safeError=(message,reason)=>Object.assign(new Error(message),{safe:true,reason});

function cancel(){controller.abort();if(child){if(keyRunning)child.stdin.end();else child.kill();}rl?.close();}
process.on('SIGINT',cancel);process.on('SIGTERM',cancel);if(webConfig?.cancelFile){const expected=path.join(directory,'.jef-wechat','monitor-'+webConfig.runId+'.cancel');if(!/^[a-f0-9-]{36}$/.test(webConfig.runId||'')||webConfig.cancelFile!==expected)throw Error('Invalid cancellation file');cancellationTimer=setInterval(async()=>{try{await fs.access(expected);cancel();}catch{}},250);}

async function command(args,{key=false}={}){
  if(controller.signal.aborted)throw safeError('已取消首次连接。','cancelled');
  const env={...process.env,WEFLOW_HOME:setup,WEFLOW_LANG:'zh',WEFLOW_CANCEL_ON_STDIN:'1'};
  delete env.WEFLOW_HTTP_TOKEN;
  const current=spawn(binary,['--json',...(key?['--progress']:[]),...args],{cwd:root,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  child=current;keyRunning=key;
  const chunks=[];let bytes=0,line='',lastPhase='',oversize=false,timedOut=false;
  current.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes<=2*1024*1024)chunks.push(chunk);else{oversize=true;if(key)current.stdin.end();else current.kill();}});
  current.stderr.on('data',chunk=>{
    if(!key)return;
    line+=chunk.toString('utf8');if(line.length>65536)line='';
    let split;while((split=line.indexOf('\n'))>=0){const record=line.slice(0,split);line=line.slice(split+1);let item;try{item=JSON.parse(record);}catch{continue;}
      if(item.type!=='key_phase'||item.phase===lastPhase)continue;lastPhase=item.phase;
      const phases={quit_wechat:'请从右下角托盘完全退出微信。此助手会等待，不会替你关闭微信。',open_wechat:'请重新打开微信，先停留在登录窗口。',login:'已准备好。请在微信窗口点击“进入微信”，完成登录。'};
      if(phases[item.phase]){lastKeyPhase=item.phase;diagnostics.update({step:'capture',state:'waiting',reason:'none',phase:item.phase});say(phases[item.phase]);}
    }
  });
  let timer;if(!key)timer=setTimeout(()=>{timedOut=true;current.kill();},30000);
  const code=await new Promise((resolve,reject)=>{current.once('error',()=>reject(safeError('无法启动本机读取程序，请重新运行准备脚本。','spawn_failed')));current.once('close',resolve);}).finally(()=>{clearTimeout(timer);if(child===current){child=null;keyRunning=false;}});
  if(controller.signal.aborted)throw safeError('已取消首次连接，正在清理本机临时资料。','cancelled');
  let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
  if(code!==0||oversize||result?.success===false){
    const reason=oversize?'invalid_response':classifySetupFailure(result?.error,{step,phase:lastKeyPhase,timedOut});
    const error=safeError(key?'微信首次连接没有完成。请按提示退出、重开并登录微信后重试。':'本机微信资料暂时无法读取，请检查选择的资料目录。',reason);error.exitCode=code;throw error;
  }
  if(result?.success!==true)throw safeError('本机读取程序没有返回有效结果，请重试。','invalid_response');return result.data;
}

async function question(text){if(controller.signal.aborted)throw safeError('已取消首次连接。');try{return await rl.question(text,{signal:controller.signal});}catch{throw safeError('已取消首次连接。');}}

async function automaticConnection(){
  const {connectFreshLogin}=await import('../src/wechat-first-login.mjs');
  const store=encryptedSessionStore(directory,'.pulse-wechat-reader.encrypted');
  const result=await connectFreshLogin({roots:webConfig.roots,signal:controller.signal,stage,
    capture:async()=>{await command(['key','db','--save','--timeout',String(Math.max(1,Math.min(90,webConfig.timeout||90))),'--pid',String(webConfig.pid)],{key:true});const c=JSON.parse(await fs.readFile(path.join(setup,'config.json'),'utf8'));return c?.profiles?.[c.current_profile||'default']?.decrypt_key;},
    loadSaved:()=>store.load(),loadExclusions:async()=>(await encryptedSessionStore(directory,'.pulse-private-tools.encrypted').load())?.exclusions||[],
    listAccounts:async dbRoot=>{const stat=await fs.lstat(dbRoot).catch(()=>null);if(!stat?.isDirectory()||stat.isSymbolicLink())return [];return (await command(['db','wxid',dbRoot]))?.accounts||[];},
    verify:async config=>{await fs.writeFile(path.join(setup,'config.json'),JSON.stringify(config),{mode:0o600});return (await command(['db','test']))?.connected===true;},save:value=>store.save(value)
  });if(result.skipped)outcome={step:'complete',state:'complete',reason:result.reason};
}

async function main(){
  if(webConfig?.cancelFile){try{await fs.access(webConfig.cancelFile);cancel();}catch{}if(controller.signal.aborted)throw safeError('已取消首次连接。','cancelled');}
  await stage('prepare');
  if(process.platform!=='win32')throw safeError('微信首次连接助手目前支持 Windows。','unsupported_platform');
  try{if(!(await fs.stat(binary)).isFile())throw new Error();}catch{throw safeError('尚未找到本机读取程序，请先运行 scripts/setup-wechat-reader.mjs。','missing_binary');}
  const base=path.join(directory,'.jef-wechat');await fs.mkdir(base,{recursive:true,mode:0o700});
  if((await fs.lstat(base)).isSymbolicLink())throw safeError('本机连接文件夹无效，请检查后重试。');
  await fs.mkdir(setup,{recursive:true,mode:0o700});
  if((await fs.lstat(setup)).isSymbolicLink())throw safeError('本机连接文件夹无效，请检查后重试。');
  const lockFile=path.join(setup,'setup.lock');
  for(let attempt=0;attempt<2&&!lock;attempt++){
    try{lock=await fs.open(lockFile,'wx',0o600);await lock.writeFile(JSON.stringify({pid:process.pid}));}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      let pid;try{pid=JSON.parse(await fs.readFile(lockFile,'utf8')).pid;}catch{}
      if(!Number.isSafeInteger(pid)||pid<=0)throw safeError('首次连接锁暂时无法核对，请关闭其他连接窗口后重试。','setup_busy');
      try{process.kill(pid,0);throw safeError('已有首次连接窗口正在运行。请关闭重复窗口后重试。','setup_busy');}
      catch(check){if(check.code!=='ESRCH')throw check;}
      await fs.unlink(lockFile).catch(error=>{if(error.code!=='ENOENT')throw error;});
    }
  }
  if(!lock)throw safeError('已有首次连接窗口正在运行，请稍后重试。','setup_busy');
  await clearReaderConfig(setup);await protectReaderDirectory(setup);
  if(webConfig?.auto){await automaticConnection();return;}
  if(!webConfig)rl=createInterface({input:stdin,output:stdout});
  say('JEF assistant · 微信首次连接');
  say('只连接你选择的本机微信资料。首次配置需要你手动退出、重开并登录微信；不会发送消息。');
  say('数据库连接资料会用当前 Windows 用户加密保存，不会显示或写入普通日志。\n');
  const candidates=[];
  for(const candidate of ['D:\\WeChat\\xwechat_files',path.join(process.env.USERPROFILE||'','Documents','xwechat_files')])try{if((await fs.stat(candidate)).isDirectory())candidates.push(candidate);}catch{}
  await stage('detect');
  try{const detected=await command(['db','detect']);for(const candidate of detected?.candidates||[])if(candidate.exists&&typeof candidate.path==='string'&&!candidates.includes(candidate.path))candidates.push(candidate.path);}catch(error){if(controller.signal.aborted)throw error;}
  const suggested=candidates[0]||'D:\\WeChat\\xwechat_files';
  say('资料目录应当包含账号文件夹，账号文件夹中应有 db_storage。');
  await stage('choose_directory','waiting');
  const input=(webConfig?webConfig.directory:await question(`微信资料目录 [${suggested}]：`)).trim().replace(/^"|"$/g,'');
  const dbPath=path.resolve(input||suggested);
  try{if(!(await fs.stat(dbPath)).isDirectory())throw new Error();}catch{throw safeError('这个资料目录不存在，请核对后重新运行。','folder_unavailable');}
  await stage('set_directory');
  await command(['config','set','db_path',dbPath]);
  await stage('list_accounts');
  const result=await command(['db','wxid']),accounts=Array.isArray(result?.accounts)?result.accounts:[];
  if(!accounts.length)throw safeError('此目录没有找到可连接的微信账号。请选择实际 xwechat_files 目录后重试。','folder_unavailable');
  say('\n找到以下本机账号：');
  accounts.forEach((account,index)=>say(`${index+1}. ${typeof account.wxid==='string'?account.wxid:'本机账号'}`));
  await stage('choose_account','waiting');
  const choice=webConfig?'':(await question('选择账号编号 [1]：')).trim(),index=webConfig?(()=>{const exact=accounts.findIndex(a=>a.wxid===webConfig.wxid);if(exact>=0)return exact;const matches=accounts.map((a,i)=>({a,i})).filter(({a})=>webConfig.wxid.startsWith(a.wxid+'_')||a.wxid.startsWith(webConfig.wxid+'_'));return matches.length===1?matches[0].i:-1;})():choice?Number(choice)-1:0;
  if(!Number.isInteger(index)||index<0||index>=accounts.length||typeof accounts[index].wxid!=='string')throw safeError('账号编号无效，请重新运行。');
  await stage('set_account');await command(['config','set','wxid',accounts[index].wxid]);
  say('\n接下来有 5 分钟完成微信重开和登录。无需在这里输入微信密码。');
  say('重开微信后先停在登录窗口，等这里出现“已准备好”再点击“进入微信”。');
  await stage('ready','waiting');if(!webConfig)await question('准备好后按 Enter 开始；取消可按 Ctrl+C：');
  await stage('capture');
  await command(['key','db','--save','--timeout',String(Math.max(1,Math.min(300,webConfig?.timeout||300))),...(webConfig?.pid?['--pid',String(webConfig.pid)]:[])],{key:true});
  say('正在验证数据库连接…');
  await stage('verify');const test=await command(['db','test']);if(test?.connected!==true)throw safeError('数据库验证没有通过，请重新连接。','database_failed');
  await stage('validate');
  const raw=await fs.readFile(path.join(setup,'config.json'),'utf8');if(raw.length>131072)throw safeError('连接资料格式异常，已停止保存。');
  let config;try{config=readerConfig(JSON.parse(raw));}catch{throw safeError('连接资料没有通过检查，请重试。');}
  await stage('save');const store=encryptedSessionStore(directory,'.pulse-wechat-reader.encrypted');
  const previous=await store.load();const savedAccounts={...(previous?.accounts||{})};if(previous?.config){try{const old=readerConfig(previous.config);savedAccounts[old.profiles.default.wxid]=old;}catch{}}savedAccounts[config.profiles.default.wxid]=config;
  await store.save({kind:'JEF.wechat.reader.v1',config:webConfig?.pid&&previous?.config?previous.config:config,accounts:savedAccounts});
  await clearReaderConfig(setup);
}

try{await main();}
catch(error){outcome={step,state:controller.signal.aborted?'cancelled':'failed',reason:classifySetupFailure(error,{step,phase:lastKeyPhase}),phase:lastKeyPhase,exitCode:error.exitCode};await diagnostics.update(outcome);say('\n'+(error.safe?error.message:'首次连接暂时没有完成，现有面板和邮箱连接不受影响。请稍后重新运行。'));say('已保留安全阶段记录，便于定位中断位置；记录不含聊天、密钥或账号资料。');process.exitCode=1;}
finally{
  clearInterval(cancellationTimer);rl?.close();
  if(child&&keyRunning){child.stdin.end();await new Promise(resolve=>child.once('close',resolve));}
  if(lock){
    await clearReaderConfig(setup).catch(()=>{outcome={step:'cleanup',state:'failed',reason:'cleanup_failed'};say('本机临时连接资料尚未清理，请重新运行助手完成清理。');process.exitCode=1;});
    await lock.close().catch(()=>{});await fs.unlink(path.join(setup,'setup.lock')).catch(()=>{});
  }
  process.off('SIGINT',cancel);process.off('SIGTERM',cancel);
  await diagnostics.update(outcome||{step:'complete',state:'complete',reason:'none'});await diagnostics.flush();
  if(!process.exitCode)say('\n微信本机连接已验证并加密保存。请回到 JEF assistant 的微信模块，刷新连接并选择要关注的好友或群聊。');
}
