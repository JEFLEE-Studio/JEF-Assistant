const $ = id => document.getElementById(id);
const valid = n => typeof n === 'number' && Number.isFinite(n);
const fixed = (n, places = 1) => valid(n) ? n.toFixed(places) : '--';
const GiB = 1024 ** 3;
const divided = (value, by) => valid(value) ? value/by : null;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readStorage = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const saveStorage = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
let lastState = null, points = [], diskPoints = [], range = 60, online = false, lastReceived = 0, toastTimer;
let paused=window.jefPreferences?.get().autoRefresh===false, powerMode='eco', events,activeView='hardware';
document.body.classList.add('eco');document.body.classList.toggle('paused',paused);$('pauseButton').textContent=paused?'继续':'暂停';
let currentCity = readStorage('pulse.city', {name:'上海',latitude:31.2304,longitude:121.4737,isDefault:true});
if (!valid(currentCity.latitude) || !valid(currentCity.longitude) || typeof currentCity.name !== 'string') currentCity = {name:'上海',latitude:31.2304,longitude:121.4737,isDefault:true};
let weatherRequest = 0;
document.documentElement.dataset.theme = window.jefPreferences?.resolvedTheme()||(readStorage('pulse.theme','dark') === 'light' ? 'light' : 'dark');

function setText(id, value) { const e=$(id); if (e.textContent !== String(value)) e.textContent=value; }
function unitHTML(n, unit, places = 1) { return `${fixed(n,places)}<small> ${unit}</small>`; }
function speed(n) {
  if (!valid(n)) return {value:'--',unit:'KB/s',number:null};
  if (n >= 1024 ** 3) return {value:fixed(n / 1024 ** 3,2),unit:'GB/s',number:n / 1024 ** 3};
  if (n >= 1024 ** 2) return {value:fixed(n / 1024 ** 2,2),unit:'MB/s',number:n / 1024 ** 2};
  return {value:fixed(n / 1024,1),unit:'KB/s',number:n / 1024};
}
function bytes(n) {
  if (!valid(n)) return '--';
  if (n >= GiB) return `${fixed(n / GiB,1)} GB`;
  return `${fixed(n / 1024 ** 2,1)} MB`;
}
function toast(message) { $('toast').textContent=message; $('toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('toast').classList.remove('visible'),5000); }
const clockFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}),dateFormatter=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'long',day:'numeric',weekday:'long'});
function clockTick() {
  const date=new Date(),p=window.jefPreferences?.get()||{},parts=Object.fromEntries(clockFormatter.formatToParts(date).map(x=>[x.type,x.value])),hour=Number(parts.hour),twelve=p.clockFormat==='12',hours=twelve?String(hour%12||12).padStart(2,'0'):parts.hour;
  $('clock').innerHTML=`${hours}:${parts.minute}${p.clockSeconds===false?'':`<span>:${parts.second}</span>`}${twelve?`<span class="clock-period">${hour<12?'AM':'PM'}</span>`:''}`;
  setText('date',dateFormatter.format(date));
}
clockTick(); setInterval(clockTick,1000);

// Animate only changing numeric labels; disable interpolation for reduced motion.
const animated = new Map();
let animationFrame = 0;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function number(id, value, places = 1, unit = '') {
  const node=$(id);
  if (!valid(value)) { animated.delete(id); node.innerHTML=unit ? `--<small> ${esc(unit)}</small>` : '--'; return; }
  const old=animated.get(id);
  if (old && old.target === value) return;
  const from=old?.current ?? value;
  animated.set(id,{from,current:from,target:value,start:performance.now(),places,unit});
  if (!animationFrame) animationFrame=requestAnimationFrame(animateNumbers);
}
function animateNumbers(now) {
  let moving=false;
  for (const [id,n] of animated) {
    const t=(reducedMotion.matches||document.documentElement.dataset.motion==='reduce') || powerMode==='eco' ? 1 : Math.min(1,(now-n.start)/450);
    n.current=n.from+(n.target-n.from)*(1-(1-t)**3);
    $(id).innerHTML=`${n.current.toFixed(n.places)}${n.unit ? `<small> ${esc(n.unit)}</small>` : ''}`;
    if (t<1) moving=true;
  }
  animationFrame=moving ? requestAnimationFrame(animateNumbers) : 0;
}
function showGauge(prefix, value) { number(`${prefix}Value`,value,1); $(`${prefix}Gauge`).style.setProperty('--value',valid(value) ? Math.max(0,Math.min(100,value)) : 0); }
function temperature(id, value) {
  setText(id,`${fixed(value,0)} °C`);
  $(id).classList.toggle('sensor-unavailable',!valid(value));
  $(id).classList.toggle('temperature-warning',valid(value) && value>=85);
  $(id).parentElement.title=valid(value) ? '硬件监控传感器读数' : '暂不可读：需要兼容的硬件监控传感器，点击顶部 ⓘ 查看说明';
}

for (let i=0;i<24;i++) $('memoryBlocks').appendChild(document.createElement('i'));
function renderState(data, appendPoint = true) {
  lastState=data;
  if(activeView==='hardware')window.dispatchEvent(new CustomEvent('jef:connection',{detail:{view:'hardware',connected:online&&data.collector?.status==='live'}}));
  powerMode=data.mode || 'eco';document.body.classList.toggle('eco',powerMode==='eco');
  setText('modeButton',powerMode==='eco' ? '切换到性能模式' : '切换到省资源模式');
  setText('rankingInterval',`同名进程合并 · 每 ${powerMode==='eco' ? '10' : '3–4'} 秒更新`);
  const hwLive=online && data.collector?.status === 'live';
  const hw=hwLive ? data.hardware || {} : {};
  const cpu=data.cpu || {}, memory=data.memory || {}, network=hwLive ? data.network || {} : {};
  document.body.classList.toggle('hardware-stale',!hwLive);
  if(activeView==='hardware'){
    $('connection').className=`connection ${hwLive ? 'live' : 'offline'}`;
    $('connection').querySelector('span').textContent=paused?'本机采集已暂停':online ? hwLive ? '本机实时连接' : data.collector?.status === 'starting' ? '硬件采集启动中' : '硬件采集待恢复' : '本机采集已断开';
  }
  setText('deviceLabel',`${data.host || '本地设备'} · 每 ${powerMode==='eco' ? '2' : '1'} 秒更新`);
  showGauge('cpu',online ? cpu.percent : null);
  showGauge('gpu',hw.gpu?.usage);
  setText('cpuThreads',`${cpu.threads || '--'} 线程`);
  setText('cpuModel',cpu.model || '等待处理器信息');$('cpuModel').title=cpu.model || '等待处理器信息';
  setText('cpuFrequency',`${online ? fixed(cpu.frequency/1000,2) : '--'} GHz`);
  $('cpuFrequency').title='操作系统报告的频率，可能为标称值';
  setText('gpuModel',hw.gpu?.name || (hwLive ? '未检测到可读的 GPU' : '等待显卡采样'));$('gpuModel').title=hw.gpu?.name || '等待显卡采样';
  setText('gpuMemory',`${fixed(divided(hw.gpu?.shared,GiB),2)} GB`);
  temperature('cpuTemp',hw.sensors?.cpuTemperature);
  temperature('gpuTemp',hw.gpu?.temperature);
  number('memoryValue',online ? memory.percent : null,1);
  setText('memoryTotal',`${fixed(memory.total/GiB,1)} GB`);
  setText('memoryUsed',online ? bytes(memory.used) : '-- GB');
  setText('memoryFree',online ? bytes(memory.total-memory.used) : '-- GB');
  [...$('memoryBlocks').children].forEach((e,i)=>e.classList.toggle('on',online && i<Math.round(memory.percent/100*24)));
  const down=speed(network.download), up=speed(network.upload);
  number('downloadSummary',down.number,down.unit==='KB/s' ? 1 : 2,down.unit);
  number('uploadSummary',up.number,up.unit==='KB/s' ? 1 : 2,up.unit);
  number('downloadDetail',down.number,down.unit==='KB/s' ? 1 : 2);
  number('uploadDetail',up.number,up.unit==='KB/s' ? 1 : 2);
  setText('downloadUnit',down.unit); setText('uploadUnit',up.unit);
  const adapters=Array.isArray(network.adapters) ? network.adapters : [];
  setText('adapterType',hwLive ? adapters.length ? adapters.some(a=>a.type==='Wireless80211') ? 'Wi-Fi' : '以太网' : '未连接' : '等待采样');
  setText('adapterName',adapters.length ? adapters.map(a=>a.description || a.name).join(' + ') : '未检测到活动的物理网卡');
  const link=adapters.reduce((s,a)=>s+(a.speed || 0),0);
  setText('linkSpeed',link>0 ? `${fixed(link/(link>=1e9 ? 1e9 : 1e6),link>=1e9 ? 2 : 0)} ${link>=1e9 ? 'Gbps' : 'Mbps'}` : '--');
  setText('totalDownload',bytes(network.totalReceived)); setText('totalUpload',bytes(network.totalSent));
  renderBattery(hw.battery,hwLive);
  renderDisks(hw.disks);
  $('diskRead').innerHTML=unitHTML(divided(hw.diskIO?.read,1024**2),'MB/s',2);
  $('diskWrite').innerHTML=unitHTML(divided(hw.diskIO?.write,1024**2),'MB/s',2);
  renderTopApps(hw.topApps,data.appNetwork,hwLive);
  const cores=Array.isArray(cpu.cores) ? cpu.cores : [];
  setText('coresCount',`${cores.length || '--'} 线程`);
  if ($('coreBars').children.length!==cores.length) $('coreBars').innerHTML=cores.map(()=>'<i><b></b></i>').join('');
  [...$('coreBars').children].forEach((bar,i)=>{ const v=online ? cores[i] : 0; bar.firstChild.style.height=`${Math.max(2,v)}%`; bar.firstChild.style.background=v>85 ? 'var(--peach)' : 'var(--mint)'; bar.title=`逻辑处理器 ${i+1}：${online ? fixed(v,1)+'%' : '连接中断'}`; });
  const minutes=Math.floor((data.uptime || 0)/60), hours=Math.floor(minutes/60), days=Math.floor(hours/24);
  $('uptime').innerHTML=online ? `${days ? `${days}<small> 天</small> ` : ''}${hours%24}<small> 时</small> ${minutes%60}<small> 分</small>` : '--<small> 时</small> --<small> 分</small>';
  setText('processCount',valid(hw.processes) ? hw.processes : '--');
  setText('cpuPower',`${fixed(hw.sensors?.cpuPower,1)} W`);
  $('cpuPower').title=valid(hw.sensors?.cpuPower) ? 'CPU Package 硬件传感器' : '暂不可读：需要硬件监控传感器';
  setText('footerStatus',online ? hwLive ? 'JEF assistant · 硬件数据仅在本机处理' : '硬件采集待恢复 · CPU / 内存独立更新' : '本地服务连接中断 · 正在自动重连');
  if (appendPoint && valid(data.timestamp)) {
    const latest=points.at(-1);
    if (!latest || latest.time<data.timestamp) {
      points.push({time:data.timestamp,cpu:cpu.percent,memory:memory.percent,gpu:hw.gpu?.usage,download:network.download ?? null,upload:network.upload ?? null});
      if(points.length>300) points.shift();
      diskPoints.push({time:data.timestamp,read:hw.diskIO?.read ?? null,write:hw.diskIO?.write ?? null});
      if(diskPoints.length>300) diskPoints.shift();
    }
  }
  if ($('infoDialog').open) renderCapabilities();
  drawCharts();
}
const friendlyApps={SLDWORKS:'SOLIDWORKS','Memory Compression':'Windows 内存压缩',Feishu:'飞书',lark:'飞书',chrome:'Google Chrome',msedge:'Microsoft Edge',firefox:'Firefox',Code:'Visual Studio Code',explorer:'Windows 资源管理器',dwm:'桌面窗口管理器',System:'Windows 系统',svchost:'Windows 服务',node:'Node.js',powershell:'Windows PowerShell',pwsh:'PowerShell',msedgewebview2:'Microsoft WebView2',SearchHost:'Windows 搜索',Taskmgr:'任务管理器',WeChat:'微信',Weixin:'微信',QQ:'QQ',OUTLOOK:'Outlook',WINWORD:'Word',EXCEL:'Excel',POWERPNT:'PowerPoint',Codex:'Codex',codex:'Codex',ChatGPT:'ChatGPT'};
const rankingSignatures=new Map();
function renderTopApps(top,network,live){
  const rank=(id,list,type,available)=>{
    const target=$(id), apps=Array.isArray(list) ? list.slice(0,3) : [];
    const signature=JSON.stringify([apps,available,online,paused]);if(rankingSignatures.get(id)===signature)return;rankingSignatures.set(id,signature);
    if(!available){target.innerHTML='<div class="ranking-empty">'+(paused ? '采集已暂停' : online ? '当前采集来源暂不可读' : '连接中断，正在自动重连')+'</div>';return;}
    if(!apps.length){target.innerHTML='<div class="ranking-empty">暂无活动应用<small>有新的资源活动时会自动显示</small></div>';return;}
    target.innerHTML=apps.map((app,i)=>{
      const name=friendlyApps[app.name] || app.name;
      const memoryValue=type==='memory' ? bytes(app.value).split(' ') : null;
      const display=type==='network' ? speed(app.value) : memoryValue ? {value:memoryValue[0],unit:memoryValue[1]} : {value:fixed(app.value,1),unit:'%'};
      const bar=type==='memory' ? app.value/Math.max(1,...apps.map(a=>a.value))*100 : app.value;
      const detail=type==='network' ? `<span>↓ ${speed(app.download).value} ${speed(app.download).unit} · ↑ ${speed(app.upload).value} ${speed(app.upload).unit}</span>` : '';
      return `<div class="app-row" title="${esc(name)} · ${esc(app.name)}${type==='memory' ? ' · 私有工作集，同名进程合计' : ''}"><span class="rank-number">0${i+1}</span><span class="app-avatar">${esc(name.slice(0,2).toUpperCase())}</span><div class="app-info"><span>${esc(name)}</span>${type==='network' ? '<small>上传 + 下载</small>' : `<div class="app-bar"><i style="width:${Math.min(100,Math.max(0,bar))}%"></i></div>`}</div><div class="app-value">${display.value}<small>${display.unit}</small>${detail}</div></div>`;
    }).join('');
  };
  rank('cpuApps',top?.cpu,'cpu',live && top?.cpuAvailable);
  rank('gpuApps',top?.gpu,'gpu',live && top?.gpuAvailable);
  rank('memoryApps',top?.memory,'memory',live && top?.memoryAvailable);
  const netLive=online && network?.status==='live';
  setText('networkAppsStatus',netLive ? network.eventsLost>0 ? '采样有丢失' : 'ETW 实时' : network?.status==='eco' ? '按需开启' : network?.status==='permission' ? '需要权限' : '采集待恢复');
  if(netLive)rank('networkApps',network.apps,'network',true);
  else {
    const eco=network?.status==='eco', signature=JSON.stringify([network?.status,online]);
    if(rankingSignatures.get('networkApps')!==signature){
      rankingSignatures.set('networkApps',signature);
      $('networkApps').innerHTML=`<div class="ranking-empty">${eco ? '网络排行按需开启' : network?.status==='permission' ? '需要管理员权限' : '逐应用网络采集暂不可用'}<small>${eco ? '总网速仍实时更新，按需采集更省资源' : network?.status==='permission' ? '退出后，以管理员身份运行 JEF assistant' : online ? '正在等待 Windows 网络事件采集' : '本地服务断开，正在自动重连'}</small><button type="button" id="networkHelp">${eco ? '开启性能模式' : '查看说明'}</button></div>`;
      $('networkHelp').addEventListener('click',()=>{if(eco)changeMode('detail');else{renderCapabilities();$('infoDialog').showModal();}});
    }
  }
  $('networkAppsStatus').title=network?.message || '来自 Windows ETW 的 TCP/UDP 流量，含本地回环；不等于物理网卡流量之和';
}
function renderBattery(b,hwLive) {
  const exists=Boolean(b), labels={charging:'正在充电',discharging:'正在放电',plugged:'已连接电源',unknown:'状态暂不可读'};
  number('batteryPercent',b?.percent,0);
  setText('batteryStatus',exists ? labels[b.status] || labels.unknown : hwLive ? '未检测到电池' : '等待电池采样');
  $('batteryStatus').style.color=b?.status==='discharging' ? 'var(--peach)' : 'var(--mint)';
  $('batteryVisual').style.setProperty('--battery-fill',`${Math.min(100,b?.percent || 0)*.88}%`);
  $('batteryVisual').style.opacity=exists ? 1 : .3;
  number('batteryPower',b?.power,2,'W');
  number('batteryVoltage',b?.voltage,2,'V');
  number('batteryCurrent',b?.current,2,'A');
  $('batteryCurrent').title='由电池端功率 ÷ 电压推算的电流幅值；方向由充放电状态表示';
  const health=b?.healthPercent;
  number('batteryHealth',health,1,'%');
  const healthNote=valid(health) ? `满充容量 ${fixed(b.fullMWh/1000,2)} Wh ÷ 设计容量 ${fixed(b.designMWh/1000,2)} Wh × 100% = ${fixed(health,1)}%。这是容量健康度，与当前电量不同。` : b?.capacityRelative ? '电池仅报告相对容量，无法可靠计算容量健康度。' : !valid(b?.designMWh) || b.designMWh<=0 ? '电池驱动未提供有效设计容量，暂时无法计算健康度。' : '电池驱动未提供有效满充容量，暂时无法计算健康度。';
  $('batteryHealth').parentElement.title=healthNote;
  $('batteryHealth').setAttribute('aria-label',`电池健康度：${valid(health) ? fixed(health,1)+'%。' : '暂不可读。'}${healthNote}`);
  setText('batterySubtitle',b?.status==='charging' ? '正在补充能量，准备下一程。' : b?.status==='discharging' ? '每一份能量，都有迹可循。' : '电池与电源，尽在掌握。');
  const bits=[];
  if (valid(b?.remainingMWh)) bits.push(`剩余 ${fixed(b.remainingMWh/1000,1)} Wh`);
  if (valid(b?.cycles)) bits.push(`循环 ${b.cycles} 次`);
  setText('batteryNote',bits.length ? bits.join(' · ') : exists ? '电池端读数 · 不代表整机功耗' : hwLive ? '台式机或系统未提供电池信息' : '等待本地电池数据');
}
let diskSignature='';
function renderDisks(disks) {
  const list=Array.isArray(disks) ? disks : [];
  const signature=JSON.stringify(list);
  if (signature===diskSignature) return;
  diskSignature=signature;
  setText('diskCount',`${list.length || '--'} 个分区`);
  setText('diskSubtitle',list.length ? `本地存储 · 共 ${bytes(list.reduce((s,d)=>s+d.total,0))}` : '本地存储');
  $('diskList').innerHTML=list.length ? list.map(d=>{ const percent=d.total>0 ? (1-d.free/d.total)*100 : 0; return `<div class="disk-row"><div class="disk-row-label"><span title="${esc(d.label)}">${esc(d.name)} ${esc(d.label || '本地磁盘')}</span><b>${bytes(d.total-d.free)} / ${bytes(d.total)}</b></div><div class="disk-bar" title="已用 ${percent.toFixed(1)}%；剩余 ${bytes(d.free)}"><i class="${percent>90 ? 'full' : ''}" style="width:${Math.min(100,Math.max(0,percent))}%"></i></div></div>`; }).join('') : '<div class="placeholder-text">等待存储设备采样…</div>';
}

// Canvas charts preserve missing samples as gaps, rather than inventing values.
const canvases=['memoryChart','networkMiniChart','networkChart','diskChart'].map($);
function drawChart(canvas, data, series, options = {}) {
  const rect=canvas.getBoundingClientRect(), ratio=Math.min(2,devicePixelRatio || 1);
  if (!rect.width || !rect.height) return;
  const width=rect.width,height=rect.height;
  if(canvas.width!==Math.round(width*ratio) || canvas.height!==Math.round(height*ratio)){canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);}
  const ctx=canvas.getContext('2d'); ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,width,height);
  const styles=getComputedStyle(document.documentElement);
  const pad=options.grid ? 5 : 2;
  let max=options.max || Math.max(1024,...data.flatMap(p=>series.map(s=>valid(p[s.key]) ? p[s.key] : 0)))*1.25;
  const end=data.at(-1)?.time || Date.now(),start=end-(options.range || 300)*1000;
  const visible=data.filter(p=>p.time>=start);
  if(options.grid){ctx.strokeStyle=styles.getPropertyValue('--border').trim();ctx.lineWidth=.7;ctx.setLineDash([3,5]);for(let i=0;i<4;i++){const y=pad+(height-pad*2)*i/3;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}ctx.setLineDash([]);}
  const x=p=>(p.time-start)/(end-start)*(width-4)+2,y=v=>height-pad-v/max*(height-pad*2);
  for(const s of series){
    const color=styles.getPropertyValue(s.color).trim();
    const groups=[]; let group=[];
    visible.forEach(p=>{if(valid(p[s.key])) {if(group.length && p.time-group.at(-1).time>5000){groups.push(group);group=[];}group.push(p);}else if(group.length){groups.push(group);group=[];}});
    if(group.length) groups.push(group);
    for(const group of groups){
      if(group.length<2) continue;
      const trace=()=>{ctx.moveTo(x(group[0]),y(group[0][s.key]));for(let i=1;i<group.length;i++){const prev=group[i-1],p=group[i],mx=(x(prev)+x(p))/2;ctx.bezierCurveTo(mx,y(prev[s.key]),mx,y(p[s.key]),x(p),y(p[s.key]));}};
      if(options.fill){ctx.beginPath();trace();ctx.lineTo(x(group.at(-1)),height);ctx.lineTo(x(group[0]),height);ctx.closePath();const grad=ctx.createLinearGradient(0,0,0,height);grad.addColorStop(0,color+'25');grad.addColorStop(1,color+'00');ctx.fillStyle=grad;ctx.fill();}
      ctx.beginPath();trace();ctx.strokeStyle=color;ctx.lineWidth=options.grid ? 1.8 : 1.4;ctx.lineJoin='round';ctx.stroke();
    }
    const p=visible.at(-1);
    if(options.grid && p && valid(p[s.key])){ctx.beginPath();ctx.arc(x(p),y(p[s.key]),2.7,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();}
  }
  if(options.grid){setText('chartScale',speed(max).value+' '+speed(max).unit);$('chartEmpty').style.display=visible.filter(p=>valid(p.download)).length>=2 ? 'none' : 'grid';}
}
function drawCharts(){
  if(document.hidden) return;
  drawChart($('memoryChart'),points,[{key:'memory',color:'--blue'}],{max:100,fill:true});
  const net=[{key:'download',color:'--mint'},{key:'upload',color:'--lavender'}];
  drawChart($('networkMiniChart'),points,net,{fill:true,range:60});
  drawChart($('networkChart'),points,net,{fill:true,grid:true,range});
  drawChart($('diskChart'),diskPoints,[{key:'read',color:'--mint'},{key:'write',color:'--lavender'}],{fill:true});
}
new ResizeObserver(drawCharts).observe(document.querySelector('.performance-grid'));
document.addEventListener('visibilitychange',()=>{if(document.hidden){events?.close();setConnected(false);}else{if(!paused)connectEvents();drawCharts();clockTick();}});
document.querySelectorAll('[data-range]').forEach(button=>button.addEventListener('click',()=>{range=Number(button.dataset.range);document.querySelectorAll('[data-range]').forEach(e=>{e.classList.toggle('selected',e===button);e.setAttribute('aria-pressed',String(e===button));});setText('chartStart',range===60 ? '60 秒前' : '5 分钟前');setText('chartMiddle',range===60 ? '30 秒前' : '2.5 分钟前');drawCharts();}));

function setConnected(value) {
  online=value;document.body.classList.toggle('disconnected',!value);
  if(!value && lastState) renderState(lastState,false);
  if(activeView==='hardware'&&!value && !lastState){$('connection').className='connection offline';$('connection').querySelector('span').textContent='本机采集未连接';}
}
let initialMetricsReady=null;
function connectEvents(){
  events?.close();if(paused || document.hidden || activeView!=='hardware')return;
  events=new EventSource('/api/events');
  events.onmessage=event=>{try{const data=JSON.parse(event.data);lastReceived=Date.now();setConnected(true);renderState(data);initialMetricsReady?.();}catch(error){console.warn('Invalid metrics response',error);}};
  events.onerror=()=>{setConnected(false);initialMetricsReady?.();};
}
let hardwareRefreshPending=null;
async function refreshHardware(){
  if(hardwareRefreshPending)return hardwareRefreshPending;
  setText('footerStatus','正在更新硬件、应用排行和天气…');
  hardwareRefreshPending=(async()=>{
    const results=await Promise.allSettled([
      fetch('/api/metrics?refresh=1',{signal:AbortSignal.timeout(22000)}).then(async response=>{if(!response.ok)throw new Error();return response.json();}),
      fetch('/api/history',{signal:AbortSignal.timeout(10000)}).then(async response=>{if(!response.ok)throw new Error();return response.json();}),
      loadWeather({force:true})
    ]);
    if(activeView!=='hardware')return;
    if(results[0].status==='fulfilled'){
      const data=results[0].value;
      if(!lastState?.timestamp||data.timestamp>=lastState.timestamp){lastReceived=Date.now();setConnected(true);renderState(data);}
      setText('footerStatus',data.refresh?.status==='partial'?'基本数据已更新 · 部分硬件仍在等待采样':data.refresh?.status==='cooldown'?'刚刚已刷新 · 显示最近一次采样':paused?'本次数据已更新 · 自动采集仍暂停':'数据已更新 · 排行按当前采样周期更新');
    }else setText('footerStatus','本次更新未完成，保留现有数据');
    if(results[1].status==='fulfilled'&&Array.isArray(results[1].value)){const merged=new Map([...results[1].value,...points].map(point=>[point.time,point]));points=[...merged.values()].sort((a,b)=>a.time-b.time).slice(-300);drawCharts();}
  })().finally(()=>{hardwareRefreshPending=null;});
  return hardwareRefreshPending;
}
window.addEventListener('jef:tabrefresh',event=>{if(event.detail?.view==='hardware'){const pending=refreshHardware();event.detail.waitUntil?.(pending);}});
connectEvents();
if(!paused){const pending=new Promise(resolve=>{const timer=setTimeout(()=>initialMetricsReady?.(),12000);initialMetricsReady=()=>{clearTimeout(timer);initialMetricsReady=null;resolve();};});window.jefPageLoading?.initial('hardware',pending);}
setInterval(()=>{if(!paused && lastReceived && Date.now()-lastReceived>6000) setConnected(false);},2000);
async function changeMode(mode){
  $('modeButton').disabled=true;
  try{const response=await fetch('/api/mode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode})});if(!response.ok)throw new Error();powerMode=mode;setText('modeButton',mode==='eco' ? '切换到性能模式' : '切换到省资源模式');document.body.classList.toggle('eco',mode==='eco');toast(mode==='eco' ? '已切换省资源模式，关闭逐应用网络事件采集' : '性能模式已开启，会增加采集开销');}catch{toast('本地服务未连接，无法切换模式');}finally{$('modeButton').disabled=false;}
}
$('modeButton').addEventListener('click',()=>changeMode(powerMode==='eco' ? 'detail' : 'eco'));
$('pauseButton').addEventListener('click',()=>{
  paused=!paused;if(window.jefPreferences&&jefPreferences.get().autoRefresh!==!paused)jefPreferences.set({autoRefresh:!paused});document.body.classList.toggle('paused',paused);setText('pauseButton',paused ? '继续' : '暂停');
  if(paused){events?.close();setConnected(false);if(activeView==='hardware')$('connection').querySelector('span').textContent='本机采集已暂停';setText('footerStatus','采集已暂停 · 点击继续恢复');toast('采集已暂停；后台服务会在 10 秒内停止硬件读取');}else connectEvents();
});
fetch('/api/history').then(r=>r.json()).then(data=>{if(Array.isArray(data)){const merged=new Map([...data,...points].map(p=>[p.time,p]));points=[...merged.values()].sort((a,b)=>a.time-b.time).slice(-300);drawCharts();}}).catch(()=>{});

function weatherText(code) {
  if(code===0)return '晴朗';if(code===1)return '大部晴朗';if(code===2)return '晴间多云';if(code===3)return '阴天';if([45,48].includes(code))return '有雾';if(code>=51 && code<=57)return '毛毛雨';if(code>=61 && code<=67)return '有雨';if(code>=71 && code<=77)return '有雪';if(code>=80 && code<=82)return '阵雨';if(code>=85 && code<=86)return '阵雪';if(code>=95)return '雷阵雨';return '天气暂不可读';
}
const weatherIcon=code=>code===0 || code===1 ? 'sun' : code>=51 ? 'rain' : 'cloud';
function renderWeather(data,cached=false) {
  const c=data.current,d=data.daily;
  if(!c || !valid(c.temperature_2m) || !d || !Array.isArray(d.time)) throw new Error('天气数据格式不完整');
  setText('weatherTemp',fixed(c.temperature_2m,0));setText('weatherDesc',weatherText(c.weather_code));
  setText('weatherFeels',`${fixed(c.apparent_temperature,0)}°`);setText('weatherHumidity',`${fixed(c.relative_humidity_2m,0)}%`);setText('weatherWind',`${fixed(c.wind_speed_10m,0)} km/h`);
  $('weatherArt').className=`weather-art ${c.weather_code<=1 ? 'clear' : ''} ${c.is_day===0 ? 'night' : ''} ${c.weather_code>=51 ? 'rain' : ''}`;
  $('forecast').innerHTML=d.time.slice(1,5).map((date,i)=>{const index=i+1;const label=i===0 ? '明天' : i===1 ? '后天' : new Intl.DateTimeFormat('zh-CN',{weekday:'short',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'));return `<div title="${esc(date)} · ${weatherText(d.weather_code?.[index])} · 降水概率 ${fixed(d.precipitation_probability_max?.[index],0)}%"><span>${label}</span><svg><use href="#i-${weatherIcon(d.weather_code?.[index])}"/></svg><b>${fixed(d.temperature_2m_max?.[index],0)} / ${fixed(d.temperature_2m_min?.[index],0)}°</b></div>`;}).join('');
  const time=new Date(data.fetchedAt || Date.now()).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  setText('weatherUpdated',`${cached || data.stale ? '缓存天气 · ' : 'Open-Meteo · '}${time} 更新`);
}
async function loadWeather({force=false}={}) {
  const generation=++weatherRequest;
  const city={...currentCity};
  const key=`pulse.weather.${city.latitude},${city.longitude}`;
  setText('cityLabel',city.name);$('cityDefault').hidden=!city.isDefault;
  setText('weatherTemp','--');setText('weatherDesc','正在获取天气');
  setText('weatherFeels','--°');setText('weatherHumidity','--%');setText('weatherWind','-- km/h');
  $('weatherArt').className='weather-art pending';
  $('forecast').innerHTML=['明天','后天','--','--'].map(day=>`<div><span>${day}</span><svg><use href="#i-cloud"/></svg><b>-- / --°</b></div>`).join('');
  const cached=readStorage(key,null);
  if(cached) {try{renderWeather(cached,true);}catch{}}
  try {
    const response=await fetch(`/api/weather?${new URLSearchParams({lat:city.latitude,lon:city.longitude,...(force?{refresh:'1'}:{})})}`,{signal:AbortSignal.timeout(16000)});
    const data=await response.json();
    if(generation!==weatherRequest)return;
    if(!response.ok)throw new Error(data.error || '天气服务不可用');
    renderWeather(data);saveStorage(key,data);
  } catch(error) {
    if(generation!==weatherRequest)return;
    if(!cached){setText('weatherDesc','天气暂时无法连接');setText('weatherUpdated','检查网络后点 ↻ 重试');}
    else setText('weatherUpdated','离线缓存 · '+new Date(cached.fetchedAt).toLocaleDateString('zh-CN'));
    $('weatherUpdated').title=error.message;
  }
}
const quickCities=[{name:'上海',latitude:31.2304,longitude:121.4737},{name:'北京',latitude:39.9042,longitude:116.4074},{name:'深圳',latitude:22.5431,longitude:114.0579},{name:'广州',latitude:23.1291,longitude:113.2644},{name:'杭州',latitude:30.2741,longitude:120.1551},{name:'成都',latitude:30.5728,longitude:104.0668}];
function selectCity(city){currentCity={name:city.name,latitude:city.latitude,longitude:city.longitude,isDefault:false};saveStorage('pulse.city',currentCity);$('cityDialog').close();loadWeather();}
quickCities.forEach(city=>{const b=document.createElement('button');b.type='button';b.textContent=city.name;b.addEventListener('click',()=>selectCity(city));$('quickCities').appendChild(b);});
let citySearch=0;
$('cityForm').addEventListener('submit',async event=>{
  event.preventDefault();const query=$('cityInput').value.trim();if(query.length<2)return;
  const generation=++citySearch;$('cityResults').textContent='正在查找城市…';
  const local=quickCities.filter(c=>c.name.includes(query));
  if(local.length){showCityResults(local);return;}
  try{const response=await fetch(`/api/cities?q=${encodeURIComponent(query)}`,{signal:AbortSignal.timeout(16000)});const data=await response.json();if(generation!==citySearch)return;if(!response.ok)throw new Error(data.error);showCityResults(data.results || []);}catch{if(generation===citySearch)$('cityResults').textContent='城市搜索暂不可用，可以先选择上方常用城市。';}
});
function showCityResults(cities){$('cityResults').innerHTML='';if(!cities.length){$('cityResults').textContent='未找到城市，试试拼音或英文名称。';return;}for(const city of cities){const button=document.createElement('button');button.type='button';button.className='city-result';const title=document.createElement('span');title.textContent=city.name;const detail=document.createElement('small');detail.textContent=[city.admin1,city.country].filter(Boolean).join(' · ');button.append(title,detail);button.addEventListener('click',()=>selectCity(city));$('cityResults').appendChild(button);}}
$('cityButton').addEventListener('click',()=>{$('cityDialog').showModal();$('cityInput').focus();});
$('weatherRetry').addEventListener('click',()=>{loadWeather({force:true});toast('正在重新获取天气');});
loadWeather();setInterval(loadWeather,900000);

function renderCapabilities(){
  const d=lastState || {},hw=d.hardware || {},live=online && d.collector?.status==='live';
  $('infoDialog').querySelector(':scope > p').textContent=powerMode==='eco' ? '省资源模式：基础数据每 2 秒更新，CPU/GPU/应用内存排行与电池每 10 秒更新。网络排行按需开启；页面隐藏后自动暂停。' : '性能模式：CPU/内存每秒更新，CPU/GPU/应用内存排行约每 3–4 秒，电池与传感器约每 5 秒；已开启逐应用网络事件采集。';
  const yes=(value)=>live && value;
  const rows=[['CPU / 内存',online,'Windows 系统实时采样'],['网络 / 磁盘 / 进程',live,'Windows 性能计数器与网卡统计'],['GPU 占用',yes(valid(hw.gpu?.usage)),'最忙物理图形引擎'],['应用网速 Top 3',online && d.appNetwork?.status==='live',d.appNetwork?.status==='live' ? 'ETW TCP/UDP，含本地回环' : '需要以管理员身份启动面板'],['应用 CPU / GPU Top 3',yes(hw.topApps?.cpuAvailable),'同名进程合并，图形引擎取最忙者'],['应用内存 Top 3',yes(hw.topApps?.memoryAvailable),'私有工作集，同名进程合计，不含共享内存'],['电池电量 / 电压 / 功率',yes(hw.battery && valid(hw.battery.voltage)),'Windows 电池驱动'],['电池健康度',yes(valid(hw.battery?.healthPercent)),valid(hw.battery?.healthPercent) ? `满充 ${fixed(hw.battery.fullMWh/1000,2)} Wh ÷ 设计 ${fixed(hw.battery.designMWh/1000,2)} Wh = ${fixed(hw.battery.healthPercent,1)}%` : hw.battery?.capacityRelative ? '驱动仅报告相对容量' : '需要有效的设计容量与满充容量'],['电池电流',yes(valid(hw.battery?.current)),'功率 ÷ 电压推算，显示幅值'],['CPU / GPU 温度',yes(valid(hw.sensors?.cpuTemperature) || valid(hw.gpu?.temperature)),hw.sensors?.source || '需要兼容的监控传感器'],['CPU 封装功率',yes(valid(hw.sensors?.cpuPower)),'需要兼容的监控传感器'],['风扇转速',yes(hw.sensors?.fans?.length),hw.sensors?.fans?.length ? hw.sensors.fans.map(f=>`${f.name} ${fixed(f.rpm,0)} RPM`).join(' / ') : '需要主板传感器支持']];
  $('capabilities').innerHTML=rows.map(([name,available,note])=>`<div class="capability"><span>${esc(name)}</span><span class="${available ? 'available' : ''}">${available ? '● 已接入' : '○ 暂不可读'}<br><small>${esc(note)}</small></span></div>`).join('');
}
for(const id of ['infoButton','capabilityButton']) $(id).addEventListener('click',()=>{renderCapabilities();$('infoDialog').showModal();});
document.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>button.closest('dialog').close()));
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom) dialog.close();}}));
let requestedTheme=document.documentElement.dataset.theme,themeTransition=null,themeFallbackTimer;
function applyTheme(theme){
  document.documentElement.dataset.theme=theme;
  saveStorage('pulse.theme',theme);
  $('themeButton').querySelector('use').setAttribute('href',theme==='dark' ? '#i-sun' : '#i-moon');
  drawCharts();
}
$('themeButton').querySelector('use').setAttribute('href',requestedTheme==='dark' ? '#i-sun' : '#i-moon');
function transitionTheme(theme){
  requestedTheme=theme;
  themeTransition?.skipTransition();
  clearTimeout(themeFallbackTimer);
  document.documentElement.classList.remove('theme-transitioning');
  if(reducedMotion.matches||document.documentElement.dataset.motion==='reduce'){applyTheme(theme);return;}
  if(typeof document.startViewTransition==='function'){
    const transition=document.startViewTransition(()=>applyTheme(requestedTheme));
    themeTransition=transition;
    transition.finished.catch(()=>{}).finally(()=>{if(themeTransition===transition)themeTransition=null;});
  }else{
    document.documentElement.classList.add('theme-transitioning');
    void document.documentElement.offsetWidth;
    applyTheme(theme);
    themeFallbackTimer=setTimeout(()=>document.documentElement.classList.remove('theme-transitioning'),500);
  }
}
window.jefApplyTheme=transitionTheme;
$('themeButton').addEventListener('click',()=>{const theme=requestedTheme==='dark'?'light':'dark';if(window.jefPreferences)jefPreferences.set({theme});else transitionTheme(theme);});
window.addEventListener('jef:preferencesChanged',event=>{const p=event.detail.preferences;if(event.detail.theme!==requestedTheme)transitionTheme(event.detail.theme);else if(p.motion==='reduce'){themeTransition?.skipTransition();clearTimeout(themeFallbackTimer);document.documentElement.classList.remove('theme-transitioning');applyTheme(requestedTheme);}if(paused===p.autoRefresh)$('pauseButton').click();clockTick();});
$('fullscreenButton').addEventListener('click',async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{toast('浏览器暂不支持全屏，可以按 F11 进入全屏。');}});
$('linkInfo').addEventListener('click',()=>toast('链路速率是网卡与路由器的连接速率；实时上传下载是当前流量，不代表互联网带宽上限。'));
document.querySelectorAll('.sidebar-nav a').forEach(link=>link.addEventListener('click',()=>{document.querySelectorAll('.sidebar-nav a').forEach(e=>e.classList.toggle('active',e===link));}));
