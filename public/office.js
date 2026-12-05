(() => {
  const el=id=>document.getElementById(id);
  const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const button=(text,handler,cls='')=>{const b=node('button',cls,text);b.type='button';b.addEventListener('click',handler);return b;};
  const link=(text,url)=>{const a=node('a','',text);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;};
  let state=null,provider='qq',busy=false,lastSnapshot='',lastTasks='',lastDocuments='',lastRenderMinute=-1,editingTask='';
  let readPending=null,tabRefreshPending=null,tabRefreshing=false;
  let plannerView='today',plannerTask='',editingProject='',selectedProject='',projectFilter='active',lastPlanner='',plannerMounted=false;
  let historicalTasks=[],historyLoading=false,historyRestoring=false,historyReadFailed=false;
  const projectWorkspaceState=new Map();
  const plannerScrollPositions=new Map();
  const TASK_HEIGHT_KEY='pulse.todoCardHeights.v1',taskCards=[];
  let taskHeights={},taskSizingFrame=0,taskDrag=null;
  try{const saved=JSON.parse(localStorage.getItem(TASK_HEIGHT_KEY)||'{}');for(const key of ['wechat','mail','manual'])if(Number.isFinite(saved?.[key])&&saved[key]>=280&&saved[key]<=1400)taskHeights[key]=saved[key];}catch{}
  const setText=(id,value)=>{const target=el(id);if(target)target.textContent=value;};
  const formError=(id,message)=>{const target=el(id);if(target){target.textContent=message;target.hidden=!message;}};
  const taskSource=item=>item.wechatSessionId?'wechat':item.sourceMail||item.mailId?'mail':'manual';
  const sourceLabel=item=>({wechat:'微信',mail:'邮箱',manual:item.meetingId?'会议':'我的待办'}[taskSource(item)]);
  const plannerDate=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):'未设回访时间';
  const chineseDay=(date=new Date())=>new Date(date.getTime()+8*3600000).toISOString().slice(0,10);
  const plannerAction=input=>action('planner',input);
  const deadline=item=>typeof item.dueAt==='string'&&item.dueAt?Date.parse(item.dueAt):NaN;
  const overdue=(item,today,now=Date.now())=>!item.done&&(Number.isFinite(deadline(item))?deadline(item)<now:!!item.due&&item.due<today);
  const reminderText=minutes=>minutes===0?'到时提醒':minutes===1440?'提前 1 天提醒':minutes===60?'提前 1 小时提醒':`提前 ${minutes} 分钟提醒`;
  function deadlineText(item,today){
    const stamp=deadline(item),prefix=overdue(item,today)?'已逾期 · ':'截止 ';
    return Number.isFinite(stamp)?prefix+new Date(stamp).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):item.due?prefix+item.due+' · 全天':'未设截止时间';
  }
  function syncReminderFields(prefix){
    const date=el(prefix+'Due'),clock=el(prefix+'Time'),check=el(prefix+'Remind'),before=el(prefix+'RemindBefore');
    if(clock)clock.disabled=!date?.value;
    const timed=!!date?.value&&!!clock?.value;
    if(check)check.disabled=!timed;
    if(before)before.disabled=!timed||!check?.checked;
    setText(prefix==='todo'?'todoReminderHint':'editTaskReminderHint',timed?'保持本机服务运行；勾选完成后停止提醒。':'设置截止日期和时间后可开启提醒。');
  }
  function taskFields(prefix){
    const due=el(prefix+'Due').value,clock=el(prefix+'Time')?.value||'';let dueAt='';
    if(due&&clock){
      const value=new Date(due+'T'+clock+'+08:00');
      if(!Number.isFinite(value.getTime()))throw new Error('请选择有效的截止日期和时间');
      dueAt=value.toISOString();
    }
    const selected=Number(el(prefix+'RemindBefore')?.value||15),enabled=!!dueAt&&el(prefix+'Remind')?.checked;
    if(enabled&&![0,15,60,1440].includes(selected))throw new Error('请选择有效的提前提醒时间');
    return {due,dueAt,remindBeforeMinutes:enabled?selected:null,notes:el(prefix+'Notes')?.value.trim()||''};
  }
  function editTask(item){
    editingTask=item.id;el('editTaskTitle').value=item.title;el('editTaskDue').value=item.due||'';
    const stamp=deadline(item);
    if(el('editTaskTime'))el('editTaskTime').value=Number.isFinite(stamp)?new Date(stamp).toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):'';
    if(el('editTaskRemind'))el('editTaskRemind').checked=Number.isInteger(item.remindBeforeMinutes)&&item.remindBeforeMinutes>=0;
    if(el('editTaskRemindBefore'))el('editTaskRemindBefore').value=String([0,15,60,1440].includes(item.remindBeforeMinutes)?item.remindBeforeMinutes:15);
    if(el('editTaskNotes'))el('editTaskNotes').value=item.notes||'';
    formError('taskEditError','');syncReminderFields('editTask');el('taskEditDialog').showModal();
  }
  function reminderNote(item){
    const labels={notified:'已发送本机提醒',missed:'提醒时间已过',retry:'本机提醒待重试',error:'本机提醒暂不可用'};
    const result=node('span','task-reminder'+(['missed','retry','error'].includes(item.reminderStatus)?' task-reminder-warning':''),labels[item.reminderStatus]||reminderText(item.remindBeforeMinutes)+' · 本机通知');
    if(item.reminderStatus==='notified'&&item.reminderNotifiedAt)result.title='通知时间：'+new Date(item.reminderNotifiedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    if(item.notificationError)result.title=item.notificationError;
    return result;
  }
  function empty(container,title,note){const box=node('div','office-empty');box.append(node('strong','',title),node('span','',note));container.append(box);}
  async function action(operation,input){
    const response=await fetch('/api/office/'+operation,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(75000)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'暂时无法完成操作');render(data);window.dispatchEvent(new Event('jef:officeChanged'));return data;
  }
  const safely=fn=>async()=>{try{await fn();}catch(error){toast(error.message);}};
  function mountPlanner(){
    if(plannerMounted)return;plannerMounted=true;
    let root=el('officePlannerRoot');if(!root){root=node('div');root.id='officePlannerRoot';el('officeView').querySelector('.office-heading').after(root);}
    if(!el('officeTaskWorkspace')){const workspace=node('div');workspace.id='officeTaskWorkspace';for(const child of [...el('officeView').children])if(child!==root&&!child.classList.contains('office-heading'))workspace.append(child);el('officeView').append(workspace);}
    root.innerHTML=`<nav class="office-planner-nav" role="tablist" aria-label="待办工作区"><button type="button" role="tab" id="plannerTodayTab" aria-controls="officeTaskWorkspace" aria-selected="true" data-planner-view="today">今日与待办</button><button type="button" role="tab" id="plannerFollowTab" aria-controls="plannerFollowWorkspace" aria-selected="false" data-planner-view="followups" tabindex="-1">等待与回访 <b id="plannerFollowCount">0</b></button><button type="button" role="tab" id="plannerProjectsTab" aria-controls="plannerProjectWorkspace" aria-selected="false" data-planner-view="projects" tabindex="-1">项目看板 <b id="plannerProjectCount">0</b></button><span id="plannerNotice" role="status"></span></nav>
      <div id="officeTaskScope" class="office-task-scope" hidden><span id="officeTaskScopeText"></span><button id="officeTaskHistoryOpen" type="button" class="text-button" hidden></button></div>
      <section class="today-focus" id="plannerTodayFocus" aria-labelledby="plannerFocusTitle"><header><h2 id="plannerFocusTitle">今天，先做好这三件事。</h2><span>手动重点优先 · 推荐按截止时间排列</span></header><div id="plannerFocusCards" class="focus-card-grid"></div></section>
      <section id="plannerFollowWorkspace" class="planner-follow-workspace" role="tabpanel" aria-labelledby="plannerFollowTab" hidden><div class="planner-workspace-toolbar"><div><h2>把等待记下来，让跟进有着落。</h2><p id="plannerFollowSummary"></p></div><label>查看<select id="plannerFollowFilter"><option value="due">已到回访时间</option><option value="all">全部跟进事项</option><option value="waiting">等待对方回复</option><option value="snoozed">稍后再处理</option><option value="unscheduled">尚未约定回访</option></select></label></div><div id="plannerFollowList" class="planner-follow-list"></div><p class="office-footnote">等待和暂缓保留原截止日期；到达跟进时间后重新进入今日推荐。仅提醒你跟进，不自动发送消息。</p></section>
      <section id="plannerProjectWorkspace" class="planner-project-workspace" role="tabpanel" aria-labelledby="plannerProjectsTab" hidden><aside class="card planner-project-sidebar"><header><h2>我的项目</h2><button id="plannerProjectCreate" type="button" class="mode-button">＋ 新建</button></header><label class="sr-only" for="plannerProjectSearch">搜索项目</label><input id="plannerProjectSearch" type="search" maxlength="100" placeholder="查找客户或项目…"><select id="plannerProjectFilter" aria-label="项目状态"><option value="active">进行中的项目</option><option value="archived">已归档项目</option><option value="all">全部项目</option></select><div id="plannerProjectList" class="planner-project-list"></div></aside><div id="plannerProjectDetail" class="planner-project-detail"></div></section>`;
    const dialogs=node('div');dialogs.innerHTML=`<dialog id="plannerTaskDialog"><div class="dialog-heading"><div><span class="eyebrow">PLAN THE NEXT STEP</span><h2>安排这件事</h2></div><button type="button" class="close-button" data-planner-close aria-label="关闭">×</button></div><p id="plannerTaskTitle" class="planner-dialog-task-title"></p><form id="plannerTaskForm" class="planner-dialog-form"><label class="planner-check"><input id="plannerTaskFocus" type="checkbox">设为今日重点（最多三件）</label><label>当前安排<select id="plannerTaskState"><option value="active">等我处理</option><option value="waiting">等待对方回复</option><option value="snoozed">稍后再处理</option></select></label><div id="plannerFollowFields"><label>等待谁 / 对方称呼<input id="plannerWaitingFor" maxlength="100" placeholder="例如：客户、设计同事（可选）"></label><div class="task-datetime"><label>下次跟进日期<input id="plannerFollowDate" type="date"></label><label>具体时间<input id="plannerFollowTime" type="time" value="09:00"></label></div><label class="planner-check"><input id="plannerFollowRemind" type="checkbox" checked>到跟进时间时发送本机提醒</label><label>跟进备忘<textarea id="plannerFollowNote" rows="2" maxlength="500" placeholder="等待什么、回访时需要确认什么…"></textarea></label></div><label>归属项目<select id="plannerTaskProject"><option value="">未归属项目</option></select></label><p class="office-footnote">跟进时间按北京时间保存，与原来的截止提醒分别生效。未确认的事项请先核对，再设为今日重点。</p><p id="plannerTaskError" class="task-form-error" role="alert" hidden></p><button class="primary-button" type="submit">保存安排</button></form></dialog>
      <dialog id="plannerProjectDialog"><div class="dialog-heading"><div><span class="eyebrow">KEEP WORK CONNECTED</span><h2 id="plannerProjectDialogTitle">新建项目</h2></div><button type="button" class="close-button" data-planner-close aria-label="关闭">×</button></div><form id="plannerProjectForm" class="planner-dialog-form"><label>项目名称<input id="plannerProjectName" required maxlength="60" placeholder="例如：Lenovo · 年度合作"></label><label>项目说明<textarea id="plannerProjectDescription" rows="2" maxlength="500" placeholder="目标、客户或当前阶段（可选）"></textarea></label><label>识别关键词<textarea id="plannerProjectKeywords" rows="2" maxlength="1600" placeholder="客户名、项目代号或邮箱域名，用逗号分隔"></textarea></label><p class="office-footnote">关键词仅产生待归类建议；你确认后才把事项归入项目。</p><label>标记颜色<select id="plannerProjectColor"><option value="#83e8c1">薄荷绿</option><option value="#92bfff">晴空蓝</option><option value="#b8a4f2">浅紫</option><option value="#f4b28c">暖橙</option><option value="#f09bac">柔粉</option><option value="#e6c768">金黄</option></select></label><p id="plannerProjectError" class="task-form-error" role="alert" hidden></p><button class="primary-button" type="submit">保存项目</button></form></dialog>`;
    const historyDialog=node('dialog');historyDialog.id='officeTaskHistoryDialog';historyDialog.innerHTML=`<div class="dialog-heading"><div><span class="eyebrow">CONTEXT, NOT OBLIGATIONS</span><h2>背景留存，待办从新。</h2></div><button type="button" class="close-button" data-planner-close aria-label="关闭">×</button></div><p>较早记录只用于了解背景，已误生成的事项收纳在这里。原邮件、聊天和背景摘要都保留；手动恢复后才重新进入待办，旧提醒不会自动重启。</p><p id="officeTaskHistoryError" class="task-form-error" role="alert" hidden></p><div class="task-history-toolbar"><span id="officeTaskHistoryStatus" role="status"></span><button id="officeTaskHistoryReload" type="button" class="text-button">重新读取</button></div><div id="officeTaskHistoryList" class="task-history-list"></div>`;
    document.body.append(...dialogs.children,historyDialog);
    const manualForm=el('todoForm'),schedule=node('details','manual-task-schedule');schedule.append(node('summary','','时间、提醒与备注'));for(const child of [...manualForm.children])if(child.matches('.task-datetime,.task-reminder-options,.manual-task-notes'))schedule.append(child);manualForm.append(schedule);
    const workspace=el('officeTaskWorkspace');workspace.querySelector('.office-stats').after(el('plannerTodayFocus'));
    const manual=el('manualTodoSection'),compose=node('div','manual-task-compose'),saved=node('section','manual-task-saved');
    for(const child of [...manual.children])if(child.id!=='todoList')compose.append(child);
    const savedTitle=node('h3','','已记录的事项');savedTitle.id='manualSavedTitle';saved.setAttribute('aria-labelledby',savedTitle.id);saved.append(savedTitle,el('todoList'));manual.append(compose,saved);
    const headerActions=node('div','task-heading-actions');el('officeStatus').before(headerActions);headerActions.append(el('officeStatus'));
    const addTask=button('＋ 新建待办',()=>{
      switchPlanner('today');el('manualTodoSection').scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'});el('todoTitle').focus({preventScroll:true});
    },'primary-button');addTask.id='officeAddTask';headerActions.append(addTask);
    const search=node('input');search.id='todoSearch';search.type='search';search.maxLength=120;search.placeholder='搜索事项、来源或备注';search.setAttribute('aria-label','搜索待办事项');
    workspace.querySelector('.task-toolbar>label').before(search);search.addEventListener('input',()=>{if(state)render(state);});
    const toolbar=workspace.querySelector('.task-toolbar');toolbar.querySelector('span').prepend(document.createTextNode('按来源整理 · '));
    const reset=button('恢复默认高度',()=>{taskHeights={};try{localStorage.removeItem(TASK_HEIGHT_KEY);}catch{}sizeTaskCards();setText('todoHeightStatus','已恢复模块默认高度');},'text-button');reset.id='todoResetHeight';toolbar.querySelector('span').after(reset);
    const heightStatus=node('span','sr-only');heightStatus.id='todoHeightStatus';heightStatus.setAttribute('role','status');workspace.append(heightStatus);
    for(const [key,listId,title]of [['wechat','wechatTodoList','微信待办'],['mail','mailTodoList','邮箱待办'],['manual','todoList','我的待办']]){
      const card=el(listId).closest('.task-source-card');if(!card.id)card.id=key+'TaskCard';
      const handle=node('div','task-height-handle');handle.tabIndex=0;handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','horizontal');handle.setAttribute('aria-controls',card.id);handle.setAttribute('aria-label',title+'模块高度');handle.dataset.taskHeight=key;handle.title='上下拖动调节高度；也可用上下方向键，Home / End 调到最小或最大高度';handle.append(node('i'),node('span','','↕ 拖动调节高度'));
      const entry={key,card,handle,title,min:480,max:800};taskCards.push(entry);card.append(handle);
      handle.addEventListener('pointerdown',event=>{
        if(event.button!==0||event.isPrimary===false)return;event.preventDefault();
        taskDrag={entry,pointerId:event.pointerId,startY:event.clientY,startHeight:card.getBoundingClientRect().height,previous:taskHeights[key]};
        handle.setPointerCapture(event.pointerId);card.classList.add('task-resizing');
      });
      handle.addEventListener('pointermove',event=>{if(taskDrag?.entry!==entry||taskDrag.pointerId!==event.pointerId)return;taskHeights[key]=Math.min(entry.max,Math.max(entry.min,Math.round(taskDrag.startHeight+event.clientY-taskDrag.startY)));scheduleTaskSizing();});
      handle.addEventListener('pointerup',event=>finishTaskResize(event,true));handle.addEventListener('pointercancel',event=>finishTaskResize(event,false));handle.addEventListener('lostpointercapture',event=>finishTaskResize(event,true));
      handle.addEventListener('keydown',event=>{
        if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();
        const current=card.getBoundingClientRect().height,step=event.shiftKey?80:32;
        taskHeights[key]=Math.min(entry.max,Math.max(entry.min,event.key==='Home'?entry.min:event.key==='End'?entry.max:Math.round(current+(event.key==='ArrowDown'?step:-step))));sizeTaskCards();saveTaskHeights(entry);
      });
    }
    sizeOfficePage();window.addEventListener('resize',sizeOfficePage,{passive:true});
    if(typeof ResizeObserver==='function')new ResizeObserver(sizeOfficePage).observe(el('overview').querySelector('.topbar'));
    if(typeof ResizeObserver==='function'){const observer=new ResizeObserver(scheduleTaskSizing);for(const target of [el('officeView').querySelector('.office-heading'),root.querySelector('.office-planner-nav'),el('officeTaskScope'),workspace.querySelector('.office-stats'),el('plannerTodayFocus'),toolbar,workspace.querySelector('.task-auxiliary')])if(target)observer.observe(target);}
    root.querySelectorAll('[data-planner-view]').forEach(tab=>tab.addEventListener('click',()=>switchPlanner(tab.dataset.plannerView)));
    root.querySelector('.office-planner-nav').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||!event.target.matches('[data-planner-view]'))return;event.preventDefault();const order=['today','followups','projects'],index=event.key==='Home'?0:event.key==='End'?2:(order.indexOf(plannerView)+(event.key==='ArrowRight'?1:2))%3;switchPlanner(order[index]);root.querySelector(`[data-planner-view="${order[index]}"]`).focus();});
    document.querySelectorAll('[data-planner-close]').forEach(close=>close.addEventListener('click',()=>close.closest('dialog').close()));
    el('officeTaskHistoryOpen').addEventListener('click',()=>{el('officeTaskHistoryDialog').showModal();loadTaskHistory();});el('officeTaskHistoryReload').addEventListener('click',loadTaskHistory);
    el('plannerFollowFilter').addEventListener('change',()=>renderFollowUps(state));el('plannerProjectSearch').addEventListener('input',()=>renderProjects(state));el('plannerProjectFilter').addEventListener('change',()=>{projectFilter=el('plannerProjectFilter').value;renderProjects(state);});el('plannerProjectCreate').addEventListener('click',()=>openProject());
    el('plannerTaskState').addEventListener('change',syncPlannerTask);el('plannerFollowDate').addEventListener('change',syncPlannerTask);el('plannerFollowTime').addEventListener('change',syncPlannerTask);
    el('plannerTaskForm').addEventListener('submit',savePlannerTask);el('plannerProjectForm').addEventListener('submit',saveProject);
    el('officeTaskWorkspace').setAttribute('role','tabpanel');el('officeTaskWorkspace').setAttribute('aria-labelledby','plannerTodayTab');
    switchPlanner('today');
  }
  function layoutHeight(){return Math.min(window.innerHeight,parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--layout-height-cap'))||900);}
  function sizeOfficePage(){
    const main=el('overview'),topbar=main?.querySelector('.topbar');if(!main||!topbar)return;
    const style=getComputedStyle(main),shell=topbar.offsetHeight+parseFloat(style.paddingTop)+parseFloat(style.paddingBottom)+(parseFloat(style.rowGap)||0);
    el('officeView').style.setProperty('--office-page-limit',Math.max(0,Math.floor(layoutHeight()*1.8-shell))+'px');
    scheduleTaskSizing();
  }
  function scheduleTaskSizing(){if(!taskSizingFrame)taskSizingFrame=requestAnimationFrame(()=>{taskSizingFrame=0;sizeTaskCards();});}
  function sizeTaskCards(){
    const office=el('officeView'),workspace=el('officeTaskWorkspace'),grid=workspace?.querySelector('.task-source-grid');
    if(!grid||office.hidden||workspace.hidden||!taskCards.length)return;
    const limit=parseFloat(office.style.getPropertyValue('--office-page-limit'));if(!Number.isFinite(limit))return;
    const gridTop=grid.getBoundingClientRect().top-office.getBoundingClientRect().top,gap=parseFloat(getComputedStyle(workspace).rowGap)||0;
    let tail=0;for(let child=grid.nextElementSibling;child;child=child.nextElementSibling)if(!child.classList.contains('sr-only')&&getComputedStyle(child).display!=='none')tail+=child.getBoundingClientRect().height+gap;
    const overhead=Math.max(0,grid.getBoundingClientRect().height-Math.max(...taskCards.map(entry=>entry.card.getBoundingClientRect().height)));
    const max=Math.max(200,Math.floor(limit-gridTop-tail-overhead-3)),min=Math.min(480,max),normal=Math.min(max,Math.max(min,Math.min(700,Math.round(layoutHeight()*.76))));
    for(const entry of taskCards){
      entry.min=min;entry.max=max;const height=Math.min(max,Math.max(min,taskHeights[entry.key]??normal));entry.card.style.height=height+'px';
      entry.handle.setAttribute('aria-valuemin',String(min));entry.handle.setAttribute('aria-valuemax',String(max));entry.handle.setAttribute('aria-valuenow',String(height));entry.handle.setAttribute('aria-valuetext',height+' 像素');
    }
  }
  function saveTaskHeights(entry){try{localStorage.setItem(TASK_HEIGHT_KEY,JSON.stringify(taskHeights));}catch{}setText('todoHeightStatus',entry.title+'高度已调整为 '+entry.handle.getAttribute('aria-valuenow')+' 像素');}
  function finishTaskResize(event,commit){
    if(!taskDrag||taskDrag.pointerId!==event.pointerId)return;const {entry,previous}=taskDrag;taskDrag=null;entry.card.classList.remove('task-resizing');
    if(!commit){if(previous===undefined)delete taskHeights[entry.key];else taskHeights[entry.key]=previous;}
    sizeTaskCards();if(commit)saveTaskHeights(entry);if(entry.handle.hasPointerCapture(event.pointerId))entry.handle.releasePointerCapture(event.pointerId);
  }
  function renderTaskScope(data){
    const policy=data.taskPolicy,stamp=policy?.automaticTaskStartAt,scope=el('officeTaskScope');
    scope.hidden=!Number.isFinite(stamp)||stamp<=0;if(scope.hidden)return;
    setText('officeTaskScopeText',`自动待办从 ${chineseDay(new Date(stamp))} 起 · 更早记录仅用于背景`);
    const count=Number.isSafeInteger(policy.archivedCount)?policy.archivedCount:0,open=el('officeTaskHistoryOpen');open.hidden=count<=0;open.textContent=`查看已收起的历史事项（${count}）`;open.title=policy.unknownTimeCount?`其中 ${policy.unknownTimeCount} 项来源时间待核对，已暂时收起`: '原始记录与背景摘要均保留';
  }
  function renderTaskHistory(){
    const list=el('officeTaskHistoryList');list.replaceChildren();setText('officeTaskHistoryStatus',historyLoading?'正在读取…':historyReadFailed?'历史事项读取未完成':`已收起 ${historicalTasks.length} 项`);
    if(!historicalTasks.length){if(!historyLoading)empty(list,historyReadFailed?'暂时未能读取历史事项':'这里没有已收起的历史事项',historyReadFailed?'请稍后点击“重新读取”。':'新的自动待办仍按上方固定起点整理。');return;}
    for(const item of historicalTasks){
      const row=node('article','task-history-row'),info=node('div'),stamp=Number(item.sourceMessageAt),date=Number.isFinite(stamp)&&stamp>0?chineseDay(new Date(stamp)):'来源时间待核对';
      info.append(node('strong','',item.title),node('span','',`${item.source||'自动识别'} · ${date}${item.done?' · 原已完成':''}`),node('small','',item.reason==='unknown-time'?'来源时间不明，暂不作为新待办':'起点之前的内容，仅保留为背景'));
      const restore=button('恢复为待办',async()=>{if(historyLoading||historyRestoring)return;historyRestoring=true;el('officeTaskHistoryReload').disabled=true;list.querySelectorAll('button').forEach(control=>control.disabled=true);formError('officeTaskHistoryError','');try{await action('todo',{action:'restore-history',id:item.id});historicalTasks=historicalTasks.filter(task=>task.id!==item.id);toast('已恢复为待办，旧提醒保持关闭');}catch(error){formError('officeTaskHistoryError',error.message);}finally{historyRestoring=false;el('officeTaskHistoryReload').disabled=false;renderTaskHistory();}},'mode-button');restore.disabled=historyLoading||historyRestoring;
      row.append(info,restore);list.append(row);
    }
  }
  async function loadTaskHistory(){
    if(historyLoading||historyRestoring)return;historyLoading=true;historyReadFailed=false;formError('officeTaskHistoryError','');el('officeTaskHistoryReload').disabled=true;renderTaskHistory();
    try{const data=await action('todo',{action:'history-list'});historicalTasks=Array.isArray(data.historicalTasks)?data.historicalTasks:[];}
    catch(error){historyReadFailed=true;formError('officeTaskHistoryError',error.message);}
    finally{historyLoading=false;el('officeTaskHistoryReload').disabled=false;renderTaskHistory();}
  }
  function switchPlanner(view){
    const main=el('overview');if(view!==plannerView)plannerScrollPositions.set(plannerView,main.scrollTop);
    plannerView=view;el('officeView').dataset.plannerView=view;
    el('officeTaskWorkspace').hidden=view!=='today';el('plannerTodayFocus').hidden=view!=='today';el('plannerFollowWorkspace').hidden=view!=='followups';el('plannerProjectWorkspace').hidden=view!=='projects';
    document.querySelectorAll('[data-planner-view]').forEach(tab=>{const selected=tab.dataset.plannerView===view;tab.classList.toggle('selected',selected);tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;});
    if(state){lastPlanner='';renderPlanner(state);}
    main.scrollTop=plannerScrollPositions.get(view)||0;
    scheduleTaskSizing();
  }
  function syncPlannerTask(){
    const follow=el('plannerTaskState').value!=='active',hasTime=!!el('plannerFollowDate').value&&!!el('plannerFollowTime').value;
    el('plannerFollowFields').hidden=!follow;el('plannerFollowTime').disabled=!el('plannerFollowDate').value;el('plannerFollowRemind').disabled=!follow||!hasTime;
    el('plannerWaitingFor').closest('label').hidden=el('plannerTaskState').value==='snoozed';
    const task=state?.todos.find(item=>item.id===plannerTask),future=follow&&(!hasTime||Date.parse(el('plannerFollowDate').value+'T'+el('plannerFollowTime').value+'+08:00')>Date.now());
    el('plannerTaskFocus').disabled=!!task?.needsReview||!!task?.pendingWechatChange||!!task?.done||future;if(el('plannerTaskFocus').disabled)el('plannerTaskFocus').checked=false;
  }
  function openPlannerTask(item){
    plannerTask=item.id;setText('plannerTaskTitle',item.title);el('plannerTaskFocus').checked=item.focusDate===(state.planner?.today||state.dashboard.today);el('plannerTaskState').value=item.workState||'active';el('plannerWaitingFor').value=item.waitingFor||'';el('plannerFollowNote').value=item.followUpNote||'';
    const stamp=Date.parse(item.followUpAt||'');el('plannerFollowDate').value=Number.isFinite(stamp)?chineseDay(new Date(stamp)):'';el('plannerFollowTime').value=Number.isFinite(stamp)?new Date(stamp).toLocaleTimeString('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):'09:00';el('plannerFollowRemind').checked=item.followUpRemind!==false;
    const select=el('plannerTaskProject');select.replaceChildren(new Option('未归属项目',''));for(const project of state.planner?.projects||[])if(!project.archived||project.id===item.projectId)select.add(new Option(project.name+(project.archived?' · 已归档':''),project.id));select.value=item.projectId||'';
    formError('plannerTaskError','');syncPlannerTask();el('plannerTaskDialog').showModal();
  }
  async function savePlannerTask(event){
    event.preventDefault();const submit=event.target.querySelector('[type=submit]');submit.disabled=true;formError('plannerTaskError','');
    try{const workState=el('plannerTaskState').value,date=el('plannerFollowDate').value,time=el('plannerFollowTime').value,followUpAt=workState!=='active'&&date&&time?new Date(date+'T'+time+'+08:00').toISOString():'';await plannerAction({action:'task',id:plannerTask,focus:el('plannerTaskFocus').checked,workState,followUpAt,followUpRemind:!!followUpAt&&el('plannerFollowRemind').checked,waitingFor:workState==='waiting'?el('plannerWaitingFor').value:'',followUpNote:workState==='active'?'':el('plannerFollowNote').value,projectId:el('plannerTaskProject').value});el('plannerTaskDialog').close();toast('安排已保存');}catch(error){formError('plannerTaskError',error.message);}finally{submit.disabled=false;}
  }
  function openProject(project=null,preset=''){
    editingProject=project?.id||'';setText('plannerProjectDialogTitle',project?'编辑项目':'新建项目');el('plannerProjectName').value=project?.name||preset;el('plannerProjectDescription').value=project?.description||'';el('plannerProjectKeywords').value=(project?.keywords|| (preset?[preset]:[])).join('，');el('plannerProjectColor').value=project?.color||'#83e8c1';formError('plannerProjectError','');el('plannerProjectDialog').showModal();el('plannerProjectName').focus();
  }
  async function saveProject(event){
    event.preventDefault();const submit=event.target.querySelector('[type=submit]');submit.disabled=true;formError('plannerProjectError','');
    try{const previous=new Set((state?.planner?.projects||[]).map(project=>project.id));await plannerAction({action:editingProject?'project-update':'project-create',...(editingProject?{id:editingProject}:{}),name:el('plannerProjectName').value,description:el('plannerProjectDescription').value,keywords:el('plannerProjectKeywords').value.split(/[,，;；\n]+/).map(value=>value.trim()).filter(Boolean),color:el('plannerProjectColor').value});if(!editingProject)selectedProject=state.planner?.projects.find(project=>!previous.has(project.id))?.id||'';el('plannerProjectDialog').close();switchPlanner('projects');toast('项目已保存');}catch(error){formError('plannerProjectError',error.message);}finally{submit.disabled=false;}
  }
  function jumpTask(id){
    switchPlanner('today');el('todoFilter').value='all';el('todoSearch').value='';lastTasks='';render(state);const target=[...el('officeTaskWorkspace').querySelectorAll('[data-task-id]')].find(item=>item.dataset.taskId===id);if(target){target.classList.add('planner-highlight');target.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'});setTimeout(()=>target.classList.remove('planner-highlight'),1600);}
  }
  function renderPlanner(data){
    if(!data)return;const planner=data.planner||{focus:[],followUps:[],projects:[],suggestions:[]},today=planner.today||data.dashboard.today;
    const fingerprint=JSON.stringify({planner,todos:data.todos,view:plannerView,minute:Math.floor(Date.now()/60000)});if(fingerprint===lastPlanner)return;lastPlanner=fingerprint;
    setText('plannerFollowCount',planner.followUps?.length||0);setText('plannerProjectCount',(planner.projects||[]).filter(project=>!project.archived).length);setText('plannerNotice',plannerView==='today'?'重点与建议均保留来源':plannerView==='followups'?'回访提醒与原截止提醒分别生效':'归类由你确认 · 保留原始来源');
    if(plannerView==='today'){
      const cards=el('plannerFocusCards');cards.replaceChildren();
      for(const [index,focus]of(planner.focus||[]).entries()){
        const item=data.todos.find(task=>task.id===focus.taskId);if(!item||item.done)continue;const card=node('article','focus-card'),top=node('div','focus-card-top'),check=node('input');check.type='checkbox';check.setAttribute('aria-label','完成今日事项：'+item.title);check.addEventListener('change',safely(async()=>{check.disabled=true;try{await action('todo',{action:'toggle',id:item.id,done:true});}finally{check.disabled=false;}}));
        const badge=node('span','task-state',focus.pinned?'我的重点':'建议先做');badge.title=focus.reason||'';top.append(node('span','focus-number',String(index+1).padStart(2,'0')),badge,check);const title=button(item.title,()=>jumpTask(item.id),'focus-task-title');title.title='查看事项与原文：'+item.title;const meta=node('div','focus-card-meta'),due=node('span','',deadlineText(item,today));due.title=due.textContent;meta.append(node('span','',sourceLabel(item)),due,button(focus.pinned?'取消固定':'固定',safely(()=>plannerAction({action:'focus',id:item.id,enabled:!focus.pinned})),'text-button'));card.append(top,title,meta);cards.append(card);
      }
      if(!cards.children.length){const box=node('div','focus-empty');box.append(node('strong','','今天的节奏，由你安排。'),node('span','','先核对待确认事项，或在下方添加一件要做的事。'));cards.append(box);}
    }else if(plannerView==='followups')renderFollowUps(data);else renderProjects(data);
  }
  function renderFollowUps(data){
    if(!data)return;const rows=data.planner?.followUps||[],filter=el('plannerFollowFilter').value,target=el('plannerFollowList'),due=rows.filter(row=>row.due).length,unscheduled=rows.filter(row=>!row.at).length;
    setText('plannerFollowSummary',`${rows.length} 件等待或暂缓 · ${due} 件已到跟进时间${unscheduled?' · '+unscheduled+' 件未设回访':''}`);target.replaceChildren();
    const matches=rows.filter(row=>filter==='all'||filter==='due'&&row.due||filter==='unscheduled'&&!row.at||filter===row.state);
    if(!matches.length)empty(target,rows.length?'这个范围下，没有需要跟进的事项':'让重要的回复，有个着落。',rows.length?'切换查看范围，查看已安排或尚未设时间的事项。':'在任一待办点“安排 / 项目”，选择等待回复或稍后处理。');
    for(const follow of matches){const item=data.todos.find(task=>task.id===follow.taskId);if(!item)continue;const card=node('article','planner-follow-card'+(follow.due?' due':'')),heading=node('div','planner-follow-card-heading'),main=node('div','planner-follow-card-body'),actions=node('div','planner-follow-actions');heading.append(node('span','task-state',follow.state==='waiting'?'等待回复':'稍后处理'),node('strong','',item.title));main.append(heading,node('p','',`${item.waitingFor?'等待 '+item.waitingFor+' · ':''}${follow.due?'已到跟进时间 · ':''}${plannerDate(follow.at)}`),node('span','planner-follow-source',sourceLabel(item)+' · '+deadlineText(item,data.dashboard.today)));if(item.followUpNote)main.append(node('p','planner-follow-note',item.followUpNote));if(item.followUpNotificationError)main.append(node('p','planner-follow-warning',item.followUpNotificationError));actions.append(button('恢复处理',safely(()=>plannerAction({action:'followup',id:item.id,state:'active',followUpAt:'',remind:false})),'mode-button'),button('调整安排',()=>openPlannerTask(item),'text-button'),button('查看来源',()=>jumpTask(item.id),'text-button'));card.append(main,actions);target.append(card);}
  }
  function renderProjects(data){
    if(!data)return;const projects=data.planner?.projects||[],search=el('plannerProjectSearch').value.trim().toLowerCase(),list=el('plannerProjectList'),detail=el('plannerProjectDetail'),matches=projects.filter(project=>(projectFilter==='all'||projectFilter==='archived'&&project.archived||projectFilter==='active'&&!project.archived)&&(!search||(project.name+' '+project.description).toLowerCase().includes(search)));
    const listScroll=list.scrollTop,previousProject=detail.dataset.projectId;
    if(previousProject)projectWorkspaceState.set(previousProject,{scrollTop:detail.scrollTop,columns:Object.fromEntries([...detail.querySelectorAll('[data-project-source]')].map(column=>[column.dataset.projectSource,column.scrollTop])),expanded:new Set([...detail.querySelectorAll('details[open][data-task-evidence]')].map(item=>item.dataset.taskEvidence)),suggestionsOpen:detail.querySelector('.planner-project-suggestions')?.open??true});
    list.replaceChildren();if(!matches.some(project=>project.id===selectedProject))selectedProject=matches[0]?.id||'';
    for(const project of matches){const tasks=data.todos.filter(task=>task.projectId===project.id),item=button('',()=>{selectedProject=project.id;renderProjects(state);},'planner-project-item'+(project.id===selectedProject?' selected':'')),title=node('strong','',project.name),meta=node('span','',`${tasks.filter(task=>!task.done).length} 件待办 · ${tasks.length} 件事项${project.archived?' · 已归档':''}`);item.style.setProperty('--project-color',project.color||'var(--mint)');item.append(title,meta);list.append(item);}
    if(!matches.length)empty(list,projects.length?'没有匹配项目':'把线索连成项目。',projects.length?'尝试调整搜索词或项目范围。':'从一个客户、合作或目标开始。');
    list.scrollTop=listScroll;const project=projects.find(row=>row.id===selectedProject);detail.replaceChildren();detail.dataset.projectId=project?.id||'';
    if(!project){const box=node('div','card planner-project-empty');box.append(node('span','office-kicker mint','CONNECTED WORK'),node('h2','','让聊天、邮件和文档，围绕同一件事。'),node('p','','新建项目后，可把各处待办归在一起。关键词只提供建议，你确认后才会归类。'),button('＋ 创建第一个项目',()=>openProject(),'primary-button'));const presets=node('div','planner-project-presets');presets.append(node('span','','也可以从常用客户开始：'));for(const name of ['Lenovo','coddietech','huion.cn','hhsyhk'])presets.append(button(name,()=>openProject(null,name),'mode-button'));box.append(presets);detail.append(box);return;}
    const tasks=data.todos.filter(task=>task.projectId===project.id),open=tasks.filter(task=>!task.done),heading=node('header','planner-project-heading'),title=node('div'),controls=node('div','planner-project-controls');title.append(node('span','office-kicker',project.archived?'ARCHIVED PROJECT':'PROJECT WORKSPACE'),node('h2','',project.name));if(project.description)title.append(node('p','',project.description));controls.append(button('编辑项目',()=>openProject(project),'mode-button'),button(project.archived?'恢复项目':'归档',safely(()=>plannerAction({action:'project-update',id:project.id,archived:!project.archived})),'text-button'),button('删除',safely(async()=>{if(confirm('删除这个项目？事项与文档会保留，仅移除项目归属。'))await plannerAction({action:'project-delete',id:project.id});}),'text-button planner-delete'));heading.append(title,controls);detail.append(heading);
    const overview=node('div','planner-project-overview');overview.append(node('span','',`${open.length} 件待完成`),node('span','',`${tasks.filter(task=>task.done).length} 件已完成`),node('span','',`${open.filter(task=>overdue(task,data.dashboard.today)).length} 件已逾期`));const bar=node('i');bar.style.width=(tasks.length?Math.round((tasks.length-open.length)/tasks.length*100):0)+'%';const track=node('div','planner-project-progress');track.append(bar);overview.append(track);detail.append(overview);
    if(data.planner?.suggestionsTruncated)detail.append(node('p','planner-suggestion-limit',`归类建议较多：本次展示前 ${data.planner.suggestions.length} 条，共 ${data.planner.suggestionCount} 条；确认或忽略后继续显示其余建议。`));
    const documents=node('section','planner-project-documents'),docHeader=node('header');docHeader.append(node('h3','','项目文档'));const docSelect=node('select');docSelect.setAttribute('aria-label','选择要关联的文档');docSelect.add(new Option('关联已有文档…',''));for(const doc of data.documents.filter(doc=>!(project.documentIds||[]).includes(doc.id)))docSelect.add(new Option(doc.title,doc.id));docHeader.append(docSelect,button('关联',safely(async()=>{if(!docSelect.value){toast('先选择一篇文档');return;}await plannerAction({action:'project-link-document',projectId:project.id,documentId:docSelect.value,enabled:true});}),'mode-button'));documents.append(docHeader);const docLinks=node('div','planner-project-doc-links');for(const doc of data.documents.filter(doc=>(project.documentIds||[]).includes(doc.id))){const chip=node('span','planner-document-chip');chip.append(link(doc.title,doc.url),button('×',safely(()=>plannerAction({action:'project-link-document',projectId:project.id,documentId:doc.id,enabled:false})),'text-button'));docLinks.append(chip);}if(!docLinks.children.length)docLinks.append(node('span','planner-muted','关联已有飞书文档入口，保留访问权限设置。'));documents.append(docLinks);detail.append(documents);
    const board=node('div','planner-project-board');for(const [source,label]of[['wechat','微信事项'],['mail','邮箱事项'],['manual','我的事项']]){const column=node('section','card planner-project-column'),items=tasks.filter(task=>taskSource(task)===source);column.append(node('h3','',label+' · '+items.filter(task=>!task.done).length));const rows=node('div','office-list');rows.dataset.projectSource=source;for(const item of items)rows.append(taskRow(item,data,data.dashboard.today,{showProject:false}));if(!items.length)empty(rows,'这里还没有事项','在待办“安排 / 项目”中选择本项目，或确认下方归类建议。');column.append(rows);board.append(column);}detail.append(board);
    const suggestions=(data.planner?.suggestions||[]).filter(row=>row.projectId===project.id);if(suggestions.length){const box=node('details','planner-project-suggestions');box.open=true;box.append(node('summary','',`待归类建议 · ${suggestions.length} 项`));for(const suggestion of suggestions){const task=data.todos.find(item=>item.id===suggestion.taskId);if(!task)continue;const row=node('div','planner-suggestion-row'),text=node('div');text.append(node('strong','',task.title),node('span','',sourceLabel(task)+' · '+suggestion.reason));row.append(text,button('归入项目',safely(()=>plannerAction({action:'project-assign',id:task.id,projectId:project.id})),'mode-button'),button('忽略',safely(()=>plannerAction({action:'reject-suggestion',id:task.id,projectId:project.id})),'text-button'));box.append(row);}detail.append(box);}
    const saved=projectWorkspaceState.get(project.id);if(saved){for(const column of detail.querySelectorAll('[data-project-source]'))column.scrollTop=saved.columns[column.dataset.projectSource]||0;for(const evidence of detail.querySelectorAll('details[data-task-evidence]'))evidence.open=saved.expanded.has(evidence.dataset.taskEvidence);const suggestionsBox=detail.querySelector('.planner-project-suggestions');if(suggestionsBox)suggestionsBox.open=saved.suggestionsOpen;}detail.scrollTop=saved?.scrollTop||0;
  }
  function goMail(category='all',id='',folder='INBOX'){window.dispatchEvent(new CustomEvent('jef:openMail',{detail:{category,id,folder}}));window.jefSwitchView('mailbox');}
  function taskRow(item,data,today,{showProject=true}={}){
    const row=node('div','todo-item'+(item.done?' done':'')+(item.wechatSessionId?' wechat-todo-item':'')),check=node('input'),body=node('div','todo-body');row.dataset.taskId=item.id;check.type='checkbox';check.checked=item.done;check.setAttribute('aria-label','完成待办：'+item.title);
    check.addEventListener('change',safely(async()=>{check.disabled=true;try{await action('todo',{action:'toggle',id:item.id,done:check.checked});}catch(error){check.checked=item.done;throw error;}finally{check.disabled=false;}}));
    const titleLine=node('div','todo-title-line');titleLine.append(node('p','todo-title',item.title));
    if(item.needsReview&&!item.done)titleLine.append(node('span','task-state task-state-review','待确认'));
    else if(item.cancelled)titleLine.append(node('span','task-state','已取消'));
    else if(item.done)titleLine.append(node('span','task-state','已完成'));
    if(!item.done&&item.workState==='waiting')titleLine.append(node('span','task-state task-state-waiting','等待回复'));
    if(!item.done&&item.workState==='snoozed')titleLine.append(node('span','task-state task-state-waiting','稍后处理'));
    body.append(titleLine);
    const note=node('div','todo-meta');note.append(node('span',overdue(item,today)?'task-date overdue':'task-date',deadlineText(item,today)),node('span','task-origin',item.source||'手动添加'));body.append(note);
    const project=data.planner?.projects?.find(project=>project.id===item.projectId);if(showProject&&project)note.append(button(project.name,()=>{selectedProject=project.id;projectFilter=project.archived?'archived':'active';el('plannerProjectFilter').value=projectFilter;switchPlanner('projects');},'task-project-tag'));
    if(!item.done&&item.followUpAt&&item.workState!=='active')body.append(node('span','task-follow-date','回访 '+plannerDate(item.followUpAt)+(item.waitingFor?' · 等待 '+item.waitingFor:'')));
    if(!item.done&&Number.isFinite(deadline(item))&&Number.isInteger(item.remindBeforeMinutes)&&item.remindBeforeMinutes>=0)body.append(reminderNote(item));
    if(item.notes)body.append(node('p','task-notes',item.notes));
    if(item.evidence){const details=node('details','task-evidence');details.dataset.taskEvidence=item.id;details.append(node('summary','','查看原文依据'),node('p','',item.evidence));body.append(details);}
    if(item.pendingWechatChange){const c=item.pendingWechatChange,p=node('div','wechat-task-change');p.append(node('strong','','微信新消息建议'+({update:'调整',cancel:'取消',complete:'完成'}[c.action]||'更新')+'此事项'),node('p','',c.action==='update'?c.title+(c.due?' · 截止 '+c.due:' · 未约定日期'):c.reason),node('small','',c.evidence));body.append(p);}
    const actions=node('div','task-actions');
    actions.append(button('编辑内容 / 提醒',()=>editTask(item),'text-button'));
    if(!item.done)actions.append(button('安排 / 项目',()=>openPlannerTask(item),'text-button'));
    if(item.mailId)actions.append(button('查看来源邮件',()=>{if(item.mailAccount!==data.qq.mailbox?.account){toast('请先连接该待办对应的原邮箱');return;}goMail('all',item.mailId,item.mailFolder||'INBOX');},'text-button'));
    if(item.needsReview&&!item.done)actions.append(button(item.pendingWechatChange?'确认这项变更':'确认待办',safely(()=>action('todo',{action:'confirm',id:item.id})),'review-task'));
    body.append(actions);
    const remove=button('×',safely(()=>action('todo',{action:'remove',id:item.id})),'office-remove');remove.setAttribute('aria-label','删除待办：'+item.title);row.append(check,body,remove);return row;
  }
  function renderTasks(all,matches,data,today){
    const fingerprint=JSON.stringify({todos:all,projects:(data.planner?.projects||[]).map(({id,name,color,archived})=>({id,name,color,archived})),today,filter:el('todoFilter').value,search:el('todoSearch')?.value||'',overdue:all.map(item=>overdue(item,today)),mailAccount:data.qq.mailbox?.account});
    if(fingerprint===lastTasks)return;lastTasks=fingerprint;
    const definitions=[['wechat','wechatTodoList','wechatTodoCount','wechatTodoMeta','微信','关注会话中的明确约定、邀请和工作安排会汇总到这里。'],['mail','mailTodoList','mailTodoCount','mailTodoMeta','邮箱','邮件中提取的工作请求和手动生成的邮件待办会汇总到这里。'],['manual','todoList','manualTodoCount','manualTodoMeta','手动','添加自己的安排，或从会议纪要确认导入行动项。']];
    el('officeView').dataset.taskVolume=all.filter(matches).length>10?'busy':'sparse';
    for(const [source,listId,countId,metaId,label,note]of definitions){
      const target=el(listId);if(!target)continue;
      const items=all.filter(item=>taskSource(item)===source),visible=items.filter(matches),open=items.filter(item=>!item.done),review=open.filter(item=>item.needsReview);
      setText(countId,open.length);
      if(metaId)setText(metaId,`显示 ${visible.length} 项 · ${open.length} 项待完成${review.length?' · '+review.length+' 项待确认':''}`);
      const scrollTop=target.scrollTop,expanded=new Set([...target.querySelectorAll('details[open][data-task-evidence]')].map(item=>item.dataset.taskEvidence));
      target.replaceChildren();
      if(!visible.length)empty(target,items.length?'当前筛选下没有事项':'这里还没有'+label+'待办',items.length?'切换上方筛选，查看这个来源的其他事项。':note);
      for(const item of visible)target.append(taskRow(item,data,today));
      for(const details of target.querySelectorAll('details[data-task-evidence]'))details.open=expanded.has(details.dataset.taskEvidence);
      target.scrollTop=scrollTop;
    }
  }
  function render(data){
    window.dispatchEvent(new CustomEvent('jef:todoSnapshot',{detail:{todos:data.todos}}));
    state=data;lastSnapshot=JSON.stringify(data);lastRenderMinute=Math.floor(Date.now()/60000);
    const d=data.dashboard,today=d.today,sortTime=item=>Number.isFinite(deadline(item))?deadline(item):item.due?Date.parse(item.due+'T23:59:59'):Infinity,all=[...data.todos].sort((a,b)=>Number(a.done)-Number(b.done)||Number(!!b.needsReview)-Number(!!a.needsReview)||sortTime(a)-sortTime(b)||b.createdAt-a.createdAt),filter=el('todoFilter').value;
    const query=(el('todoSearch')?.value||'').trim().toLocaleLowerCase();
    const matches=t=>(filter==='all'||(filter==='done'?t.done:!t.done&&(filter==='open'||filter==='today'&&t.due===today||filter==='overdue'&&overdue(t,today)||filter==='review'&&t.needsReview)))&&(!query||[t.title,t.source,t.notes,t.waitingFor].filter(Boolean).join(' ').toLocaleLowerCase().includes(query));
    for(const [id,value] of [['officeToday',d.todayTasks],['officeOverdue',all.filter(item=>overdue(item,today)).length],['officeReview',d.reviewTasks],['officeWork',d.mail?.counts.workPending??'--'],['officeInvoices',d.mail?.invoice.pending??'--'],['officeDone',d.completedToday],['todoCount',d.openTasks]])setText(id,value);
    el('officeStatus').textContent=tabRefreshing?'正在更新邮箱、文档与待办…':paused?'页面刷新已暂停':`${d.openTasks} 项待办 · ${d.reviewTasks} 项待确认`;
    renderTasks(all,matches,data,today);
    renderTaskScope(data);
    renderPlanner(data);
    const completed=all.filter(t=>t.done).length,percent=all.length?Math.round(completed/all.length*100):0;
    if(el('officeProgress'))el('officeProgress').replaceChildren(document.createTextNode(percent),node('small','','% 已完成'));if(el('officeProgressBar'))el('officeProgressBar').style.width=percent+'%';
    const next=all.filter(t=>!t.done&&t.due).sort((a,b)=>a.due.localeCompare(b.due))[0];setText('officeNext',next?'下一截止日 '+next.due+' · '+next.title:'没有临近截止的事项，按自己的节奏推进。');
    setText('officeQQState',data.qq.connected?(data.qq.syncing?'邮箱正在更新':data.qq.error?'邮箱同步待恢复':'近 20 天每 5 分钟 · 历史每 2 天'):'邮箱待连接');
    const f=data.feishu;el('feishuState').textContent=f.error||(f.connected?'应用已连接 · '+data.documents.filter(d=>d.status==='live').length+' 篇可读取':'文档入口已就绪 · 正文待授权');el('feishuConnect').textContent=f.connected?'管理飞书':'配置飞书';el('feishuSync').disabled=!f.connected||f.syncing;
    const documentsFingerprint=JSON.stringify(data.documents);if(documentsFingerprint===lastDocuments)return;lastDocuments=documentsFingerprint;
    const docs=el('documentList');docs.replaceChildren();
    if(!data.documents.length)empty(docs,'固定常用文档','添加飞书文档链接，随时打开。');
    for(const item of data.documents){const card=node('div','office-entry'),actions=node('div','office-entry-actions');card.append(link(item.title,item.url));
      actions.append(node('span','',item.status==='live'?'正文已同步':item.status==='unavailable'?'读取待授权':'文档快捷入口'),button('移除',safely(()=>action('document',{action:'remove',id:item.id}))));card.append(actions);if(item.error)card.append(node('p','',item.error));docs.append(card);
    }
  }
  function update(force=false){
    if(busy)return force===true?readPending.then(()=>update(true)):readPending;
    if(force!==true&&(paused||document.hidden||activeView!=='office'))return Promise.resolve();busy=true;
    readPending=(async()=>{
      try{const response=await fetch('/api/office',{signal:AbortSignal.timeout(12000)}),data=await response.json();if(!response.ok)throw new Error(data.error||'待办数据暂不可用');if(JSON.stringify(data)!==lastSnapshot||lastRenderMinute!==Math.floor(Date.now()/60000))render(data);return true;}
      catch(error){el('officeStatus').textContent=error.message||'本机服务暂时无法连接';return false;}finally{busy=false;readPending=null;}
    })();return readPending;
  }
  function refreshTab(){
    if(tabRefreshPending)return tabRefreshPending;
    tabRefreshing=true;el('officeStatus').textContent='正在更新邮箱、文档与待办…';
    tabRefreshPending=(async()=>{
      let notice='';
      try{
        if(!state)await update(true);
        const providers=['qq','feishu'].filter(key=>state?.[key]?.connected);
        const results=await Promise.allSettled(providers.map(async key=>{
          const response=await fetch('/api/office/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:key}),signal:AbortSignal.timeout(75000)}),data=await response.json();
          if(!response.ok)throw new Error(data.error||'待办来源暂时无法更新');return data.sync?.[key];
        }));
        const failed=results.find(result=>result.status==='rejected'||result.value?.status==='error');
        notice=failed?(failed.reason?.message||failed.value.message):results.some(result=>result.value?.status==='updated')?'邮箱与文档数据已更新':results.some(result=>result.value?.status==='cooldown')?'刚刚已同步 · 已读取最新待办':'待办数据已更新';
        if(providers.includes('qq'))window.dispatchEvent(new Event('jef:mailChanged'));
      }catch(error){notice=error.message||'待办更新未完成，已保留原有记录';}
      finally{tabRefreshing=false;lastSnapshot='';const loaded=await update(true);if(loaded)el('officeStatus').textContent=notice;tabRefreshPending=null;}
    })();return tabRefreshPending;
  }
  mountPlanner();
  el('todoForm').addEventListener('submit',async event=>{
    event.preventDefault();const submit=event.target.querySelector('button');submit.disabled=true;
    formError('todoFormError','');
    try{const fields=taskFields('todo');await action('todo',{action:'add',title:el('todoTitle').value,...fields});el('todoTitle').value='';el('todoDue').value='';if(el('todoTime'))el('todoTime').value='18:00';if(el('todoRemind'))el('todoRemind').checked=true;if(el('todoRemindBefore'))el('todoRemindBefore').value='15';if(el('todoNotes'))el('todoNotes').value='';syncReminderFields('todo');toast('手动待办已添加');}catch(error){formError('todoFormError',error.message);toast(error.message);}finally{submit.disabled=false;}
  });
  el('documentForm').addEventListener('submit',async event=>{
    event.preventDefault();const submit=event.target.querySelector('button');submit.disabled=true;
    try{await action('document',{action:'add',title:el('documentTitle').value,url:el('documentUrl').value});el('documentTitle').value='';el('documentUrl').value='';toast('文档入口已添加');}catch(error){toast(error.message);}finally{submit.disabled=false;}
  });
  function openDialog(selected){
    provider=selected;el('qqFields').hidden=provider!=='qq';el('feishuFields').hidden=provider!=='feishu';
    el('officeDialogTitle').textContent=provider==='qq' ? '连接 QQ 邮箱' : '接入飞书文档';
    el('officeConnectIntro').textContent=provider==='qq' ? '只读同步收件箱，在本机分类、阅读并提取待办。' : '已有文档入口可直接打开；配置应用后可同步授权文档的正文。';
    el('officeRemember').checked=state?.[provider]?.remembered===true;el('officeDisconnect').hidden=!state?.[provider]?.connected;
    el('qqEmail').value=state?.qq?.email||'';el('officeConnectError').textContent='';el('officeDialog').showModal();el(provider==='qq' ? 'qqEmail' : 'feishuAppId').focus();
  }
  el('qqConnect').addEventListener('click',safely(async()=>{const r=await fetch('/api/office');if(!r.ok)throw new Error('暂时无法读取连接');render(await r.json());openDialog('qq');}));el('feishuConnect').addEventListener('click',()=>openDialog('feishu'));
  el('officeConnectForm').addEventListener('submit',async event=>{
    event.preventDefault();const submit=el('officeConnectSubmit');submit.disabled=true;submit.textContent='正在验证…';el('officeConnectError').textContent='';
    try{
      const fields=provider==='qq' ? {email:el('qqEmail').value,code:el('qqCode').value} : {appId:el('feishuAppId').value,appSecret:el('feishuAppSecret').value};
      await action('connect',{provider,...fields,remember:el('officeRemember').checked});el('officeDialog').close();toast(provider==='qq' ? 'QQ 邮箱只读连接成功' : '飞书应用已连接，请查看文档读取状态');
    }catch(error){el('officeConnectError').textContent=error.message;}finally{el('qqCode').value='';el('feishuAppSecret').value='';submit.disabled=false;submit.textContent='验证并连接';}
  });
  el('officeDialog').addEventListener('close',()=>{el('qqCode').value='';el('feishuAppSecret').value='';});
  el('officeDisconnect').addEventListener('click',async()=>{
    try{await action('disconnect',{provider});el('officeDialog').close();toast('连接及本机保存的信息已清除');}catch(error){el('officeConnectError').textContent=error.message;}
  });
  for(const [id,selected]of [['feishuSync','feishu']])el(id).addEventListener('click',async()=>{
    el(id).disabled=true;try{await action('sync',{provider:selected});}catch(error){toast(error.message);}finally{el(id).disabled=!state?.[selected]?.connected;}
  });
  el('todoFilter').addEventListener('change',()=>{if(state)render(state);});
  el('taskEditForm').addEventListener('submit',async e=>{e.preventDefault();const submit=e.target.querySelector('button');submit.disabled=true;formError('taskEditError','');try{await action('todo',{action:'edit',id:editingTask,title:el('editTaskTitle').value,...taskFields('editTask')});el('taskEditDialog').close();}catch(error){formError('taskEditError',error.message);toast(error.message);}finally{submit.disabled=false;}});
  for(const prefix of ['todo','editTask'])for(const field of ['Due','Time','Remind'])el(prefix+field)?.addEventListener('change',()=>syncReminderFields(prefix));
  syncReminderFields('todo');syncReminderFields('editTask');
  document.querySelectorAll('[data-task-filter]').forEach(b=>b.addEventListener('click',()=>{el('todoFilter').value=b.dataset.taskFilter;if(state)render(state);}));
  el('officeWorkMail')?.addEventListener('click',()=>goMail('work'));el('officeInvoiceMail')?.addEventListener('click',()=>goMail('invoice'));el('officeGoMailbox')?.addEventListener('click',()=>goMail());
  window.addEventListener('jef:mailChanged',()=>{lastSnapshot='';update();});
  window.addEventListener('jef:officeChanged',event=>{lastSnapshot='';update(event.detail?.force===true&&activeView==='office');});
  window.addEventListener('jef:tabrefresh',event=>{if(event.detail?.view==='office'){const pending=refreshTab();event.detail.waitUntil?.(pending);}});
  window.addEventListener('pulse:view',()=>{if(activeView==='office'){sizeOfficePage();update();}});
  window.addEventListener('jef:viewchange',event=>{if(event.detail?.view==='office'){sizeOfficePage();update();}});
  document.addEventListener('visibilitychange',update);
  el('pauseButton').addEventListener('click',()=>{if(activeView==='office'){if(paused)el('officeStatus').textContent='页面刷新已暂停 · 已连接邮箱继续后台同步';else{lastSnapshot='';update();}}});
  setInterval(update,30000);if(activeView==='office'){const pending=update();window.jefPageLoading?.initial('office',pending);}
})();
