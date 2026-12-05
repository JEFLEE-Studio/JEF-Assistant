import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

export const USAGE_FEATURES=['hardware','api','mailbox','office','wechat','meetings','news','vault','esp32','epaper','openTools'];
const DAY=86400000,RECONCILE_INTERVAL=300000,MAX_BODY=1024*1024,MAX_CAPTURE_MS=15000;
const number=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:null;
const integer=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const hash=value=>createHash('sha256').update(value).digest('hex');
const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)&&!/^sk-/i.test(value)?value:null;
const modelName=value=>typeof value==='string'?value.replace(/[^A-Za-z0-9._:/+ -]/g,'').trim().slice(0,160):'';
export function usageDay(now=Date.now()){
  const day=new Date(now+8*3600000).toISOString().slice(0,10),start=Date.parse(day+'T00:00:00+08:00');return {day,start,end:start+DAY};
}
export function normalizeModelUsage(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const input=integer(value.prompt_tokens??value.input_tokens),output=integer(value.completion_tokens??value.output_tokens),declared=integer(value.total_tokens);
  if(declared===null&&(input===null||output===null))return null;
  const cached=integer(value.prompt_tokens_details?.cached_tokens??value.input_tokens_details?.cached_tokens??value.cached_tokens);
  return {inputTokens:input,outputTokens:output,totalTokens:declared??input+output,cachedTokens:cached===null?0:input===null?cached:Math.min(input,cached)};
}
async function readClone(response,{maxBytes=MAX_BODY,timeoutMs=MAX_CAPTURE_MS}={}){
  const reader=response.body?.getReader();if(!reader)return null;
  let timer,bytes=0;const chunks=[];
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('capture timeout'),{reason:'capture_timeout'})),timeoutMs);timer.unref?.();});
  try{
    for(;;){const part=await Promise.race([reader.read(),timeout]);if(part.done)break;bytes+=part.value.byteLength;if(bytes>maxBytes)throw Object.assign(new Error('capture too large'),{reason:'capture_limit'});chunks.push(Buffer.from(part.value));}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }finally{clearTimeout(timer);reader.cancel().catch(()=>{});}
}
function modelRequest(input,options){
  try{
    const url=new URL(typeof input==='string'||input instanceof URL?String(input):input.url);
    if(url.origin!=='https://coolstart.org'||!['/v1/chat/completions','/v1/responses'].includes(url.pathname))return null;
    const headers=new Headers(options?.headers||input?.headers),authorization=headers.get('authorization')||'',key=authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    let body;try{if(typeof options?.body==='string'&&Buffer.byteLength(options.body)<=1024*1024)body=JSON.parse(options.body);}catch{}
    return {provider:'coolstart',model:modelName(body?.model),keyHash:key?hash(key):null};
  }catch{return null;}
}
const requestIds=(response,body)=>[...new Set([
  ...['x-request-id','x-oneapi-request-id','x-new-api-request-id','request-id','openai-request-id'].map(name=>response?.headers?.get?.(name)),
  body?.request_id,body?.id
].map(id).filter(Boolean))].slice(0,8);
const initialData=now=>({schema:1,enabledAt:now,records:[],quota:null,reconcile:{lastAttempt:null,lastSuccess:null,error:'',scan:null}});

export class FeatureUsage{
  constructor({directory,clock=Date.now,maxCaptureBytes=MAX_BODY,captureTimeoutMs=MAX_CAPTURE_MS}={}){
    this.filename=path.join(directory,'.pulse-feature-usage.json');this.directory=directory;this.clock=clock;this.maxCaptureBytes=Math.max(1024,Math.min(MAX_BODY,maxCaptureBytes));this.captureTimeoutMs=Math.max(20,Math.min(MAX_CAPTURE_MS,captureTimeoutMs));
    this.data=null;this.loading=null;this.loadError='';this.error='';this.mutations=Promise.resolve();this.captures=new Set();this.reconcilePending=null;this.closed=false;
  }
  async load(){
    if(!this.loading)this.loading=(async()=>{
      await fs.mkdir(this.directory,{recursive:true});
      try{
        const content=await fs.readFile(this.filename,'utf8');if(Buffer.byteLength(content)>20*1024*1024)throw Error('large ledger');
        const saved=JSON.parse(content);if(saved.schema!==1||!Number.isFinite(saved.enabledAt)||!Array.isArray(saved.records)||saved.records.length>20000||saved.records.some(row=>!USAGE_FEATURES.includes(row.feature)||!Number.isFinite(row.at)||!Array.isArray(row.requestIds)||row.requestIds.some(value=>!id(value))))throw Error('invalid ledger');
        this.data={...initialData(this.clock()),...saved};
      }catch(error){this.data=initialData(this.clock());if(error.code==='ENOENT')await this.persist();else this.loadError='功能用量账本暂时无法读取，原文件已保留';}
    })();
    await this.loading;return this;
  }
  async persist(){
    if(this.loadError)throw new Error(this.loadError);
    const temporary=this.filename+'.tmp-'+randomUUID();
    try{await fs.writeFile(temporary,JSON.stringify(this.data),'utf8');await fs.rename(temporary,this.filename);}finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
  }
  mutate(fn){
    const job=this.mutations.catch(()=>{}).then(async()=>{await this.load();if(this.loadError)throw new Error(this.loadError);const result=await fn();await this.persist();return result;});
    this.mutations=job;return job;
  }
  async record(input){
    if(!USAGE_FEATURES.includes(input.feature))throw new Error('不支持的功能用量');
    return this.mutate(()=>{
      const ids=[...new Set((input.requestIds||[]).map(id).filter(Boolean))].slice(0,8),keyHash=/^[a-f0-9]{64}$/.test(input.keyHash||'')?input.keyHash:null;
      const usage=normalizeModelUsage(input.usage),at=number(input.at)??this.clock();
      if(at<this.data.enabledAt)return null;
      let row=this.data.records.find(row=>row.provider==='coolstart'&&(!keyHash||!row.keyHash||row.keyHash===keyHash)&&ids.some(value=>row.requestIds.includes(value)));
      if(row){row.requestIds=[...new Set([...row.requestIds,...ids])].slice(0,8);if(!row.usage&&usage){row.usage=usage;row.usageSource='response';}return row.id;}
      row={id:randomUUID(),feature:input.feature,provider:'coolstart',model:modelName(input.model),keyHash,at,requestIds:ids,usage,usageSource:usage?'response':null,captureStatus:usage?'recorded':['capture_limit','capture_timeout','network_error'].includes(input.captureStatus)?input.captureStatus:'missing_usage',httpStatus:integer(input.httpStatus),billingLogs:[],costUsd:null};
      this.data.records.push(row);const cutoff=this.clock()-90*DAY;this.data.records=this.data.records.filter(item=>item.at>=cutoff).slice(-20000);return row.id;
    });
  }
  track(promise){
    this.captures.add(promise);promise.catch(()=>{this.error='部分调用用量暂未写入本机账本';}).finally(()=>this.captures.delete(promise));
  }
  wrap(feature,fetcher=fetch){
    if(!USAGE_FEATURES.includes(feature))throw new Error('不支持的功能用量');
    return async(input,options)=>{
      const metadata=modelRequest(input,options);if(!metadata||this.closed)return fetcher(input,options);
      await this.load().catch(()=>{});const at=this.clock();
      let response;
      try{response=await fetcher(input,options);}catch(error){this.track(this.record({...metadata,feature,at,captureStatus:'network_error'}));throw error;}
      let clone;try{clone=response.clone();}catch{}
      const capture=(async()=>{
        let body,captureStatus='missing_usage';
        try{if(clone)body=await readClone(clone,{maxBytes:this.maxCaptureBytes,timeoutMs:this.captureTimeoutMs});}catch(error){captureStatus=error.reason||'missing_usage';}
        await this.record({...metadata,model:metadata.model||modelName(body?.model),feature,at,requestIds:requestIds(response,body),usage:body?.usage,httpStatus:response.status,captureStatus});
      })();
      this.track(capture);return response;
    };
  }
  async flush(){for(;;){const pending=[...this.captures];if(!pending.length)break;await Promise.allSettled(pending);}await this.mutations.catch(()=>{});}
  async snapshot(){
    await this.load();const now=this.clock(),day=usageDay(now),features={};
    const aggregate=rows=>{
      const usage=rows.map(row=>row.usage).filter(Boolean),missingUsageRequests=rows.length-usage.length,pendingCostRequests=rows.filter(row=>number(row.costUsd)===null).length;
      const untraceableCostRequests=rows.filter(row=>number(row.costUsd)===null&&!row.requestIds.length).length,confirmedCostRequests=rows.length-pendingCostRequests;
      const confirmedUsd=rows.reduce((sum,row)=>sum+(number(row.costUsd)??0),0),tokens=usage.reduce((sum,value)=>sum+value.totalTokens,0);
      return {tokens,totalTokens:tokens,inputTokens:usage.reduce((sum,value)=>sum+(value.inputTokens||0),0),outputTokens:usage.reduce((sum,value)=>sum+(value.outputTokens||0),0),cachedTokens:usage.reduce((sum,value)=>sum+(value.cachedTokens||0),0),requests:rows.length,firstRequestAt:rows.length?Math.min(...rows.map(row=>row.at)):null,lastRequestAt:rows.length?Math.max(...rows.map(row=>row.at)):null,missingUsageRequests,pendingCostRequests,confirmedCostRequests,untraceableCostRequests,awaitingBillRequests:pendingCostRequests-untraceableCostRequests,usageComplete:missingUsageRequests===0,costUsd:pendingCostRequests?null:confirmedUsd,confirmedUsd,costStatus:!rows.length?'none':pendingCostRequests?'pending':'confirmed'};
    };
    const rows=this.data.records.filter(row=>row.at>=day.start&&row.at<day.end);
    for(const feature of USAGE_FEATURES)features[feature]=aggregate(rows.filter(row=>row.feature===feature));
    const windowStart=now-DAY,trackedSince=Math.min(now,Math.max(windowStart,this.data.enabledAt));
    const rollingRows=this.data.records.filter(row=>row.at>=Math.max(windowStart,this.data.enabledAt)&&row.at<=now);
    const rollingFeatures={};
    for(const feature of USAGE_FEATURES){
      const entries=rollingRows.filter(row=>row.feature===feature);
      if(!entries.length)continue;
      rollingFeatures[feature]={
        ...aggregate(entries),
        missingInputRequests:entries.filter(row=>integer(row.usage?.inputTokens)===null).length,
        missingOutputRequests:entries.filter(row=>integer(row.usage?.outputTokens)===null).length
      };
    }
    const rolling24h={...aggregate(rollingRows),features:rollingFeatures,windowStart,windowEnd:now,trackedSince,partialWindow:this.data.enabledAt>windowStart,coverageHours:Math.max(0,now-trackedSince)/3600000,trackingScope:'local-model-requests'};
    return {enabledAt:this.data.enabledAt,day:day.day,dayStart:day.start,trackedSince:Math.max(day.start,this.data.enabledAt),partialDay:this.data.enabledAt>day.start,trackingScope:'local-model-requests',recordCount:this.data.records.length,timeZone:'Asia/Shanghai',currency:'USD',features,totals:aggregate(rows),rolling24h,pendingCaptures:this.captures.size,lastReconciledAt:this.data.reconcile.lastSuccess,reconcile:{...this.data.reconcile,scan:undefined,nextAttempt:this.data.reconcile.lastAttempt===null?null:this.data.reconcile.lastAttempt+RECONCILE_INTERVAL,refreshing:!!this.reconcilePending},error:this.loadError||'',warning:this.error||'',note:'仅统计本机启用账本后的模型调用；待办页发起的微信分析归微信，会议总结归会议。未调用模型的读取不消耗 Token，账号其他调用不作分摊。费用按站点同一请求的消费日志核对，未核对时不显示假零。'};
  }
  async reconcile(provider,{maxPages=3}={}){
    await this.load();if(this.reconcilePending)return this.reconcilePending;
    if(this.closed||this.loadError)return {status:'unavailable'};
    const now=this.clock(),state=this.data.reconcile;
    if(state.lastAttempt!==null&&now-state.lastAttempt<RECONCILE_INTERVAL)return {status:'cooldown',retryAt:state.lastAttempt+RECONCILE_INTERVAL};
    const targets=this.data.records.filter(row=>row.costUsd===null&&row.requestIds.length&&row.at>=usageDay(now).start-DAY);
    if(!targets.length)return {status:'idle'};
    if(!provider||typeof provider.get!=='function'||typeof provider.request!=='function')return {status:'disconnected'};
    await provider.load?.();if(this.reconcilePending)return this.reconcilePending;if(!provider.session)return {status:'disconnected'};
    maxPages=Math.max(1,Math.min(3,Number.isSafeInteger(maxPages)?maxPages:3));
    const job=(async()=>{
      let matches=0,pages=0,failure='',quota;
      try{
        await this.mutate(()=>{state.lastAttempt=now;state.error='';});
        if(this.data.quota&&now-this.data.quota.checkedAt<DAY)quota=this.data.quota.perUnit;
        else{const status=await provider.request('/api/status');quota=number(status?.quota_per_unit);if(!quota)throw Error('unavailable quota unit');await this.mutate(()=>{this.data.quota={perUnit:quota,checkedAt:this.clock()};});}
        const earliest=Math.max(usageDay(now).start-DAY,usageDay(Math.min(...targets.map(row=>row.at))).start),day=usageDay(now).day;
        let scan=state.scan;
        if(!scan||scan.day!==day||scan.from>earliest)scan={day,from:earliest,end:now,nextPage:1};
        for(let index=0;index<maxPages;index++){
          const query=new URLSearchParams({type:'2',start_timestamp:String(Math.floor(scan.from/1000)),end_timestamp:String(Math.floor(scan.end/1000)),p:String(scan.nextPage),page_size:'100'});
          const result=await provider.get('/api/log/self?'+query),raw=Array.isArray(result)?result:result?.items||result?.data||[];
          if(!Array.isArray(raw))throw Error('invalid billing logs');pages++;
          await this.mutate(()=>{
            for(const log of raw.slice(0,100)){
              const requestId=id(log.request_id),amount=number(log.quota);if(!requestId||amount===null||log.type!==undefined&&log.type!==2)continue;
              const candidates=this.data.records.filter(row=>row.provider==='coolstart'&&row.requestIds.includes(requestId)&&(!log.model_name||row.model===log.model_name)&&row.at>=scan.from&&row.at<=scan.end);
              if(candidates.length!==1)continue;const row=candidates[0];
              const logId=id(String(log.id??''))||hash(JSON.stringify([requestId,log.created_at,amount,log.model_name]));
              if(row.billingLogs.some(value=>value.id===logId)||row.billingLogs.length>=10)continue;
              row.billingLogs.push({id:logId,quota:amount,perUnit:quota});row.costUsd=row.billingLogs.reduce((sum,value)=>sum+value.quota/value.perUnit,0);row.reconciledAt=this.clock();
              if(!row.usage){row.usage=normalizeModelUsage(log);if(row.usage)row.usageSource='provider_log';}matches++;
            }
            scan.nextPage++;state.scan=scan;
          });
          const total=integer(result?.total);
          if(raw.length<100||total!==null&&(scan.nextPage-1)*100>=total){await this.mutate(()=>{state.scan=null;});break;}
        }
        await this.mutate(()=>{state.lastSuccess=this.clock();state.error='';});
      }catch{failure='费用日志暂时无法核对，已保留本机 Token 记录；尚未确认的费用继续显示待核对';await this.mutate(()=>{state.error=failure;}).catch(()=>{});}
      return {status:failure?'error':'reconciled',matches,pages,error:failure};
    })();
    this.reconcilePending=job;try{return await job;}finally{if(this.reconcilePending===job)this.reconcilePending=null;}
  }
  stop(){this.closed=true;}
}
