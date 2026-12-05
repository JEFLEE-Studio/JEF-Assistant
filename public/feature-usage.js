(() => {
  const host=document.querySelector('.header-time');if(!host)return;
  const meter=document.createElement('div');meter.id='featureUsage';meter.className='feature-usage';
  meter.innerHTML='<span id="featureUsagePeriod">今日已记录</span><b id="featureUsageTokens">-- Token</b><span aria-hidden="true">·</span><b id="featureUsageCost">USD --</b>';
  host.append(meter);
  let data=window.jefUsageSnapshot||null,offline=false;
  const features={hardware:'本机监控',api:'API用量',mailbox:'邮箱',office:'待办事项',wechat:'微信管理',meetings:'录音纪要',news:'每日瞭望',vault:'私密资料'};
  const localNotes={epaper:'墨水屏预览与局域网传图，不调用 AI 模型、不消耗模型 Token',openTools:'本机传输与应用时间统计，不调用 AI、不消耗模型 Token',esp32:'局域网设备控制，不调用 AI 模型；设备速度与角度是指令估算',vault:'私密资料仅在本机加密、检索，不调用 AI，不向云端同步',hardware:'本机参数采集不调用 AI 模型',api:'读取账户余额和用量不调用 AI 模型；账户总消耗另见 API 面板',mailbox:'邮箱同步、规则分类和整理在本机完成，不调用 AI 模型',office:'待办汇总与手动添加不调用 AI 模型；微信提取计入微信，会议总结计入录音纪要',news:'新闻使用公开来源的标题和摘要，不调用 AI 模型'};
  const compact=n=>!Number.isFinite(n)?'--':n>=1e8?(n/1e8).toFixed(2)+' 亿':n>=1e4?(n/1e4).toFixed(1)+' 万':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0}).format(n);
  const usd=n=>new Intl.NumberFormat('en-US',{minimumFractionDigits:1,maximumFractionDigits:1}).format(n);
  const cost=n=>n>0&&n<.1?'不足 $0.1':'$'+usd(n);
  // A missing bill must never hide the subtotal already reconciled to real requests.
  const costLabel=row=>Number.isFinite(row.costUsd)?'USD '+cost(row.costUsd):(Number(row.confirmedUsd)>0||row.confirmedCostRequests>0)?'USD '+cost(row.confirmedUsd)+'（已核）':'USD 待确认';
  const tokenLabel=row=>{const n=Number.isFinite(row.tokens)?row.tokens:row.totalTokens;return row.usageComplete===false?(n>0?compact(n)+' Token（已记录）':'-- Token（待补）'):compact(n)+' Token';};
  const billingNote=row=>{const pending=Number(row.pendingCostRequests)||0,unknown=Number(row.untraceableCostRequests)||0;return pending?['已核对 USD '+cost(row.confirmedUsd||0)+'，这只是已确认小计，不代表全部费用',pending-unknown>0?'另有 '+(pending-unknown)+' 次费用等待同一请求的 CoolStart 消费日志核对':'',unknown?unknown+' 次异常请求未返回请求编号，无法自动核对；不推定其费用为零':''].filter(Boolean).join('；'):row.requests===0?'此覆盖范围内未记录到模型调用，已记录 Token 和费用均为零':'费用来自本工具请求对应的消费日志';};
  const time=stamp=>new Date(stamp).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'});
  const stamp=at=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const rankingToggle=document.getElementById('toolUsage24hToggle');
  const rankingPanel=document.getElementById('toolUsage24hPanel');
  const rankingSort=document.getElementById('toolUsage24hSort');
  const precise=new Intl.NumberFormat('zh-CN');
  const preciseUsd=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:9});
  function renderRanking(){
    if(!rankingPanel||rankingPanel.hidden)return;
    const body=document.getElementById('toolUsage24hRows');
    const note=document.getElementById('toolUsage24hRankingNote');
    const empty=document.getElementById('toolUsage24hEmpty');
    const table=document.getElementById('toolUsage24hTable');
    const byCost=rankingSort.value==='cost';
    const breakdown=data?.error?null:data?.rolling24h?.features;
    const entries=Object.entries(breakdown||{}).filter(([,item])=>item.requests>0);
    const score=item=>byCost?(item.confirmedCostRequests?item.confirmedUsd:null):
      (item.requests>item.missingUsageRequests?item.tokens:null);
    entries.sort(([key,a],[other,b])=>(score(b)??-1)-(score(a)??-1)||key.localeCompare(other));
    note.textContent=(byCost?'按已核 USD 排名':'按已记录 Token 排名')+(offline?' · 上次记录':'');
    empty.hidden=entries.length>0;
    empty.textContent=breakdown?'该统计区间内暂无模型调用。':data?.error||'正在等待近 24 小时模块统计。';
    table.hidden=empty.hidden===false;
    const tokenCount=(value,missing,requests)=>missing>=requests?'待补':
      precise.format(value)+(missing?'（部分）':'');
    body.replaceChildren(...entries.map(([key,item],index)=>{
      const row=document.createElement('tr');
      const amount=item.confirmedCostRequests? '$'+preciseUsd.format(item.confirmedUsd):'';
      const billing=item.pendingCostRequests?[
        amount,'待核 '+precise.format(item.pendingCostRequests)+' 次'
      ].filter(Boolean).join(' · '):amount;
      const title=key==='hardware'?'本机监控 · 强力卸载分析':features[key]||key;
      const values=[score(item)===null?'—':index+1,title,precise.format(item.requests),
        tokenCount(item.tokens,item.missingUsageRequests,item.requests),
        tokenCount(item.inputTokens,item.missingInputRequests,item.requests),
        tokenCount(item.outputTokens,item.missingOutputRequests,item.requests),billing];
      values.forEach((value,i)=>{
        const cell=document.createElement(i===1?'th':'td');
        if(i===1)cell.scope='row';
        cell.textContent=value;
        row.append(cell);
      });
      return row;
    }));
  }
  rankingToggle?.addEventListener('click',()=>{
    rankingPanel.hidden=!rankingPanel.hidden;
    rankingToggle.setAttribute('aria-expanded',String(!rankingPanel.hidden));
    renderRanking();
  });
  rankingSort?.addEventListener('change',renderRanking);
  function renderToolUsage(){
    const box=document.getElementById('toolUsage24h');if(!box)return;
    const row=data?.rolling24h,set=(id,value)=>{const element=document.getElementById(id);if(element)element.textContent=value;};
    if(!row||data.error){const note=data?.error||'尚未取得本工具的滚动24小时记录；此处不会使用 CoolStart 账户总用量代替。';set('toolUsage24hTokens','-- Token');set('toolUsage24hCost','USD --');set('toolUsage24hCoverage',data?.error?'本机账本暂不可读':'正在读取本机记录');set('toolUsage24hDetail',note);box.title=note;box.setAttribute('aria-label',note);box.dataset.pending='true';return;}
    const tokens=Number.isFinite(row.tokens)?row.tokens:row.totalTokens,pending=Number(row.pendingCostRequests)||0;
    set('toolUsage24hTokens',tokenLabel(row));
    set('toolUsage24hCost',costLabel(row));
    const coverage=row.partialWindow?'启用后 '+Math.max(0,Math.min(24,Number(row.coverageHours)||0)).toFixed(1)+' 小时 · 启用前未计入':'滚动24小时 · 仅本工具';
    set('toolUsage24hCoverage',(offline?'上次记录 · ':'')+coverage);
    const note=[offline?'本机服务暂未连接，当前为上次统计':'',Number.isFinite(row.windowStart)&&Number.isFinite(row.windowEnd)?'窗口：'+stamp(row.windowStart)+' 至 '+stamp(row.windowEnd):'',row.partialWindow?'账本于 '+stamp(row.trackedSince)+' 启用，启用前的历史未记录，当前数字不能代表完整24小时':'已覆盖完整滚动24小时',Number.isInteger(row.requests)?'本工具实际模型请求 '+row.requests+' 次':'',row.usageComplete===false?'有 '+(row.missingUsageRequests||0)+' 次调用未返回完整用量，仅合计已知 Token':'',billingNote(row),Number.isFinite(row.costUsd)?'已核对原始金额：USD $'+row.costUsd:'',data.pendingCaptures?'另有模型调用正在写入统计':'',data.warning||'','不包含账户在其他软件中的调用，不按账户总费用分摊。'].filter(Boolean).join('；');
    set('toolUsage24hDetail',note);box.title=note;box.setAttribute('aria-label','本工具近24小时消耗，'+document.getElementById('toolUsage24hTokens').textContent+'，'+document.getElementById('toolUsage24hCost').textContent+'。'+note);box.dataset.pending=String(offline||pending>0||row.usageComplete===false);
  }
  function render(){
    renderToolUsage();
    renderRanking();
    const view=document.getElementById('overview').dataset.view||'hardware',row=data?.features?.[view];
    if(!row||data.error){document.getElementById('featureUsagePeriod').textContent='今日已记录';document.getElementById('featureUsageTokens').textContent='-- Token';document.getElementById('featureUsageCost').textContent='USD --';meter.title=data?.error||'正在读取本页已记录的 AI 用量';meter.setAttribute('aria-label',meter.title);meter.classList.remove('usage-pending');return;}
    const start=data.trackedSince||data.enabledAt;
    document.getElementById('featureUsagePeriod').textContent=data.partialDay&&Number.isFinite(start)?time(start)+' 起':'今日已记录';
    const tokens=Number.isFinite(row.tokens)?row.tokens:row.totalTokens;
    document.getElementById('featureUsageTokens').textContent=tokenLabel(row);
    const pending=Number(row.pendingCostRequests)||0;
    document.getElementById('featureUsageCost').textContent=costLabel(row);
    const requests=Number.isSafeInteger(row.requests)?row.requests:null,none=requests===0;
    const note=[features[view]+'今日已记录的本机 AI 调用统计（北京时间）',offline?'本机服务暂未连接，显示上次统计':'',data.partialDay&&start?'本日从 '+time(start)+' 启用统计，此前调用未纳入，不能代表全天用量':'',none?'统计起点后尚未记录到本功能的模型调用':requests!==null?'已记录 '+requests+' 次模型调用':'',localNotes[view]||'微信分析和会议 AI 总结按真实模型请求记录，本机消息同步与录音转写不消耗模型 Token',row.usageComplete===false?'有 '+(row.missingUsageRequests||0)+' 次调用未返回完整用量，已知 Token 不代表完整总数':'',billingNote(row),Number.isFinite(row.lastRequestAt)?'本功能最近调用 '+time(row.lastRequestAt):'',data.pendingCaptures?'另有调用正在写入统计':'',data.warning||'','微信待办分析计入微信管理，会议 AI 总结计入录音纪要；账号在其他应用的用量不分摊到本页。'].filter(Boolean).join('；');
    meter.title=note;meter.setAttribute('aria-label',features[view]+'，'+meter.textContent+'。'+note);meter.classList.toggle('usage-pending',pending>0||row.usageComplete===false||offline);
  }
  window.addEventListener('jef:usageSnapshot',event=>{data=event.detail;offline=false;render();});
  window.addEventListener('jef:usageOffline',()=>{offline=true;render();});
  window.addEventListener('jef:viewchange',render);
  render();
})();
