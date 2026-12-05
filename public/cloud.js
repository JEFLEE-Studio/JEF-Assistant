// 顶部选项卡：滚轮只在可横向移动时接管，保留页面边缘滚动与浏览器缩放。
(()=>{
 const nav=document.querySelector('.view-tabs');if(!nav)return;
 nav.title='鼠标悬停后滚动滚轮，可左右浏览选项卡';
 nav.addEventListener('wheel',event=>{
  if(event.ctrlKey||event.defaultPrevented)return;
  const max=Math.max(0,nav.scrollWidth-nav.clientWidth);if(!max)return;
  const delta=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY;
  const pixels=delta*(event.deltaMode===1?24:event.deltaMode===2?nav.clientWidth:1);
  if(!Number.isFinite(pixels)||pixels===0)return;
  const next=Math.max(0,Math.min(max,nav.scrollLeft+pixels));if(next===nav.scrollLeft)return;
  event.preventDefault();nav.scrollLeft=next;
 },{passive:false});
})();
// API 用量与公共页面切换。
(() => {
  const el=id=>document.getElementById(id);
  const fmt=(n,d=0)=>valid(n) ? new Intl.NumberFormat('en-US',{maximumFractionDigits:d,minimumFractionDigits:d}).format(n) : '--';
  const readableNumber=n=>!valid(n) ? '--' : Math.abs(n)>=100000000 ? fmt(n/100000000,2)+' 亿' : Math.abs(n)>=10000 ? fmt(n/10000,1)+' 万' : fmt(n,1);
  const money=n=>valid(n) ? (n<0 ? '-$' : '$')+readableNumber(Math.abs(n)) : '--';
  let account=null,busy=false,busyForce=false,forcePending=false,controller=null,authMode='password',chartRows=[];
  const chartRanges={day:{count:24,label:'最近一天',unit:'小时',note:'北京时间 · 最近24个小时段，当前小时截至本次同步'},week:{count:7,label:'最近7天',unit:'天',note:'北京时间自然日汇总 · 今天截至本次同步'},month:{count:30,label:'最近1个月',unit:'天',note:'北京时间 · 最近30个自然日，今天截至本次同步'}};
  let chartRange=readStorage('pulse.accountChartRange','week');if(!chartRanges[chartRange])chartRange='week';
  el('accountChartRange').value=chartRange;
  const metricIds=['accountBalance','accountTodayCost','accountRecentCost','accountRunway','accountTodayTokens','accountTotalTokens','accountTpm','accountTotalCost','accountRequests'];
  function text(id,value){const node=el(id);if(node.textContent!==String(value))node.textContent=value;}
  function metric(id,value,title=''){
    const node=el(id);text(id,value);node.classList.toggle('compact',String(value).length>12);node.title=title||String(value);
  }
  function renderPurchase(data){
    for(const [id,key] of [['accountBalanceRmb','balanceUsd'],['accountTodayRmb','todayCostUsd'],['accountRecentCny','recentCostUsd'],['accountTotalRmb','totalCostUsd']]){
      const node=el(id),value=data?.[key];text(id,valid(value)?'RMB ¥'+fmt(value/4,1):'RMB --');node.title=valid(value)?'按购入比例 1 RMB＝4 USD 换算；原始 USD '+value:'等待对应的 USD 数据';
    }
    const complete=valid(data?.balanceUsd)&&valid(data?.totalCostUsd);text('accountPurchaseRmb',complete?'RMB ¥'+fmt((data.balanceUsd+data.totalCostUsd)/4,1):'RMB --');
    el('accountPurchaseRmb').title=complete?'按你的购入比例计算，非银行实时汇率；不含站点未反映的退款或赠送调整':'需同时取得当前余额及累计费用';
  }
  function render(data){
    account=data;
    const live=data.status==='live',hasData=valid(data.updatedAt),stale=data.status==='stale'||data.status==='expired';
    window.dispatchEvent(new CustomEvent('jef:connection',{detail:{view:'api',connected:live&&data.connected===true&&hasData}}));
    el('accountTabDot').classList.toggle('live',live);
    el('accountStatus').className=live ? 'live' : stale ? 'stale' : '';
    text('accountStatus',paused ? '已暂停刷新' : live ? '账户已连接 · 自动同步' : data.status==='expired' ? '登录过期，请重新连接' : stale ? '同步待恢复 · 显示上次数据' : data.restoreFailed ? '本机登录未能恢复，请重新连接' : '尚未连接账户');
    el('accountStatus').title=data.message||'';
    text('accountConnect',data.connected ? '管理连接' : '连接 CoolStart');
    el('accountConnectedControls').hidden=!data.connected;
    renderPurchase(hasData?data:null);
    if(!hasData){
      metricIds.forEach(id=>metric(id,'--'));chartRows=[];
      text('accountIdentity','连接后自动同步');
      text('accountRunwayNote','按最近 24h 的费用估算');text('accountTotalTokensLabel','总使用 Token');text('accountTotalTokensNote','累计使用量');
      text('accountTotalUpdated','历史统计约每 15 分钟同步');text('accountUpdated','数据来源：coolstart.org');
      text('accountExchange','RMB 按购入比例换算：1 RMB＝4 USD');
      text('accountOutlookTitle','让用量可见，让预算从容');
      text('accountOutlook',data.message||'连接你的 CoolStart 账户，即可查看余额和使用情况。预计可用时长会随最近一天的消耗自动调整。');
      el('accountRunwayBar').style.width='0';drawAccountChart();return;
    }
    metric('accountBalance',money(data.balanceUsd));metric('accountTodayCost',money(data.todayCostUsd));metric('accountRecentCost',money(data.recentCostUsd));
    metric('accountTodayTokens',readableNumber(data.todayTokens),fmt(data.todayTokens)+' Token');metric('accountTpm',readableNumber(data.averageTpm),fmt(data.averageTpm,1)+' Token / 分钟');
    metric('accountRequests',readableNumber(data.totalRequests),fmt(data.totalRequests)+' 次');metric('accountTotalCost',money(data.totalCostUsd));
    text('accountTotalTokensLabel',valid(data.totalTokens)&&!data.totalTokensComplete ? '已统计 Token' : '总使用 Token');
    metric('accountTotalTokens',readableNumber(data.totalTokens),!valid(data.totalTokens) ? '累计历史暂时无法读取' : '实际累计：'+fmt(data.totalTokens)+' Token；'+(data.totalTokensComplete ? '已核对账户总计' : '按已查询记录累计，尚未与账户总计核对一致'));
    text('accountTotalTokensNote',!valid(data.totalTokens) ? '累计历史暂时无法读取' : data.totalTokensComplete ? '历史累计 · 已核对账户总计' : '实际记录累计 · 历史完整性待核对');
    text('accountTotalUpdated',data.allUpdatedAt ? '累计更新于 '+new Date(data.allUpdatedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '等待站点历史统计');
    text('accountIdentity',data.username||'已连接账户');
    const noUsage=data.runwayStatus==='no_usage',depleted=data.runwayStatus==='depleted';
    metric('accountRunway',readableNumber(data.remainingDays),fmt(data.remainingDays,1)+' 天（预计）');
    text('accountRunwayNote',noUsage ? '最近 24h 无费用，暂无法估算' : depleted ? '当前余额已用尽' : '预计值 · 假设未来用量保持不变');
    const runwayBar=el('accountRunwayBar');runwayBar.style.width=`${valid(data.remainingDays) ? Math.min(100,Math.max(0,data.remainingDays/30*100)) : 0}%`;
    runwayBar.parentElement.title='以 30 天为参考长度；可用时长为余额除以最近 24 小时费用';
    text('accountOutlookTitle',depleted ? '余额已用尽' : noUsage ? '最近一天，没有新增费用' : valid(data.remainingDays) ? '以当前节奏，约可用 '+readableNumber(data.remainingDays)+' 天' : '等待完整的费用数据');
    text('accountOutlook',stale ? (data.message||'账户暂时无法同步。以上为上次成功数据，连接恢复后会自动更新。') : noUsage ? '最近 24 小时的费用为零，暂时无法预测余额可用天数。开始产生费用后会自动计算。' : depleted ? '账户可用余额不大于零。若刚完成充值，可稍后刷新查看更新结果。' : `${money(data.balanceUsd)} 余额 ÷ ${money(data.recentCostUsd)} / 天。此预测以站点小时统计为依据，未来模型、请求量和价格变化都会影响实际可用时长。`);
    text('accountUpdated',(stale ? '上次成功同步：' : '同步于 ')+new Date(data.updatedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}));
    text('accountExchange','RMB 按购入比例换算：1 RMB＝4 USD');
    drawAccountChart();
  }
  let updatePending=null;
  function update(options={}){if(updatePending){if(options.force&&!busyForce)forcePending=true;return updatePending;}updatePending=readAccount(options).finally(()=>{updatePending=null;if(forcePending){forcePending=false;return update({force:true});}});return updatePending;}
  async function readAccount({force=false}={}){
    if(document.hidden||activeView!=='api'||paused&&!force)return;
    if(busy){if(force&&!busyForce)forcePending=true;return;}
    busy=true;busyForce=force;el('accountRefresh').disabled=true;controller=new AbortController();
    if(force){text('accountStatus','正在更新账户全部数据…');el('accountStatus').title='同步余额、用量、费用与日／周／月图表';}
    try{
      const response=await fetch(force ? '/api/coolstart/refresh' : '/api/coolstart',{...(force ? {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'} : {}),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)])});
      if(!response.ok)throw new Error();const data=await response.json();render(data);
      if(force&&data.connected){
        const result=data.refresh?.status,seconds=Math.max(1,Math.ceil(((data.refresh?.retryAt||0)-Date.now())/1000));
        if(result==='cooldown')text('accountStatus',`刷新间隔保护 · ${seconds} 秒后可重试`);
        else if(result==='rate_limited')text('accountStatus','站点限流 · '+new Date(data.refresh.retryAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})+' 后可重试');
        else if(result==='partial')text('accountStatus','近期数据已更新 · 累计统计待恢复');
        else if(result==='updated')text('accountStatus',paused ? '数据已更新 · 自动刷新仍暂停' : '账户全部数据已更新');
      }
    }catch(error){if(error.name!=='AbortError'){if(account?.updatedAt)render({...account,status:'stale',message:'本机服务暂时无法更新，正在等待恢复。'});else{text('accountStatus','本机服务未连接');text('accountOutlook','请确认本机服务正在运行，稍后再刷新。');}}}
    finally{busy=false;busyForce=false;controller=null;el('accountRefresh').disabled=false;}
  }
  const viewOrder=['hardware','api','mailbox','office','wechat','meetings','news','vault'];
  const viewTabs=['hardwareTab','accountTab','mailboxTab','officeTab','wechatTab','meetingsTab','newsTab','vaultTab'];
  const viewPanels=['hardwareView','accountView','mailboxView','officeView','wechatView','meetingsView','newsView','vaultView'];
  function switchView(view,{refresh=false}={}){
    if(!viewOrder.includes(view))return;
    activeView=view;const api=view==='api',hardware=view==='hardware';
    el('overview').dataset.view=view;
    viewOrder.forEach((name,index)=>{const selected=name===view;el(viewPanels[index]).hidden=!selected;const tab=el(viewTabs[index]);tab.classList.toggle('selected',selected);tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected ? 0 : -1;});
    const selectedTab=el(viewTabs[viewOrder.indexOf(view)]),nav=selectedTab.parentElement,tabRect=selectedTab.getBoundingClientRect(),navRect=nav.getBoundingClientRect();
    if(tabRect.right>navRect.right-5)nav.scrollLeft+=tabRect.right-navRect.right+5;
    else if(tabRect.left<navRect.left+5)nav.scrollLeft-=navRect.left-tabRect.left+5;
    if(hardware){controller?.abort();connectEvents();drawCharts();}else{events?.close();if(api){if(!refresh){const pending=update();window.jefPageLoading?.initial('api',pending);}drawAccountChart();}else controller?.abort();}
    window.dispatchEvent(new CustomEvent('pulse:view',{detail:view}));
    window.dispatchEvent(new CustomEvent('jef:viewchange',{detail:{view}}));
    if(refresh)window.dispatchEvent(new CustomEvent('jef:tabrefresh',{detail:{view}}));
  }
  viewTabs.forEach((id,index)=>el(id).addEventListener('click',()=>switchView(viewOrder[index],{refresh:true})));
  window.jefSwitchView=switchView;
  document.querySelector('.view-tabs').addEventListener('keydown',event=>{if(!['ArrowRight','ArrowLeft','Home','End'].includes(event.key))return;event.preventDefault();const index=event.key==='Home'?0:event.key==='End'?viewOrder.length-1:(viewOrder.indexOf(activeView)+(event.key==='ArrowRight'?1:viewOrder.length-1))%viewOrder.length;switchView(viewOrder[index],{refresh:true});if(window.jefNavigation)window.jefNavigation.focusTab(viewTabs[index]);else el(viewTabs[index]).focus();});
  el('accountRefresh').addEventListener('click',()=>update({force:true}));
  window.addEventListener('jef:tabrefresh',event=>{if(event.detail?.view==='api'){const pending=update({force:true});event.detail.waitUntil?.(pending);}});
  el('pauseButton').addEventListener('click',()=>{if(paused){controller?.abort();if(activeView==='api')text('accountStatus','已暂停刷新');}else update();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)controller?.abort();else update();});
  setInterval(update,300000);
  function openDialog(){
    text('accountAuthError','');text('accountVerifyError','');
    const verification=!!account?.requiresVerification;
    el('accountLoginForm').hidden=verification;el('accountVerifyForm').hidden=!verification;document.querySelector('.account-auth-tabs').hidden=verification;
    el('accountRemember').checked=account?.connected?account.remembered===true:true;
    if(account?.loginUsername)el('accountUsername').value=account.loginUsername;
    savedPasswordHint();el('accountDialog').showModal();el(verification?'accountVerifyCode':authMode==='password'?'accountUsername':'accountToken').focus();
  }
  function savedPasswordHint(){const saved=account?.hasSavedPassword&&el('accountUsername').value.trim()===account.loginUsername;el('accountPassword').placeholder=saved?'已记住本机密码，留空即可直接连接':'输入登录密码';el('accountSavedInfo').textContent=saved?'账号和密码已在本机加密记住。无需重新输入密码，也可输入新密码更换。':'';}
  el('accountUsername').addEventListener('input',savedPasswordHint);
  el('accountConnect').addEventListener('click',openDialog);
  function setAuthMode(mode){authMode=mode;el('accountPasswordFields').hidden=mode!=='password';el('accountTokenFields').hidden=mode!=='token';el('accountPasswordMode').classList.toggle('selected',mode==='password');el('accountTokenMode').classList.toggle('selected',mode==='token');text('accountAuthError','');}
  el('accountPasswordMode').addEventListener('click',()=>setAuthMode('password'));el('accountTokenMode').addEventListener('click',()=>setAuthMode('token'));
  async function post(operation,body){
    const response=await fetch('/api/coolstart/'+operation,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(75000)});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'连接未成功，请稍后重试');return result;
  }
  el('accountLoginForm').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();if(!el('accountLoginSubmit').disabled)el('accountLoginSubmit').click();}});
  el('accountLoginSubmit').addEventListener('click',async event=>{
    event.preventDefault();controller?.abort();const submit=el('accountLoginSubmit');submit.disabled=true;submit.textContent='正在连接…';text('accountAuthError','');
    try{
      const input=authMode==='password' ? {username:el('accountUsername').value.trim(),password:el('accountPassword').value,useSavedPassword:!!account?.hasSavedPassword&&!el('accountPassword').value&&el('accountUsername').value.trim()===account.loginUsername} : {token:el('accountToken').value.trim()};
      const result=await post(authMode==='password' ? 'login' : 'token',{...input,remember:el('accountRemember').checked});
      if(result.requiresVerification){el('accountLoginForm').hidden=true;el('accountVerifyForm').hidden=false;document.querySelector('.account-auth-tabs').hidden=true;el('accountVerifyCode').focus();}
      else{el('accountDialog').close();render({...result,status:'loading'});await update();toast('CoolStart 已连接，正在同步真实用量');}
    }catch(error){text('accountAuthError',error.message);}
    finally{el('accountPassword').value='';el('accountToken').value='';submit.disabled=false;submit.textContent='连接并同步';}
  });
  el('accountVerifyForm').addEventListener('submit',async event=>{
    event.preventDefault();const submit=el('accountVerifySubmit');submit.disabled=true;text('accountVerifyError','');
    try{const result=await post('verify',{code:el('accountVerifyCode').value.trim()});el('accountDialog').close();render({...result,status:'loading'});await update();toast('CoolStart 已连接');}catch(error){text('accountVerifyError',error.message);}finally{submit.disabled=false;el('accountVerifyCode').value='';}
  });
  el('accountDialog').addEventListener('close',()=>{for(const id of ['accountPassword','accountToken','accountVerifyCode'])el(id).value='';});
  el('accountDisconnect').addEventListener('click',async()=>{
    el('accountDisconnect').disabled=true;
    try{const result=await post('disconnect',{});controller?.abort();render({...result,status:'disconnected'});el('accountUsername').value='';el('accountSavedInfo').textContent='';el('accountDialog').close();toast('已断开账户，并清除本机保存的账号、密码和登录会话');}catch(error){text('accountAuthError',error.message);}finally{el('accountDisconnect').disabled=false;}
  });
  function drawAccountChart(){
    if(activeView!=='api'||document.hidden)return;
    const canvas=el('accountChart'),rect=canvas.getBoundingClientRect();if(!rect.width||!rect.height)return;
    const ratio=Math.min(devicePixelRatio||1,2),width=rect.width,height=rect.height;canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
    const ctx=canvas.getContext('2d');ctx.scale(ratio,ratio);ctx.clearRect(0,0,width,height);
    const range=chartRanges[chartRange],selected=account?.expenseCharts?.[chartRange]||(chartRange==='week'?account?.daily:null);
    chartRows=Array.isArray(selected)?selected:[];
    const hasData=valid(account?.updatedAt)&&chartRows.length===range.count&&chartRows.every(row=>valid(row.usd)&&/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&(chartRange!=='day'||/^\d{2}:00$/.test(row.hour)));
    const bins=hasData?chartRows.map(row=>row.usd):Array(range.count).fill(0);
    const peak=Math.max(0,...bins),max=Math.max(.0001,peak)*1.15,styles=getComputedStyle(document.documentElement);
    text('accountChartPeak',hasData ? (chartRange==='day'?'小时峰值 ':'日峰值 ')+money(peak) : 'USD / '+range.unit);el('accountChartEmpty').style.display=hasData ? 'none' : 'grid';
    text('accountChartEmpty',valid(account?.updatedAt)?range.label+'费用暂未同步，等待更新':'连接账户后显示真实费用趋势');
    const dates=el('accountChartDates');dates.style.setProperty('--chart-columns',String(range.count));dates.setAttribute('aria-label',range.note);el('accountChartRange').title=range.note;
    if(dates.children.length!==range.count)dates.replaceChildren(...Array.from({length:range.count},()=>document.createElement('span')));
    const labelEvery=Math.max(1,Math.ceil((chartRange==='day'?35:42)/(width/range.count)));
    [...dates.children].forEach((label,index)=>{
      const row=hasData?chartRows[index]:null,value=row?(chartRange==='day'?row.hour.slice(0,2)+'时':row.isToday?'今天':row.date.slice(5).replace('-','/')):'--';
      if(label.textContent!==value)label.textContent=value;
      label.classList.toggle('chart-label-muted',index!==0&&index!==range.count-1&&(index%labelEvery!==0||range.count-1-index<labelEvery));
      label.classList.toggle('chart-label-current',!!(row?.isToday||row?.isCurrent));
      label.title=row?row.date+(row.hour?' '+row.hour:'')+(row.isToday||row.isCurrent?' · 截至本次同步':'')+' · '+money(row.usd):'';
    });
    ctx.strokeStyle=styles.getPropertyValue('--border').trim();ctx.setLineDash([3,5]);ctx.lineWidth=.7;
    for(let i=0;i<3;i++){const y=5+(height-10)*i/2;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}ctx.setLineDash([]);
    if(!hasData){canvas.setAttribute('aria-label',range.label+'每'+range.unit+'费用柱状图，等待费用数据');canvas.title='';return;}
    const color=styles.getPropertyValue('--mint').trim(),step=width/range.count,bar=Math.max(2,Math.min(48,step*.54));
    bins.forEach((v,i)=>{const h=v>0 ? Math.max(2,(height-24)*v/max) : 1;ctx.fillStyle=v>0 ? color : styles.getPropertyValue('--border').trim();ctx.globalAlpha=(chartRows[i].isToday||chartRows[i].isCurrent)?0.68:1;ctx.beginPath();ctx.roundRect(i*step+(step-bar)/2,height-4-h,bar,h,Math.min(4,bar/2));ctx.fill();ctx.globalAlpha=1;if(step>=48){ctx.fillStyle=styles.getPropertyValue('--muted').trim();ctx.font='12px system-ui, sans-serif';ctx.textAlign='center';ctx.fillText(money(v),i*step+step/2,Math.max(12,height-10-h),step-4);}});
    canvas.setAttribute('aria-label',range.label+'每'+range.unit+'费用（北京时间），'+chartRows.map(row=>row.date+(row.hour?' '+row.hour:'')+' '+money(row.usd)+(row.isToday||row.isCurrent?'，截至本次同步':'')).join('；'));
    canvas.title=range.note;
  }
  el('accountChartRange').addEventListener('change',()=>{const selected=el('accountChartRange').value;if(!chartRanges[selected])return;chartRange=selected;saveStorage('pulse.accountChartRange',selected);drawAccountChart();});
  el('accountChart').addEventListener('pointermove',event=>{
    const range=chartRanges[chartRange];if(chartRows.length!==range.count)return;
    const canvas=event.currentTarget,rect=canvas.getBoundingClientRect(),index=Math.min(range.count-1,Math.max(0,Math.floor((event.clientX-rect.left)/rect.width*range.count))),row=chartRows[index];
    canvas.title=row.date+(row.hour?' '+row.hour:'')+' · '+money(row.usd)+(row.isToday||row.isCurrent?' · 截至本次同步':chartRange==='day'?' · 本小时费用':' · 全天费用');
  });
  new ResizeObserver(drawAccountChart).observe(el('accountChart'));
  new MutationObserver(drawAccountChart).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  const hashView=()=>{const view=location.hash.slice(1);if(viewOrder.includes(view))switchView(view);};
  window.addEventListener('hashchange',hashView);
  const openStartup=()=>switchView(window.jefPreferences?.startupView(location,history)||'hardware');openStartup();
  window.addEventListener('pageshow',event=>{if(event.persisted)openStartup();});
})();
