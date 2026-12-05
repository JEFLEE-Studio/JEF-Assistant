import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {ImapFlow} from 'imapflow';
import {MailboxArchive,messageParts,bodyText,TEXT_LIMIT,ATTACHMENT_LIMIT,MAIL_INDEX_LIMIT,MAIL_SCAN_BATCH,MAIL_RECENT_DAYS,MAIL_HISTORY_INTERVAL,MAIL_REFRESH_INTERVAL} from './mailbox.mjs';
import {folderPath,folderKey,mailboxFolders,defaultFilingRules,filingPlan} from './mail-folders.mjs';
import {runFiling} from './mail-filing.mjs';
import {ensureWorkFolder,scanWorkInbox} from './mail-work.mjs';
import {TaskReminders,resetTaskReminder,cancelTaskReminder,cancelFollowUpReminder} from './task-reminders.mjs';
import {mutatePlanner,plannerSnapshot} from './office-planner.mjs';
import {initialTaskPolicy,taskTimestamp,taskSourceInRange,wechatTaskSourceTime,automaticSourceTask} from './task-source-policy.mjs';

const FEISHU='https://open.feishu.cn/open-apis';
const INITIAL_DOC='';
const clean=(value,max=300)=>typeof value==='string' ? value.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,max) : '';
const syncStages={connect:'连接邮箱',open:'打开收件箱',status:'核对邮件总数',search:'核对邮件列表',unread:'核对已读状态',metadata:'读取新增邮件',save:'保存本机索引',analysis:'整理邮件内容'};
function mailSyncError(error,stage){
  const code=typeof error.code==='string'&&/^[A-Za-z_0-9]{1,40}$/.test(error.code)?error.code:'UNKNOWN';
  const auth=error.authenticationFailed===true,timeout=['MAIL_SYNC_TIMEOUT','CONNECT_TIMEOUT','GREETING_TIMEOUT','ETIMEOUT','ETIMEDOUT'].includes(code);
  const disconnected=['ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','NoConnection','EConnectionClosed','StateLogout','ClosedAfterConnectTLS','ClosedAfterConnectText'].includes(code);
  const message=auth?'QQ 邮箱登录被拒绝，请核对 IMAP 服务和授权码':stage==='save'?'QQ 邮件同步未完成：本机索引保存失败，原有记录已保留':`QQ 邮件同步未完成：${syncStages[stage]||'读取邮件'}${timeout?'超时':disconnected?'时连接中断':'时未成功'}，已保留原有记录，稍后自动重试`;
  return Object.assign(new Error(message),{code,retryable:!auth&&stage!=='save'&&(timeout||disconnected)});
}
export function documentLink(value){
  let url;try{url=new URL(value);}catch{throw new Error('请输入完整的飞书文档链接');}
  const match=url.pathname.match(/^\/docx\/([A-Za-z0-9]{10,128})\/?$/);
  if(url.protocol!=='https:'||url.port||url.username||url.password||!url.hostname.endsWith('.feishu.cn')||!match)throw new Error('当前支持飞书 docx 文档链接');
  return {url:url.origin+'/docx/'+match[1],token:match[1]};
}
function dueDate(value){
  if(!value)return '';
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw new Error('截止日期无效');
  return value;
}
function taskFields(input,current={}){
  const own=key=>Object.hasOwn(input,key),fields={due:own('due')?dueDate(input.due):current.due||''};
  let dueAt=current.dueAt||'',lead=current.remindBeforeMinutes??null;
  if(own('notes')){
    if(typeof input.notes!=='string'||input.notes.length>2000)throw new Error('待办备注最多 2000 字');
    fields.notes=input.notes.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,' ').trim();
  }
  if(own('dueAt')){
    if(typeof input.dueAt!=='string')throw new Error('具体截止时间无效');
    dueAt=input.dueAt;
    if(dueAt){
      const parts=dueAt.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](\d{2}):(\d{2}))$/);
      if(!parts||Number(parts[2])>23||Number(parts[3])>59||Number(parts[4]||0)>59||Number(parts[6]||0)>14||Number(parts[7]||0)>59||Number(parts[6])===14&&Number(parts[7])!==0)throw new Error('具体截止时间无效，请填写带时区的完整时间');
      dueDate(parts[1]);const stamp=Date.parse(dueAt);if(!Number.isFinite(stamp))throw new Error('具体截止时间无效');dueAt=new Date(stamp).toISOString();
    }
  }else if(own('due')&&fields.due!==(current.due||'')&&dueAt){dueAt='';lead=null;}
  if(own('remindBeforeMinutes')){
    if(input.remindBeforeMinutes!==null&&![0,15,60,1440].includes(input.remindBeforeMinutes))throw new Error('提醒时间应为截止时、提前 15 分钟、1 小时、1 天或关闭');
    lead=input.remindBeforeMinutes;
  }
  if(dueAt){
    const localDate=dueDate(new Date(Date.parse(dueAt)+8*3600000).toISOString().slice(0,10));
    if(own('due')&&fields.due&&fields.due!==localDate)throw new Error('截止日期与具体时间不一致，请按北京时间填写');
    fields.due=localDate;
  }
  if(lead!==null&&!dueAt)throw new Error('请先填写具体截止时间，再设置提醒');
  const explicit=own('dueAt')||own('remindBeforeMinutes'),changed=dueAt!==(current.dueAt||'')||lead!==(current.remindBeforeMinutes??null);
  if(explicit||changed||Object.hasOwn(current,'dueAt'))fields.dueAt=dueAt;
  if(explicit||changed||Object.hasOwn(current,'remindBeforeMinutes'))fields.remindBeforeMinutes=lead;
  return {fields,reset:changed||explicit&&!current.reminderStatus};
}
function wechatDecisionKey(session,decision,evidence){
  return createHash('sha256').update(JSON.stringify({account:session.accountId||session.selfWxid||'',sessionId:session.id,action:decision.action,taskId:decision.action==='create'?'':decision.taskId||'',messageIds:[...new Set(evidence.map(message=>message.id))].sort(),title:clean(decision.title,240).replace(/\s+/g,' '),due:dueDate(decision.due)})).digest('hex');
}
export class OfficeService{
  constructor({directory,store,fetcher=fetch,imapFactory=options=>new ImapFlow(options),clock=Date.now,monitor=true,notifier,automaticTaskStartAt}={}){
    this.directory=directory;this.store=store;this.fetcher=fetcher;this.imapFactory=imapFactory;this.clock=clock;this.monitor=monitor;this.automaticTaskStartAt=automaticTaskStartAt;
    this.credentials={};this.cache={};this.errors={};this.attempts={};this.inflight={};this.generations={qq:0,feishu:0};
    this.writes=Promise.resolve();this.secretWrites=Promise.resolve();this.authBusy=false;this.timer=null;this.closed=false;this.mailClients=new Set();this.archives=new Map();this.mailRefreshTimer=null;this.mailNextSyncAt=null;this.mailProgress=null;this.mailLastFailure=null;this.mailRetryCount=0;
    this.folderInflight=new Map();this.folderAttempts=new Map();this.folderErrors=new Map();this.mailProgresses=new Map();this.activeMailFolder='INBOX';this.filingInflight=null;
    this.reminders=new TaskReminders({getTasks:()=>this.data?.todos||[],save:()=>this.save(),clock,...(notifier?{notifier}:{})});
    this.meetingImports=Promise.resolve();
    this.plannerActions=Promise.resolve();
  }
  async load(){
    if(!this.loading)this.loading=(async()=>{
      await fs.mkdir(this.directory,{recursive:true});
      const filename=path.join(this.directory,'.pulse-office.json');
      try{const raw=await fs.readFile(filename,'utf8');if(raw.length>2000000)throw new Error();const saved=JSON.parse(raw);if(!Array.isArray(saved.todos)||!Array.isArray(saved.documents))throw new Error();this.data=saved;}
      catch(error){if(error.code!=='ENOENT')throw new Error('办公数据暂时无法读取，原文件已保留');this.data={version:1,todos:[],documents:[]};await this.save();}
      await this.initializeTaskSourcePolicy();
      try{const saved=await this.store?.load();if(saved?.kind==='JEF.office.v1'){for(const provider of ['qq','feishu'])if(saved[provider])this.credentials[provider]={...saved[provider],remember:true};}}catch{this.restoreFailed=true;}
      if(this.monitor&&!this.closed){this.timer=setInterval(()=>{this.refresh('qq').catch(()=>{});},MAIL_REFRESH_INTERVAL);this.timer.unref();if(this.credentials.qq)setTimeout(()=>this.refresh('qq').catch(()=>{}),50).unref();this.reminders.start();this.workTimer=setInterval(()=>scanWorkInbox(this).catch(()=>{}),30000);this.workTimer.unref();}
    })();
    return this.loading;
  }
  async initializeTaskSourcePolicy(){
    let changed=false;
    if(!this.data.taskPolicy){this.data.taskPolicy=initialTaskPolicy(this.clock(),this.automaticTaskStartAt);changed=true;}
    const policy=this.data.taskPolicy;
    if(taskTimestamp(policy.automaticTaskStartAt)===null||policy.timeZone!=='Asia/Shanghai')throw new Error('待办时间范围无法读取，原有记录已保留');
    if(policy.migrationVersion!==1){
      const active=[],archive=[...(this.data.backgroundTaskArchive||[])],mailIndexes=new Map();
      for(const task of this.data.todos){
        if(!automaticSourceTask(task)){active.push(task);continue;}
        let timestamp=task.wechatSessionId?wechatTaskSourceTime(task):taskTimestamp(task.sourceMessageAt);
        if(timestamp===null&&!task.wechatSessionId){
          const source=task.sourceMail?.match(/^qq:([a-f0-9]{20}):(.+)$/),account=task.mailAccount||source?.[1],id=task.mailId||source?.[2];
          if(/^[a-f0-9]{20}$/.test(account||'')&&id){
            const suffix=task.mailFolder&&task.mailFolder!=='INBOX'?'-'+folderKey(folderPath(task.mailFolder)):id.match(/^f([a-f0-9]{16}):/)?.[1]?'-'+id.slice(1,17):'';
            const filename=path.join(this.directory,'.pulse-mailbox-'+account+suffix+'.json');
            if(!mailIndexes.has(filename)){try{const raw=await fs.readFile(filename,'utf8');const data=raw.length<=48000000?JSON.parse(raw):null;mailIndexes.set(filename,data?.account===account&&Array.isArray(data.items)?new Map(data.items.map(mail=>[mail.id,mail])):null);}catch{mailIndexes.set(filename,null);}}
            const mail=mailIndexes.get(filename)?.get(id);timestamp=taskTimestamp(mail?.receivedAt)??taskTimestamp(mail?.date);
          }
        }
        if(taskSourceInRange(timestamp,policy.automaticTaskStartAt,this.clock())){task.sourceMessageAt=timestamp;active.push(task);continue;}
        archive.push({task:structuredClone(task),sourceMessageAt:timestamp,reason:timestamp!==null&&timestamp<policy.automaticTaskStartAt?'before-start':'unknown-time',archivedAt:this.clock()});
        cancelTaskReminder(task);cancelFollowUpReminder(task);
        if(task.sourceMail)this.data.dismissedMailTasks=[...new Set([...(this.data.dismissedMailTasks||[]),task.sourceMail])].slice(-5000);
        if(task.wechatDecisionKey)this.data.dismissedWechatDecisions=[...new Set([...(this.data.dismissedWechatDecisions||[]),task.wechatDecisionKey])].slice(-5000);
        else if(task.wechatEvidenceKeys)this.data.dismissedWechatTasks=[...new Set([...(this.data.dismissedWechatTasks||[]),...task.wechatEvidenceKeys])].slice(-5000);
      }
      this.data.todos=active;this.data.backgroundTaskArchive=archive;policy.migrationVersion=1;changed=true;
    }
    if(changed)await this.save();
  }
  save(){
    this.writes=this.writes.catch(()=>{}).then(async()=>{
      const target=path.join(this.directory,'.pulse-office.json'),temporary=target+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(temporary,JSON.stringify(this.data),{mode:0o600});await fs.rename(temporary,target);}finally{await fs.unlink(temporary).catch(()=>{});}
    });return this.writes;
  }
  persist(){
    this.secretWrites=this.secretWrites.catch(()=>{}).then(async()=>{
      const saved={kind:'JEF.office.v1'};
      for(const provider of ['qq','feishu']){const c=this.credentials[provider];if(c?.remember)saved[provider]=provider==='qq' ? {email:c.email,code:c.code} : {appId:c.appId,appSecret:c.appSecret};}
      if(saved.qq||saved.feishu)await this.store?.save(saved);else await this.store?.clear();
    });return this.secretWrites;
  }
  async snapshot(){
    await this.load();const archive=this.credentials.qq ? await this.archiveFor(this.credentials.qq.email) : null;
    const mailSummary=archive?.summary()||null,today=new Date(this.clock()+8*3600000).toISOString().slice(0,10),open=this.data.todos.filter(t=>!t.done);
    return {
      todos:this.data.todos,
      documents:this.data.documents.map(doc=>({...doc,...(this.cache.feishu?.documents.find(d=>d.id===doc.id)||{})})),
      qq:{connected:!!this.credentials.qq,remembered:!!this.credentials.qq?.remember,email:this.credentials.qq?.email||'',...this.cache.qq,mailbox:mailSummary,error:this.errors.qq||'',syncing:!!this.inflight.qq},
      feishu:{connected:!!this.credentials.feishu,remembered:!!this.credentials.feishu?.remember,updatedAt:this.cache.feishu?.updatedAt||null,error:this.errors.feishu||'',syncing:!!this.inflight.feishu},
      restoreFailed:!!this.restoreFailed,
      planner:plannerSnapshot(this.data,this.clock()),
      taskPolicy:{...this.data.taskPolicy,archivedCount:this.data.backgroundTaskArchive?.length||0,unknownTimeCount:this.data.backgroundTaskArchive?.filter(entry=>entry.reason==='unknown-time').length||0},
      dashboard:{today,openTasks:open.length,todayTasks:open.filter(t=>t.due===today).length,overdueTasks:open.filter(t=>t.due&&t.due<today).length,reviewTasks:open.filter(t=>t.needsReview).length,completedToday:this.data.todos.filter(t=>t.done&&t.completedAt&&new Date(t.completedAt+8*3600000).toISOString().slice(0,10)===today).length,mail:mailSummary}
    };
  }
  async todo(input){
    await this.load();const {action,id}=input;
    if(action==='history-list')return {...await this.snapshot(),historicalTasks:(this.data.backgroundTaskArchive||[]).map(entry=>({id:entry.task.id,title:entry.task.title,source:entry.task.source,sourceMessageAt:entry.sourceMessageAt,reason:entry.reason,done:entry.task.done===true}))};
    if(action==='restore-history'){
      const entry=this.data.backgroundTaskArchive?.find(row=>row.task.id===id);if(!entry)throw new Error('这条历史事项已不在归档中');
      if(this.data.todos.length>=500)throw new Error('待办已达 500 条，请先清理已完成事项');
      if(this.data.todos.some(task=>task.id===id))throw new Error('这条事项已在待办列表中');
      const task={...structuredClone(entry.task),historicalTaskOverride:true,restoredAt:this.clock(),focusDate:'',workState:'active',followUpAt:'',followUpRemind:false,remindBeforeMinutes:null};cancelTaskReminder(task);cancelFollowUpReminder(task);
      const todos=this.data.todos,archive=this.data.backgroundTaskArchive;this.data.todos=[task,...todos];this.data.backgroundTaskArchive=archive.filter(row=>row!==entry);
      try{await this.save();}catch(error){this.data.todos=todos;this.data.backgroundTaskArchive=archive;throw error;}
      return this.snapshot();
    }
    if(action==='add'){
      const title=clean(input.title,240);if(!title)throw new Error('请输入待办内容');if(this.data.todos.length>=500)throw new Error('待办已达 500 条，请先清理已完成事项');
      const {fields,reset}=taskFields(input),item={id:randomUUID(),title,...fields,done:false,createdAt:this.clock(),source:clean(input.source,100)};
      if(reset)resetTaskReminder(item,this.clock());this.data.todos.unshift(item);
    }else{
      const item=this.data.todos.find(t=>t.id===id);if(!item)throw new Error('这条待办已不存在');
      if(action==='edit'){const title=clean(input.title,240);if(!title)throw new Error('请输入待办内容');const {fields,reset}=taskFields(input,item);Object.assign(item,{title,...fields,needsReview:false});if(reset)resetTaskReminder(item,this.clock());delete item.pendingWechatChange;}
      else if(action==='toggle'){if(typeof input.done!=='boolean')throw new Error('待办状态无效');item.done=input.done;item.completedAt=input.done ? this.clock() : null;if(input.done){cancelTaskReminder(item);cancelFollowUpReminder(item);}}
      else if(action==='confirm'){
        const change=item.pendingWechatChange;
        if(change){if(change.action==='update'){if(item.due!==change.due&&item.dueAt){item.dueAt='';item.remindBeforeMinutes=null;cancelTaskReminder(item);}item.title=change.title;item.due=change.due;}else if(change.action==='complete'){item.done=true;item.completedAt=this.clock();cancelTaskReminder(item);cancelFollowUpReminder(item);}else if(change.action==='cancel'){item.done=true;item.cancelled=true;item.completedAt=null;cancelTaskReminder(item);cancelFollowUpReminder(item);}if(taskTimestamp(change.sourceMessageAt)!==null)item.sourceMessageAt=Math.max(taskTimestamp(item.sourceMessageAt)||0,change.sourceMessageAt);delete item.pendingWechatChange;}
        item.needsReview=false;
      }
      else if(action==='remove'){if(item.sourceMail){this.data.dismissedMailTasks??=[];this.data.dismissedMailTasks=[...new Set([...this.data.dismissedMailTasks,item.sourceMail])].slice(-5000);}if(item.wechatDecisionKey){this.data.dismissedWechatDecisions=[...new Set([...(this.data.dismissedWechatDecisions||[]),item.wechatDecisionKey])].slice(-5000);}else if(item.wechatEvidenceKeys){this.data.dismissedWechatTasks=[...new Set([...(this.data.dismissedWechatTasks||[]),...item.wechatEvidenceKeys])].slice(-5000);}this.data.todos=this.data.todos.filter(t=>t.id!==id);}
      else throw new Error('不支持的待办操作');
    }
    await this.save();return this.snapshot();
  }
  async checkReminders(){await this.load();return this.reminders.tick();}
  planner(input){
    const pending=this.plannerActions.catch(()=>{}).then(async()=>{
      await this.load();const mutation=mutatePlanner(this.data,input,this.clock());
      try{await this.save();}catch(error){mutation.undo();throw new Error('安排暂时无法保存，原有设置已保留');}
      return this.snapshot();
    });this.plannerActions=pending;return pending;
  }
  addMeetingTask(input){
    const pending=this.meetingImports.catch(()=>{}).then(async()=>{
      await this.load();
      if(!/^[0-9a-f-]{36}$/.test(input.meetingId||'')||typeof input.actionId!=='string'||!input.actionId||input.actionId.length>160||/[\u0000-\u001f]/.test(input.actionId))throw new Error('会议行动项编号无效');
      const key=createHash('sha256').update(JSON.stringify([input.meetingId,input.actionId])).digest('hex'),existing=this.data.todos.find(task=>task.meetingActionKey===key);
      if(existing){await this.save();return {id:existing.id,created:false};}
      const title=clean(input.title,240);if(!title)throw new Error('会议行动项缺少标题');if(this.data.todos.length>=500)throw new Error('待办已达 500 条，请先清理已完成事项');
      const task={id:randomUUID(),title,due:dueDate(input.due),notes:clean(input.notes,2000),done:false,createdAt:this.clock(),source:'会议',meetingId:input.meetingId,meetingActionKey:key};
      this.data.todos.unshift(task);try{await this.save();}catch(error){this.data.todos=this.data.todos.filter(row=>row!==task);throw error;}return {id:task.id,created:true};
    });this.meetingImports=pending;return pending;
  }
  async applyWechatDecisions({session,messages,decisions,batchKey}){
    await this.load();
    this.data.wechatBatches??=[];
    if(this.data.wechatBatches.includes(batchKey))return {created:0,changed:0,replayed:true};
    this.data.wechatDecisionKeys??=[];
    const byId=new Map(messages.map(m=>[m.id,m])),dismissed=new Set(this.data.dismissedWechatTasks||[]),dismissedDecisions=new Set(this.data.dismissedWechatDecisions||[]),applied=new Set(this.data.wechatDecisionKeys);
    let created=0,changed=0;
    for(const decision of decisions){
      const evidence=decision.messageIds.map(id=>byId.get(id));if(!evidence.length||evidence.some(message=>!message||!taskSourceInRange(message.timestamp,this.data.taskPolicy.automaticTaskStartAt,this.clock())))continue;
      const sourceMessageAt=Math.max(...evidence.map(message=>message.timestamp));
      const keys=evidence.map(m=>createHash('sha256').update(`${session.selfWxid||''}:${session.id}:${m.id}`).digest('hex'));
      if(keys.some(k=>dismissed.has(k)))continue;
      const decisionKey=wechatDecisionKey(session,decision,evidence);
      if(applied.has(decisionKey)||dismissedDecisions.has(decisionKey))continue;
      const excerpt=evidence.map(m=>`${new Date(m.timestamp).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} ${m.isSelf?'我':m.senderName||m.sender||'对方'}：${m.text}`).join('\n').slice(0,1800);
      if(decision.action==='create'){
        const existing=this.data.todos.find(t=>t.wechatSessionId===session.id&&(t.wechatAccountId||'')===(session.accountId||'')&&(t.wechatDecisionKey===decisionKey||!t.wechatDecisionKey&&t.wechatEvidenceKeys?.some(k=>keys.includes(k))&&clean(t.title,240).replace(/\s+/g,' ')===clean(decision.title,240).replace(/\s+/g,' ')&&(t.due||'')===dueDate(decision.due)));
        if(existing){existing.wechatDecisionKey=decisionKey;applied.add(decisionKey);continue;}
        if(this.data.todos.length>=500)throw new Error('待办已达 500 条，请清理后继续微信分析');
        this.data.todos.unshift({id:randomUUID(),title:clean(decision.title,240),due:dueDate(decision.due),done:false,createdAt:this.clock(),sourceMessageAt,autoGenerated:true,source:'微信 · '+clean(session.name,80),wechatSessionId:session.id,wechatAccountId:session.accountId||'',wechatEvidenceKeys:keys,wechatDecisionKey:decisionKey,needsReview:true,evidence:excerpt});created++;
      }else{
        const task=this.data.todos.find(t=>t.id===decision.taskId&&t.wechatSessionId===session.id&&(t.wechatAccountId||'')===(session.accountId||''));if(!task||task.done)continue;
        task.pendingWechatChange={action:decision.action,title:clean(decision.title,240)||task.title,due:dueDate(decision.due),sourceMessageAt,reason:clean(decision.reason,300),evidence:excerpt};
        task.wechatEvidenceKeys=[...new Set([...(task.wechatEvidenceKeys||[]),...keys])].slice(-100);task.needsReview=true;changed++;
      }
      applied.add(decisionKey);
    }
    this.data.wechatDecisionKeys=[...applied].slice(-3000);
    this.data.wechatBatches.push(batchKey);this.data.wechatBatches=this.data.wechatBatches.slice(-3000);
    try{await this.save();}catch(error){this.data.wechatBatches=this.data.wechatBatches.filter(key=>key!==batchKey);throw error;}
    return {created,changed};
  }
  async document(input){
    await this.load();
    if(input.action==='add'){
      const link=documentLink(input.url);if(this.data.documents.some(d=>d.token===link.token))throw new Error('这篇文档已经添加');
      if(this.data.documents.length>=10)throw new Error('当前最多固定 10 篇文档');
      this.data.documents.push({id:randomUUID(),title:clean(input.title,100)||'飞书文档',...link});
    }else if(input.action==='remove')this.data.documents=this.data.documents.filter(d=>d.id!==input.id);
    else throw new Error('不支持的文档操作');
    await this.save();return this.snapshot();
  }
  async api(route,options={}){
    let response;try{response=await this.fetcher(FEISHU+route,{...options,headers:{'Content-Type':'application/json',...options.headers},signal:AbortSignal.timeout(18000),redirect:'error'});}catch{throw new Error('飞书暂时无法连接，请稍后重试');}
    const text=await response.text();if(text.length>4000000)throw new Error('文档过大，请在飞书中查看');
    let body;try{body=JSON.parse(text);}catch{throw new Error('飞书暂时未返回可读取的数据');}
    if(!response.ok||body.code!==0)throw new Error('飞书未授权这项读取，请检查应用权限及文档访问权限');
    return body;
  }
  async feishuToken(credentials){
    if(credentials.token&&credentials.expiresAt>this.clock()+60000)return credentials.token;
    const body=await this.api('/auth/v3/tenant_access_token/internal',{method:'POST',body:JSON.stringify({app_id:credentials.appId,app_secret:credentials.appSecret})});
    if(typeof body.tenant_access_token!=='string')throw new Error('飞书应用验证未成功');
    credentials.token=body.tenant_access_token;credentials.expiresAt=this.clock()+Math.max(60,Number(body.expire)||3600)*1000;
    return credentials.token;
  }
  async readDocuments(credentials){
    const token=await this.feishuToken(credentials),documents=[];
    for(const doc of this.data.documents){
      try{
        const raw=await this.api('/docx/v1/documents/'+doc.token+'/raw_content',{headers:{Authorization:'Bearer '+token}});
        const content=raw.data?.content;if(typeof content!=='string')throw new Error('文档正文暂不可读');
        documents.push({id:doc.id,preview:content.slice(0,6000),truncated:content.length>6000,updatedAt:this.clock(),status:'live'});
      }catch(error){documents.push({id:doc.id,status:'unavailable',error:error.message});}
    }
    return {documents,updatedAt:this.clock()};
  }
  async archiveFor(email,folder='INBOX'){
    folder=folderPath(folder);const key=email.toLowerCase()+':'+folder;if(!this.archives.has(key))this.archives.set(key,new MailboxArchive({directory:this.directory,email,folder,clock:this.clock}));const archive=this.archives.get(key);await archive.load();return archive;
  }
  async archiveForMail(email,id,folder){
    if(!folder&&/^f[0-9a-f]{16}:/.test(id||'')){const key=id.slice(1,17);folder=this.folders(email).find(f=>folderKey(f.path)===key)?.path;if(!folder)throw new Error('邮件所在文件夹暂不可用，请重新同步');}
    return this.archiveFor(email,folder||'INBOX');
  }
  folders(email){return this.data?.mailFolders?.email===email?this.data.mailFolders.items:[];}
  async captureFolders(client,credentials){
    if(typeof client.list!=='function')return;
    const items=mailboxFolders(await client.list({statusQuery:{messages:true,unseen:true,uidValidity:true}}));
    this.data.mailFolders={email:credentials.email,items,updatedAt:this.clock()};await this.save();
  }
  async refreshFolder(folder){
    await this.load();folder=folderPath(folder);const credentials=this.credentials.qq;if(!credentials||this.closed)return {status:'disconnected'};
    const archive=await this.archiveFor(credentials.email,folder),key=archive.identity,generation=this.generations.qq;
    if(this.folderInflight.has(key))return this.folderInflight.get(key);
    if(this.clock()-(this.folderAttempts.get(key)||0)<30000)return {status:'cooldown',retryAt:this.folderAttempts.get(key)+30000};
    this.folderAttempts.set(key,this.clock());this.folderErrors.delete(key);
    const pending=(async()=>{try{await this.readMail(credentials,folder);if(generation!==this.generations.qq)return {status:'changed'};await this.generateMailTasks(archive);return {status:'updated'};}catch(error){if(generation===this.generations.qq)this.folderErrors.set(key,error.message);return {status:'error',message:error.message};}finally{if(this.folderInflight.get(key)===pending)this.folderInflight.delete(key);}})();this.folderInflight.set(key,pending);return pending;
  }
  async withMailbox(credentials,callback,timeoutMs=65000,onStage=()=>{},{folder='INBOX',readOnly=true}={}){
    const client=this.imapFactory({host:'imap.qq.com',port:993,secure:true,tls:{minVersion:'TLSv1.2',servername:'imap.qq.com',rejectUnauthorized:true},auth:{user:credentials.email,pass:credentials.code},logger:false,emitLogs:false,disableAutoIdle:true,connectionTimeout:12000,greetingTimeout:12000,socketTimeout:30000,maxLiteralSize:2*1024*1024,maxResponseSize:4*1024*1024});
    let connectionError,timedOut=false;client.on('error',error=>{connectionError=error;});
    this.mailClients.add(client);
    const timeout=setTimeout(()=>{timedOut=true;client.close();},timeoutMs);timeout.unref();
    try{
      onStage('connect');await client.connect();onStage('open');const box=await client.mailboxOpen(folderPath(folder),{readOnly});
      return await callback(client,box);
    }catch(error){if(timedOut)throw Object.assign(new Error('Mailbox sync deadline exceeded'),{code:'MAIL_SYNC_TIMEOUT'});throw connectionError||error;}
    finally{clearTimeout(timeout);client.close();this.mailClients.delete(client);}
  }
  async downloadPart(client,uid,part,limit,binary=false){
    const download=await client.download(String(uid),part,{uid:true,maxBytes:limit+(binary?1:0),chunkSize:65536,...(binary?{decodeText:false}:{})});if(!download.content)throw new Error('邮件内容或附件暂时不可读');
    const chunks=[];let bytes=0;for await(const chunk of download.content){bytes+=chunk.length;if(bytes>limit+65536)throw new Error('邮件内容超出读取限制');chunks.push(chunk);}
    if(binary&&bytes>limit)throw new Error('附件超过 15MB，请在 QQ 邮箱中下载');return Buffer.concat(chunks).subarray(0,limit);
  }
  async prepareMailParts(client,mail){
    if(mail.partsLoaded!==false)return;
    const detail=await client.fetchOne(String(mail.uid),{bodyStructure:true,headers:['list-unsubscribe']},{uid:true});
    if(!detail)throw new Error('这封邮件暂时无法读取，请重新同步');
    Object.assign(mail,messageParts(detail.bodyStructure),{partsLoaded:true,hasUnsubscribe:!!detail.headers&&/list-unsubscribe:/i.test(detail.headers.toString())});
  }
  async readMail(credentials,folder='INBOX'){
    const archive=await this.archiveFor(credentials.email,folder),window=archive.data.scanLimit,started=this.clock(),progress={account:archive.account,folder,scanned:0,target:0,total:0,phase:'connect'};
    const phase=value=>{progress.phase=value;};this.mailProgress=progress;this.mailProgresses.set(archive.identity,progress);
    try{return await this.withMailbox(credentials,async(client,box)=>{
      phase('status');
      const status=await client.status(folder,{unseen:true,messages:true}),items=[],validity=String(box.uidValidity??'unknown');
      if(folder==='INBOX'&&this.data)await this.captureFolders(client,credentials);
      else {const info=this.folders(credentials.email).find(f=>f.path===folder);if(info){info.total=Number(status.messages)||0;info.unseen=Number(status.unseen)||0;info.uidValidity=validity;await this.save();}}
      const sameValidity=archive.data.uidValidity===validity,previous=new Map(sameValidity?archive.data.items.map(mail=>[mail.uid,mail]):[]),sync=sameValidity?archive.data.syncState:null;
      const historyRequestVersion=archive.data.historyRequestVersion||0;
      const full=!sync?.historyCheckedAt||this.clock()-sync.historyCheckedAt>=MAIL_HISTORY_INTERVAL||sync.historyScanLimit!==window||historyRequestVersion>(sync.historyRequestVersion||0);
      // Search by received date, and also catch newly arrived UIDs with an older sent/received date.
      const since=new Date(this.clock()-MAIL_RECENT_DAYS*86400000);since.setUTCHours(0,0,0,0);
      const latestUid=Number(box.uidNext)-1,newUidRange=Number.isSafeInteger(latestUid)&&latestUid>(sync?.lastUid||0)?`${(sync?.lastUid||0)+1}:${latestUid}`:null;
      // QQ narrows OR + UID searches to the UID subset. Search the two scopes independently.
      // Also avoid future UID bounds, which QQ rejects instead of returning an empty set.
      const query=full?{all:true}:{since};
      progress.mode=full?'history':'recent';phase('search');
      const found=typeof client.search==='function'?await client.search(query,{uid:true}):null;
      if(found!==null&&!Array.isArray(found))throw new Error('QQ 邮件索引暂时无法读取');
      const searched=found===null?null:new Set(found.filter(uid=>Number.isSafeInteger(uid)&&uid>0));
      let newFound=[];
      if(searched&&!full&&newUidRange){const result=await client.search({uid:newUidRange},{uid:true});if(Array.isArray(result))newFound=result.filter(uid=>Number.isSafeInteger(uid)&&uid>0);for(const uid of newFound)searched.add(uid);}
      // Preserve historical entries during a recent check. Reconcile old deletions every 48 hours.
      // Keep a one-day overlap at the date boundary because IMAP SINCE has calendar-day precision.
      const preserved=!full&&searched?archive.data.items.filter(mail=>!searched.has(mail.uid)&&(mail.receivedAt||mail.date||0)<since.getTime()+86400000).map(mail=>mail.uid):[];
      const uids=searched?[...new Set([...preserved,...searched])].sort((a,b)=>a-b).slice(-window):null;
      let unread=null;
      if(searched&&previous.size){phase('unread');const result=await client.search({...query,seen:false},{uid:true});if(!Array.isArray(result))throw new Error('QQ 已读状态暂时无法核对');unread=new Set(result);if(newFound.some(uid=>previous.has(uid))){const extra=await client.search({uid:newFound.join(','),seen:false},{uid:true});if(!Array.isArray(extra))throw new Error('QQ 新到邮件状态暂时无法核对');for(const uid of extra)unread.add(uid);}}
      const exists=Math.max(0,Number(box.exists)||0),total=Math.max(exists,Number(status.messages)||0),start=Math.max(1,exists-window+1);
      progress.total=total;progress.target=uids?uids.length:Math.min(exists,window);
      const chunks=[];
      const newUids=uids?.filter(uid=>!previous.has(uid));
      if(newUids){for(let end=newUids.length;end>0;end-=MAIL_SCAN_BATCH)chunks.push(newUids.slice(Math.max(0,end-MAIL_SCAN_BATCH),end).join(','));}
      else for(let end=exists;end>=start;end-=MAIL_SCAN_BATCH)chunks.push(`${Math.max(start,end-MAIL_SCAN_BATCH+1)}:${end}`);
      const known=new Set();
      if(uids)for(const uid of uids){const mail=previous.get(uid);if(mail){items.push({...mail,seen:unread&&searched.has(uid)?!unread.has(uid):mail.seen});known.add(uid);}}
      progress.scanned=items.length;
      const addMessage=message=>{
        if(!message||known.has(message.uid))return;known.add(message.uid);
        const envelope=message.envelope||{},from=envelope.from?.[0]||{};
        const timestamp=new Date(envelope.date||0).getTime(),received=new Date(message.internalDate||envelope.date||0).getTime();
        const cached=previous.get(message.uid),parts=message.bodyStructure!==undefined?{...messageParts(message.bodyStructure),partsLoaded:true}:cached?{textPart:cached.textPart,attachments:cached.attachments,partsLoaded:cached.partsLoaded!==false}:{textPart:null,attachments:[],partsLoaded:false};
        items.push({uid:message.uid,id:archive.mailId(message.uid,validity),subject:clean(envelope.subject,300)||'（无主题）',from:clean(from.name||from.address,180),address:clean(from.address,254),date:Number.isFinite(timestamp)&&timestamp>0 ? timestamp : null,receivedAt:Number.isFinite(received)&&received>0 ? received : null,seen:message.flags?.has('\\Seen')||false,size:Number(message.size)||0,messageId:clean(envelope.messageId,200),...(message.headers?{hasUnsubscribe:/list-unsubscribe:/i.test(message.headers.toString())}:{}),...parts});
        progress.scanned=items.length;
      };
      // Immutable envelope metadata is downloaded only for missing UIDs; cached flags use SEARCH UNSEEN.
      phase('metadata');
      for(const range of chunks)for await(const message of client.fetch(range,{uid:true,envelope:true,internalDate:true,flags:true,size:true},uids?{uid:true}:undefined))addMessage(message);
      const missing=uids?uids.filter(uid=>!known.has(uid)):[];
      const oldUnavailable=new Set(sameValidity?archive.data.unavailableUids||[]:[]);
      if(typeof client.fetchOne==='function')for(const uid of missing.filter(uid=>!oldUnavailable.has(uid)).slice(0,10))addMessage(await client.fetchOne(String(uid),{uid:true,envelope:true,internalDate:true,flags:true,size:true},{uid:true}));
      const unavailableUids=[...new Set([...missing.filter(uid=>!known.has(uid)),...(!full?[...oldUnavailable].filter(uid=>!searched?.has(uid)):[])])];
      let lastUid=sync?.lastUid||0;for(const uid of searched||[])lastUid=Math.max(lastUid,uid);
      phase('save');await archive.ingest(items,{uidValidity:validity,total,unseen:Number(status.unseen)||0,unavailableUids,syncState:{historyCheckedAt:full?this.clock():sync.historyCheckedAt,historyScanLimit:window,historyRequestVersion:full?historyRequestVersion:sync.historyRequestVersion||0,lastUid,mode:full?'history':'recent'}});
      // Optional analysis is bounded and cannot turn a completed index refresh into a connection failure.
      phase('analysis');const analysisStart=this.clock();
      const candidates=archive.data.items.filter(m=>(full||searched?.has(m.uid))&&(m.textPart||m.partsLoaded===false)&&!m.analyzedAt&&(!m.analysisErrorAt||this.clock()-m.analysisErrorAt>3600000)&&(m.receivedAt||m.date||0)>=this.clock()-MAIL_RECENT_DAYS*86400000&&(archive.data.filing?.enabled||['work','invoice'].includes(archive.publicMail(m).category))).slice(0,3);
      for(const mail of candidates){if(this.clock()-analysisStart>20000)break;try{await this.prepareMailParts(client,mail);if(!mail.textPart){mail.analyzedAt=this.clock();continue;}const buffer=await this.downloadPart(client,mail.uid,mail.textPart.part,TEXT_LIMIT);archive.rememberBody(mail,bodyText(buffer.toString('utf8'),mail.textPart.type),mail.textPart.size>TEXT_LIMIT);}catch{mail.analysisErrorAt=this.clock();break;}}
      if(candidates.length){phase('save');await archive.save();}
      this.mailLastFailure=null;
      return {items:archive.data.items.filter(m=>!m.seen).slice(0,40).map(({bodySample,textPart,...m})=>m),unseen:Number(status.unseen)||0,total,updatedAt:this.clock(),window};
    },window>MAIL_SCAN_BATCH?180000:65000,phase,{folder});
    }catch(error){const safe=mailSyncError(error,progress.phase);this.mailLastFailure={stage:progress.phase,code:safe.code,at:this.clock(),elapsedMs:this.clock()-started};throw safe;}
    finally{if(this.mailProgress===progress)this.mailProgress=null;if(this.mailProgresses.get(archive.identity)===progress)this.mailProgresses.delete(archive.identity);}
  }
  mailTaskKey(archive,mail){return 'qq:'+archive.account+':'+mail.id;}
  async generateMailTasks(archive){
    if(!archive.data.rules.autoTasks)return;let changed=false;
    for(const raw of archive.data.items){
      const mail=archive.publicMail(raw),suggestion=mail.analysis?.suggestion,key=this.mailTaskKey(archive,mail),sourceMessageAt=taskTimestamp(mail.receivedAt)??taskTimestamp(mail.date);
      if(mail.category!=='work'||mail.seen||!suggestion||!taskSourceInRange(sourceMessageAt,this.data.taskPolicy.automaticTaskStartAt,this.clock())||this.data.todos.some(t=>t.sourceMail===key)||this.data.dismissedMailTasks?.includes(key)||this.data.todos.length>=500)continue;
      this.data.todos.unshift({id:randomUUID(),title:suggestion.title,due:suggestion.due,done:false,createdAt:this.clock(),sourceMessageAt,source:'QQ 邮件 · '+mail.from,sourceMail:key,mailId:mail.id,mailFolder:archive.folder,mailAccount:archive.account,autoGenerated:true,needsReview:true,evidence:suggestion.evidence});changed=true;
    }
    if(changed)await this.save();
  }
  async mailboxView(input={}){
    await this.load();if(!this.credentials.qq)return {connected:false,items:[],invoices:[],summary:null};
    const email=this.credentials.qq.email,folder=folderPath(input.folder||'INBOX'),folders=this.folders(email),info=folders.find(f=>f.path===folder);
    if(folder!=='INBOX'&&(!info||!info.selectable))throw new Error('这个文件夹暂时不能读取，请同步目录后重试');
    this.activeMailFolder=folder;const archive=await this.archiveFor(email,folder),inbox=folder==='INBOX'?archive:await this.archiveFor(email);
    const requested=folder!=='INBOX'&&(!archive.data.syncState||!archive.data.updatedAt||this.clock()-archive.data.updatedAt>=MAIL_REFRESH_INTERVAL)&&!this.folderInflight.has(archive.identity)&&this.clock()-(this.folderAttempts.get(archive.identity)||0)>=30000;
    if(requested)this.refreshFolder(folder).catch(()=>{});
    const view=archive.view(input);if(info){view.summary.total=info.total??view.summary.total;view.summary.unseen=info.unseen??view.summary.unseen;}
    return {connected:true,email,folder,folderName:info?.name||'收件箱',folders,foldersUpdatedAt:this.data.mailFolders?.updatedAt,error:folder==='INBOX'?this.errors.qq||'':this.folderErrors.get(archive.identity)||'',syncing:folder==='INBOX'?!!this.inflight.qq:requested||!!this.folderInflight.get(archive.identity),nextSyncAt:this.mailNextSyncAt,progress:this.mailProgresses.get(archive.identity)||null,syncIssue:this.mailLastFailure,filing:{enabled:!!inbox.data.filing?.enabled,rules:inbox.data.filing?.rules||defaultFilingRules(folders),running:!!this.filingInflight||!!this.workInflight,workHistoryAll:!!inbox.data.filing?.workHistoryAll,workHistory:inbox.data.filing?.workHistory||null,error:inbox.data.filing?.error||'',history:(inbox.data.filing?.history||[]).slice(-30).reverse()},...view};
  }
  async completeMailSync(archive){
    const generation=this.generations.qq;let result=await (archive.folder==='INBOX'?this.refresh('qq'):this.refreshFolder(archive.folder));
    if(generation!==this.generations.qq)throw new Error('邮箱连接已切换，请重新同步');
    if(result?.status==='error')throw new Error(result.message);
    if(result?.status==='updated'&&(archive.data.syncState?.historyScanLimit!==archive.data.scanLimit||(archive.data.historyRequestVersion||0)>(archive.data.syncState?.historyRequestVersion||0)))result={status:'cooldown',retryAt:this.clock()+30000};
    if(result?.status==='cooldown'){
      clearTimeout(this.mailRefreshTimer);this.mailNextSyncAt=result.retryAt;
      this.mailRefreshTimer=setTimeout(()=>{this.mailRefreshTimer=null;this.mailNextSyncAt=null;if(generation===this.generations.qq&&!this.closed)(archive.folder==='INBOX'?this.refresh('qq'):this.refreshFolder(archive.folder)).catch(()=>{});},Math.max(1,result.retryAt-this.clock()+20));this.mailRefreshTimer.unref();
      return {ok:true,status:'queued',notice:`已安排同步，约 ${Math.max(1,Math.ceil((result.retryAt-this.clock())/1000))} 秒后开始`};
    }
    return {ok:true,status:'updated'};
  }
  async requestMailSync(archive){
    const pending=this.completeMailSync(archive);let timer;
    try{return await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(()=>resolve({ok:true,status:'running',notice:'已开始分批整理，可在页面查看进度'}),200);})]);}
    finally{clearTimeout(timer);}
  }
  async mailboxAction(input){
    await this.load();const credentials=this.credentials.qq;if(!credentials)throw new Error('请先连接 QQ 邮箱');const archive=await this.archiveFor(credentials.email,input.folder||'INBOX');
    if(input.action==='ensureWorkFolder'){const result=await ensureWorkFolder(this);this.refresh('qq').finally(()=>scanWorkInbox(this).catch(()=>{}));return result;}
    if(input.action==='workHistoryRun'){scanWorkInbox(this).catch(()=>{});return {ok:true,notice:'已请求分批整理收件箱，进度将持续更新'};}
    if(input.action==='filingPreview'){const inbox=await this.archiveFor(credentials.email);return {ok:true,plan:filingPlan(inbox,this.folders(credentials.email),this.clock()),rules:inbox.data.filing?.rules||defaultFilingRules(this.folders(credentials.email))};}
    if(input.action==='filingRules'){
      const inbox=await this.archiveFor(credentials.email),folders=this.folders(credentials.email),defaults=defaultFilingRules(folders),targets=new Set(folders.filter(f=>f.selectable&&!f.specialUse).map(f=>f.path));
      const rules=input.rules||defaults;if(!Array.isArray(rules)||rules.length>20||rules.some(r=>!defaults.some(d=>d.id===r.id)||!targets.has(r.target)||typeof r.enabled!=='boolean'))throw new Error('自动整理规则或目标文件夹无效');
      inbox.data.filing={...inbox.data.filing,enabled:input.enabled===true,rules:rules.map(r=>({id:r.id,label:defaults.find(d=>d.id===r.id).label,target:r.target,enabled:r.enabled})),days:20};await inbox.save();return {ok:true,notice:input.enabled?'已启用最近 20 天邮件自动归档':'已暂停自动归档'};
    }
    if(['filingRun','filingUndo'].includes(input.action)){
      if(this.inflight.qq||this.filingInflight||this.workInflight)return {ok:true,notice:'邮箱正在同步或归档，请完成后再试'};
      return runFiling(this,credentials,input.action==='filingUndo'?input.moveId:null);
    }
    if(['older','all','sync','history'].includes(input.action)){
      if(input.action==='history'){archive.data.historyRequestVersion=(archive.data.historyRequestVersion||0)+1;await archive.save();}
      else if(input.action!=='sync'){
        if(archive.data.updatedAt&&archive.data.items.length>=(archive.data.total??0))return {ok:true,status:'complete',notice:'已整理当前接口可读的收件箱邮件；完整范围请核对 QQ 收取设置'};
        archive.data.scanLimit=input.action==='all'?MAIL_INDEX_LIMIT:Math.min(MAIL_INDEX_LIMIT,archive.data.scanLimit+MAIL_SCAN_BATCH);await archive.save();
      }
      return this.requestMailSync(archive);
    }
    if(input.action==='todo'){
      const mail=archive.get(input.id);if(!mail)throw new Error('邮件已不在本机索引中');const key=this.mailTaskKey(archive,mail),existing=this.data.todos.find(t=>t.sourceMail===key);
      if(existing){if(existing.needsReview){existing.needsReview=false;await this.save();}return {ok:true,notice:existing.done ? '该邮件已有已完成待办' : '该邮件已有待办，已为你确认'};}
      if(this.data.todos.length>=500)throw new Error('待办已达 500 条');const suggestion=mail.analysis?.suggestion;
      this.data.todos.unshift({id:randomUUID(),title:suggestion?.title||'处理邮件：'+mail.subject,due:suggestion?.due||'',done:false,createdAt:this.clock(),source:'QQ 邮件 · '+mail.from,sourceMail:key,mailId:mail.id,mailFolder:archive.folder,mailAccount:archive.account,needsReview:false,evidence:suggestion?.evidence||''});await this.save();return {ok:true,notice:'已生成本机待办'};
    }
    await archive.change(input);if(input.action==='rules')await this.generateMailTasks(archive);return {ok:true};
  }
  async mailBody(id,folder){
    await this.load();const credentials=this.credentials.qq,generation=this.generations.qq;if(!credentials)throw new Error('请先连接 QQ 邮箱');const archive=await this.archiveForMail(credentials.email,id,folder),mail=archive.get(id);if(!mail)throw new Error('邮件已不在本机索引中');
    let body=archive.bodies.get(id);
    if(!body){
      await this.withMailbox(credentials,async(client,box)=>{if(String(box.uidValidity??'unknown')!==archive.data.uidValidity)throw new Error('邮箱索引已变化，请先重新同步');await this.prepareMailParts(client,mail);if(!mail.textPart){body={text:'这封邮件没有可读取的纯文本或 HTML 正文，请在 QQ 邮箱中查看。',truncated:false};return;}const buffer=await this.downloadPart(client,mail.uid,mail.textPart.part,TEXT_LIMIT);const text=bodyText(buffer.toString('utf8'),mail.textPart.type);archive.rememberBody(mail,text,mail.textPart.size>TEXT_LIMIT);body=archive.bodies.get(id);},65000,()=>{},{folder:archive.folder});
    }
    if(generation!==this.generations.qq)throw new Error('邮箱连接已切换，请重新打开邮件');
    archive.data.localRead[id]=true;await archive.save();await this.generateMailTasks(archive);
    const {bodySample,textPart,...publicMail}=archive.publicMail(mail);return {mail:publicMail,body,invoices:archive.invoiceRows().filter(i=>i.mailId===id),task:this.data.todos.find(t=>t.sourceMail===this.mailTaskKey(archive,mail))||null};
  }
  async mailAttachment(id,part,folder){
    await this.load();const credentials=this.credentials.qq,generation=this.generations.qq;if(!credentials)throw new Error('请先连接 QQ 邮箱');const archive=await this.archiveForMail(credentials.email,id,folder),mail=archive.get(id),attachment=mail?.attachments.find(a=>a.part===part);
    if(!attachment||!/^\d+(?:\.\d+)*$/.test(part))throw new Error('附件不存在');if(attachment.size>ATTACHMENT_LIMIT)throw new Error('附件超过 15MB，请在 QQ 邮箱中下载');
    const buffer=await this.withMailbox(credentials,async(client,box)=>{if(String(box.uidValidity??'unknown')!==archive.data.uidValidity)throw new Error('邮箱索引已变化，请先重新同步');return this.downloadPart(client,mail.uid,part,ATTACHMENT_LIMIT,true);},65000,()=>{},{folder:archive.folder});
    if(generation!==this.generations.qq)throw new Error('邮箱连接已切换');return {buffer,name:attachment.name};
  }
  async invoiceCsv(month='',folder='INBOX'){
    await this.load();if(!this.credentials.qq)throw new Error('请先连接 QQ 邮箱');if(month&&!/^\d{4}-\d{2}$/.test(month))throw new Error('月份无效');const archive=await this.archiveFor(this.credentials.qq.email,folder);return archive.csv(month);
  }
  async connect(input){
    await this.load();if(this.authBusy)throw new Error('正在处理连接，请稍候');this.authBusy=true;
    try{
      const provider=input.provider;let credentials,cache;
      if(provider==='qq'){
        const email=clean(input.email,254).toLowerCase(),code=typeof input.code==='string' ? input.code.trim() : '';
        if(!/^[^\s@]+@(?:qq\.com|foxmail\.com|vip\.qq\.com)$/.test(email)||code.length<8||code.length>128||/[\r\n]/.test(code))throw new Error('请输入 QQ 邮箱地址和 IMAP 授权码');
        credentials={email,code,remember:input.remember===true};cache=await this.readMail(credentials);
      }else if(provider==='feishu'){
        const appId=clean(input.appId,128),appSecret=typeof input.appSecret==='string' ? input.appSecret.trim() : '';
        if(!/^cli_[a-zA-Z0-9]+$/.test(appId)||appSecret.length<8||appSecret.length>4096)throw new Error('请输入有效的 App ID 和 App Secret');
        credentials={appId,appSecret,remember:input.remember===true};await this.feishuToken(credentials);cache=await this.readDocuments(credentials);
      }else throw new Error('不支持的连接类型');
      this.generations[provider]++;this.credentials[provider]=credentials;this.cache[provider]=cache;this.errors[provider]='';this.attempts[provider]=this.clock();if(provider==='qq'){this.mailLastFailure=null;this.mailRetryCount=0;}
      if(provider==='qq')await this.generateMailTasks(await this.archiveFor(credentials.email));
      await this.persist();return this.snapshot();
    }finally{this.authBusy=false;}
  }
  async disconnect(provider){
    await this.load();if(!['qq','feishu'].includes(provider))throw new Error('不支持的连接类型');if(this.authBusy)throw new Error('正在处理连接，请稍候');
    this.generations[provider]++;delete this.credentials[provider];delete this.cache[provider];delete this.errors[provider];delete this.attempts[provider];if(provider==='qq'){clearTimeout(this.mailRefreshTimer);this.mailRefreshTimer=null;this.mailNextSyncAt=null;this.mailLastFailure=null;this.mailRetryCount=0;}await this.persist();return this.snapshot();
  }
  async refresh(provider){
    await this.load();if(!['qq','feishu'].includes(provider))throw new Error('不支持的连接类型');
    const credentials=this.credentials[provider],generation=this.generations[provider];if(!credentials||this.closed)return {status:'disconnected'};
    if(this.inflight[provider])return this.inflight[provider];if(this.clock()-(this.attempts[provider]||0)<30000)return {status:'cooldown',retryAt:this.attempts[provider]+30000};
    if(provider==='qq'){clearTimeout(this.mailRefreshTimer);this.mailRefreshTimer=null;this.mailNextSyncAt=null;this.errors.qq='';}
    this.attempts[provider]=this.clock();
    const pending=(async()=>{
      try{if(provider==='qq'&&this.workInflight)await this.workInflight.catch(()=>{});if(provider==='qq'&&this.filingInflight)await this.filingInflight.catch(()=>{});const cache=provider==='qq' ? await this.readMail(credentials) : await this.readDocuments(credentials);if(generation===this.generations[provider]){this.cache[provider]=cache;this.errors[provider]='';if(provider==='qq'){this.mailRetryCount=0;const inbox=await this.archiveFor(credentials.email);await this.generateMailTasks(inbox);if(inbox.data.filing?.enabled)await runFiling(this,credentials).catch(()=>{});if(this.activeMailFolder!=='INBOX')this.refreshFolder(this.activeMailFolder).catch(()=>{});}return {status:'updated'};}return {status:'changed'};}
      catch(error){if(generation===this.generations[provider]){this.errors[provider]=error.message;if(provider==='qq'&&error.retryable&&this.mailRetryCount<1&&!this.closed){this.mailRetryCount++;this.mailNextSyncAt=this.clock()+60000;this.mailRefreshTimer=setTimeout(()=>{this.mailRefreshTimer=null;this.mailNextSyncAt=null;if(generation===this.generations.qq&&!this.closed)this.refresh('qq').catch(()=>{});},60000);this.mailRefreshTimer.unref();}}return {status:'error',message:error.message};}
      finally{if(this.inflight[provider]===pending)delete this.inflight[provider];}
    })();this.inflight[provider]=pending;return pending;
  }
  async sync(input={}){
    await this.load();
    const provider=input.provider,folder=provider==='qq'&&input.folder?folderPath(input.folder):'INBOX';
    const result=await this.refresh(provider),results={[provider]:result};
    if(provider==='qq'&&folder!=='INBOX'&&['updated','cooldown'].includes(result.status)){
      if(!this.folders(this.credentials.qq?.email).some(item=>item.path===folder&&item.selectable))throw new Error('这个文件夹暂时不能读取，请同步目录后重试');
      results.folder=await this.refreshFolder(folder);
    }
    return {...await this.snapshot(),sync:results};
  }
  stop(){this.closed=true;clearInterval(this.timer);clearInterval(this.workTimer);clearTimeout(this.mailRefreshTimer);this.reminders.stop();for(const client of this.mailClients)client.close();}
}
