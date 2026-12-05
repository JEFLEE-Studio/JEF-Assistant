import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {convert} from 'html-to-text';

const DAY=86400000,MINUTE=60000,MAX_AGE=2*DAY,MAX_XML=2*1024*1024;
export const DEFAULT_NEWS_KEYWORDS=['AI','科技','机器人','战争','国家政治'];
export const NEWS_SOURCES=Object.freeze([
  {id:'ithome',name:'IT之家',url:'https://www.ithome.com/rss/'},
  {id:'chinanews-world',name:'中新网·国际',url:'https://www.chinanews.com.cn/rss/world.xml'},
  {id:'chinanews-politics',name:'中新网·时政',url:'https://www.chinanews.com.cn/rss/china.xml'}
]);
const RETRIES=[5*MINUTE,15*MINUTE,60*MINUTE];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const xmlValue=value=>String(value||'').replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/,'$1').replace(/&#(x[0-9a-f]+|[0-9]+);/gi,(_all,value)=>{const code=value[0].toLowerCase()==='x'?parseInt(value.slice(1),16):Number(value);return code>0&&code<=0x10ffff?String.fromCodePoint(code):'';}).replace(/&(amp|lt|gt|quot|apos);/g,(_all,name)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[name]));
const text=(value,maximum=700)=>convert(xmlValue(value),{wordwrap:false,selectors:[{selector:'script',format:'skip'},{selector:'style',format:'skip'},{selector:'img',format:'skip'},{selector:'a',options:{ignoreHref:true}}]}).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,maximum);
function tag(xml,names){for(const name of names){const match=xml.match(new RegExp('<'+name+'(?:\\s[^>]*)?>([\\s\\S]*?)<\\/'+name+'\\s*>','i'));if(match)return match[1];}return '';}
function safeURL(value){try{const url=new URL(xmlValue(value).trim());if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!url.hostname)return null;url.hash='';for(const key of [...url.searchParams.keys()])if(/^utm_|^(fbclid|gclid)$/i.test(key))url.searchParams.delete(key);return url.href;}catch{return null;}}
const titleKey=value=>value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function regionFor(item){return item.sourceId==='chinanews-politics'||/中国|中方|我国|国内|北京|上海|深圳|广州|杭州|成都|武汉|香港|澳门|台湾|\bchina\b|\bchinese\b/i.test(item.title+' '+item.summary)?'china':'world';}
function newsScope(value){if(!['global','china'].includes(value))throw new Error('请选择全球或中国新闻范围');return value;}
export function normalizeNewsKeywords(input){
  if(!Array.isArray(input)||input.length<1||input.length>12)throw new Error('兴趣关键词需要 1–12 项');
  const keys=new Set(),result=[];
  for(const raw of input){
    if(typeof raw!=='string')throw new Error('兴趣关键词必须是文字');
    const keyword=raw.normalize('NFKC').replace(/\s+/g,' ').trim();
    if(!keyword||[...keyword].length>40||/[\u0000-\u001f\u007f]/.test(keyword))throw new Error('每个兴趣关键词需要 1–40 个字');
    const key=keyword.toLowerCase();if(!keys.has(key)){keys.add(key);result.push(keyword);}
  }
  return result;
}
export function newsEdition(now=Date.now()){
  const local=new Date(now+8*3600000);local.setUTCHours(8,0,0,0);
  let start=local.getTime()-8*3600000;if(start>now)start-=DAY;
  return {date:new Date(start+8*3600000).toISOString().slice(0,10),start,next:start+DAY,timeZone:'Asia/Shanghai'};
}
export function parseNewsFeed(xml,source,now=Date.now()){
  if(typeof xml!=='string'||Buffer.byteLength(xml)>MAX_XML||!/<rss\b/i.test(xml)||!/<channel\b/i.test(xml)||/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('来源未返回可用 RSS');
  const items=[],urls=new Set(),titles=new Set();let count=0;
  for(const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item\s*>/gi)){
    if(++count>200)break;const body=match[1],title=text(tag(body,['title']),240),url=safeURL(tag(body,['link']));
    const publishedAt=Date.parse(xmlValue(tag(body,['pubDate','dc:date','date'])).trim());
    if(!title||!url||!Number.isFinite(publishedAt)||publishedAt>now||now-publishedAt>MAX_AGE)continue;
    const key=titleKey(title);if(!key||urls.has(url)||titles.has(key))continue;urls.add(url);titles.add(key);
    const summary=text(tag(body,['description','content:encoded','summary']),700),publisher=text(tag(body,['source']),100)||source.name;
    const item={id:digest(url),title,url,source:publisher,sourceId:source.id,publishedAt,summary,summaryType:summary?'source':'none',ageBand:now-publishedAt<=DAY?'24h':'48h'};
    items.push({...item,region:regionFor(item)});
  }
  return items.sort((a,b)=>b.publishedAt-a.publishedAt);
}
function matches(item,keyword){
  const content=(item.title+' '+item.summary).toLowerCase(),key=keyword.toLowerCase();
  if(key==='ai'||key==='人工智能')return /人工智能|大模型|机器学习|深度学习|openai|chatgpt|claude|gemini|\bai\b|\bgpt[ -]?\d/i.test(content);
  if(key==='科技')return item.sourceId==='ithome'||/科技|芯片|半导体|量子|航天|太空|卫星|人工智能|大模型|计算机|软件|机器人|互联网/.test(content);
  if(key==='机器人')return /机器人|机械臂|具身智能|人形|机器狗/.test(content);
  if(key==='战争')return /战争|战事|战场|战火|空袭|停火|交火|军事冲突|武装冲突|乌克兰|加沙|俄乌|俄军|以军/.test(content);
  if(key==='国家政治')return item.sourceId==='chinanews-politics'||/政治|政府|总统|总理|国家主席|外交|选举|国会|议会|内阁|首相|首脑|领导人|联合国|峰会/.test(content);
  return content.includes(key);
}
function uniqueItems(items){
  const urls=new Set(),titles=new Set();return items.filter(item=>{const key=titleKey(item.title);if(urls.has(item.url)||titles.has(key))return false;urls.add(item.url);titles.add(key);return true;});
}
function emptyData(){return {schema:1,settings:{keywords:[...DEFAULT_NEWS_KEYWORDS],scope:'global'},settingsRevision:1,lastSuccessRevision:0,lastSuccessScope:'global',editionDate:null,lastUpdated:null,topics:[],items:[],pending:true,error:'',partial:false,lastAttempt:null,cycle:null};}

export class NewsService{
  constructor({directory,fetcher=fetch,clock=Date.now,monitor=true,sources=NEWS_SOURCES,schedule=setInterval,cancel=clearInterval}={}){
    this.directory=directory;this.filename=path.join(directory,'.pulse-news.json');this.fetcher=fetcher;this.clock=clock;this.monitor=monitor;this.sources=sources.map(source=>({...source}));this.schedule=schedule;this.cancel=cancel;
    this.data=null;this.loading=null;this.writes=Promise.resolve();this.inflight=null;this.timer=null;this.controllers=new Set();this.closed=false;this.loadError='';
  }
  async load(){
    if(!this.loading)this.loading=(async()=>{
      await fs.mkdir(this.directory,{recursive:true});
      try{
        const raw=await fs.readFile(this.filename,'utf8');if(Buffer.byteLength(raw)>MAX_XML)throw new Error('large cache');
        const saved=JSON.parse(raw);if(saved.schema!==1||!Array.isArray(saved.topics)||!Array.isArray(saved.items))throw new Error('invalid cache');
        saved.settings={keywords:normalizeNewsKeywords(saved.settings?.keywords),scope:newsScope(saved.settings?.scope||'global')};
        if(saved.topics.some(topic=>typeof topic.keyword!=='string'||!Array.isArray(topic.items)||topic.items.length>5||topic.items.some(item=>typeof item.title!=='string'||!safeURL(item.url)||!Number.isFinite(item.publishedAt))))throw new Error('invalid topic cache');
        this.data={...emptyData(),...saved};
      }catch(error){this.data=emptyData();if(error.code!=='ENOENT')this.loadError='新闻缓存暂时无法读取，原文件已保留';}
    })();
    await this.loading;return this;
  }
  async save(){
    if(this.loadError)throw new Error(this.loadError);
    const content=JSON.stringify(this.data),temporary=this.filename+'.tmp-'+randomUUID();
    this.writes=this.writes.catch(()=>{}).then(async()=>{try{await fs.writeFile(temporary,content,'utf8');await fs.rename(temporary,this.filename);}finally{await fs.rm(temporary,{force:true}).catch(()=>{});}});return this.writes;
  }
  version(){
    if(!this.data)return null;
    return digest({settings:this.data.settings,editionDate:this.data.editionDate,topics:this.data.topics.map(topic=>[topic.keyword,topic.editionDate,topic.scope,topic.items?.map(item=>[item.id,item.title,item.url,item.source,item.publishedAt,item.summary])])});
  }
  async snapshot(){
    await this.load();const now=this.clock(),edition=newsEdition(now),data=this.data;
    const topics=data.settings.keywords.map(keyword=>{
      const saved=data.topics.find(topic=>topic.keyword.toLowerCase()===keyword.toLowerCase());
      return {...saved,keyword,scope:saved?.scope||data.lastSuccessScope||'global',items:(saved?.items||[]).filter(item=>item.publishedAt<=now&&(data.settings.scope==='global'||(item.region||regionFor(item))==='china')).map(item=>({...item,region:item.region||regionFor(item),ageBand:now-item.publishedAt<=DAY?'24h':now-item.publishedAt<=MAX_AGE?'48h':'older',stale:now-item.publishedAt>MAX_AGE||!!saved?.cached})),error:saved?.error||(data.pending?'等待更新这个兴趣':'')};
    });
    const items=uniqueItems(topics.flatMap(topic=>topic.items)).map(item=>({...item,topicKeywords:topics.filter(topic=>topic.items.some(row=>row.id===item.id)).map(topic=>topic.keyword)}));
    let nextUpdate=edition.next;
    if(data.cycle?.retryAt&&data.cycle.retryAt<nextUpdate)nextUpdate=data.cycle.retryAt;
    if(data.pending&&!data.cycle?.exhausted&&!data.cycle?.retryAt)nextUpdate=Math.min(nextUpdate,Math.max(now,(data.lastAttempt??-MINUTE)+MINUTE));
    const stale=!!data.lastUpdated&&data.editionDate!==edition.date;
    return {version:this.version(),settings:{keywords:[...data.settings.keywords],scope:data.settings.scope},contentScope:data.lastSuccessScope||'global',coverageNote:'当前中文新闻来源覆盖中国与世界部分报道，不代表全球全部媒体。中国范围按来源地域及报道中的明确地域词筛选。',topics,items,editionDate:data.editionDate,expectedEdition:edition.date,lastUpdated:data.lastUpdated,nextUpdate,timeZone:'Asia/Shanghai',scheduleHour:8,pending:data.pending,refreshing:!!this.inflight,status:this.loadError?'error':this.inflight?'refreshing':!data.lastUpdated?(data.error?'error':'empty'):stale||data.error&&!data.partial?'stale':data.partial?'partial':data.pending?'pending':'live',error:this.loadError||data.error||'',refresh:{status:data.pending?'pending':data.partial?'partial':data.error?'error':data.lastUpdated?'updated':'pending',...(data.cycle?.retryAt?{retryAt:data.cycle.retryAt}:{})},sources:this.sources.map(({id,name,url})=>({id,name,url})),windowHours:48};
  }
  async readSource(source){
    const controller=new AbortController();this.controllers.add(controller);
    const timeout=setTimeout(()=>controller.abort(),12000);timeout.unref?.();
    try{
      const response=await this.fetcher(source.url,{signal:controller.signal,redirect:'error',headers:{'Accept':'application/rss+xml, application/xml, text/xml','User-Agent':'JEF-assistant/1.0 (local personal news reader)'}});
      if(!response.ok)throw new Error('source HTTP '+response.status);
      let body='',bytes=0;const decoder=new TextDecoder();
      if(response.body){for await(const chunk of response.body){bytes+=chunk.byteLength;if(bytes>MAX_XML){controller.abort();throw new Error('source too large');}body+=decoder.decode(chunk,{stream:true});}body+=decoder.decode();}
      else body=await response.text();
      return parseNewsFeed(body,source,this.clock());
    }finally{clearTimeout(timeout);this.controllers.delete(controller);}
  }
  async refresh({automatic=false}={}){
    await this.load();if(this.inflight)return this.inflight;
    if(this.loadError)throw new Error(this.loadError);
    if(this.closed)return {...await this.snapshot(),refresh:{status:'stopped'}};
    const now=this.clock(),data=this.data,edition=newsEdition(now),revision=data.settingsRevision;
    if(data.lastAttempt!==null&&now-data.lastAttempt<MINUTE)return {...await this.snapshot(),refresh:{status:'cooldown',retryAt:data.lastAttempt+MINUTE}};
    if(!data.cycle||data.cycle.edition!==edition.date||data.cycle.revision!==revision)data.cycle={edition:edition.date,revision,attempts:0,retryAt:null,exhausted:false};
    if(automatic&&data.cycle.exhausted)return this.snapshot();
    const keywords=[...data.settings.keywords],scope=data.settings.scope;data.lastAttempt=now;data.cycle.attempts++;data.cycle.retryAt=null;
    const job=(async()=>{
      let resultStatus='error';
      try{
        await this.save();
        const results=await Promise.allSettled(this.sources.map(source=>this.readSource(source)));
        if(this.closed)return {status:'stopped'};
        if(revision!==this.data.settingsRevision)return {status:'pending'};
        const failed=results.flatMap((result,index)=>result.status==='rejected'?[this.sources[index].name]:[]);
        const available=uniqueItems(results.flatMap(result=>result.status==='fulfilled'?result.value:[])).sort((a,b)=>b.publishedAt-a.publishedAt);
        if(!available.length)throw new Error(failed.length?'新闻来源暂时无法连接，已保留上次简报':'新闻源暂未提供最近 48 小时内可核对的报道，已保留上次简报');
        const updatedAt=this.clock();
        const scoped=scope==='china'?available.filter(item=>item.region==='china'):available;
        const topics=keywords.map(keyword=>{
          const items=scoped.filter(item=>matches(item,keyword)).slice(0,5),previous=this.data.topics.find(topic=>topic.keyword.toLowerCase()===keyword.toLowerCase());
          const retained=(previous?.items||[]).filter(item=>scope==='global'||(item.region||regionFor(item))==='china');
          if(!items.length&&failed.length&&retained.length)return {...previous,keyword,items:retained,cached:true,error:'部分来源暂不可用，保留上次此兴趣的报道'};
          return {keyword,scope,items,editionDate:edition.date,lastUpdated:updatedAt,cached:false,error:items.length?'':'最近 48 小时内暂无匹配报道'};
        });
        data.topics=topics;data.items=uniqueItems(topics.flatMap(topic=>topic.items));data.editionDate=edition.date;data.lastUpdated=updatedAt;data.lastSuccessRevision=revision;data.lastSuccessScope=scope;data.pending=false;data.partial=failed.length>0;data.error=failed.length?failed.join('、')+'暂时无法读取；已更新可用来源，缺失内容保留原记录':'';
        resultStatus=failed.length?'partial':'updated';
        if(failed.length)this.retry(edition,revision);else data.cycle={...data.cycle,retryAt:null,exhausted:false};
        await this.save();return {status:resultStatus};
      }catch(error){
        if(revision===this.data.settingsRevision&&!this.closed){data.error=/^[\u4e00-\u9fff]/.test(error.message||'')?error.message:'新闻更新未完成，已保留上次成功简报';this.retry(edition,revision);await this.save().catch(()=>{});}
        return {status:'error'};
      }
    })();
    let pending;
    pending=job.then(async result=>{
      if(this.inflight===pending)this.inflight=null;
      return {...await this.snapshot(),refresh:{...result,...(this.data.cycle?.retryAt?{retryAt:this.data.cycle.retryAt}:{})}};
    }).finally(()=>{if(this.inflight===pending)this.inflight=null;});
    this.inflight=pending;return pending;
  }
  retry(edition,revision){
    const cycle=this.data.cycle;if(!cycle||cycle.edition!==edition.date||cycle.revision!==revision)return;
    const delay=RETRIES[cycle.attempts-1];cycle.retryAt=delay?Math.min(edition.next,this.clock()+delay):null;cycle.exhausted=!delay;
  }
  async check(){
    await this.load();if(this.closed||!this.monitor||this.loadError||this.inflight)return;
    const now=this.clock(),edition=newsEdition(now),data=this.data,cycle=data.cycle;
    const currentCycle=cycle?.edition===edition.date&&cycle.revision===data.settingsRevision;
    if(currentCycle&&cycle.exhausted)return;
    const needs=data.pending||data.editionDate!==edition.date||data.lastSuccessRevision!==data.settingsRevision||currentCycle&&cycle.retryAt;
    if(!needs||currentCycle&&cycle.retryAt&&now<cycle.retryAt)return;
    return this.refresh({automatic:true});
  }
  async start(){
    await this.load();if(this.closed||!this.monitor||this.loadError||this.timer)return;
    this.timer=this.schedule(()=>{this.check().catch(()=>{});},MINUTE);this.timer?.unref?.();this.check().catch(()=>{});
  }
  stop(){this.closed=true;if(this.timer!==null)this.cancel(this.timer);this.timer=null;for(const controller of this.controllers)controller.abort();}
  async action(input={}){
    await this.load();if(input.action==='refresh')return this.refresh();
    if(input.action!=='settings')throw new Error('不支持的新闻操作');
    if(this.loadError)throw new Error(this.loadError);
    const keywords=Object.hasOwn(input,'keywords')?normalizeNewsKeywords(input.keywords):[...this.data.settings.keywords],scope=Object.hasOwn(input,'scope')?newsScope(input.scope):this.data.settings.scope;
    if(JSON.stringify({keywords,scope})!==JSON.stringify(this.data.settings)){
      this.data.settings={keywords,scope};this.data.settingsRevision++;this.data.pending=true;this.data.error='';this.data.cycle=null;await this.save();
    }
    return {...await this.snapshot(),refresh:{status:this.data.pending?'pending':'unchanged',...(this.data.lastAttempt!==null&&this.clock()-this.data.lastAttempt<MINUTE?{retryAt:this.data.lastAttempt+MINUTE}:{})}};
  }
}
