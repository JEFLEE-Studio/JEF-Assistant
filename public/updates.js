(() => {
  const tabs={api:'accountTab',mailbox:'mailboxTab',office:'officeTab',wechat:'wechatTab',meetings:'meetingsTab',news:'newsTab'};
  const connectionTabs={hardware:'hardwareTab',api:'accountTab',mailbox:'mailboxTab',wechat:'wechatTab'};
  const connectionNames={hardware:'本机服务',api:'API 数据',mailbox:'邮箱数据',wechat:'微信数据'};
  const connected={},connectionEvents={};let recordingActive=false;
  const key='jef.tabUpdates.v1',saved=readStorage(key,{});
  const versions={...(saved.versions||{})},unread={...(saved.unread||{})};
  let busy=false,timer,processing=false,scheduled=false,accountPending=false,lastAccountCheck=Date.now();
  const current=()=>document.getElementById('overview').dataset.view||'hardware';
  function paintHeader(){const view=current();if(view==='hardware')return;const status=document.getElementById('connection');if(!status)return;status.hidden=!(view in connectionTabs);if(!(view in connectionTabs))return;const live=connected[view]===true;status.className='connection '+(live?'live':'offline');status.querySelector('span').textContent=connectionNames[view]+(live?'连接正常':'待连接 / 待恢复');status.title='与当前选项卡绿点采用同一连接状态；保留的旧数据不代表连接正常';}
  function paint(view){
    const tab=document.getElementById(tabs[view]||connectionTabs[view]);if(!tab)return;
    let indicators=tab.querySelector('.tab-indicators');if(!indicators){indicators=document.createElement('span');indicators.className='tab-indicators';indicators.dataset.kind=view in tabs&&view in connectionTabs?'both':view in connectionTabs?'connection':'unread';indicators.setAttribute('aria-hidden','true');tab.append(indicators);}
    let dot=indicators.querySelector('.tab-unread-dot');
    if(view in tabs){if(!dot){dot=document.createElement('span');dot.className='tab-unread-dot';dot.setAttribute('aria-hidden','true');dot.hidden=true;indicators.append(dot);}const show=unread[view]&&window.jefPreferences?.get().unreadDots!==false;dot.hidden=!show;tab.classList.toggle('has-update',!!show);}
    if(view in connectionTabs){let status=indicators.querySelector('.tab-connection-dot');if(!status){status=document.createElement('span');status.className='tab-connection-dot';status.setAttribute('aria-hidden','true');indicators.append(status);}status.hidden=connected[view]!==true;}
    if(view==='meetings'){let recording=indicators.querySelector('.tab-recording-dot');if(!recording){recording=document.createElement('span');recording.className='tab-recording-dot';recording.setAttribute('aria-hidden','true');indicators.append(recording);}recording.hidden=!recordingActive;}
    if(!tab.dataset.plainLabel)tab.dataset.plainLabel=tab.textContent.trim();
    const hint=[view==='meetings'&&recordingActive?'正在录音':'',connected[view]?connectionNames[view]+'连接正常':'',unread[view]&&window.jefPreferences?.get().unreadDots!==false?'有新数据，点击查看':''].filter(Boolean).join('；');
    tab.setAttribute('aria-label',tab.dataset.plainLabel+(hint?'，'+hint:''));tab.title=hint;
    if(view===current())paintHeader();
  }
  function persist(){saveStorage(key,{versions,unread});}
  function clear(view){if(!(view in tabs))return;const changed=unread[view]===true;unread[view]=false;paint(view);if(changed)persist();}
  function paintBackup(state){
    const tab=document.getElementById('vaultTab');if(!tab)return;
    let slot=tab.querySelector('.tab-backup-indicators');if(!slot){slot=document.createElement('span');slot.className='tab-backup-indicators';slot.setAttribute('aria-hidden','true');const dot=document.createElement('span');dot.className='tab-backup-dot';slot.append(dot);tab.append(slot);}
    const active=state==='running'||state==='error',hint=state==='running'?'正在后台加密备份':state==='error'?'备份出错或不完整，请解锁查看备份记录':'';
    const dot=slot.firstElementChild;dot.hidden=!active;dot.dataset.state=state;tab.title=hint;tab.setAttribute('aria-label','私密资料'+(hint?'，'+hint:''));
  }
  function apply(data,started){
    processing=data.processing===true||data.privateBackup?.state==='running';
    
    if(data.usage){window.jefUsageSnapshot=data.usage;window.dispatchEvent(new CustomEvent('jef:usageSnapshot',{detail:data.usage}));}
    for(const view of Object.keys(connectionTabs)){if((connectionEvents[view]||0)<=started)connected[view]=data.connections?.[view]===true;paint(view);}
    for(const view of Object.keys(tabs)){
      const next=data[view];if(typeof next!=='string')continue;
      if(versions[view]!==undefined&&versions[view]!==next)unread[view]=view!==current()||document.hidden;
      if(view===current()&&!document.hidden)unread[view]=false;
      versions[view]=next;paint(view);
    }
    persist();
  }
  function schedule(){clearTimeout(timer);if(!document.hidden)timer=setTimeout(check,processing?3000:15000);}
  async function check(){
    if(document.hidden)return;
    if(busy){scheduled=true;return;}
    busy=true;
    const started=Date.now();
    try{const response=await fetch('/api/updates',{signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error();apply(await response.json(),started);}catch{for(const view of Object.keys(connectionTabs)){if((connectionEvents[view]||0)<=started)connected[view]=false;paint(view);}window.dispatchEvent(new Event('jef:usageOffline'));}
    finally{busy=false;if(scheduled){scheduled=false;timer=setTimeout(check,250);}else schedule();}
    // Keep the existing five-minute account cadence while other tabs are open,
    // so changed API use can be announced without a model call or fast polling.
    if(!document.hidden&&!paused&&current()!=='api'&&!accountPending&&Date.now()-lastAccountCheck>=300000){
      lastAccountCheck=Date.now();accountPending=true;
      fetch('/api/coolstart',{signal:AbortSignal.timeout(45000)}).catch(()=>{}).finally(()=>{accountPending=false;check();});
    }
  }
  for(const view of new Set([...Object.keys(tabs),...Object.keys(connectionTabs)]))paint(view);
  paintBackup('idle');
  clear(current());
  window.addEventListener('jef:recordingState',event=>{recordingActive=event.detail?.recording===true;paint('meetings');});
  window.addEventListener('jef:preferencesChanged',()=>{for(const view of Object.keys(tabs))paint(view);});
  window.addEventListener('jef:viewchange',event=>{document.getElementById('connection').hidden=false;clear(event.detail?.view);paintHeader();});
  window.addEventListener('jef:tabrefresh',()=>check());
  window.addEventListener('jef:officeChanged',()=>check());
  window.addEventListener('jef:mailChanged',()=>check());
  window.addEventListener('jef:newsChanged',()=>check());
  window.addEventListener('jef:connection',event=>{const view=event.detail?.view;if(!(view in connectionTabs))return;connectionEvents[view]=Date.now();connected[view]=event.detail.connected===true;paint(view);});
  document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden){clear(current());check();}});
  window.addEventListener('storage',event=>{if(event.key!==key)return;const data=readStorage(key,{});Object.assign(versions,data.versions);Object.assign(unread,data.unread);for(const view of Object.keys(tabs))paint(view);clear(current());});
  check();
})();
