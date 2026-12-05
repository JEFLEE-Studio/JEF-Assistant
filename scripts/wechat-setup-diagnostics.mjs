import fs from 'node:fs/promises';
import path from 'node:path';

const steps=new Set(['launcher','elevation','node','prepare','detect','choose_directory','set_directory','list_accounts','choose_account','set_account','ready','capture','verify','validate','save','cleanup','complete']);
const states=new Set(['running','waiting','failed','complete','cancelled']);
const reasons=new Set(['none','existing_connection','no_candidate','cancelled','missing_binary','unsupported_platform','folder_unavailable','setup_busy','permissions','node_unavailable','elevation_cancelled','wrong_windows_user','spawn_failed','command_timeout','wait_exit_timeout','wait_open_timeout','key_timeout','version_incompatible','client_not_ready','database_failed','config_invalid','encryption_failed','cleanup_failed','invalid_response','command_failed','unexpected']);
const phases=new Set(['quit_wechat','open_wechat','login']);

// Classify in memory; never persist messages, paths, configuration, or CLI output.
export function classifySetupFailure(error,{step='prepare',phase='',timedOut=false}={}){
  if(reasons.has(error?.reason)&&error.reason!=='none')return error.reason;
  const detail=String(error?.code||'')+' '+String(error?.message||'');
  if(/abort|cancel|取消/i.test(detail))return 'cancelled';
  if(/EACCES|EPERM|access.denied|permission|权限|拒绝访问|无法保护/i.test(detail))return 'permissions';
  if(/unsupported|signature|pattern.not.found|version.incompat|不支持.*版本|特征.*(未|不)/i.test(detail))return 'version_incompatible';
  if(/Weixin\.dll.*(not|未)|not.loaded|尚未加载/i.test(detail))return 'client_not_ready';
  if(timedOut||/timeout|timed.out|超时/i.test(detail)){
    if(step!=='capture')return 'command_timeout';
    return phase==='quit_wechat'?'wait_exit_timeout':phase==='open_wechat'?'wait_open_timeout':'key_timeout';
  }
  if(step==='verify')return 'database_failed';
  if(step==='validate')return 'config_invalid';
  if(step==='save')return 'encryption_failed';
  if(step==='cleanup')return 'cleanup_failed';
  return 'command_failed';
}

export function createSetupDiagnostics(directory){
  const target=path.join(directory,'.jef-wechat','setup-status.json');
  const startedAt=new Date().toISOString();
  let snapshot={version:1,startedAt,updatedAt:startedAt,step:'prepare',state:'running',reason:'none',history:[]};
  let queue=Promise.resolve();
  function update(input={}){
    const entry={at:new Date().toISOString(),step:steps.has(input.step)?input.step:'prepare',state:states.has(input.state)?input.state:'running',reason:reasons.has(input.reason)?input.reason:'unexpected'};
    if(phases.has(input.phase))entry.phase=input.phase;
    if(Number.isInteger(input.exitCode)&&Math.abs(input.exitCode)<=2147483647)entry.exitCode=input.exitCode;
    snapshot={version:1,startedAt,updatedAt:entry.at,...entry,history:[...snapshot.history,entry].slice(-32)};
    const text=JSON.stringify(snapshot,null,2)+'\n';
    queue=queue.then(async()=>{
      const base=path.dirname(target);await fs.mkdir(base,{recursive:true,mode:0o700});
      if((await fs.lstat(base)).isSymbolicLink())return;
      const temporary=target+'.'+process.pid+'.tmp';
      try{await fs.writeFile(temporary,text,{mode:0o600});await fs.rename(temporary,target);}
      finally{await fs.unlink(temporary).catch(()=>{});}
    }).catch(()=>{});
    return queue;
  }
  return {update,flush:()=>queue};
}
