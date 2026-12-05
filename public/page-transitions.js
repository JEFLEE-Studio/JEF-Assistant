/* Visual feedback only: never fetch data, start analysis, or persist module data. */
(()=>{
  const splash=document.getElementById('jefStartup'),indicator=document.getElementById('jefPageLoading');if(!indicator)return;
  const label=document.getElementById('jefLoadingStatus');
  const names={openTools:'正在读取本机工具与时间统计',hardware:'正在读取性能与天气',api:'正在读取账户与用量',mailbox:'正在读取邮件与文件夹',office:'正在整理待办与来源数据',wechat:'正在读取微信消息',meetings:'正在读取录音与会议记录',news:'正在收集新闻来源',vault:'正在验证本机保护状态',esp32:'正在读取设备状态',epaper:'正在读取墨水屏设置'};
  const statusIds={hardware:['footerStatus'],api:['accountStatus'],mailbox:['mailboxStatus'],office:['officeStatus'],wechat:['wechatUpdateResult','wechatStatus'],meetings:['meetingStatus'],news:['newsStatus'],vault:['vaultNotice'],esp32:['espConnection'],epaper:['epdStatus']};
  let session=null,serial=0,booting=!!splash,showTimer,finishTimer,deadlineTimer,bootTimer;
  const active=()=>document.getElementById('overview')?.dataset.view||'hardware';
  const reduced=()=>document.documentElement.dataset.motion==='reduce'||matchMedia('(prefers-reduced-motion: reduce)').matches;
  function endBoot(){if(!booting||splash.classList.contains('leaving'))return;clearTimeout(bootTimer);splash.classList.add('leaving');setTimeout(()=>{splash.hidden=true;splash.remove();booting=false;if(session)queueShow(session);},reduced()?0:600);}
  document.getElementById('jefStartupSkip')?.addEventListener('click',endBoot);
  bootTimer=setTimeout(endBoot,reduced()?100:2100);
  window.addEventListener('pageshow',e=>{if(e.persisted)endBoot();});
  function hide(){clearTimeout(showTimer);clearTimeout(finishTimer);clearTimeout(deadlineTimer);indicator.hidden=true;indicator.closest('h1')?.removeAttribute('aria-busy');}
  function abandon(){if(session)session.dismissed=true;hide();}
  function status(s){if(s!==session)return;const busy=[...s.reports.values()].find(r=>r.busy&&r.text);let text=busy?.text;
    if(!text)for(const id of statusIds[s.view]||[]){const value=document.getElementById(id)?.textContent?.trim();if(value&&/正在|读取|同步|分析|收集|核对|失败|断开|未连接|超时|过期|请先|未完成/.test(value)){text=value;break;}}
    label.textContent=(text||names[s.view]).slice(0,160);indicator.title=label.textContent;
  }
  function pending(s){return s.pending>0||[...s.reports.values()].some(r=>r.busy);}
  function finish(s){if(session!==s||s.dismissed)return;clearTimeout(finishTimer);finishTimer=setTimeout(()=>{if(session!==s||pending(s))return;hide();session=null;},120);}
  function queueShow(s){clearTimeout(showTimer);if(booting||s.dismissed)return;showTimer=setTimeout(()=>{if(session!==s||s.dismissed||!pending(s)||active()!==s.view)return;status(s);const heading=document.querySelector('#overview > [role=tabpanel]:not([hidden]) h1');if(!heading)return;heading.append(indicator);heading.setAttribute('aria-busy','true');indicator.hidden=false;},220);}
  function begin(view){hide();const s=session={id:++serial,view,pending:0,reports:new Map(),dismissed:false};label.textContent=names[view]||'正在读取数据';queueShow(s);
    deadlineTimer=setTimeout(()=>{if(session!==s)return;abandon();window.dispatchEvent(new CustomEvent('jef:loadingTimeout',{detail:{view}}));document.getElementById('toast')&&(document.getElementById('toast').textContent='数据仍未就绪，请查看页面状态或稍后重试。');if(typeof toast==='function')toast('数据仍未就绪，请查看页面状态或稍后重试。');},90000);
    queueMicrotask(()=>finish(s));return s;
  }
  function track(view,promise){if(!promise||typeof promise.then!=='function'||active()!==view)return promise;const s=session?.view===view?session:begin(view);s.pending++;clearTimeout(finishTimer);status(s);
    Promise.resolve(promise).then(()=>{},()=>{}).finally(()=>{if(session!==s)return;s.pending--;status(s);finish(s);});return promise;
  }
  // All listeners register their existing promises on the same activation.
  window.addEventListener('jef:tabrefresh',e=>{const view=e.detail?.view;if(!names[view])return;const s=begin(view);e.detail.waitUntil=promise=>{if(session===s)track(view,promise);};});
  window.addEventListener('jef:viewchange',e=>{if(session&&session.view!==e.detail?.view){hide();session=null;}});
  const watched=new MutationObserver(()=>{if(session)status(session);});
  for(const id of Object.values(statusIds).flat()){const target=document.getElementById(id);if(target)watched.observe(target,{subtree:true,childList:true,characterData:true});}
  window.jefPageLoading={track,initial(view,promise){return track(view,promise);},report(views,key,report){if(!session||!views.includes(session.view))return;session.reports.set(key,{busy:!!report.busy,text:String(report.text||'')});status(session);if(!pending(session))finish(session);},dismiss:abandon};
  window.addEventListener('pagehide',()=>{hide();session=null;});
})();
