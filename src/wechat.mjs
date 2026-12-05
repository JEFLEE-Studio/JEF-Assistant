import {createHash} from 'node:crypto';
import {analyzeWechat,prepareWechatAnalysisBatch,WECHAT_ANALYSIS_BATCH} from './wechat-analysis.mjs';

const clean=(v,max=200)=>typeof v==='string'?v.replace(/[\u0000-\u001f]/g,' ').trim().slice(0,max):'';
const id=v=>typeof v==='string'&&v.length>0&&v.length<=240&&!/[\u0000-\u001f]/.test(v);
const INTERVAL=15000,HISTORY_LIMIT=2000,PAGE=100,SELECTION_LIMIT=500,SYNC_BATCH=12,FAIR_SLOTS=6,METADATA_INTERVAL=30000;
const COMPACT_BYTES=20000000,CAPACITY_BYTES=24000000,CAPACITY_RESERVE=64000;
const STATISTICS_BATCH=12,STATISTICS_CACHE_MS=6*3600000,STATISTICS_DAYS=30,DAY_MS=86400000;
const MANUAL_PAGES=3,MANUAL_ANALYSIS_BATCHES=3;
const statisticsDay=timestamp=>new Date(timestamp+8*3600000).toISOString().slice(0,10);
const ANALYSIS_ERRORS={
  WECHAT_ANALYSIS_CONFIG:'请先在本机配置 CoolStart 模型 API Key 和可调用的模型。',
  WECHAT_ANALYSIS_INVALID:'待分析的微信消息格式有误，已保留分析进度。',
  WECHAT_ANALYSIS_INPUT_LIMIT:'聊天上下文超出分析容量，请先整理关联待办后重试。',
  WECHAT_ANALYSIS_SCHEMA:'模型返回的事项格式不符合要求，未修改待办。',
  WECHAT_ANALYSIS_EVIDENCE:'模型返回的事项依据未通过核验，未修改待办。',
  WECHAT_ANALYSIS_AUTH:'模型调用授权未通过，请检查 CoolStart API Key 和模型权限。',
  WECHAT_ANALYSIS_NETWORK:'聊天分析暂时无法连接 CoolStart，已保留分析进度，稍后自动重试。',
  WECHAT_ANALYSIS_RATE_LIMIT:'模型调用受到 CoolStart 限流，已保留分析进度，稍后自动重试。',
  WECHAT_ANALYSIS_PROVIDER:'模型服务未接受本次聊天分析请求，已保留分析进度；请检查模型权限和接口兼容性。',
  WECHAT_ANALYSIS_INCOMPLETE:'模型返回的聊天分析未完成，未修改待办。'
};
const ANALYSIS_STAGES={
  'office-load':'办公资料暂时无法读取，已保留微信分析进度。',
  prepare:'聊天分析准备未完成，已保留原记录。',
  'save-budget':'分析记录暂时无法保存，本次未调用模型。',
  'model-request':'微信聊天分析暂时失败，未推进分析进度。',
  'apply-tasks':'微信待办未能保存，已保留分析进度，稍后自动重试。',
  'save-progress':'分析进度暂时无法保存，原有本机档案已保留。'
};
const LOCAL_ANALYSIS_CODES=new Set(['EACCES','EPERM','ENOSPC','EIO','EBUSY','ENOENT','EROFS']);
function analysisFailure(error,stage){
  const trusted=typeof error?.code==='string'&&Object.hasOwn(ANALYSIS_ERRORS,error.code);
  const code=trusted||LOCAL_ANALYSIS_CODES.has(error?.code)?error.code:error instanceof TypeError?'TYPE_ERROR':error instanceof RangeError?'RANGE_ERROR':'LOCAL_ERROR';
  const rawStatus=error?.status??error?.httpStatus,status=Number.isInteger(rawStatus)&&rawStatus>=100&&rawStatus<=599?rawStatus:null;
  // Never retain an exception, its message, response body or stack. These may
  // contain connection details, credentials or excerpts of private messages.
  return {message:trusted?ANALYSIS_ERRORS[code]:ANALYSIS_STAGES[stage],diagnostic:{stage,code,status}};
}
export class WechatService{
  constructor({reader,office,dataStore,modelStore,clock=Date.now,analyzer=analyzeWechat,monitor=true}){
    Object.assign(this,{reader,office,dataStore,modelStore,clock,analyzer,monitor});this.error='';this.analysisError='';this.analysisDiagnostic=null;this.closed=false;this.generation=0;this.lastAnalysis=0;this.retryAnalysisAt=0;this.source={available:false,initialized:false};this.pending=null;this.actions=Promise.resolve();this.nextSession=0;this.lastMetadataAt=null;this.activity=new Map();this.metadataError='';this.statisticsPending=null;this.statisticsController=null;this.statisticsGeneration=0;this.statisticsProgress={total:0,completed:0,failed:0,error:''};
  }
  async load(){
    if(!this.loading)this.loading=(async()=>{
      const saved=await this.dataStore.load();
      if(saved&&saved.kind!=='JEF.wechat.v1')throw new Error('微信本机资料格式无效，原资料已保留');
      this.data=saved||{kind:'JEF.wechat.v1',settings:{enabled:false,selected:[],historyDays:90,selfNames:[]},sessions:[],records:{},updatedAt:null,budget:{day:'',count:0,manualCount:0}};
      this.data.sessionStats=Object.assign(Object.create(null),this.data.sessionStats&&typeof this.data.sessionStats==='object'&&!Array.isArray(this.data.sessionStats)?this.data.sessionStats:{});
      this.nextSession=Number.isSafeInteger(this.data.analysisOffset)&&this.data.analysisOffset>=0?this.data.analysisOffset:0;
      this.model=await this.modelStore.load()||{};
      await this.office.load();
      if(this.monitor&&!this.closed){this.timer=setInterval(()=>{if(this.data.settings.enabled)this.sync().catch(()=>{});},INTERVAL);this.timer.unref();}
    })();return this.loading;
  }
  async snapshot(){
    await this.load();this.source=await this.reader.probe();
    const coverage=this.data.settings.selected.map(sessionId=>{const r=this.data.records[sessionId],s=this.data.sessions.find(x=>x.id===sessionId);return {sessionId,name:s?.name||sessionId,historyCount:r?.messages?.length||0,lastMessageAt:r?.latestAt||null,syncedAt:r?.syncedAt||null,historyComplete:r?.historyComplete===true,truncated:r?.truncated===true,analyzedCount:r?.analyzedIds?.length||0,backlogFull:r?.backlogFull===true,error:r?.syncError||''};});
    const today=new Date(this.clock()+8*3600000).toISOString().slice(0,10),count=this.data.budget.day===today?this.data.budget.count:0,manualCount=this.data.budget.day===today?this.data.budget.manualCount||0:0;
    const selectedCount=this.data.settings.selected.length,sweepMinutes=Math.ceil(selectedCount/SYNC_BATCH)*INTERVAL/60000,fairMinutes=Math.ceil(selectedCount/FAIR_SLOTS)*INTERVAL/60000;
    const polling=selectedCount>SYNC_BATCH?`每 15 秒尝试启动一轮，最多读取 ${SYNC_BATCH} 个会话；每 30 秒检查会话活跃信息。活跃会话优先，同时保留公平轮询；${selectedCount} 个会话的完整轮询约需 ${sweepMinutes.toFixed(1)} 至 ${fairMinutes.toFixed(1)} 分钟，慢请求和历史积压会延长时间。`:`每 15 秒尝试启动一轮，读取最多 ${SYNC_BATCH} 个所选会话；慢请求和历史积压会延长时间。`;
    const notices=[this.data.settings.enabled?polling+'后台自动分析最多每 45 秒一批。':'后台跟进已暂停。',`历史每个会话最多读取 ${HISTORY_LIMIT} 条；达到上限会明确标示。`,`后台自动分析每日最多 ${this.model.dailyLimit||60} 次，今日已用 ${count} 次；手动分析不受此上限限制，今日已用 ${manualCount} 批。手动每次最多 ${MANUAL_ANALYSIS_BATCHES} 批，有剩余可继续；模型服务限流与失败退避仍生效。`,'文字超过 6000 字的消息仅保留前段作背景，不据其自动生成待办；图片和语音暂不分析。'];
    const taskPolicy=this.office.data.taskPolicy?{...this.office.data.taskPolicy}:null;
    if(Number.isFinite(taskPolicy?.automaticTaskStartAt))notices.push(`历史只建立背景；自动待办仅依据北京时间 ${statisticsDay(taskPolicy.automaticTaskStartAt)} 00:00 起的消息，起点固定，不随日期滚动。`);
    notices.push('首次读取建立聊天基线，后续新消息优先分析并携带已有背景；后台有可分析历史时，每连续 4 批新消息后安排 1 批历史。关注较多或消息密集时，后台自动额度可能产生积压，可点“立即分析”继续处理已同步的新消息。');
    if(this.metadataError)notices.push(this.metadataError);
    if(coverage.some(c=>c.truncated))notices.push('部分会话达到历史条数上限，尚未覆盖全部历史。');
    if(coverage.some(c=>c.backlogFull))notices.push('部分会话达到本机容量限制，已保留补拉位置；会先分析已有记录，并只清理已分析且不属于最近 200 条的消息。若保留记录仍占满容量，需要减少关注范围或历史范围。');
    const sessions=this.data.sessions.map(session=>{
      const lastMessageAt=Math.max(session.lastMessageAt||0,this.activity.get(session.id)||0)||null,statistics=this.sessionStatistics(session.id);
      return {...session,lastMessageAt,...(statistics?{messageCount:statistics.messageCount,statistics}:{})};
    });
    let pendingLiveMessages=0,pendingHistoryMessages=0;
    for(const sessionId of this.data.settings.selected){const record=this.data.records[sessionId];if(!record)continue;const done=new Set(record.analyzedIds);for(const message of record.messages)if(!done.has(message.id)){if(Number.isFinite(taskPolicy?.automaticTaskStartAt)?message.timestamp>=taskPolicy.automaticTaskStartAt:message.live===true)pendingLiveMessages++;else pendingHistoryMessages++;}}
    const monitor={lastSyncedAt:this.data.lastSyncedAt||null,lastAnalyzedAt:this.data.lastAnalyzedAt||null,pendingLiveMessages,pendingHistoryMessages,budgetUsed:count,budgetLimit:this.model.dailyLimit||60,budgetScope:'automatic',manualBudgetExempt:true,manualAnalyzedToday:manualCount,manualBatchesToday:manualCount,automaticLimitReached:count>=(this.model.dailyLimit||60),analysisRetryAt:this.retryAnalysisAt>this.clock()?this.retryAnalysisAt:null,manual:{running:false,stage:'idle',mode:'idle',sync:false,completed:0,total:0,newMessages:0,analyzedMessages:0,analysisBatches:0,maxAnalysisBatches:MANUAL_ANALYSIS_BATCHES,remainingMessages:pendingLiveMessages,canContinue:false,notice:'手动分析不受后台每日上限限制；仍遵循模型服务限流。',budgetExempt:true,createdTasks:0,failedSessions:0,limitedSessions:0,error:'',finishedAt:null,analyze:false,...this.manualUpdateState}};
    return {status:this.pending||this.manualUpdatePending||this.analysisPending?'syncing':this.error?'error':this.source.initialized?'ready':'unconfigured',error:this.error||this.analysisError,diagnostic:this.analysisDiagnostic,source:this.source,settings:this.data.settings,taskPolicy,sessions,monitor,statistics:{...this.statisticsProgress,running:!!this.statisticsPending,batchLimit:STATISTICS_BATCH,cacheHours:6,days:STATISTICS_DAYS,cached:sessions.filter(s=>s.statistics&&!s.statistics.stale).length},coverage,updatedAt:this.data.updatedAt,model:{configured:!!this.model.apiKey&&!!this.model.model,hasSavedKey:!!this.model.apiKey,model:this.model.model||'',dailyLimit:this.model.dailyLimit||60,dailyLimitScope:'automatic'},notice:notices.join(' ')};
  }
  save(){return this.dataStore.save(this.data);}
  async account(source){
    if(!source.accountId)return;
    if(this.data.accountId&&this.data.accountId!==source.accountId){
      this.statisticsGeneration++;this.statisticsController?.abort();this.data.sessionStats=Object.create(null);this.statisticsProgress={total:0,completed:0,failed:0,error:''};
      this.generation++;this.data.settings.enabled=false;this.data.settings.selected=[];this.data.sessions=[];this.data.records={};this.data.readOffset=0;this.data.analysisOffset=0;this.data.liveAnalysisOffset=0;this.data.liveAnalysisStreak=0;this.nextSession=0;this.activity.clear();this.lastMetadataAt=null;this.metadataError='';this.data.accountId=source.accountId;await this.save();
      throw new Error('微信连接账号已变更，已暂停跟进；请重新刷新名单并选择关注范围');
    }
    this.data.accountId=source.accountId;
  }
  action(input){const pending=this.actions.catch(()=>{}).then(()=>this.perform(input));this.actions=pending;return pending;}
  async perform(input){
    await this.load();
    if(input.action==='model'){
      const model=clean(input.model,200),apiKey=typeof input.apiKey==='string'?input.apiKey.trim():'';
      if(!model)throw new Error('请填写 CoolStart 中可调用的模型名称');
      if(apiKey&&(apiKey.length<8||apiKey.length>4096||/\s/.test(apiKey)))throw new Error('模型 API Key 格式无效');
      if(!apiKey&&!this.model.apiKey)throw new Error('请在本机填写模型调用 API Key');
      const dailyLimit=input.dailyLimit===undefined?(this.model.dailyLimit||60):Number(input.dailyLimit);
      if(!Number.isInteger(dailyLimit)||dailyLimit<1||dailyLimit>500)throw new Error('后台每日自动分析上限应为 1 至 500 次，手动分析不受此额度限制');
      this.generation++;if(this.pending)await this.pending;
      this.model={model,apiKey:apiKey||this.model.apiKey,dailyLimit};await this.modelStore.save(this.model);this.analysisError='';this.analysisDiagnostic=null;this.retryAnalysisAt=0;
    }else if(input.action==='forgetModel'){
      this.generation++;if(this.pending)await this.pending;await this.modelStore.clear();this.model={};this.analysisError='';this.analysisDiagnostic=null;
    }else if(input.action==='pause'){
      this.generation++;if(this.pending)await this.pending;this.data.settings.enabled=false;await this.save();
    }else if(input.action==='settings'){
      if(!Array.isArray(input.selected)||input.selected.length>SELECTION_LIMIT||input.selected.some(v=>!id(v)||!this.data.sessions.some(s=>s.id===v)))throw new Error(`最多关注 ${SELECTION_LIMIT} 个已读取的好友或群组`);
      if(![30,90,365].includes(input.historyDays)||!Array.isArray(input.selfNames)||input.selfNames.length>20||input.selfNames.some(n=>typeof n!=='string'||!n.trim()||n.length>100)||typeof input.enabled!=='boolean')throw new Error('微信跟进设置无效');
      if(input.enabled&&!input.selected.length)throw new Error('请先选择需要跟进的好友或群组');
      if(input.enabled){const source=await this.reader.probe();if(!source.initialized)throw new Error('请先完成本机微信读取初始化');}
      this.generation++;if(this.pending)await this.pending;
      const old=this.data.settings;this.data.settings={selected:[...new Set(input.selected)],historyDays:input.historyDays,selfNames:input.selfNames.map(n=>clean(n,100)),enabled:input.enabled};
      if(old.historyDays!==input.historyDays)this.data.records={};
      for(const key of Object.keys(this.data.records))if(!this.data.settings.selected.includes(key))delete this.data.records[key];
      await this.save();if(input.enabled&&!this.closed)this.sync().catch(()=>{});
    }else if(input.action==='sessionStatistics'){
      if(!Array.isArray(input.sessionIds)||!input.sessionIds.length||input.sessionIds.length>STATISTICS_BATCH||input.sessionIds.some(value=>!id(value)||!this.data.sessions.some(s=>s.id===value)))throw new Error('请从当前名单选择最多 12 个会话统计');
      if(this.statisticsPending)throw new Error('上一批会话仍在统计，请等待完成或先停止统计');
      const source=await this.reader.probe();if(!source.initialized)throw new Error('请先完成本机微信读取初始化');await this.account(source);
      this.startStatistics([...new Set(input.sessionIds)]);
    }else if(input.action==='stopSessionStatistics'){
      this.statisticsController?.abort();
    }else if(input.action==='refreshSessions'){
      if(this.pending)await this.pending;
      await this.account(await this.reader.probe());
      const sessions=await this.reader.sessions();
      const accountId=this.data.accountId||'',latest=new Map();
      for(const session of sessions){
        if(latest.size>=20000)break;
        if(id(session.id)&&['private','group'].includes(session.type)&&!latest.has(session.id))latest.set(session.id,{...session,accountId,missingFromLatest:false});
      }
      // Session lists can omit an archived or temporarily unavailable chat.
      // Keep saved selections editable without discarding their local history.
      // account() has already cleared old selections on an account change.
      for(const sessionId of this.data.settings.selected){
        if(latest.has(sessionId)||!id(sessionId))continue;
        const previous=this.data.sessions.find(s=>s.id===sessionId&&(!s.accountId||s.accountId===accountId));
        latest.set(sessionId,{...(previous||{id:sessionId,name:sessionId,type:sessionId.endsWith('@chatroom')?'group':'private'}),accountId,missingFromLatest:true});
      }
      this.data.sessions=[...latest.values()];this.noteActivity(sessions);this.lastMetadataAt=this.clock();this.metadataError='';this.error='';await this.save();
    }else if(input.action==='manualUpdate'){
      if(typeof input.analyze!=='boolean')throw new Error('请选择仅同步，或同步并分析新消息');
      if(!this.data.settings.selected.length)throw new Error('请先保存关注的好友和群组');
      this.startManualUpdate({analyze:input.analyze});
    }else if(input.action==='manualAnalyze'){
      if(!this.data.settings.selected.length)throw new Error('请先保存关注的好友和群组');
      this.startManualUpdate({analyze:true,sync:false});
    }else if(input.action==='sync'){
      if(!this.data.settings.selected.length)throw new Error('请先保存关注的好友和群组');
      this.sync({manual:true}).catch(()=>{});
    }else throw new Error('不支持的微信操作');
    return this.snapshot();
  }
  sessionStatistics(sessionId){
    const value=this.data.sessionStats[sessionId];
    if(!value||!Number.isSafeInteger(value.messageCount)||value.messageCount<0||!Number.isSafeInteger(value.recentMessageCount)||value.recentMessageCount<0||!Number.isFinite(value.checkedAt)||!Number.isFinite(value.frequencyPerDay)||value.frequencyPerDay<0)return null;
    return {...value,stale:this.clock()-value.checkedAt>=STATISTICS_CACHE_MS||value.checkedAt>this.clock()||value.windowEnd!==statisticsDay(this.clock())};
  }
  startStatistics(sessionIds){
    const queue=sessionIds.filter(sessionId=>!this.sessionStatistics(sessionId)||this.sessionStatistics(sessionId).stale);
    const progress=this.statisticsProgress={total:queue.length,completed:0,failed:0,error:'',stopped:false,updatedAt:null};
    if(!queue.length)return;
    const generation=this.statisticsGeneration,controller=new AbortController(),changes=new Map();this.statisticsController=controller;
    const valid=()=>!this.closed&&!controller.signal.aborted&&generation===this.statisticsGeneration;
    const pending=Promise.resolve().then(async()=>{
      try{
        if(typeof this.reader.counts!=='function'||typeof this.reader.dateCounts!=='function')throw new Error('statistics unavailable');
        const counts=new Map((await this.reader.counts(queue,{signal:controller.signal})).map(row=>[row.id,row.messageCount]));
        for(const sessionId of queue){
          if(!valid())break;
          try{
            const messageCount=counts.get(sessionId);if(!Number.isSafeInteger(messageCount)||messageCount<0)throw new Error('missing count');
            const daily=await this.reader.dateCounts(sessionId,{signal:controller.signal});if(!valid())break;
            const checkedAt=this.clock(),windowEnd=statisticsDay(checkedAt),windowStart=statisticsDay(checkedAt-(STATISTICS_DAYS-1)*DAY_MS);
            const recentMessageCount=Object.entries(daily.counts).filter(([day])=>day>=windowStart&&day<=windowEnd).reduce((sum,[,n])=>sum+n,0);
            if(!Number.isSafeInteger(recentMessageCount)||recentMessageCount>messageCount)throw new Error('inconsistent statistics');
            changes.set(sessionId,this.data.sessionStats[sessionId]);
            this.data.sessionStats[sessionId]={messageCount,recentMessageCount,frequencyPerDay:recentMessageCount/STATISTICS_DAYS,windowStart,windowEnd,days:STATISTICS_DAYS,checkedAt};
            progress.completed++;progress.updatedAt=checkedAt;
          }catch{if(!valid())break;progress.failed++;progress.error='部分会话暂时无法统计，已有数据已保留；可稍后重试。';}
        }
      }catch{if(valid()){progress.failed=queue.length;progress.error='会话统计暂时未完成，已有数据已保留；可稍后重试。';}}
      finally{
        // One encrypted write per explicit batch, rather than rewriting the
        // entire chat archive after each small aggregate result.
        if(changes.size&&generation===this.statisticsGeneration){
          try{await this.save();}catch{
            for(const [sessionId,previous] of changes){if(previous)this.data.sessionStats[sessionId]=previous;else delete this.data.sessionStats[sessionId];}
            progress.failed+=progress.completed;progress.completed=0;progress.error='本批统计暂时无法保存，原有数据已保留；可稍后重试。';
          }
        }
        progress.stopped=controller.signal.aborted;if(this.statisticsPending===pending){this.statisticsPending=null;this.statisticsController=null;}
      }
    });this.statisticsPending=pending;return pending;
  }
  noteActivity(sessions){
    this.activity=new Map(sessions.filter(s=>id(s.id)&&Number.isFinite(s.lastMessageAt)&&s.lastMessageAt>0).map(s=>[s.id,s.lastMessageAt]));
  }
  async refreshActivity(generation){
    if(this.data.settings.selected.length<=SYNC_BATCH||this.lastMetadataAt!==null&&this.clock()-this.lastMetadataAt<METADATA_INTERVAL)return;
    // Metadata is optional. A failed metadata request must never disable polling.
    this.lastMetadataAt=this.clock();
    try{const sessions=await this.reader.sessions();if(this.closed||generation!==this.generation)return;this.noteActivity(sessions);this.metadataError='';}
    catch{if(this.closed||generation!==this.generation)return;this.activity.clear();this.metadataError='会话活跃信息暂不可用，已继续按顺序分批轮询，聊天同步不受阻断。';}
  }
  readBatch(){
    const selected=this.data.settings.selected;if(selected.length<=SYNC_BATCH){this.data.readOffset=0;return [...selected];}
    const selectedSet=new Set(selected),priority=[...this.activity].filter(([sessionId,timestamp])=>selectedSet.has(sessionId)&&timestamp>(this.data.records[sessionId]?.latestAt||0)).sort((a,b)=>b[1]-a[1]);
    let offset=Number.isSafeInteger(this.data.readOffset)&&this.data.readOffset>=0?this.data.readOffset%selected.length:0;
    const batch=new Set(),rotate=slots=>{let visited=0;while(slots>0&&visited<selected.length){const sessionId=selected[offset];offset=(offset+1)%selected.length;visited++;if(!batch.has(sessionId)){batch.add(sessionId);slots--;}}};
    // At least six slots always advance independently of activity, so even a
    // permanently busy conversation cannot starve older history elsewhere.
    rotate(priority.length?FAIR_SLOTS:SYNC_BATCH);
    for(const [sessionId] of priority){if(batch.size>=SYNC_BATCH)break;batch.add(sessionId);}
    rotate(SYNC_BATCH-batch.size);this.data.readOffset=offset;return [...batch];
  }
  pendingRecentCount(){
    const startAt=this.office.data.taskPolicy?.automaticTaskStartAt;let count=0;
    for(const sessionId of this.data.settings.selected){const record=this.data.records[sessionId];if(!record)continue;const done=new Set(record.analyzedIds);count+=record.messages.filter(message=>!done.has(message.id)&&(Number.isFinite(startAt)?Number.isFinite(message.timestamp)&&message.timestamp>=startAt:message.live===true)).length;}
    return count;
  }
  startManualUpdate({analyze=false,sync=true}={}){
    if(this.manualUpdatePending)return this.manualUpdatePending;
    const generation=this.generation,selected=[...this.data.settings.selected],state=this.manualUpdateState={running:true,stage:sync?'syncing':'analyzing',mode:sync?(analyze?'sync-analyze':'sync'):'analyze',sync,completed:0,total:sync?selected.length:0,selectedCount:selected.length,newMessages:0,analyzedMessages:0,analysisBatches:0,maxAnalysisBatches:MANUAL_ANALYSIS_BATCHES,remainingMessages:this.pendingRecentCount(),canContinue:false,notice:analyze?'手动分析不受后台每日上限限制；仍遵循模型服务限流。':'本次只同步消息，不调用模型。',budgetExempt:analyze,createdTasks:0,failedSessions:0,limitedSessions:0,error:'',finishedAt:null,analyze};
    const valid=()=>!this.closed&&generation===this.generation;
    const pending=Promise.resolve().then(async()=>{
      try{
        if(this.pending)await this.pending;
        if(this.analysisPending)await this.analysisPending;
        const failed=new Set(),limited=new Set();let estimatedArchiveBytes;
        for(let offset=0;sync&&offset<selected.length;offset+=SYNC_BATCH){
          if(!valid())throw new Error('关注范围或运行状态已变更，本次更新已停止');
          const initial=selected.slice(offset,offset+SYNC_BATCH);let batch=initial;
          for(let page=0;page<MANUAL_PAGES&&batch.length;page++){
            const result=await this.sync({manual:true,manualJob:true,batch,includeHistory:false,runAnalysis:false,estimatedArchiveBytes});
            if(!valid())throw new Error('关注范围或运行状态已变更，本次更新已停止');
            if(result?.error)throw new Error(result.error);
            estimatedArchiveBytes=result?.archiveBytes;state.newMessages+=result?.newMessages||0;
            for(const sessionId of result?.failedSessions||[])failed.add(sessionId);
            for(const sessionId of result?.limitedSessions||[])limited.add(sessionId);
            batch=result?.fullSessions||[];
            if(page===MANUAL_PAGES-1)for(const sessionId of batch)limited.add(sessionId);
            state.failedSessions=failed.size;state.limitedSessions=limited.size;
          }
          state.completed+=initial.length;
        }
        if(analyze){
          state.stage='analyzing';
          for(let index=0;index<MANUAL_ANALYSIS_BATCHES&&valid();index++){
            const result=await this.analyze(generation,{manual:true,recentOnly:true,latestFirst:true});
            if(result?.attempted)state.analysisBatches++;
            if(result?.status!=='analyzed'){if(result?.error)state.error=result.error;break;}
            state.analyzedMessages+=result.messages;state.createdTasks+=result.createdTasks;
          }
        }
        if(!valid())throw new Error('关注范围或运行状态已变更，本次更新已停止');
        if(state.failedSessions)state.error=state.error||`${state.failedSessions} 个关注会话暂时未同步成功，已保留原补拉位置。`;
        if(state.limitedSessions)state.error=state.error||`${state.limitedSessions} 个会话达到本次增量读取上限，剩余消息可再次更新；原进度已保留。`;
        state.stage=state.error?'error':'complete';
      }catch(error){state.stage='error';state.error=/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'本次更新未完成，原消息与待办已保留';}
      finally{state.running=false;state.finishedAt=this.clock();state.remainingMessages=this.pendingRecentCount();state.canContinue=analyze&&!state.error&&state.remainingMessages>0;state.retryAt=this.retryAnalysisAt>this.clock()?this.retryAnalysisAt:null;if(state.canContinue)state.notice=`本次已分析 ${state.analysisBatches} 批，仍有 ${state.remainingMessages} 条近期新消息，可再次点“立即分析”继续；后台自动上限不限制手动。`;else if(analyze&&!state.error)state.notice=state.analyzedMessages?'已处理本机当前已同步的近期新消息；手动分析不占后台自动额度。':'没有待分析的近期新消息，本次未调用模型。';if(this.manualUpdatePending===pending)this.manualUpdatePending=null;}
    });this.manualUpdatePending=pending;return pending;
  }
  compactHistory(estimatedBytes=Buffer.byteLength(JSON.stringify(this.data))){
    const pressure=estimatedBytes>=COMPACT_BYTES;let changed=false;
    for(const r of Object.values(this.data.records)){
      if(!pressure&&r.messages.length<=HISTORY_LIMIT+300)continue;
      const done=new Set(r.analyzedIds),keep=new Set(r.messages.slice(-200).map(m=>m.id)),retained=r.messages.filter(m=>!done.has(m.id)||keep.has(m.id));
      if(retained.length===r.messages.length)continue;
      r.messages=retained;const ids=new Set(retained.map(m=>m.id));r.analyzedIds=r.analyzedIds.filter(messageId=>ids.has(messageId));changed=true;
    }
    return {changed,bytes:changed?Buffer.byteLength(JSON.stringify(this.data)):estimatedBytes};
  }
  async sync({manual=false,manualJob=false,batch:requestedBatch,includeHistory=true,runAnalysis=true,estimatedArchiveBytes}={}){
    await this.load();if(this.manualUpdatePending&&!manualJob)return this.manualUpdatePending;if(this.pending)return this.pending;if(this.closed||!manual&&!this.data.settings.enabled)return;
    const generation=this.generation;
    const result={newMessages:0,syncedCount:0,fullSessions:[],failedSessions:[],limitedSessions:[]};
    const pending=(async()=>{
      try{
        this.source=await this.reader.probe();if(!this.source.initialized)throw new Error('微信读取尚未初始化，请运行项目中的“微信首次连接”');const previousAccountId=this.data.accountId;await this.account(this.source);
        if(!manualJob)await this.refreshActivity(generation);if(this.closed||generation!==this.generation)return;
        const compacted=Number.isFinite(estimatedArchiveBytes)?{changed:false,bytes:estimatedArchiveBytes}:this.compactHistory();let changed=compacted.changed||previousAccountId!==this.data.accountId,estimatedBytes=compacted.bytes,failed=0;
        const batch=Array.isArray(requestedBatch)?[...new Set(requestedBatch)].filter(sessionId=>this.data.settings.selected.includes(sessionId)).slice(0,SYNC_BATCH):this.readBatch();
        for(const sessionId of batch){
          if(this.closed||generation!==this.generation)return;
          let r=this.data.records[sessionId];if(!r){r=this.data.records[sessionId]={messages:[],analyzedIds:[],summary:'',historyComplete:false,latestCursor:'',beforeCursor:''};changed=true;}
          if(r.messages.length>=5900||estimatedBytes>CAPACITY_BYTES-CAPACITY_RESERVE){if(!r.backlogFull){r.backlogFull=true;changed=true;}result.limitedSessions.push(sessionId);continue;}
          try{
          const first=!r.latestCursor;
          const page=await this.reader.messages(sessionId,{limit:PAGE,...(first?{}:{after:r.latestCursor})});
          if(generation!==this.generation||this.closed)return;
          const cutoff=this.clock()-this.data.settings.historyDays*86400000;
          const append=(rows,{live=false}={})=>{
            if(!Array.isArray(rows)||rows.some(m=>!m||typeof m.id!=='string'||!m.id||typeof m.cursor!=='string'||!m.cursor||!Number.isFinite(m.timestamp)||m.timestamp<=0))throw new Error('微信消息缺少有效时间或补拉游标，已保留之前进度');
            if(!rows.length)return true;
            const known=new Set(r.messages.map(m=>m.id)),fresh=[];let addedBytes=0;
            for(const m of rows)if(m.timestamp>=cutoff&&!known.has(m.id)){const saved=live?{...m,live:true}:m;fresh.push(saved);known.add(m.id);addedBytes+=Buffer.byteLength(JSON.stringify(saved))+1;}
            // Charge only genuinely new rows, so duplicate reader pages cannot
            // falsely exhaust the archive or prevent a cursor from advancing.
            if(estimatedBytes+addedBytes>CAPACITY_BYTES-CAPACITY_RESERVE){if(!r.backlogFull){r.backlogFull=true;changed=true;}result.limitedSessions.push(sessionId);return false;}
            estimatedBytes+=addedBytes;if(fresh.length){result.newMessages+=fresh.length;r.messages.push(...fresh);r.messages.sort((a,b)=>a.timestamp-b.timestamp||a.id.localeCompare(b.id));changed=true;}return true;
          };
          if(!append(page,{live:!first||r.historyComplete===true}))continue;
          if(page.length===PAGE&&!first)result.fullSessions.push(sessionId);
          if(page.length){if(r.latestCursor!==page[0].cursor||r.latestAt!==page[0].timestamp)changed=true;r.latestCursor=page[0].cursor;r.latestAt=page[0].timestamp;if(first){if(r.beforeCursor!==page.at(-1).cursor)changed=true;r.beforeCursor=page.at(-1).cursor;}}
          if(first&&!r.historyComplete&&(page.length<PAGE||page.some(m=>m.timestamp<cutoff))){r.historyComplete=true;changed=true;}
          if(includeHistory&&!first&&!r.historyComplete&&!r.truncated){
            if(r.messages.length>=HISTORY_LIMIT){r.truncated=true;changed=true;}
            else if(r.beforeCursor){
              const older=await this.reader.messages(sessionId,{limit:PAGE,before:r.beforeCursor});if(generation!==this.generation||this.closed)return;
              if(!append(older))continue;
              if(older.length){if(r.beforeCursor!==older.at(-1).cursor)changed=true;r.beforeCursor=older.at(-1).cursor;}
              if(older.length<PAGE||older.some(m=>m.timestamp<cutoff)){r.historyComplete=true;changed=true;}
            }
          }
          if(r.backlogFull){r.backlogFull=false;changed=true;}else r.backlogFull=false;
          r.syncedAt=this.clock();result.syncedCount++;if(r.syncError){delete r.syncError;changed=true;}
          }catch(error){failed++;result.failedSessions.push(sessionId);const message=/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'该会话暂时读取失败，已保留之前进度';if(r.syncError!==message){r.syncError=message;changed=true;}}
        }
        this.error=failed?`本轮 ${failed} 个会话暂时读取失败，已保留补拉位置；其他会话继续分批同步。`:'';this.data.updatedAt=this.clock();if(result.syncedCount)this.data.lastSyncedAt=this.clock();if(changed)await this.save();
        // An explicit sync while paused reads data but does not send it to the model.
        result.archiveBytes=estimatedBytes;
        if(runAnalysis&&this.data.settings.enabled&&generation===this.generation)await this.analyze(generation);
        return result;
      }catch(error){this.error=/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'微信同步暂时失败，已保留本机记录';return {...result,error:this.error};}
      finally{if(this.pending===pending)this.pending=null;}
    })();this.pending=pending;return pending;
  }
  analyze(generation,options={}){
    if(this.analysisPending)return this.analysisPending;
    const pending=this.performAnalysis(generation,options).finally(()=>{if(this.analysisPending===pending)this.analysisPending=null;});this.analysisPending=pending;return pending;
  }
  async performAnalysis(generation,{manual=false,recentOnly=false,latestFirst=false}={}){
    if(recentOnly&&!this.pendingRecentCount())return {status:'no-new'};
    if(!this.model.apiKey||!this.model.model)return {status:'blocked',error:'请先配置 CoolStart 分析模型，消息已同步到本机。'};
    if(this.clock()<this.retryAnalysisAt)return {status:'blocked',error:this.analysisError||'分析仍在失败退避期，消息已保留，稍后可重试。'};
    if(!manual&&this.lastAnalysis&&this.clock()-this.lastAnalysis<45000)return {status:'waiting'};
    const day=new Date(this.clock()+8*3600000).toISOString().slice(0,10);
    if(this.data.budget.day!==day)this.data.budget={day,count:0,manualCount:0};
    if(!manual&&this.data.budget.count>=(this.model.dailyLimit||60))return {status:'blocked',reason:'automatic-budget',error:'今日后台自动分析次数已达设定上限；新消息继续同步，可点“立即分析”手动处理。'};
    try{await this.office.load();}catch(error){const failure=analysisFailure(error,'office-load');this.analysisError=failure.message;this.analysisDiagnostic=failure.diagnostic;this.retryAnalysisAt=this.clock()+5*60000;return {status:'blocked',error:this.analysisError};}
    const taskStartAt=this.office.data.taskPolicy?.automaticTaskStartAt,hasTaskPolicy=Number.isFinite(taskStartAt);
    const sessions=this.data.settings.selected,offers=[];
    for(let i=0;i<sessions.length;i++){
      const index=(this.nextSession+i)%sessions.length,sessionId=sessions[index],r=this.data.records[sessionId],session=this.data.sessions.find(s=>s.id===sessionId);
      if(!r||!session)continue;
      const done=new Set(r.analyzedIds),pending=r.messages.filter(m=>!done.has(m.id)),isCurrent=m=>hasTaskPolicy?Number.isFinite(m.timestamp)&&m.timestamp>=taskStartAt:m.live===true,live=pending.filter(isCurrent),history=!recentOnly&&(r.historyComplete||r.truncated||r.backlogFull)?pending.filter(m=>!isCurrent(m)):[];
      if(live.length||history.length)offers.push({index,sessionId,r,session,done,live,history});
    }
    const liveOffset=Number.isSafeInteger(this.data.liveAnalysisOffset)&&this.data.liveAnalysisOffset>=0?this.data.liveAnalysisOffset%sessions.length:0;
    const liveOffer=offers.filter(offer=>offer.live.length).sort((a,b)=>latestFirst?b.live.at(-1).timestamp-a.live.at(-1).timestamp:(a.index-liveOffset+sessions.length)%sessions.length-(b.index-liveOffset+sessions.length)%sessions.length)[0],historyOffer=offers.find(offer=>offer.history.length),useLive=!!liveOffer&&(!historyOffer||(this.data.liveAnalysisStreak||0)<4),offer=useLive?liveOffer:historyOffer;
    if(offer){
      const {index,sessionId,r,session,done}=offer,candidates=latestFirst&&useLive?offer.live.slice(-WECHAT_ANALYSIS_BATCH):(useLive?offer.live:offer.history).slice(0,WECHAT_ANALYSIS_BATCH);
      let stage='office-load';
      try{
        await this.office.load();
        stage='prepare';
        const openTasks=this.office.data.todos.filter(t=>!t.done&&t.wechatSessionId===sessionId&&(t.wechatAccountId||'')===(session.accountId||''));
        // New arrivals do not wait behind the historical import. Its closest
        // earlier messages still provide background without acknowledging them.
        const history=useLive?r.messages.slice(0,r.messages.findIndex(m=>m.id===candidates[0].id)).slice(-120):r.messages.filter(m=>done.has(m.id)).slice(-120);
        const options={apiKey:this.model.apiKey,model:this.model.model,selfNames:this.data.settings.selfNames,session,history,context:r.summary,openTasks,messages:candidates,clock:this.clock,taskStartAt},prepared=prepareWechatAnalysisBatch(options),messages=prepared.messages;
        if(generation!==this.generation||this.closed||!manual&&!this.data.settings.enabled)return {status:'stopped'};
        // Keep independent rotation positions: frequent live batches must not
        // repeatedly reset the next historical conversation to the same place.
        if(useLive)this.data.liveAnalysisOffset=(index+1)%sessions.length;else{this.nextSession=(index+1)%sessions.length;this.data.analysisOffset=this.nextSession;}
        this.data.liveAnalysisStreak=useLive?Math.min(4,(this.data.liveAnalysisStreak||0)+1):0;this.lastAnalysis=this.clock();
        stage='save-budget';
        if(manual)this.data.budget.manualCount=(this.data.budget.manualCount||0)+1;else this.data.budget.count++;await this.save();
        stage='model-request';
        const result=await this.analyzer({...options,...prepared});
        if(generation!==this.generation||this.closed||!manual&&!this.data.settings.enabled)return {status:'stopped',attempted:true};
        stage='apply-tasks';
        const priorTasks=this.office.data.todos.length;
        const batchKey=createHash('sha256').update(`${session.selfWxid||''}:${sessionId}:`+messages.map(m=>m.id).join('\n')).digest('hex');
        await this.office.applyWechatDecisions({session,messages,decisions:result.decisions,batchKey});
        stage='save-progress';
        r.summary=result.summary;r.analyzedIds=[...new Set([...r.analyzedIds,...messages.map(m=>m.id)])];this.data.lastAnalyzedAt=this.clock();this.compactHistory();await this.save();this.analysisError='';this.analysisDiagnostic=null;
        return {status:'analyzed',attempted:true,messages:messages.length,createdTasks:Math.max(0,this.office.data.todos.length-priorTasks)};
      }catch(error){const failure=analysisFailure(error,stage);this.analysisError=failure.message;this.analysisDiagnostic=failure.diagnostic;this.retryAnalysisAt=this.clock()+(failure.diagnostic.code==='WECHAT_ANALYSIS_AUTH'?30*60000:5*60000);return {status:'error',attempted:['model-request','apply-tasks','save-progress'].includes(stage),error:this.analysisError};}
    }
    return {status:'no-new'};
  }
  async stop(){this.closed=true;this.generation++;this.statisticsGeneration++;this.statisticsController?.abort();clearInterval(this.timer);if(this.pending)await this.pending;if(this.manualUpdatePending)await this.manualUpdatePending;if(this.analysisPending)await this.analysisPending;if(this.statisticsPending)await this.statisticsPending;await this.reader.stop();}
}
