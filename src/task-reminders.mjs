import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const TASK_REMINDER_INTERVAL=30000;
const LATE_WINDOW=15*60000,RETRY_INTERVAL=5*60000,MAX_ATTEMPTS=3,MAX_PER_TICK=3;
const LEADS=new Set([0,15,60,1440]);
const helper=fileURLToPath(new URL('./task-toast.ps1',import.meta.url));
const safeText=(value,max)=>typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,max):'';
const failure=(code,retryable=true)=>Object.assign(new Error('本机提醒未能发送'),{code,retryable});

// Text is sent only through stdin. It never becomes PowerShell source or an
// argument, and notes, evidence and message bodies are never included.
export function notifyWindowsTask({title,dueAt,key,kind},{spawnProcess=spawn,platform=process.platform}={}){
  if(platform!=='win32')return Promise.reject(failure('NOTIFICATION_UNAVAILABLE',false));
  const deadline=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(dueAt));
  const payload={title:safeText(title,160)||'待办事项',deadline:(kind==='followup'?'下次跟进：':'截止：')+deadline,tag:createHash('sha256').update(String(key)).digest('hex').slice(0,16)};
  return new Promise((resolve,reject)=>{
    let child,settled=false,output='';
    const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve({accepted:true});};
    const timer=setTimeout(()=>{child?.kill();finish(failure('NOTIFICATION_UNCONFIRMED',false));},15000);timer.unref();
    try{child=spawnProcess('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper],{windowsHide:true,stdio:['pipe','pipe','pipe']});}
    catch{finish(failure('NOTIFICATION_UNAVAILABLE'));return;}
    child.on('error',()=>finish(failure('NOTIFICATION_UNAVAILABLE')));
    child.stdin.on('error',()=>{});
    child.stdout.on('data',chunk=>{if(output.length<4096)output+=chunk.toString('utf8').slice(0,4096-output.length);});
    child.stderr.on('data',()=>{});
    child.on('close',code=>{
      let result;try{result=JSON.parse(output.trim().replace(/^\uFEFF/,''));}catch{}
      if(code===0&&result?.ok===true)finish();
      else if(result?.code==='disabled')finish(failure('NOTIFICATION_DISABLED',false));
      else if(result?.code==='failed')finish(failure('NOTIFICATION_FAILED'));
      else finish(failure('NOTIFICATION_UNCONFIRMED',false));
    });
    child.stdin.end(JSON.stringify(payload),'utf8');
  });
}

export function resetTaskReminder(task,now){
  task.reminderNotifiedAt=null;task.notificationError='';
  if(task.done||!task.dueAt||!LEADS.has(task.remindBeforeMinutes)){
    delete task.reminderPlan;task.reminderStatus='off';return;
  }
  const due=Date.parse(task.dueAt),at=Math.max(due-task.remindBeforeMinutes*60000,Math.min(now,due));
  task.reminderPlan={key:randomUUID(),at,state:'scheduled',attempts:0,nextAttemptAt:at};task.reminderStatus='scheduled';
}
export function cancelTaskReminder(task){
  if(!task.reminderPlan)return;
  task.reminderPlan.state='off';task.reminderStatus='off';task.notificationError='';
}

export function resetFollowUpReminder(task,now){
  task.followUpReminderNotifiedAt=null;task.followUpNotificationError='';
  if(task.done||!['waiting','snoozed'].includes(task.workState)||!task.followUpAt||task.followUpRemind!==true){delete task.followUpPlan;task.followUpReminderStatus='off';return;}
  const at=Date.parse(task.followUpAt);
  task.followUpPlan={key:randomUUID(),at,state:'scheduled',attempts:0,nextAttemptAt:at};task.followUpReminderStatus='scheduled';
}
export function cancelFollowUpReminder(task){
  if(task.followUpPlan)task.followUpPlan.state='off';
  task.followUpReminderStatus='off';task.followUpNotificationError='';
}
const CHANNELS=[
  {plan:'reminderPlan',status:'reminderStatus',notified:'reminderNotifiedAt',error:'notificationError',time:'dueAt'},
  {plan:'followUpPlan',status:'followUpReminderStatus',notified:'followUpReminderNotifiedAt',error:'followUpNotificationError',time:'followUpAt',kind:'followup'}
];

export class TaskReminders{
  constructor({getTasks,save,notifier=notifyWindowsTask,clock=Date.now}){Object.assign(this,{getTasks,save,notifier,clock});this.closed=false;this.pending=null;}
  start(){
    if(this.closed||this.timer)return;
    this.timer=setInterval(()=>{this.tick().catch(()=>{});},TASK_REMINDER_INTERVAL);this.timer.unref();
    this.initialTimer=setTimeout(()=>{this.tick().catch(()=>{});},1000);this.initialTimer.unref();
  }
  stop(){this.closed=true;clearInterval(this.timer);clearTimeout(this.initialTimer);}
  current(task,key,channel){return !this.closed&&!task.done&&this.getTasks().includes(task)&&task[channel.plan]?.key===key&&(!channel.kind||task.followUpRemind===true&&['waiting','snoozed'].includes(task.workState));}
  tick(){
    if(this.closed)return Promise.resolve();if(this.pending)return this.pending;
    const pending=this.run().finally(()=>{if(this.pending===pending)this.pending=null;});this.pending=pending;return pending;
  }
  async run(){
    let changed=false;const now=this.clock();if(!Number.isFinite(now))return;
    for(const task of this.getTasks())for(const channel of CHANNELS){
      const plan=task[channel.plan];if(!plan||typeof plan.key!=='string'||!Number.isFinite(plan.at))continue;
      if(task.done||channel.kind&&(!['waiting','snoozed'].includes(task.workState)||task.followUpRemind!==true)){if(plan.state!=='off'){plan.state='off';task[channel.status]='off';task[channel.error]='';changed=true;}continue;}
      // A process may have ended after Windows accepted a toast but before its
      // receipt was saved. An existing claim is never automatically replayed.
      if(plan.state==='sending'){plan.state='error';task[channel.status]='error';task[channel.error]='上次提醒发送结果未确认，已停止重发以避免重复。';changed=true;continue;}
      if(['scheduled','retry'].includes(plan.state)&&now-plan.at>LATE_WINDOW){plan.state='missed';task[channel.status]='missed';task[channel.error]='提醒时间已过去超过 15 分钟，本次不补弹。';changed=true;}
    }
    if(changed)try{await this.save();}catch{return;}
    const candidates=this.getTasks().flatMap(task=>CHANNELS.map(channel=>({task,channel,plan:task[channel.plan]}))).filter(({task,channel,plan})=>plan&&this.current(task,plan.key,channel)&&['scheduled','retry'].includes(plan.state)&&Number.isFinite(plan.at)&&plan.at<=now&&(plan.nextAttemptAt||0)<=now).sort((a,b)=>a.plan.at-b.plan.at).slice(0,MAX_PER_TICK);
    for(const {task,channel,plan} of candidates){
      const key=plan.key;if(!this.current(task,key,channel))continue;
      if(this.clock()-plan.at>LATE_WINDOW){plan.state='missed';task[channel.status]='missed';task[channel.error]='提醒时间已过去超过 15 分钟，本次不补弹。';await this.save().catch(()=>{});continue;}
      plan.state='sending';plan.attempts=(plan.attempts||0)+1;plan.attemptedAt=this.clock();task[channel.error]='';
      try{await this.save();}catch{
        plan.state='retry';plan.nextAttemptAt=this.clock()+RETRY_INTERVAL;task[channel.status]='retry';task[channel.error]='提醒状态暂时无法保存，本次未发送通知。';return;
      }
      if(!this.current(task,key,channel)||plan.state!=='sending')continue;
      try{
        await this.notifier({title:task.title,dueAt:task[channel.time],key,...(channel.kind?{kind:channel.kind}:{})});
        if(!this.current(task,key,channel)||plan.state!=='sending')continue;
        plan.state='notified';task[channel.status]='notified';task[channel.notified]=this.clock();task[channel.error]='';
        try{await this.save();}catch{task[channel.error]='提醒已提交给 Windows，但确认状态保存失败；为避免重复不重发。';}
      }catch(error){
        if(!this.current(task,key,channel)||plan.state!=='sending')continue;
        const retry=error?.retryable!==false&&plan.attempts<MAX_ATTEMPTS&&this.clock()+RETRY_INTERVAL<=plan.at+LATE_WINDOW;
        plan.state=retry?'retry':'error';plan.nextAttemptAt=this.clock()+RETRY_INTERVAL;task[channel.status]=plan.state;
        task[channel.error]=error?.code==='NOTIFICATION_DISABLED'?'Windows 已关闭此应用通知，请在系统通知设置中开启。':retry?'Windows 提醒暂时发送失败，5 分钟后重试。':'Windows 提醒未能确认发送，请检查系统通知设置后重新设置提醒。';
        await this.save().catch(()=>{});
      }
    }
  }
}
