import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID,verify,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
const root=path.dirname(fileURLToPath(import.meta.url));
let config=null,preferences=null,checking=null;
let update={state:'idle',message:'尚未检查更新'},restartRequested=false;
const directory=()=>process.env.PULSE_DATA_DIR||path.join(root,'data');
async function configuration(){return config??=JSON.parse(await fs.readFile(path.join(root,'distribution-config.json'),'utf8'));}
async function prefs(){if(!preferences){try{preferences=JSON.parse(await fs.readFile(path.join(directory(),'public-preferences.json'),'utf8'));}catch{preferences={};}preferences={installation:randomUUID(),statistics:false,autoUpdate:true,...preferences};}return preferences;}
async function save(){await fs.mkdir(directory(),{recursive:true});await fs.writeFile(path.join(directory(),'public-preferences.json'),JSON.stringify(await prefs()),{mode:0o600});}
export function canonical(m){return JSON.stringify({version:m.version,platform:m.platform,downloadUrl:m.downloadUrl,sha256:m.sha256,size:m.size});}
export function validManifest(m,key,origin){try{return /^\d+\.\d+\.\d+$/.test(m.version)&&m.platform==='win32-x64'&&new URL(m.downloadUrl).origin===origin&&/^\/download\/[a-f0-9]{32}\.exe$/.test(new URL(m.downloadUrl).pathname)&&/^[a-f0-9]{64}$/.test(m.sha256)&&Number.isSafeInteger(m.size)&&m.size>0&&m.size<1024**3&&verify(null,Buffer.from(canonical(m)),key,Buffer.from(m.signature,'base64'));}catch{return false;}}
export function newer(a,b){const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]>y[i];}return false;}
export async function releaseNotice(){const c=await configuration(),p=await prefs();if(p.acknowledgedVersion===c.version)return null;const info=JSON.parse(await fs.readFile(path.join(root,'public/release-info.json'),'utf8'));const entry=info.releases?.find(r=>r.version===c.version);return {version:c.version,title:entry?.title||'JEF Assistant 更新',changes:(entry?.changes||[]).filter(v=>typeof v==='string').slice(0,30)};}
export async function check({platform=process.platform}={}){
 if(checking)return checking;
 checking=(async()=>{try{
  const c=await configuration();update={state:'checking',message:'正在检查更新…'};
  if(platform==='darwin'){await checkMacRelease(c.version);return;}
  const response=await fetch(c.origin+'/api/update',{signal:AbortSignal.timeout(15000)});
  if(response.status===404){update={state:'current',message:'当前没有新的公开版本'};return;}
  if(!response.ok)throw Error('更新服务暂时不可用');
  const manifest=await response.json();if(!validManifest(manifest,c.publicKey,c.origin))throw Error('更新签名不正确，已拒绝下载');
  if(!newer(manifest.version,c.version)){update={state:'current',message:'已是最新版本'};return;}
  const folder=path.join(directory(),'updates');await fs.mkdir(folder,{recursive:true});
  const file=path.join(folder,manifest.sha256+'.exe'),temporary=file+'.partial';
  update={state:'downloading',message:'正在下载已验证的新版本…'};
  const download=await fetch(manifest.downloadUrl,{signal:AbortSignal.timeout(30*60*1000),redirect:'error'});if(!download.ok)throw Error('更新包下载失败');
  let size=0;const hash=createHash('sha256'),handle=await fs.open(temporary,'w',0o600);
  try{for await(const chunk of download.body){size+=chunk.length;if(size>manifest.size)throw Error('更新包大小异常');hash.update(chunk);await handle.write(chunk);}}finally{await handle.close();}
  if(size!==manifest.size||hash.digest('hex')!==manifest.sha256){await fs.unlink(temporary).catch(()=>{});throw Error('更新包校验失败');}
  await fs.rename(temporary,file);await fs.writeFile(path.join(folder,'pending.json'),JSON.stringify(manifest),{mode:0o600});
  update={state:'ready',message:'新版本 '+manifest.version+' 已准备好，下次启动自动更新',version:manifest.version};
 }catch(error){update={state:'error',message:error.message};}finally{checking=null;}})();return checking;
}
export async function distributionHttp(req,res,url,{setup,canRestart=()=>true}){
 const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
 try{
  const c=await configuration(),p=await prefs();
  if(req.method==='GET'&&url.searchParams.get('host')==='1'){if(!process.env.PULSE_DESKTOP_TOKEN||req.headers['x-pulse-token']!==process.env.PULSE_DESKTOP_TOKEN)return json({error:'无权访问桌面控制'},403);return json({restart:restartRequested});}
  if(req.method==='GET')return json({version:c.version,statistics:p.statistics,autoUpdate:p.autoUpdate,update,platform:process.platform,releaseNotice:await releaseNotice(),setup:process.platform==='darwin'?{running:false,available:false}:await setup.status()});
  if(req.method!=='POST'||req.headers.origin!==`http://${req.headers.host}`)return json({error:'请求来源无效'},403);
  let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>4096)throw Error('请求过大');}const input=JSON.parse(body);
  if(input.action==='preferences'){if(typeof input.statistics==='boolean')p.statistics=input.statistics;if(typeof input.autoUpdate==='boolean')p.autoUpdate=input.autoUpdate;await save();}
  else if(input.action==='check'){check();}
  else if(input.action==='ack-release'){p.acknowledgedVersion=c.version;await save();}
  else if(input.action==='restart'){
   if(!process.env.PULSE_PARENT_PID||!process.env.PULSE_DESKTOP_TOKEN)throw Error('请从 EXE 桌面程序使用立即更新；也可以退出后重新打开。');
   if(!canRestart())throw Error('后台正在处理任务，请完成或停止任务后再更新。');
   if(!await validatedPending())throw Error('没有可安装的已验证更新，请先检查更新。');restartRequested=true;
  }
  else if(input.action==='setup'){
   if(process.platform!=='win32')throw Error('macOS 公开版暂未提供微信连接');
   await (setup.running?setup.stopMonitor():setup.startMonitor());
  }
  else if(input.action==='usage'){
   if(p.statistics&&['hardware','api','mailbox','office','wechat','meetings','news','vault'].includes(input.module)){
    await save();await fetch(c.origin+'/api/usage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({consent:true,installation:p.installation,module:input.module,events:1}),signal:AbortSignal.timeout(5000)}).catch(()=>{});
   }
  }else throw Error('操作不存在');
  json({ok:true,update});
 }catch(error){json({error:error.message},400);}
}
export async function validatedPending(){
 const c=await configuration(),folder=path.join(directory(),'updates');let m;try{m=JSON.parse(await fs.readFile(path.join(folder,'pending.json'),'utf8'));}catch{return false;}
 if(!validManifest(m,c.publicKey,c.origin)||!newer(m.version,c.version))return false;
 const file=path.join(folder,m.sha256+'.exe'),hash=createHash('sha256');
 const {createReadStream}=await import('node:fs');let size=0;for await(const b of createReadStream(file)){size+=b.length;hash.update(b);}
 if(size!==m.size||hash.digest('hex')!==m.sha256)return false;
 return {file,manifest:m};
}
export async function applyPending(){
 const pending=await validatedPending();if(!pending)return false;
 const child=spawn(pending.file,[],{detached:true,windowsHide:true,stdio:'ignore',env:process.env});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();return true;
}
if(process.argv.includes('--restart-after')){
 const parent=Number(process.argv[process.argv.indexOf('--restart-after')+1]);let gone=false;
 if(Number.isSafeInteger(parent)&&parent>0){for(let n=0;n<200;n++){try{process.kill(parent,0);}catch{gone=true;break;}await new Promise(r=>setTimeout(r,100));}}
 if(gone){try{process.exitCode=await applyPending()?0:1;}catch{process.exitCode=1;}}else process.exitCode=1;
}
else if(process.argv.includes('--apply-update')){try{process.exitCode=await applyPending()?10:0;}catch{process.exitCode=0;}}
else if(!process.env.JEF_DISTRIBUTION_TEST&&path.basename(process.argv[1]||'')==='server.mjs'){const initial=setTimeout(async()=>{if(process.platform!=='darwin'&&(await prefs()).autoUpdate)check();},30000);initial.unref();const timer=setInterval(async()=>{if(process.platform!=='darwin'&&(await prefs()).autoUpdate)check();},6*3600000);timer.unref();}

const macReleases='https://github.com/JEFLEE-Studio/JEF-Assistant/releases';
async function checkMacRelease(version){
 const r=await fetch('https://api.github.com/repos/JEFLEE-Studio/JEF-Assistant/releases?per_page=20',{signal:AbortSignal.timeout(15000),headers:{Accept:'application/vnd.github+json'}});
 if(!r.ok)throw Error('暂时无法连接 GitHub，请稍后再试。');
 const releases=await r.json(),asset='-macos-'+process.arch+'.zip';
 const available=releases.find(x=>!x.draft&&/^v[0-9]+[.][0-9]+[.][0-9]+$/.test(x.tag_name)&&x.assets?.some(a=>a.name.endsWith(asset))&&newer(x.tag_name.slice(1),version));
 update=available?{state:'available',message:'发现 '+available.tag_name+'，请从 GitHub 下载并替换应用。',releaseUrl:macReleases+'/tag/'+available.tag_name}:{state:'current',message:'当前没有新的 macOS 公开版本。',releaseUrl:macReleases};
}
