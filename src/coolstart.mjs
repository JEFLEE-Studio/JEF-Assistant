import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {publicEncrypt,constants,randomBytes,createCipheriv,createPublicKey,randomUUID} from 'node:crypto';

export const COOLSTART_ORIGIN='https://coolstart.org';
const finite=n=>typeof n==='number' && Number.isFinite(n);
const nonnegative=n=>finite(n) && n>=0 ? n : null;
const value=n=>nonnegative(typeof n==='string' && n.trim()!=='' ? Number(n) : n);
const nowSeconds=()=>Math.floor(Date.now()/1000);
const HISTORY_SPAN=365*86400;
const HISTORY_WINDOWS=10;
const ACCOUNT_REFRESH_MS=300000,HISTORY_REFRESH_MS=900000,MANUAL_REFRESH_MS=30000;
const lifetimeMatches=(history,user)=>value(user.used_quota)!==null && value(user.request_count)!==null &&
  Math.abs(history.quota-value(user.used_quota))<0.000001 && history.count===value(user.request_count);
export function usageWindow(now=nowSeconds()) {
  const day=new Date((now+8*3600)*1000);
  const today=Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),day.getUTCDate())/1000-8*3600;
  return {end:now,today,week:today-6*86400,month:today-29*86400,recent:now-86400,timeZone:'Asia/Shanghai'};
}
export function sumUsage(rows) {
  if(!Array.isArray(rows))throw new Error('统计数据格式不受支持');
  let tokens=0,quota=0,count=0;
  for(const row of rows){
    const t=value(row.token_used),q=value(row.quota),c=value(row.count);
    if(t===null||q===null||c===null)throw new Error('统计记录缺少有效数值');
    tokens+=t;quota+=q;count+=c;
  }
  return {tokens,quota,count};
}
export function weeklyUsage(rows,window,perUnit){
  return dailyUsage(rows,window,perUnit,7);
}
export function dailyUsage(rows,window,perUnit,days=30){
  if(!Array.isArray(rows))return null;
  if(![7,30].includes(days)||!(perUnit>0))throw new Error('费用图表范围或换算参数无效');
  sumUsage(rows);
  const start=window.today-(days-1)*86400;
  const quotas=Array(days).fill(0);
  const bins=Array.from({length:days},(_,index)=>{
    const time=start+index*86400;
    return {time,date:new Date((time+8*3600)*1000).toISOString().slice(0,10),usd:0,isToday:index===days-1};
  });
  for(const row of rows){
    const time=value(row.created_at);
    if(time===null)throw new Error('统计记录缺少有效时间');
    const index=Math.floor((time-start)/86400);
    if(index>=0&&index<days&&time<=window.end)quotas[index]+=value(row.quota);
  }
  return bins.map((bin,index)=>({...bin,usd:quotas[index]/perUnit}));
}
export function hourlyUsage(rows,window,perUnit){
  if(!Array.isArray(rows))return null;
  if(!(perUnit>0))throw new Error('费用图表换算参数无效');
  sumUsage(rows);
  const start=Math.floor(window.end/3600)*3600-23*3600,quotas=Array(24).fill(0);
  for(const row of rows){
    const time=value(row.created_at);if(time===null)throw new Error('统计记录缺少有效时间');
    const index=Math.floor((time-start)/3600);
    if(index>=0&&index<24&&time<=window.end)quotas[index]+=value(row.quota);
  }
  return quotas.map((quota,index)=>{
    const time=start+index*3600,date=new Date((time+8*3600)*1000).toISOString();
    return {time,date:date.slice(0,10),hour:date.slice(11,13)+':00',usd:quota/perUnit,isCurrent:index===23};
  });
}
export function accountSummary({user,status,today,recent,all,week,window,allUpdatedAt}) {
  const perUnit=value(status.quota_per_unit),exchange=value(status.usd_exchange_rate);
  if(!(perUnit>0))throw new Error('站点未提供有效的美元换算参数');
  const a=sumUsage(today),b=sumUsage(recent),history=all ? sumUsage(all) : null;
  const used=value(user.used_quota),requests=value(user.request_count);
  const rawBalance=(typeof user.quota==='number' || typeof user.quota==='string' && user.quota.trim()!=='') ? Number(user.quota) : null;
  const balance=finite(rawBalance) ? rawBalance/perUnit : null;
  const cost=b.quota/perUnit;
  // Compare the historical aggregates with the lifetime counters. A retained
  // subset of history must never be presented as an exact lifetime token count.
  const complete=history!==null && lifetimeMatches(history,user);
  return {
    balanceUsd:balance,totalCostUsd:used===null ? null : used/perUnit,totalRequests:requests,
    todayTokens:a.tokens,todayCostUsd:a.quota/perUnit,totalTokens:history?.tokens ?? null,totalTokensComplete:complete,
    averageTpm:b.tokens/1440,recentTokens:b.tokens,recentCostUsd:cost,
    recentCostCny:exchange>0 ? cost*exchange : null,usdCnyRate:exchange>0 ? exchange : null,
    remainingDays:balance===null ? null : balance<=0 ? 0 : cost>0 ? balance/cost : null,
    runwayStatus:balance===null ? 'unknown' : balance<=0 ? 'depleted' : cost>0 ? 'estimate' : 'no_usage',
    window,allUpdatedAt,updatedAt:Date.now(),
    hourly:recent.map(r=>({time:value(r.created_at),usd:value(r.quota)/perUnit})).filter(r=>r.time!==null),
    daily:weeklyUsage(week,window,perUnit),
    expenseCharts:{day:hourlyUsage(week,window,perUnit),week:weeklyUsage(week,window,perUnit),month:dailyUsage(week,window,perUnit,30)},
    source:COOLSTART_ORIGIN,granularity:'hour',username:String(user.display_name||user.username||'已连接账户').slice(0,80)
  };
}

function secretCodec(operation,input,filename){
  if(process.platform==='darwin')return macSecretCodec(operation,input,filename,fileURLToPath(new URL('../',import.meta.url)));
  return new Promise((resolve,reject)=>{
    const script=fileURLToPath(new URL('./secret-store.ps1',import.meta.url));
    const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,operation],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='';const timer=setTimeout(()=>{child.kill();reject(new Error('本机登录信息处理超时'));},15000);
    child.stdout.on('data',chunk=>{output+=chunk;if(output.length>1000000)child.kill();});child.stderr.resume();
    child.on('error',()=>{clearTimeout(timer);reject(new Error('无法调用 Windows 登录信息保护'));});
    child.on('close',code=>{clearTimeout(timer);if(code!==0)reject(new Error('无法使用当前 Windows 用户保护登录信息'));else resolve(output.trim());});
    child.stdin.end(Buffer.from(input).toString('base64'));
  });
}
export function encryptedSessionStore(directory,name='.pulse-coolstart.encrypted'){
  const filename=path.join(directory,name);
  return {
    async load(){
      let encrypted;try{encrypted=await fs.readFile(filename,'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}
      const plain=Buffer.from(await secretCodec('unprotect',encrypted,filename),'base64').toString('utf8');
      return JSON.parse(plain);
    },
    async save(session){
      const encrypted=await secretCodec('protect',JSON.stringify(session),filename);
      const temporary=filename+'.'+randomUUID()+'.tmp';
      try{await fs.writeFile(temporary,encrypted,{mode:0o600});await fs.rename(temporary,filename);}finally{await fs.unlink(temporary).catch(()=>{});}
    },
    async clear(){await fs.unlink(filename).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  };
}
class AccountError extends Error {constructor(message,code='UNAVAILABLE',retryAfterMs=0){super(message);this.code=code;this.retryAfterMs=retryAfterMs;}}

export class CoolstartClient {
  constructor({fetcher=fetch,store,loginStore,clock=nowSeconds}={}){
    this.fetcher=fetcher;this.store=store;this.loginStore=loginStore;this.clock=clock;this.session=null;this.pendingLogin=null;this.savedLogin=null;this.lastAutoLogin=0;this.autoLoginPending=null;
    this.cached=null;this.all=null;this.allUpdatedAt=0;this.inflight=null;this.authBusy=false;
    this.lastAttempt=0;this.retryAfterAt=0;this.lastLogin=0;this.generation=0;this.loaded=false;this.loadPromise=null;this.refreshing=new WeakMap();
  }
  async load(){
    if(this.loaded)return;
    if(!this.loadPromise)this.loadPromise=(async()=>{try{const saved=await this.store?.load();if(saved?.origin===COOLSTART_ORIGIN && typeof saved.accessToken==='string' && saved.accessToken.length<20000){this.session={...saved,remember:true,cookies:saved.cookies||{}};}}catch{this.restoreFailed=true;}try{const saved=await this.loginStore?.load();if(saved?.kind==='JEF.coolstart.login.v1'&&saved.origin===COOLSTART_ORIGIN&&typeof saved.username==='string'&&saved.username.length<=128&&typeof saved.password==='string'&&saved.password.length>0&&saved.password.length<=4096)this.savedLogin={username:saved.username,password:saved.password};}catch{this.restoreFailed=true;}finally{this.loaded=true;}})();
    await this.loadPromise;
  }
  state(){return {connected:!!this.session,remembered:!!this.session?.remember||!!this.savedLogin,loginUsername:this.savedLogin?.username||this.session?.username||'',hasSavedPassword:!!this.savedLogin,requiresVerification:!!this.pendingLogin,restoreFailed:!!this.restoreFailed};}
  async request(route,{method='GET',body,session=null,auth=false}={}){
    const headers={'Accept':'application/json','Origin':COOLSTART_ORIGIN,'Referer':COOLSTART_ORIGIN+'/dashboard/models'};
    if(body!==undefined)headers['Content-Type']='application/json';
    if(route==='/api/user/auth/refresh' && session?.sid)headers['X-Auth-Session']=session.sid;
    if(session){if(auth)headers.Authorization='Bearer '+session.accessToken;const cookies=Object.entries(session.cookies||{}).map(([k,v])=>k+'='+v).join('; ');if(cookies)headers.Cookie=cookies;}
    let response;try{response=await this.fetcher(COOLSTART_ORIGIN+route,{method,headers,body:body===undefined ? undefined : JSON.stringify(body),signal:AbortSignal.timeout(18000),redirect:'error'});}catch{throw new AccountError('CoolStart 暂时无法连接，请稍后重试');}
    if(session)for(const cookie of response.headers.getSetCookie?.()||[]){const pair=cookie.split(';',1)[0],i=pair.indexOf('=');if(i>0){const key=pair.slice(0,i),v=pair.slice(i+1);if(v && !/max-age=0(?:;|$)/i.test(cookie))session.cookies[key]=v;else delete session.cookies[key];}}
    const text=await response.text();if(text.length>20*1024*1024)throw new AccountError('站点返回的统计数据过大');
    let data;try{data=JSON.parse(text);}catch{throw new AccountError('站点返回了无法读取的数据');}
    if(!response.ok || data.success===false){
      const code=typeof data.code==='string' ? data.code : '';
      if(response.status===401)throw new AccountError('登录已过期，请重新连接 CoolStart','AUTH');
      if(response.status===429){const header=response.headers.get('retry-after'),seconds=header&&/^\d+$/.test(header) ? Number(header)*1000 : header ? Date.parse(header)-Date.now() : 600000;throw new AccountError('站点提示限流，已延后自动同步','RATE_LIMIT',Math.max(300000,Math.min(86400000,Number.isFinite(seconds) ? seconds : 600000)));}
      if(code==='TWOFA_CODE_INVALID')throw new AccountError('验证码不正确，请重新输入','VERIFY');
      if(route.startsWith('/api/user/login'))throw new AccountError('登录未成功，请检查账号、密码或验证状态','LOGIN');
      throw new AccountError('站点暂未提供这项数据，请稍后重试');
    }
    return data.data;
  }
  async persist(){if(this.session?.remember)await this.store?.save({...this.session,origin:COOLSTART_ORIGIN});}
  accept(bundle,session){
    if(!bundle || typeof bundle.access_token!=='string' || !bundle.user)throw new AccountError('站点登录响应格式不受支持');
    session.accessToken=bundle.access_token;session.expiresAt=bundle.access_expires_at;session.sid=bundle.session?.sid;
    return session;
  }
  async refresh(session){
    if(session.kind==='token')throw new AccountError('访问令牌已失效，请重新连接','AUTH');
    if(this.refreshing.has(session))return this.refreshing.get(session);
    const pending=(async()=>{try{const bundle=await this.request('/api/user/auth/refresh',{method:'POST',session,body:undefined});this.accept(bundle,session);if(session===this.session)await this.persist();}catch(error){if(error.code!=='AUTH'||session!==this.session||!this.savedLogin||this.pendingLogin)throw error;await this.autoLogin(session);if(this.pendingLogin)throw new AccountError('需要完成身份验证码后恢复连接','AUTH');}})().finally(()=>this.refreshing.delete(session));
    this.refreshing.set(session,pending);return pending;
  }
  async get(route,session=this.session){
    try{return await this.request(route,{session,auth:true});}catch(error){
      if(error.code!=='AUTH')throw error;
      await this.refresh(session);return this.request(route,{session,auth:true});
    }
  }
  async autoLogin(reuseSession=null){
    if(this.autoLoginPending)return this.autoLoginPending;
    if(!this.savedLogin||Date.now()-this.lastAutoLogin<ACCOUNT_REFRESH_MS||Date.now()<this.retryAfterAt)throw new AccountError('自动连接暂未成功，稍后重试或手动连接','AUTH');
    this.lastAutoLogin=Date.now();
    const pending=this.login({username:this.savedLogin.username,useSavedPassword:true,remember:true},{reuseSession});this.autoLoginPending=pending;
    try{return await pending;}finally{if(this.autoLoginPending===pending)this.autoLoginPending=null;}
  }
  async login(input,{reuseSession=null}={}){
    await this.load();
    if(this.authBusy)throw new AccountError('正在处理连接，请稍候');
    if(Date.now()-this.lastLogin<2000)throw new AccountError('请稍候再尝试登录');
    this.lastLogin=Date.now();this.authBusy=true;
    try{
      if(input.useSavedPassword===true&&!input.password){if(!this.savedLogin||input.username?.trim()!==this.savedLogin.username)throw new AccountError('该账号没有可用的本机密码，请重新输入');input={...input,password:this.savedLogin.password};}
      if(typeof input.username!=='string'||!input.username.trim()||typeof input.password!=='string'||!input.password||input.password.length>4096)throw new AccountError('请输入有效的账号和密码');
      const status=await this.request('/api/status');
      if(status.turnstile_check || status.user_agreement_enabled || status.privacy_policy_enabled)throw new AccountError('该站需要在网站上完成验证码或协议确认，请使用已有个人访问令牌连接');
      const session={kind:'login',cookies:{},username:input.username.trim(),remember:input.remember===true},credentials={username:input.username.trim(),password:input.password};
      let password={password:input.password};
      if(status.password_login_encryption_enabled){
        const key=await this.request('/api/user/login/encryption-key');
        const options={key:key.public_key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'};
        const raw=Buffer.from(input.password);let encrypted;
        if(raw.length<=(createPublicKey(key.public_key).asymmetricKeyDetails.modulusLength/8-66))encrypted=publicEncrypt(options,raw).toString('base64');
        else {const aes=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',aes,iv);cipher.setAAD(Buffer.from('password-v2:'+key.kid));const content=Buffer.concat([cipher.update(raw),cipher.final(),cipher.getAuthTag()]);encrypted=['v2',publicEncrypt({...options,oaepLabel:Buffer.from('password-v2')},aes).toString('base64'),iv.toString('base64'),content.toString('base64')].join('.');}
        password={password_encrypted:encrypted,encryption_key_id:key.kid};
      }
      const bundle=await this.request('/api/user/login?turnstile=',{method:'POST',session,body:{username:input.username.trim(),...password}});
      if(bundle?.flow_token){this.pendingLogin={session,credentials,flow:bundle.flow_token,created:Date.now()};return {...this.state(),requiresVerification:true};}
      this.accept(bundle,session);if(reuseSession){Object.assign(reuseSession,session);await this.persist();}else await this.install(session,credentials);return this.state();
    }finally{this.authBusy=false;}
  }
  async verify(code){
    if(!this.pendingLogin || Date.now()-this.pendingLogin.created>300000)throw new AccountError('验证已过期，请重新登录');
    if(typeof code!=='string'||!/^\d{6,8}$/.test(code))throw new AccountError('请输入身份验证器验证码');
    if(this.authBusy)throw new AccountError('正在处理连接，请稍候');
    this.authBusy=true;
    try{const pending=this.pendingLogin;const bundle=await this.request('/api/user/login/verify',{method:'POST',session:pending.session,body:{flow_token:pending.flow,method:'2fa',code}});this.accept(bundle,pending.session);await this.install(pending.session,pending.credentials);return this.state();}finally{this.authBusy=false;}
  }
  async token(input){
    await this.load();if(this.authBusy)throw new AccountError('正在处理连接，请稍候');
    if(typeof input.token!=='string'||!input.token.trim()||input.token.length>20000)throw new AccountError('请输入有效的个人访问令牌');
    this.authBusy=true;
    try{const session={kind:'token',accessToken:input.token.trim(),cookies:{},remember:input.remember===true};await this.request('/api/user/self',{session,auth:true});await this.install(session);return this.state();}finally{this.authBusy=false;}
  }
  async install(session,credentials=null){
    if(session.remember){await this.store?.save({...session,origin:COOLSTART_ORIGIN});}else await this.store?.clear();
    if(session.remember&&credentials&&this.loginStore){await this.loginStore.save({kind:'JEF.coolstart.login.v1',origin:COOLSTART_ORIGIN,...credentials});this.savedLogin={...credentials};}else{await this.loginStore?.clear();this.savedLogin=null;}
    this.generation++;this.session=session;this.cached=null;this.all=null;this.allUpdatedAt=0;this.lastAttempt=0;this.retryAfterAt=0;this.pendingLogin=null;this.restoreFailed=false;
  }
  async disconnect(){
    if(this.authBusy)throw new AccountError('正在处理连接，请稍候');
    await this.load();await this.store?.clear();await this.loginStore?.clear();this.savedLogin=null;this.generation++;this.session=null;this.pendingLogin=null;this.cached=null;this.all=null;this.allUpdatedAt=0;this.lastAttempt=0;this.retryAfterAt=0;this.restoreFailed=false;
    return this.state();
  }
  async summary({force=false}={}){
    await this.load();
    if(!this.session&&this.savedLogin&&!this.pendingLogin){try{await this.autoLogin();}catch(error){if(error.code==='RATE_LIMIT')this.retryAfterAt=Date.now()+error.retryAfterMs;return {...this.state(),status:'expired',message:error instanceof AccountError?error.message:'自动连接暂未成功，请稍后重试'};}}
    if(!this.session)return {...this.state(),status:'disconnected'};
    if(this.inflight && this.inflightGeneration===this.generation)return this.inflight;
    const now=Date.now(),nextAttemptAt=this.lastAttempt+(force ? MANUAL_REFRESH_MS : ACCOUNT_REFRESH_MS);
    if(this.cached && (now<nextAttemptAt || now<this.retryAfterAt))return {...this.cached,...this.state(),refresh:{status:now<this.retryAfterAt ? 'rate_limited' : force ? 'cooldown' : 'cached',retryAt:Math.max(nextAttemptAt,this.retryAfterAt)}};
    const generation=this.generation,session=this.session;this.lastAttempt=Date.now();
    this.inflightGeneration=generation;
    const pending=(async()=>{
      try{
        // Refresh before parallel reads so one session cannot race itself.
        if(session.kind==='login' && (!session.expiresAt || session.expiresAt<=this.clock()+60))await this.refresh(session);
        const window=usageWindow(this.clock());
        const query=(start,end=window.end,time='hour')=>'/api/data/self?'+new URLSearchParams({start_timestamp:String(start),end_timestamp:String(end),default_time:time});
        const historyStart=Math.max(0,window.end-HISTORY_SPAN+1);
        const refreshAll=force || !this.all || Date.now()-this.allUpdatedAt>HISTORY_REFRESH_MS;
        // One month of hourly aggregates supplies all three chart ranges and
        // today's counters. Changing the chart never adds an upstream request.
        const requests=[this.get('/api/user/self',session),this.request('/api/status'),this.get(query(window.month),session),this.get(query(window.recent),session)];
        if(refreshAll)requests.push(this.get(query(historyStart,window.end,'day'),session));
        const results=await Promise.allSettled(requests);
        const limited=results.find(result=>result.status==='rejected'&&result.reason?.code==='RATE_LIMIT');if(limited)throw limited.reason;
        for(const result of results.slice(0,4))if(result.status==='rejected')throw result.reason;
        const [user,status,week,recent]=results.slice(0,4).map(r=>r.value);
        sumUsage(week);
        if(week.some(row=>value(row.created_at)===null))throw new Error('统计记录缺少有效时间');
        const today=week.filter(row=>value(row.created_at)>=window.today&&value(row.created_at)<=window.end);
        if(generation!==this.generation)return {status:'disconnected',...this.state()};
        if(refreshAll && results[4].status==='fulfilled'){
          let history=results[4].value,aggregate=sumUsage(history),end=historyStart-1;
          const used=value(user.used_quota),count=value(user.request_count);
          // The service limits each request to 365 days. Walk older, disjoint
          // windows only while its lifetime counters show missing usage. Bound
          // the work; retained or inaccessible history stays visibly partial.
          for(let i=1;i<HISTORY_WINDOWS && end>=0 && used!==null && count!==null &&
            !lifetimeMatches(aggregate,user) && aggregate.quota<=used && aggregate.count<=count;i++){
            if(generation!==this.generation)return {status:'disconnected',...this.state()};
            const start=Math.max(0,end-HISTORY_SPAN+1);
            let older;try{older=await this.get(query(start,end,'day'),session);sumUsage(older);}catch(error){if(error.code==='RATE_LIMIT')throw error;break;}
            history=history.concat(older);aggregate=sumUsage(history);end=start-1;
          }
          if(generation!==this.generation)return {status:'disconnected',...this.state()};
          this.all=history;this.allUpdatedAt=Date.now();
        }
        const summary=accountSummary({user,status,today,recent,week,all:this.all,window,allUpdatedAt:this.allUpdatedAt||null});
        await this.persist();this.cached={...summary,status:'live'};return {...this.cached,...this.state(),refresh:{status:refreshAll&&results[4].status==='rejected' ? 'partial' : 'updated',retryAt:Math.max(this.lastAttempt+MANUAL_REFRESH_MS,this.retryAfterAt)}};
      }catch(error){
        if(generation!==this.generation)return {status:'disconnected',...this.state()};
        if(error.code==='RATE_LIMIT')this.retryAfterAt=Date.now()+error.retryAfterMs;
        const message=error instanceof AccountError || error.message?.startsWith('统计') || error.message?.startsWith('站点未提供') ? error.message : '暂时无法更新账户数据，请稍后重试';
        this.cached={...(this.cached||{}),status:error.code==='AUTH' ? 'expired' : 'stale',message};
        return {...this.cached,...this.state(),refresh:{status:error.code==='RATE_LIMIT' ? 'rate_limited' : 'failed',retryAt:Math.max(this.lastAttempt+MANUAL_REFRESH_MS,this.retryAfterAt)}};
      }finally{if(this.inflight===pending)this.inflight=null;}
    })();
    this.inflight=pending;return pending;
  }
}

import {macSecretCodec} from './macos-system.mjs';
