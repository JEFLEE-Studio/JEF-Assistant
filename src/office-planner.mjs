import {randomUUID,createHash} from 'node:crypto';
import {resetFollowUpReminder,cancelFollowUpReminder} from './task-reminders.mjs';

const STATES=new Set(['active','waiting','snoozed']),PROJECT_LIMIT=30,SUGGESTION_LIMIT=200;
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const clean=(value,max)=>typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,max):'';
const fail=message=>{throw new Error(message);};
export const shanghaiDay=now=>new Date(now+8*3600000).toISOString().slice(0,10);
export const taskDeadline=task=>task.dueAt&&Number.isFinite(Date.parse(task.dueAt))?Date.parse(task.dueAt):task.due?Date.parse(task.due+'T23:59:59.999+08:00'):Infinity;
export const taskWorkState=task=>STATES.has(task.workState)?task.workState:'active';
const followUpTime=task=>typeof task.followUpAt==='string'&&task.followUpAt?Date.parse(task.followUpAt):NaN;
const needsReview=task=>task.needsReview===true||!!task.pendingWechatChange;
export const effectiveActive=(task,now)=>taskWorkState(task)==='active'||Number.isFinite(followUpTime(task))&&followUpTime(task)<=now;
const eligibleFocus=(task,now)=>!task.done&&!needsReview(task)&&effectiveActive(task,now);
export function plannerTimestamp(value){
  if(value==='')return '';
  if(typeof value!=='string')fail('下次跟进时间无效');
  const parts=value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](\d{2}):(\d{2}))$/);
  if(!parts||Number(parts[2])>23||Number(parts[3])>59||Number(parts[4]||0)>59||Number(parts[6]||0)>14||Number(parts[7]||0)>59||Number(parts[6])===14&&Number(parts[7])!==0)fail('请填写带时区的有效跟进时间');
  const day=Date.parse(parts[1]+'T00:00:00Z'),stamp=Date.parse(value);
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==parts[1]||!Number.isFinite(stamp))fail('下次跟进日期无效');
  return new Date(stamp).toISOString();
}
function boundedText(value,max,label){if(typeof value!=='string'||value.length>max)fail(`${label}最多 ${max} 字`);return clean(value,max);}
function projectFields(input,current={}){
  const fields={};
  if(own(input,'name')){fields.name=boundedText(input.name,60,'项目名称');if(!fields.name)fail('请输入项目名称');}
  if(own(input,'description'))fields.description=boundedText(input.description,500,'项目说明');
  if(own(input,'color')){if(typeof input.color!=='string'||!/^#[a-f0-9]{6}$/i.test(input.color))fail('请选择有效的项目颜色');fields.color=input.color.toLowerCase();}
  if(own(input,'keywords')){
    if(!Array.isArray(input.keywords)||input.keywords.length>12||input.keywords.some(v=>typeof v!=='string'||v.length>64||v.trim().length<2))fail('最多设置 12 个项目关键词，每个 2 至 64 字');
    fields.keywords=[...new Set(input.keywords.map(v=>clean(v,64).toLowerCase()))];
  }
  if(own(input,'archived')){if(typeof input.archived!=='boolean')fail('项目归档状态无效');fields.archived=input.archived;}
  return fields;
}
function projectFor(data,id,{assign=false}={}){
  if(typeof id!=='string'||!id||id.length>80)fail('项目编号无效');
  const project=(data.projects||[]).find(p=>p.id===id);if(!project)fail('这个项目已不存在');
  if(assign&&project.archived)fail('请先恢复已归档的项目，再关联事项');
  return project;
}
function taskFor(data,id){const task=data.todos.find(task=>task.id===id);if(!task)fail('这条待办已不存在');return task;}
const rejectionKey=(taskId,project)=>createHash('sha256').update(JSON.stringify([taskId,project.id,[...(project.keywords||[])].sort()])).digest('hex');

// Planning operations touch only their own fields. A failed save can restore
// those fields without replacing unrelated mail/chat changes made in parallel.
function patches(){
  const undos=[];
  return {set(target,fields){const previous=Object.fromEntries(Object.keys(fields).map(key=>[key,{exists:own(target,key),value:target[key]}]));Object.assign(target,fields);undos.unshift(()=>{for(const [key,old] of Object.entries(previous)){if(old.exists)target[key]=old.value;else delete target[key];}});},undo(){for(const undo of undos)undo();}};
}
function taskUpdate(data,input,now,tx){
  const task=taskFor(data,input.id),fields={};
  for(const [key,max,label]of [['waitingFor',100,'等待对象'],['followUpNote',500,'跟进说明']])if(own(input,key))fields[key]=boundedText(input[key],max,label);
  if(own(input,'workState')){if(!STATES.has(input.workState))fail('请选择有效的处理状态');fields.workState=input.workState;}
  if(own(input,'followUpAt'))fields.followUpAt=plannerTimestamp(input.followUpAt);
  if(own(input,'followUpRemind')){if(typeof input.followUpRemind!=='boolean')fail('跟进提醒状态无效');fields.followUpRemind=input.followUpRemind;}
  if(own(input,'projectId')){if(typeof input.projectId!=='string')fail('项目编号无效');if(input.projectId)projectFor(data,input.projectId,{assign:input.projectId!==task.projectId});fields.projectId=input.projectId;}
  const next={...task,...fields},state=taskWorkState(next),follow=followUpTime(next);
  if(state==='active'&&(own(input,'workState')||own(input,'followUpAt')||own(input,'followUpRemind'))){fields.followUpAt='';fields.followUpRemind=false;}
  if(state!=='active'&&(own(input,'workState')||own(input,'followUpAt')||own(input,'followUpRemind'))){
    if(task.done)fail('已完成事项不能设置等待或暂缓');
    const newSnooze=taskWorkState(task)!=='snoozed'||follow!==followUpTime(task);
    if(state==='snoozed'&&(!Number.isFinite(follow)||newSnooze&&follow<=now))fail('暂缓事项需要设置未来的恢复时间');
    if(next.followUpRemind===true&&!Number.isFinite(follow))fail('请先设置下次跟进时间，再开启提醒');
  }
  if(own(input,'focus')){
    if(typeof input.focus!=='boolean')fail('今日重点状态无效');
    if(input.focus){
      if(task.done)fail('已完成事项不能设为今日重点');
      if(needsReview(next))fail('请先确认这条待办，再设为今日重点');
      if(!effectiveActive({...next,...fields},now))fail('事项正在等待或暂缓，请先恢复处理或等到跟进时间');
      const today=shanghaiDay(now),previousPins=data.todos.filter(t=>t.id!==task.id&&t.focusDate===today),pinned=previousPins.filter(t=>eligibleFocus(t,now));
      if(pinned.length>=3)fail('今日最多固定 3 件重点，请先取消其中一项');
      // Reclaim hidden slots atomically so a later confirmation cannot restore a fourth pin.
      for(const previous of previousPins)if(!eligibleFocus(previous,now))tx.set(previous,{focusDate:''});
      fields.focusDate=today;
    }else fields.focusDate='';
  }
  if(!own(input,'focus')&&task.focusDate===shanghaiDay(now)&&!effectiveActive({...next,...fields},now))fields.focusDate='';
  const previousState=taskWorkState(task),changed=(own(fields,'workState')&&fields.workState!==previousState)||(own(fields,'followUpAt')&&fields.followUpAt!==(task.followUpAt||''))||(own(fields,'followUpRemind')&&fields.followUpRemind!==(task.followUpRemind===true));
  if(changed){
    const nextReminder={...structuredClone(task),...fields};
    if(taskWorkState(nextReminder)==='active')cancelFollowUpReminder(nextReminder);else resetFollowUpReminder(nextReminder,now);
    for(const key of ['followUpPlan','followUpReminderStatus','followUpReminderNotifiedAt','followUpNotificationError'])fields[key]=nextReminder[key];
  }
  tx.set(task,fields);
}
export function mutatePlanner(data,input,now){
  if(!input||typeof input!=='object'||Array.isArray(input))fail('安排请求无效');
  const tx=patches();
  try{
    const action=input.action;
    if(action==='task')taskUpdate(data,input,now,tx);
    else if(action==='focus')taskUpdate(data,{id:input.id,focus:input.enabled},now,tx);
    else if(action==='followup')taskUpdate(data,{id:input.id,workState:input.state,...(own(input,'followUpAt')?{followUpAt:input.followUpAt}:{}),...(own(input,'remind')?{followUpRemind:input.remind}:{}),...(own(input,'waitingFor')?{waitingFor:input.waitingFor}:{}),...(own(input,'followUpNote')?{followUpNote:input.followUpNote}:{})},now,tx);
    else if(action==='project-create'){
      if((data.projects||[]).length>=PROJECT_LIMIT)fail('最多保留 30 个项目，请先整理旧项目');
      const fields=projectFields(input);if(!fields.name)fail('请输入项目名称');
      if((data.projects||[]).some(p=>p.name.toLowerCase()===fields.name.toLowerCase()))fail('已有同名项目，请换一个名称');
      const project={id:randomUUID(),name:fields.name,description:'',color:'#83e8c1',keywords:[],documentIds:[],archived:false,createdAt:now,...fields};tx.set(data,{projects:[...(data.projects||[]),project]});
    }else if(action==='project-update'){
      const project=projectFor(data,input.id),fields=projectFields(input,project);
      if(fields.name&&(data.projects||[]).some(p=>p.id!==project.id&&p.name.toLowerCase()===fields.name.toLowerCase()))fail('已有同名项目，请换一个名称');tx.set(project,fields);
    }else if(action==='project-delete'){
      const project=projectFor(data,input.id);tx.set(data,{projects:data.projects.filter(p=>p!==project)});for(const task of data.todos)if(task.projectId===project.id)tx.set(task,{projectId:''});
    }else if(action==='project-assign')taskUpdate(data,{id:input.id,projectId:input.projectId},now,tx);
    else if(action==='project-link-document'){
      const project=projectFor(data,input.projectId);if(typeof input.enabled!=='boolean'||!data.documents.some(doc=>doc.id===input.documentId))fail('请选择已有文档并确认关联状态');
      const ids=new Set(project.documentIds||[]);input.enabled?ids.add(input.documentId):ids.delete(input.documentId);tx.set(project,{documentIds:[...ids]});
    }else if(action==='reject-suggestion'){
      const task=taskFor(data,input.id),project=projectFor(data,input.projectId),key=rejectionKey(task.id,project);tx.set(data,{plannerRejectedSuggestions:[...new Set([...(data.plannerRejectedSuggestions||[]),key])].slice(-2000)});
    }else fail('不支持的安排操作');
    return {undo:()=>tx.undo()};
  }catch(error){tx.undo();throw error;}
}
export function plannerSnapshot(data,now){
  const today=shanghaiDay(now),open=data.todos.filter(t=>!t.done),dueFollow=t=>taskWorkState(t)!=='active'&&Number.isFinite(followUpTime(t))&&followUpTime(t)<=now;
  const candidates=open.filter(t=>eligibleFocus(t,now));
  const actionTime=task=>Math.min(taskDeadline(task),dueFollow(task)?followUpTime(task):Infinity);
  candidates.sort((a,b)=>Number(b.focusDate===today)-Number(a.focusDate===today)||actionTime(a)-actionTime(b)||Number(dueFollow(b))-Number(dueFollow(a))||(a.createdAt||0)-(b.createdAt||0)||String(a.id).localeCompare(String(b.id)));
  const focus=candidates.slice(0,3).map(t=>({taskId:t.id,pinned:t.focusDate===today,reason:t.focusDate===today?'手动固定':dueFollow(t)?'该跟进了':taskDeadline(t)<now?'截止已过':t.due===today?'今日截止':t.due?'下一截止事项':'尚未设置日期'}));
  const orderedFollowTime=task=>Number.isFinite(followUpTime(task))?followUpTime(task):Infinity;
  const followUps=open.filter(t=>taskWorkState(t)!=='active').sort((a,b)=>orderedFollowTime(a)-orderedFollowTime(b)||(a.createdAt||0)-(b.createdAt||0)).map(t=>({taskId:t.id,state:taskWorkState(t),at:t.followUpAt||'',due:Number.isFinite(followUpTime(t))&&followUpTime(t)<=now}));
  const knownDocuments=new Set(data.documents.map(d=>d.id)),projects=(data.projects||[]).map(project=>{
    const tasks=data.todos.filter(t=>t.projectId===project.id),active=tasks.filter(t=>!t.done);
    return {...project,documentIds:(project.documentIds||[]).filter(id=>knownDocuments.has(id)),taskIds:tasks.map(t=>t.id),counts:{total:tasks.length,open:active.length,done:tasks.length-active.length,waiting:active.filter(t=>taskWorkState(t)==='waiting').length,review:active.filter(needsReview).length,overdue:active.filter(t=>taskDeadline(t)<now).length}};
  });
  const rejected=new Set(data.plannerRejectedSuggestions||[]),suggestions=[];let suggestionCount=0;
  for(const task of open){
    if(task.projectId)continue;
    const source=[task.title,task.source,task.evidence,task.notes].filter(v=>typeof v==='string').join('\n').toLowerCase();
    for(const project of projects){if(project.archived||rejected.has(rejectionKey(task.id,project)))continue;const matched=(project.keywords||[]).filter(word=>word&&source.includes(word.toLowerCase()));if(!matched.length)continue;suggestionCount++;if(suggestions.length<SUGGESTION_LIMIT)suggestions.push({taskId:task.id,projectId:project.id,reason:'匹配关键词：'+matched.slice(0,3).join('、')});}
  }
  return {today,focus,followUps,projects,suggestions,suggestionCount,suggestionsTruncated:suggestionCount>suggestions.length};
}
