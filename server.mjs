import http from 'node:http';
import {collectMacHardware} from './src/macos-system.mjs';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { cpuUsage, networkRates, cleanNumber, batteryHealth } from './src/metrics.mjs';
import {CoolstartClient,encryptedSessionStore} from './src/coolstart.mjs';
import {OfficeService} from './src/office.mjs';
import {WeFlowReader} from './src/wechat-reader.mjs';
import {WechatService} from './src/wechat.mjs';
import {EncryptedWechatData} from './src/wechat-storage.mjs';
import {MeetingService} from './src/meetings.mjs';
import {tabVersions,tabConnections} from './src/tab-updates.mjs';
import {createMetricsRefresh,createWeatherLookup} from './src/live-refresh.mjs';
import {NewsService} from './src/news.mjs';
import {FeatureUsage} from './src/feature-usage.mjs';
import {analyzeWechat} from './src/wechat-analysis.mjs';
import {summarizeMeeting} from './src/meeting-analysis.mjs';
import {privateVaultHttp} from './src/private-vault-http.mjs';
import {WechatSetup} from './src/wechat-setup-web.mjs';
import {PrivateVault} from './src/private-vault.mjs';
import {VaultSessionMonitor} from './src/vault-session-monitor.mjs';

import {distributionHttp} from './distribution-runtime.mjs';
const root = path.dirname(fileURLToPath(import.meta.url));
const dataRoot = process.env.PULSE_DATA_DIR ? path.resolve(process.env.PULSE_DATA_DIR) : process.platform==='darwin' ? path.join(os.homedir(),'Library','Application Support','JEF Assistant') : root;
process.env.PULSE_DATA_DIR=dataRoot;
if(process.platform==='darwin')process.umask(0o077);
fs.mkdirSync(dataRoot,{recursive:true,mode:0o700});
// Child processes and libraries inherit a project-owned temporary directory.
// Keep the cleaner's original system-temp scope separate from our own files.
const systemTemp=os.tmpdir(),localTemp=path.join(dataRoot,'.jef-assistant','temp');
fs.mkdirSync(localTemp,{recursive:true});
for(const key of ['TEMP','TMP','TMPDIR'])process.env[key]=localTemp;
const privateVault=new PrivateVault({directory:dataRoot});
const vaultMonitor=new VaultSessionMonitor({vault:privateVault,root});
const vaultSweep=setInterval(()=>privateVault.sweep(),1000);vaultSweep.unref();
const featureUsage=new FeatureUsage({directory:dataRoot});
const coolstart=new CoolstartClient({store:encryptedSessionStore(dataRoot),loginStore:encryptedSessionStore(dataRoot,'.pulse-coolstart-login.encrypted')});

const office=new OfficeService({directory:dataRoot,store:encryptedSessionStore(dataRoot,'.pulse-office.encrypted'),...(process.env.JEF_AUTOMATIC_TASK_START_AT?{automaticTaskStartAt:Number(process.env.JEF_AUTOMATIC_TASK_START_AT)}:{})});
const wechatReader=new WeFlowReader({root,directory:dataRoot,store:encryptedSessionStore(dataRoot,'.pulse-wechat-reader.encrypted')});
const setup=new WechatSetup({root,directory:dataRoot});
const wechat=new WechatService({reader:wechatReader,office,analyzer:options=>analyzeWechat({...options,fetcher:featureUsage.wrap('wechat')}),dataStore:new EncryptedWechatData({directory:dataRoot,keyStore:encryptedSessionStore(dataRoot,'.pulse-wechat-data-key.encrypted')}),modelStore:encryptedSessionStore(dataRoot,'.pulse-wechat-model.encrypted')});
const meetingsStore=new EncryptedWechatData({directory:dataRoot,keyStore:encryptedSessionStore(dataRoot,'.pulse-meetings-data-key.encrypted')});
meetingsStore.filename=path.join(dataRoot,'.jef-meetings','data.encrypted');
const meetings=new MeetingService({root,directory:dataRoot,store:meetingsStore,office,summarizer:options=>summarizeMeeting({...options,fetcher:featureUsage.wrap('meetings')}),modelStore:{load:async()=>{await wechat.load();return {...wechat.model};}}});
const news=new NewsService({directory:dataRoot,monitor:process.env.JEF_NEWS_MONITOR!=='0'});

const epaper={needsMetrics:()=>false,settings:{}};
const port = Number(process.env.PULSE_PORT || 4783);
const clients = new Set();
let previousCpu = os.cpus(), previousNetwork = null, hardware = {}, sampledAt = null;
let collector, retryTimer, closing = false;
let networkHelper;
let idleTimer, mode='eco', lastTick=0;
const history = [];
const state = { version: 1, mode:'eco', host: os.hostname(), platform: os.platform(), cpu: {}, memory: {}, network: { download: null, upload: null }, hardware: {}, collector: { status: 'idle' } };

function startCollector() {
  if(collector || closing) return;
  if(process.platform==='darwin'){
    state.collector={status:'starting'};
    let running=true,timeout;
    const sample=async()=>{
      try{
        const data=await collectMacHardware();
        if(!running)return;
        hardware=data;
        sampledAt=Date.now();
        state.network=networkRates(data.network,previousNetwork);
        previousNetwork=data.network;
        state.collector={status:'live'};
      }catch{
        if(running)state.collector={status:'error',message:'macOS 采样暂不可用'};
      }finally{
        if(running)timeout=setTimeout(sample,mode==='eco'?2000:1000);
      }
    };
    collector={kill(){running=false;clearTimeout(timeout);}};
    sample();
    return;
  }
  if (process.platform !== 'win32') { state.collector = {status:'unsupported'}; return; }
  state.collector={status:'starting'};
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'collector.ps1'),'-RankingSeconds',mode==='eco' ? '10' : '3','-LogicalCount',String(os.cpus().length)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  collector=child;
  readline.createInterface({ input: child.stdout }).on('line', line => {
    if(collector!==child)return;
    try {
      const data = JSON.parse(line.replace(/^\uFEFF/, ''));
      if (data.error) { state.collector = {status:'error', message:data.error}; return; }
      if(data.battery)data.battery.healthPercent=batteryHealth(data.battery);
      hardware = data;
      sampledAt = Date.now();
      state.network = networkRates(data.network, previousNetwork);
      previousNetwork = data.network;
      state.collector = {status:'live'};
    } catch { /* Ignore non-JSON diagnostic lines. */ }
  });
  child.stderr.on('data', () => {});
  child.on('error', err => { state.collector = {status:'error', message:err.message}; });
  child.on('exit', () => {
    if (closing || collector!==child) return;
    collector=null;
    state.collector = {status:'reconnecting'};
    previousNetwork = null;
    if(clients.size)retryTimer = setTimeout(startCollector, 5000);
  });
}
function stopCollector(){clearTimeout(retryTimer);const child=collector;collector=null;child?.kill();previousNetwork=null;sampledAt=null;state.collector={status:'idle'};state.network={download:null,upload:null};}
function startNetwork(){
  if(networkHelper || mode!=='detail' || process.platform!=='win32')return;
  try{fs.unlinkSync(path.join(dataRoot,'.pulse-network.stop'));}catch{}
  const portableHelper=path.join(root,'Pulse.Network.exe');
  if(fs.existsSync(portableHelper)) {
    state.appNetwork={status:'starting',apps:[]};
    networkHelper=spawn(portableHelper,[String(process.pid),dataRoot],{windowsHide:true,stdio:['ignore','ignore','pipe']});
    networkHelper.stderr.on('data',()=>{});
    networkHelper.on('error',err=>{state.appNetwork={status:'error',message:err.message,apps:[]};networkHelper=null;});
    return;
  }
  const bundledPS=path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe');
  const shell=fs.existsSync(bundledPS) ? bundledPS : 'pwsh.exe';
  state.appNetwork={status:'starting',apps:[]};
  networkHelper=spawn(shell,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'network-apps.ps1'),'-ParentPid',String(process.pid)],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  networkHelper.stderr.on('data',()=>{});
  networkHelper.on('error',err=>{state.appNetwork={status:'error',message:err.message,apps:[]};networkHelper=null;});
}
async function stopNetwork(){
  const child=networkHelper;networkHelper=null;
  if(!child || child.exitCode!==null)return;
  fs.writeFileSync(path.join(dataRoot,'.pulse-network.stop'),'stop');
  await new Promise(resolve=>{const timeout=setTimeout(()=>{child.kill();resolve();},4000);child.once('exit',()=>{clearTimeout(timeout);resolve();});});
}
function scheduleIdle(){clearTimeout(idleTimer);if(!clients.size&&!epaper.needsMetrics())idleTimer=setTimeout(()=>{if(!clients.size&&!epaper.needsMetrics()){stopCollector();stopNetwork();}},10000);}

function tick({force=false}={}) {
  const epaperActive=epaper.needsMetrics();
  if(epaperActive&&!collector)startCollector();
  const minimum=epaperActive&&epaper.settings.refreshHz>=1?500:mode==='eco'?2000:1000;
  if(!force&&lastTick && (clients.size===0&&!epaperActive || Date.now()-lastTick<minimum))return;
  lastTick=Date.now();state.mode=mode;
  const cpus = os.cpus();
  const usage = cpuUsage(cpus, previousCpu);
  previousCpu = cpus;
  const total = os.totalmem(), used = total - os.freemem();
  state.timestamp = Date.now();
  state.uptime = os.uptime();
  state.cpu = {...usage, model: cpus[0]?.model || 'CPU', threads:cpus.length, frequency:cpus[0]?.speed || null};
  state.memory = {total, used, percent:used / total * 100};
  state.hardware = hardware;
  if(mode==='eco')state.appNetwork={status:'eco',apps:[]};
  else if(process.platform==='darwin')state.appNetwork={status:'unsupported',apps:[]};
  else try {
    const appNetwork = JSON.parse(fs.readFileSync(path.join(dataRoot,'.network-apps.json'),'utf8').replace(/^\uFEFF/,''));
    state.appNetwork = appNetwork.status!=='live' || Date.now()-appNetwork.timestamp<10000 ? appNetwork : {status:'stale', apps:[]};
  } catch { state.appNetwork ||= {status:'starting',apps:[]}; }
  state.collector.sampledAt = sampledAt;
  if (sampledAt && Date.now() - sampledAt > 15000) {
    state.collector.status = 'stale';
    state.network = {...state.network, download:null, upload:null};
  }
  const point = {time:state.timestamp, cpu:usage.percent, memory:state.memory.percent, gpu:state.collector.status === 'live' ? cleanNumber(hardware.gpu?.usage) : null, download:state.network.download, upload:state.network.upload};
  history.push(point);
  if (history.length > 300) history.shift();
  const event = `data: ${JSON.stringify(state)}\n\n`;
  for (const client of clients) { if (client.writableLength > 1024 * 256) { client.destroy(); clients.delete(client); } else client.write(event); }
}

const refreshMetrics=createMetricsRefresh({
  getSnapshot:()=>state,
  getSample:()=>({sampledAt,rankingAt:hardware.sampling?.rankingAt,status:state.collector.status}),
  start:()=>{clearTimeout(idleTimer);startCollector();startNetwork();},
  finish:()=>{tick({force:true});scheduleIdle();}
});
async function fetchJSON(url) {
  const response = await fetch(url, {signal:AbortSignal.timeout(12000), headers:{'User-Agent':'PulseLocalDashboard/1.0'}});
  if (!response.ok) throw new Error(`天气服务暂不可用（${response.status}）`);
  return response.json();
}
const weather=createWeatherLookup({
  fetchForecast:async(latitude,longitude)=>{
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({latitude, longitude, current:'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m', daily:'weather_code,temperature_2m_max,temperature_2m_min,temperature_2m_mean,relative_humidity_2m_mean,precipitation_probability_max', timezone:'auto', forecast_days:'5'});
    return fetchJSON(url);
  }
});

const staticFiles = {'/':'index.html', '/app.js':'app.js','/cloud.js':'cloud.js','/office.js':'office.js','/mailbox.js':'mailbox.js','/wechat.js':'wechat.js','/meetings.js':'meetings.js','/updates.js':'updates.js','/feature-usage.js':'feature-usage.js','/news.js':'news.js','/news.css':'news.css', '/styles.css':'styles.css','/cloud.css':'cloud.css','/office.css':'office.css','/mailbox.css':'mailbox.css','/wechat.css':'wechat.css','/meetings.css':'meetings.css','/layout.css':'layout.css','/favicon.ico':'../assets/pulse.ico','/pulse-icon.png':'../assets/pulse.png'};
const mime = {'.json':'application/json; charset=utf-8','.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8','.ico':'image/x-icon','.png':'image/png'};
for(const name of ['photo-album.js','photo-album.css','plaud-archive.js','manual.html','manual.js','manual.css','manual-data.js','manual-links.js','manual-links.css','wechat-duplicates.js','wechat-duplicates.css','navigation.js','open-tools.js','open-tools.css','optimizer-uninstall.js','optimizer.js','optimizer.css','page-transitions.js','page-transitions.css','companion.js','companion-core.js','companion-art.js','companion.css','assistant-tools.js','assistant-time.js','assistant-documents.js','assistant-brief.js','assistant-alerts.js','global-preferences.js','global-settings.js','global-settings.css','release-info.json','vault-links.js','vault-note-document.js','vault-note-format.js','vault-images.js','meeting-content.js','vault-draft-client.js','private-vault.js','private-vault.css','private-tools.js','private-tools.css','vault-file.js','vault-transfer.js','vault-version.js','vault-version.js','esp32.js','esp32.css','esp32-profile.js','epaper.js','epaper.css','epaper-image.js','epaper-image-editor.js','epaper-tags.js','epaper-tags.css'])staticFiles['/'+name]=name;
for(const name of ['usb-flash.js','usb-flash.css'])staticFiles['/'+name]='../packaging/motor-test/app/public/'+name;
staticFiles['/motor-manual.html']='motor-manual.html';
for(const name of ['hardware','account','mailbox','office','wechat','meetings','news','vault','openTools','epaper','search','time','documents','brief','alerts','pet','settings','optimizer','duplicates','uninstall','album','privateTools']){
  staticFiles['/manual-assets/'+name+'.png']='manual-assets/'+name+'.png';
}
for(const name of ['distribution-client.js'])staticFiles['/'+name]=name;
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (!['127.0.0.1','localhost','[::1]'].includes((req.headers.host || '').replace(/:\d+$/, ''))) { res.writeHead(403).end(); return; }
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) { res.writeHead(403).end(); return; }
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const json = (data, status = 200) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(data)); };

  if(/^\/api\/(open-tools|optimizer|wechat-duplicates|assistant|esp32|epaper|epaper-tags|flash)(?:\/|$)/.test(url.pathname)||
     /^\/api\/private-vault\/(tools|album)(?:\/|$)/.test(url.pathname)){
    json({error:'此公开版本不提供该功能'},404);return;
  }
  if(url.pathname==='/api/distribution'){
    await distributionHttp(req,res,url,{setup,canRestart:()=>!closing&&!meetings.job&&!meetings.uploads?.size&&!office.filingInflight&&!office.workInflight});
    return;
  }
  if(url.pathname.startsWith('/api/private-vault')){await privateVaultHttp(req,res,url,privateVault,{start:()=>vaultMonitor.start()});return;}
  if(url.pathname==='/api/news'||url.pathname.startsWith('/api/news/')){
    try{
      if(req.method==='GET'&&url.pathname==='/api/news'){json(await news.snapshot());return;}
      if(req.method!=='POST'){json({error:'不支持的新闻操作'},405);return;}
      if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
      if(url.pathname!=='/api/news/action'){json({error:'新闻入口不存在'},404);return;}
      let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>16384){json({error:'新闻设置内容过大'},413);return;}}
      let input;try{input=JSON.parse(body);}catch{json({error:'新闻设置格式无效'},400);return;}
      json(await news.action(input));
    }catch(error){json({error:typeof error?.message==='string'&&/^[\u4e00-\u9fff]/.test(error.message)?error.message:'新闻暂时未能更新，请稍后重试'},400);}
    return;
  }
  if(url.pathname==='/api/meetings'||url.pathname.startsWith('/api/meetings/')){
    const safeMeetingError=error=>typeof error?.message==='string'&&/^[\u4e00-\u9fff]/.test(error.message)?error.message:'会议操作暂时未完成，原有记录已保留';
    const meetingFilename=name=>encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
    try{
      if(req.method==='POST'){
        if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
        if(url.pathname==='/api/meetings/audio'){json({meeting:await meetings.upload(url.searchParams.get('id'),req,req.headers['content-type']||'')});return;}
        if(url.pathname!=='/api/meetings/action'){json({error:'Not found'},404);return;}
        const chunks=[];let bytes=0;
        for await(const chunk of req){bytes+=chunk.length;if(bytes>10*1024*1024){json({error:'会议内容超过单次保存限制'},413);return;}chunks.push(chunk);}
        let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{json({error:'无效请求'},400);return;}
        if(!input||typeof input!=='object'||Array.isArray(input)){json({error:'无效请求'},400);return;}
        json(await meetings.action(input));return;
      }
      if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405).end();return;}
      if(url.pathname==='/api/meetings'){json(await meetings.snapshot());return;}
      if(url.pathname==='/api/meetings/item'){json({meeting:await meetings.item(url.searchParams.get('id'))});return;}
      if(url.pathname==='/api/meetings/export'){
        const result=await meetings.export(url.searchParams.get('id'),url.searchParams.get('format')||'md',url.searchParams.get('section')||'all');
        res.writeHead(200,{'Content-Type':result.type||'text/plain; charset=utf-8','Content-Disposition':"attachment; filename=meeting-notes.txt; filename*=UTF-8''"+meetingFilename(result.name),'Cache-Control':'no-store'});res.end(result.text);return;
      }
      if(url.pathname==='/api/meetings/audio-export'){
        const audio=await meetings.exportAudio(url.searchParams.get('id'),url.searchParams.get('format')||'original');let cleaned=false;const cleanup=()=>{if(cleaned)return;cleaned=true;audio.cleanup().catch(()=>{});};
        res.once('close',cleanup);res.once('finish',cleanup);if(res.destroyed){cleanup();return;}
        res.writeHead(200,{'Content-Type':audio.mime,'Content-Length':audio.size,'Content-Disposition':"attachment; filename=recording; filename*=UTF-8''"+meetingFilename(audio.name),'Cache-Control':'no-store'});const stream=fs.createReadStream(audio.filename);stream.once('error',()=>res.destroy());res.once('close',()=>stream.destroy());stream.pipe(res);return;
      }
      if(url.pathname==='/api/meetings/audio'){
        const audio=await (url.searchParams.get('playback')==='1'?meetings.playback(url.searchParams.get('id')):meetings.audio(url.searchParams.get('id')));let start=0,end=audio.size-1,status=200;
        if(req.headers.range){
          const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          if(!match||!audio.size||(!match[1]&&!match[2])){res.writeHead(416,{'Content-Range':`bytes */${audio.size}`}).end();return;}
          if(!match[1]){start=Math.max(0,audio.size-Number(match[2]));}
          else{start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));}
          if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=audio.size){res.writeHead(416,{'Content-Range':`bytes */${audio.size}`}).end();return;}
          status=206;
        }
        const headers={'Content-Type':audio.mime,'Content-Length':Math.max(0,end-start+1),'Accept-Ranges':'bytes','Cache-Control':'no-store','Content-Disposition':(url.searchParams.get('download')==='1'?"attachment":"inline")+"; filename=recording; filename*=UTF-8''"+meetingFilename(audio.name)};
        if(status===206)headers['Content-Range']=`bytes ${start}-${end}/${audio.size}`;
        res.writeHead(status,headers);if(req.method==='HEAD'||!audio.size){res.end();return;}
        const stream=fs.createReadStream(audio.filename,{start,end});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);return;
      }
      json({error:'Not found'},404);
    }catch(error){if(res.headersSent)res.destroy();else json({error:safeMeetingError(error)},400);}return;
  }
  if(req.method==='GET'&&url.pathname==='/api/wechat'){
    try{json(await wechat.snapshot());}catch{json({error:'微信本机资料暂时无法读取，原资料已保留'},503);}return;
  }
  if(req.method==='POST'&&url.pathname==='/api/wechat/action'){
    if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
    try{
      const chunks=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>512*1024){json({error:'请求过大'},413);return;}chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{json({error:'无效请求'},400);return;}
      if(!input||typeof input!=='object'||Array.isArray(input)){json({error:'无效请求'},400);return;}
      json(await wechat.action(input));
    }catch(error){json({error:/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'微信操作暂时未完成，请稍后重试'},400);}return;
  }
  if(req.method==='POST'&&url.pathname==='/api/mailbox/action'){
    if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
    try{
      const chunks=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>32000){json({error:'请求过大'},413);return;}chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{json({error:'无效请求'},400);return;}
      if(!input||typeof input!=='object'||Array.isArray(input)){json({error:'无效请求'},400);return;}
      json(await office.mailboxAction(input));
    }catch(error){json({error:/^[\u4e00-\u9fff]/.test(error.message||'') ? error.message : '邮件整理暂时未完成，请稍后重试'},400);}return;
  }
  if(req.method==='GET'&&url.pathname.startsWith('/api/mailbox')){
    try{
      if(url.pathname==='/api/mailbox')json(await office.mailboxView(Object.fromEntries(url.searchParams)));
      else if(url.pathname==='/api/mailbox/body')json(await office.mailBody(url.searchParams.get('id'),url.searchParams.get('folder')||undefined));
      else if(url.pathname==='/api/mailbox/attachment'){
        const {buffer,name}=await office.mailAttachment(url.searchParams.get('id'),url.searchParams.get('part'),url.searchParams.get('folder')||undefined);
        const encoded=encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename="attachment"; filename*=UTF-8''${encoded}`,'Content-Length':buffer.length,'Cache-Control':'no-store'});res.end(buffer);
      }else if(url.pathname==='/api/mailbox/invoices.csv'){
        const csv=await office.invoiceCsv(url.searchParams.get('month')||'',url.searchParams.get('folder')||'INBOX');res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="JEF-invoices.csv"','Cache-Control':'no-store'});res.end(csv);
      }else json({error:'Not found'},404);
    }catch(error){json({error:/^[\u4e00-\u9fff]/.test(error.message||'') ? error.message : '邮件内容暂时未能读取，请稍后重试'},400);}return;
  }
  if(req.method==='POST' && url.pathname.startsWith('/api/office/')){
    if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
    const operation=url.pathname.slice('/api/office/'.length);
    if(!['todo','document','planner','connect','disconnect','sync'].includes(operation)){json({error:'Not found'},404);return;}
    try{
      const chunks=[];let bytes=0;
      for await(const chunk of req){bytes+=chunk.length;if(bytes>32000){json({error:'请求过大'},413);return;}chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{json({error:'无效请求'},400);return;}
      if(!input||typeof input!=='object'||Array.isArray(input)){json({error:'无效请求'},400);return;}
      if(operation==='sync')json(await office.sync(input));
      else json(await (operation==='disconnect' ? office.disconnect(input.provider) : office[operation](input)));
    }catch(error){json({error:error.message||'办公数据暂时无法更新'},400);}
    return;
  }
  if(req.method==='POST' && url.pathname.startsWith('/api/coolstart/')){
    if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
    const operation=url.pathname.slice('/api/coolstart/'.length);
    if(!['login','token','verify','disconnect','refresh'].includes(operation)){json({error:'Not found'},404);return;}
    const chunks=[];let bytes=0;
    try{
      for await(const chunk of req){bytes+=chunk.length;if(bytes>32000){json({error:'请求过大'},413);return;}chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{json({error:'无效请求'},400);return;}
      if(!input || typeof input!=='object'){json({error:'无效请求'},400);return;}
      const result=operation==='refresh' ? await coolstart.summary({force:true}) : operation==='verify' ? await coolstart.verify(input.code) : operation==='disconnect' ? await coolstart.disconnect() : await coolstart[operation](input);
      json(result);
    }catch(error){json({error:error.message||'暂时无法连接账户'},400);}
    return;
  }
  if(req.method==='POST' && url.pathname==='/api/desktop/shutdown'){
    if(!process.env.PULSE_DESKTOP_TOKEN || req.headers['x-pulse-token']!==process.env.PULSE_DESKTOP_TOKEN){json({error:'Forbidden'},403);return;}
    json({ok:true});setTimeout(shutdown,50);return;
  }
  if(req.method==='POST' && url.pathname==='/api/mode'){
    if(req.headers.origin!==`http://${req.headers.host}`){json({error:'Origin required'},403);return;}
    let body='';for await(const chunk of req){body+=chunk;if(body.length>128){json({error:'请求过大'},413);return;}}
    let requested;try{requested=JSON.parse(body).mode;}catch{json({error:'无效请求'},400);return;}
    if(!['eco','detail'].includes(requested)){json({error:'无效模式'},400);return;}
    if(requested!==mode){mode=requested;state.mode=mode;stopCollector();await stopNetwork();if(clients.size){startCollector();startNetwork();}}
    json({mode});return;
  }
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  if (url.pathname === '/api/events') {
    if (clients.size >= 12) { json({error:'已达到连接数量上限'},429); return; }
    res.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    clients.add(res);
    clearTimeout(idleTimer);startCollector();startNetwork();
    req.on('close', () => {clients.delete(res);scheduleIdle();});

  } else if (url.pathname === '/api/desktop/activity') {
    json({tasks:[...(meetings.job?['录音处理']:[]),...(office.filingInflight||office.workInflight?['邮件整理']:[])]});
  } else if (url.pathname === '/api/coolstart') json(await coolstart.summary());
  else if (url.pathname === '/api/office') {try{json(await office.snapshot());}catch(error){json({error:error.message},503);}}
  else if (url.pathname === '/api/updates') {
    await Promise.allSettled([office.load(),wechat.load(),meetings.load(),coolstart.load()]);
    featureUsage.reconcile(coolstart).catch(()=>{});
    json({...tabVersions({coolstart,office,wechat,meetings}),news:news.version(),privateSetup:{running:setup.running},usage:await featureUsage.snapshot(),connections:tabConnections({coolstart,office,wechat,metrics:state})});
  }
  else if (url.pathname === '/api/metrics') json(url.searchParams.get('refresh')==='1'?await refreshMetrics():state);
  else if (url.pathname === '/api/history') json(history);
  else if (url.pathname === '/api/weather') {
    const latText = url.searchParams.get('lat'), lonText = url.searchParams.get('lon');
    const lat = Number(latText), lon = Number(lonText);
    if (latText === null || lonText === null || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { json({error:'城市坐标无效'},400); return; }
    try { json(await weather(lat,lon,{force:url.searchParams.get('refresh')==='1'})); } catch (err) { json({error:err.message},503); }
  } else if (url.pathname === '/api/cities') {
    const q = (url.searchParams.get('q') || '').trim().slice(0,80);
    if (q.length < 2) { json({results:[]}); return; }
    try { json(await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({name:q,count:'6',language:'zh',format:'json'})}`)); } catch (err) { json({error:err.message},503); }
  } else if (staticFiles[url.pathname] && fs.existsSync(path.join(root,'public',staticFiles[url.pathname]))) {
    const filename=url.pathname==='/manual.html'&&url.searchParams.get('page')==='esp32'
      ? 'motor-manual.html' : staticFiles[url.pathname];
    res.writeHead(200, {'Content-Type':mime[path.extname(filename)], 'Cache-Control':'no-cache'});
    fs.createReadStream(path.join(root,'public',filename)).pipe(res);
  } else if (url.pathname === '/favicon.ico') res.writeHead(204).end();
  else res.writeHead(404).end('Not found');
});

server.on('error', err => { console.error(`JEF assistant 启动失败：${err.message}`); process.exitCode = 1; shutdown(); });
server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(dataRoot,'.pulse.pid'),String(process.pid));
  console.log(`JEF assistant 已启动：http://127.0.0.1:${port}（默认省资源模式）`);

  office.load().catch(()=>{});
  wechat.load().catch(()=>{});
  coolstart.load().catch(()=>{});
  news.start().catch(()=>{});
  featureUsage.load().catch(()=>{});
});
tick();
const timer = setInterval(tick,250);
const parentTimer=process.env.PULSE_PARENT_PID ? setInterval(()=>{try{process.kill(Number(process.env.PULSE_PARENT_PID),0);}catch{shutdown();}},2000) : null;

function shutdown(){
 if(closing)return;closing=true;
 setup.stopMonitor().catch(()=>{});vaultMonitor.stop();privateVault.lock();
 clearInterval(vaultSweep);clearInterval(timer);clearInterval(parentTimer);clearTimeout(idleTimer);
 stopCollector();stopNetwork();news.stop();featureUsage.stop();featureUsage.flush().catch(()=>{});
 office.stop();wechat.stop().catch(()=>{});meetings.stop().catch(()=>{});
 for(const client of clients)client.end();
 server.close();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

