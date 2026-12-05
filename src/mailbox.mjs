import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {convert} from 'html-to-text';
import {folderKey,folderPath} from './mail-folders.mjs';

export const MAIL_CATEGORIES={work:'工作邮件',invoice:'发票',ads:'广告推广',notification:'账户通知',other:'其他邮件'};
export const DEFAULT_WORK_WORDS=['lenovo','coddietech','huion.cn','hhsyhk'];
export const TEXT_LIMIT=256*1024,ATTACHMENT_LIMIT=15*1024*1024;
export const MAIL_INDEX_LIMIT=5000,MAIL_SCAN_BATCH=200;
export const MAIL_RECENT_DAYS=20,MAIL_HISTORY_INTERVAL=48*3600000,MAIL_REFRESH_INTERVAL=300000;
const tidy=(value,max=300)=>String(value??'').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,max);
const day=value=>new Date(value+8*3600000).toISOString().slice(0,10);
const dateOk=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
export function bodyText(value,type='text/plain'){
  const text=String(value??'').slice(0,TEXT_LIMIT);
  return (type.toLowerCase().includes('html') ? convert(text,{wordwrap:false,limits:{maxInputLength:TEXT_LIMIT},selectors:[{selector:'img',format:'skip'},{selector:'script',format:'skip'},{selector:'style',format:'skip'},{selector:'blockquote',format:'skip'},{selector:'a',options:{ignoreHref:true}}]}) : text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/g,'').trim();
}
export function messageParts(root){
  const texts=[],attachments=[];
  function visit(part,insideAttachment=false){
    if(!part)return;const type=String(part.type||'').toLowerCase(),filename=part.dispositionParameters?.filename||part.parameters?.name;
    const attached=insideAttachment||String(part.disposition||'').toLowerCase()==='attachment'||!!filename;
    if(attached&&!insideAttachment){const wireSize=Math.max(0,Number(part.size)||0),size=String(part.encoding||'').toLowerCase()==='base64' ? Math.floor(wireSize*3/4) : wireSize;attachments.push({part:String(part.part||'1'),name:tidy(filename||'attachment',160).replace(/[<>:"/\\|?*]/g,'_'),type,size});return;}
    if(!attached&&(type==='text/plain'||type==='text/html'))texts.push({part:String(part.part||'1'),type,size:Number(part.size)||0});
    if(type!=='message/rfc822')for(const child of part.childNodes||[])visit(child,attached);
  }
  visit(root);return {textPart:texts.find(p=>p.type==='text/plain')||texts[0]||null,attachments};
}
export function classifyMail(mail,rules={}){
  const title=mail.subject||'',files=(mail.attachments||[]).map(a=>a.name).join(' '),sample=(mail.bodySample||'').split(/\n\s*(?:[-_]{3,}.*(?:原始邮件|Original Message)|On .+ wrote:|发件人[:：])/i)[0].split('\n').filter(line=>!/^\s*>/.test(line)).join('\n');
  const all=(title+' '+mail.from+' '+mail.address+' '+sample).toLowerCase();
  const words=(rules.workKeywords||DEFAULT_WORK_WORDS).filter(w=>all.includes(w.toLowerCase()));
  const reasons=[],invoice=/电子发票|数电.*发票|发票(?:号码|交付|已开|开具)|开具.*发票|(?:your|tax|e[- ]?)\s*invoice|invoice[_ #:\d]/i.test(title+' '+files+' '+sample)||/发票/.test(title+' '+files)&&/\.(?:pdf|ofd|xml)\b/i.test(files);
  const promo=/限时|促销|优惠|折扣|立减|特惠|抽奖|秒杀|狂欢|免费试用|优惠券|discount|special offer|sale ends|black friday/i.test(title+' '+sample.slice(0,500));
  const explicitAd=(rules.adKeywords||[]).some(w=>all.includes(w.toLowerCase()));
  const collaboration=/(?:请|烦请|麻烦|需要您|需要你|please|kindly).{0,60}(?:回复|确认|审批|审阅|审核|提供|提交|发送|安排|参加|完成|reply|confirm|review|provide|submit|send|attend|complete)/i.test(title+' '+sample.slice(0,4000));
  const workSubject=/(?:请回复|待审批|项目|合同|报价|对账|交付|会议邀请|采购|供应商|request for|proposal|contract|review required)/i.test(title);
  const workBody=collaboration&&/(?:项目|合同|报价|对账|交付|会议|采购|供应商|样品|订单|设计稿|附件|project|contract|quote|meeting|purchase|supplier|sample|order|design|attachment)/i.test(sample.slice(0,4000));
  let category;
  if(invoice&&!/发票软件.*(?:促销|优惠)/.test(title)){category='invoice';reasons.push('主题、附件或正文包含发票特征');}
  else if(/验证码|登录|安全提醒|重置密码|账单通知|交易提醒|verification|sign.in|security alert|password reset|payment received/i.test(title)){category='notification';reasons.push('账户、安全或交易通知');}
  else if((workSubject||workBody)&&collaboration&&!explicitAd){category='work';reasons.push('主题与正文包含明确工作协作请求');}
  else if(promo||explicitAd||mail.hasUnsubscribe&&!words.length){category='ads';reasons.push(explicitAd ? '命中广告关键词' : promo ? '包含促销推广用语' : '包含订阅退订标记');}
  else if(words.length||workSubject||workBody){category='work';reasons.push(words.length ? '工作关键词：'+words.join('、') : '主题或正文包含工作协作事项');}
  else{category='other';reasons.push('暂未命中明确分类规则');}
  if(words.length&&category!=='work')reasons.push('关联工作关键词：'+words.join('、'));
  return {category,reasons,workRelated:words.length>0||category==='work',workAction:collaboration&&(workSubject||workBody),classificationBasis:sample?'主题与正文':'主题与发件人，正文待读取'};
}
export function extractDeadline(text,receivedAt){
  if(!Number.isFinite(receivedAt)||receivedAt<=0)return '';
  const base=day(receivedAt),year=Number(base.slice(0,4));let match=text.match(/(20\d{2})[年\-/.](\d{1,2})[月\-/.](\d{1,2})日?/);
  if(match){const d=`${match[1]}-${match[2].padStart(2,'0')}-${match[3].padStart(2,'0')}`;if(dateOk(d))return d;}
  match=text.match(/(?:截止|最晚|于|在|请|前|before|by)[^\n。]{0,12}?(\d{1,2})月(\d{1,2})日/i);
  if(match){const d=`${year}-${match[1].padStart(2,'0')}-${match[2].padStart(2,'0')}`;if(dateOk(d))return d;}
  if(/后天/.test(text))return day(receivedAt+2*86400000);
  if(/明天|tomorrow/i.test(text))return day(receivedAt+86400000);
  if(/今天|今日|today/i.test(text))return base;
  match=text.match(/(?:本周|星期|周)([一二三四五六日天])/);
  if(match){const wanted='日一二三四五六'.indexOf(match[1]==='天' ? '日' : match[1]),current=new Date(base+'T00:00:00Z').getUTCDay();return day(receivedAt+((wanted-current+7)%7)*86400000);}
  return '';
}
export function mailAnalysis(mail,text){
  const current=text.split(/\n\s*(?:[-_]{3,}.*(?:原始邮件|Original Message)|On .+ wrote:|发件人[:：])/i)[0].split('\n').filter(line=>!/^\s*>/.test(line)).join('\n');
  const lines=current.split(/[\n。！？]/).map(s=>s.trim()).filter(s=>s.length>5);
  const evidence=lines.find(s=>/(?:请|烦请|麻烦|需要您|需要你|please|kindly).{0,100}(?:回复|确认|审批|审阅|审核|提供|提交|发送|安排|参加|完成|reply|confirm|review|provide|submit|send|attend|complete)/i.test(s))||'';
  const sensitive=/验证码|授权码|密码|口令|one.time|password|verification code|access token|secret key/i.test(evidence+' '+mail.subject);
  const intent=/回复|reply/i.test(evidence) ? '回复' : /审批|审核|审阅|review/i.test(evidence) ? '审阅' : /确认|confirm/i.test(evidence) ? '确认' : '处理';
  const summary=lines.filter(s=>!/^尊敬的|^您好|^Dear\b|^Hello\b/i.test(s)).slice(0,3).join('。').slice(0,360);
  return {summary:summary||tidy(current,360),suggestion:evidence&&!sensitive ? {title:tidy(intent+'：'+mail.subject,240),evidence:tidy(evidence,220),due:extractDeadline(evidence,mail.date)} : null};
}
export function invoiceDetails(mail){
  const text=(mail.bodySample||'')+' '+mail.subject,numbers=new Set();let match;
  const re=/(?:发票号码|发票号|invoice\s*(?:number|no\.?|#))\s*[:：#]?\s*(\d{8,20})/gi;
  while((match=re.exec(text)))numbers.add(match[1]);
  for(const file of mail.attachments||[]){const number=file.name.match(/(?:^|\D)(\d{20})(?!\d)/)?.[1];if(number)numbers.add(number);}
  const code=text.match(/发票代码\s*[:：]?\s*(\d{10,12})/)?.[1]||'';
  const total=text.match(/(?:价税合计(?:[（(]小写[）)])?|合计金额|发票金额|含税金额|amount\s*(?:due|paid)|total\s*(?:amount)?)\s*[:：]?\s*(CNY|RMB|USD|人民币|美元|[¥￥$])?\s*([\d,]+(?:\.\d{1,2})?)\s*(元|USD|CNY|人民币|美元)?/i);
  const tag=total ? (total[1]||total[3]||'') : '',currency=/USD|美元|\$/i.test(tag) ? 'USD' : /CNY|RMB|人民币|元|[¥￥]/i.test(tag) ? 'CNY' : '';
  const amount=total&&currency ? Number(total[2].replaceAll(',','')) : null;
  const issue=text.match(/开票日期\s*[:：]?\s*(20\d{2})[年\-/.](\d{1,2})[月\-/.](\d{1,2})/)?.slice(1);
  const issuedAt=issue ? `${issue[0]}-${issue[1].padStart(2,'0')}-${issue[2].padStart(2,'0')}` : '';
  return [...(numbers.size ? numbers : [''])].map(number=>({number,code,currency,amount:numbers.size<=1&&Number.isFinite(amount)&&amount>=0 ? amount : null,issuedAt:dateOk(issuedAt) ? issuedAt : '',id:mail.id+':invoice:'+ (number||'unknown')}));
}
const csvCell=value=>{let s=String(value??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
export class MailboxArchive{
  constructor({directory,email,folder='INBOX',clock=Date.now}={}){this.directory=directory;this.clock=clock;this.folder=folderPath(folder);this.folderKey=folderKey(this.folder);this.identity=email.toLowerCase()+':'+this.folder;this.account=createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0,20);this.filename=path.join(directory,'.pulse-mailbox-'+this.account+(this.folder==='INBOX'?'':'-'+this.folderKey)+'.json');this.bodies=new Map();this.writes=Promise.resolve();}
  mailId(uid,validity=this.data.uidValidity){return (this.folder==='INBOX'?'':'f'+this.folderKey+':')+validity+':'+uid;}
  async load(){
    if(!this.loading)this.loading=(async()=>{
      try{const raw=await fs.readFile(this.filename,'utf8');if(raw.length>48000000)throw new Error();this.data=JSON.parse(raw);if(this.data.account!==this.account||!Array.isArray(this.data.items))throw new Error();}
      catch(error){if(error.code!=='ENOENT')throw new Error('本机邮件索引无法读取，原文件已保留');this.data={version:1,account:this.account,uidValidity:'',scanLimit:200,items:[],rules:{workKeywords:[...DEFAULT_WORK_WORDS],adKeywords:[],autoTasks:true},overrides:{},localRead:{},starred:{},handled:{},invoiceReview:{}};}
      this.data.rules??={workKeywords:[...DEFAULT_WORK_WORDS],adKeywords:[],autoTasks:true};
      this.data.scanLimit=Math.max(MAIL_SCAN_BATCH,Math.min(MAIL_INDEX_LIMIT,Number(this.data.scanLimit)||MAIL_SCAN_BATCH));
    })();return this.loading;
  }
  save(){this.writes=this.writes.catch(()=>{}).then(async()=>{const temporary=this.filename+'.'+randomUUID()+'.tmp';try{await fs.writeFile(temporary,JSON.stringify(this.data),{mode:0o600});await fs.rename(temporary,this.filename);}finally{await fs.unlink(temporary).catch(()=>{});}});return this.writes;}
  get(id){return this.data.items.find(mail=>mail.id===id);}
  publicMail(mail){
    const automatic=classifyMail(mail,this.data.rules),override=this.data.overrides[mail.id],leaf=this.folder.split('/').at(-1);
    if(['发票','广告'].includes(leaf)){automatic.category=leaf==='发票'?'invoice':'ads';automatic.reasons=['来自 QQ 实际'+leaf+'文件夹'];}
    return {...mail,folder:this.folder,...automatic,category:override||automatic.category,reasons:override ? ['手动指定为'+MAIL_CATEGORIES[override]] : automatic.reasons,localRead:!!this.data.localRead[mail.id],starred:!!this.data.starred[mail.id],handled:!!this.data.handled[mail.id]};
  }
  rememberBody(mail,text,truncated=false){
    this.bodies.delete(mail.id);this.bodies.set(mail.id,{text,truncated});while(this.bodies.size>50)this.bodies.delete(this.bodies.keys().next().value);
    mail.bodySample=text.slice(0,6000);mail.analysis=mailAnalysis(mail,text);mail.analyzedAt=this.clock();
  }
  async ingest(rows,{uidValidity,total,unseen,unavailableUids=[],syncState}={}){
    const validity=String(uidValidity??'unknown'),old=this.data.uidValidity===validity ? new Map(this.data.items.map(m=>[m.id,m])) : new Map();
    if(this.data.uidValidity!==validity)this.bodies.clear();
    this.data.items=rows.map(row=>{const id=this.mailId(row.uid,validity),previous=old.get(id);return {...previous,...row,id};}).sort((a,b)=>(b.date||0)-(a.date||0)||b.uid-a.uid);
    this.data.uidValidity=validity;this.data.total=total;this.data.unseen=unseen;this.data.unavailableUids=unavailableUids;if(syncState)this.data.syncState=syncState;this.data.updatedAt=this.clock();await this.save();
  }
  invoiceRows(){
    const rows=this.data.items.flatMap(raw=>{const mail=this.publicMail(raw);return mail.category==='invoice' ? invoiceDetails(mail).map(invoice=>({...invoice,mailId:mail.id,subject:mail.subject,from:mail.from,address:mail.address,date:mail.date,month:(invoice.issuedAt||(mail.date ? day(mail.date) : '')).slice(0,7),state:this.data.invoiceReview[invoice.id]||'pending',attachmentCount:mail.attachments?.length||0})) : [];});
    const seen=new Map();
    for(const row of [...rows].sort((a,b)=>Number(a.amount===null)-Number(b.amount===null)||(a.date||0)-(b.date||0))){const key=row.number.length===20 ? row.number : row.code&&row.number ? row.code+':'+row.number : '';if(key){row.duplicate=seen.has(key);if(!row.duplicate)seen.set(key,row.id);}else row.duplicate=false;}
    return rows;
  }
  summary(){
    const counts={all:this.data.items.length,work:0,invoice:0,ads:0,notification:0,other:0,unread:0,starred:0,workPending:0};
    const mails=this.data.items.map(m=>this.publicMail(m));for(const m of mails){counts[m.category]++;if(!m.seen)counts.unread++;if(m.starred)counts.starred++;if(m.category==='work'&&!m.handled)counts.workPending++;}
    const invoices=this.invoiceRows(),totals={};for(const i of invoices)if(!i.duplicate&&i.amount!==null)totals[i.currency]=(totals[i.currency]||0)+i.amount;
    const dates=mails.map(m=>m.receivedAt||m.date).filter(v=>Number.isFinite(v)&&v>0),oldest=dates.length?Math.min(...dates):null,newest=dates.length?Math.max(...dates):null;
    const age=oldest===null?null:(this.clock()-oldest)/86400000;
    const scope={folder:this.folder,source:'IMAP',oldestIndexedAt:oldest,newestIndexedAt:newest,possibleRecentLimit:mails.length===(this.data.total??0)&&age!==null&&age>=26&&age<=33};
    const sync={recentDays:MAIL_RECENT_DAYS,refreshMinutes:MAIL_REFRESH_INTERVAL/60000,historyHours:MAIL_HISTORY_INTERVAL/3600000,historyCheckedAt:this.data.syncState?.historyCheckedAt||null,historyNextAt:this.data.syncState?.historyCheckedAt?this.data.syncState.historyCheckedAt+MAIL_HISTORY_INTERVAL:null,mode:this.data.syncState?.mode||null};
    return {account:this.account,counts,scanned:mails.length,total:this.data.total??0,unseen:this.data.unseen??0,unavailableCount:this.data.unavailableUids?.length||0,updatedAt:this.data.updatedAt||null,scanLimit:this.data.scanLimit,indexLimit:MAIL_INDEX_LIMIT,scope,sync,invoice:{count:invoices.length,pending:invoices.filter(i=>i.state==='pending').length,duplicates:invoices.filter(i=>i.duplicate).length,recognized:invoices.filter(i=>i.amount!==null&&!i.duplicate).length,totals},priority:mails.filter(m=>(m.category==='work'||m.starred)&&!m.handled).sort((a,b)=>Number(b.starred)-Number(a.starred)||Number(a.seen)-Number(b.seen)).slice(0,6).map(m=>({id:m.id,subject:m.subject,from:m.from,date:m.date,starred:m.starred,seen:m.seen}))};
  }
  view(input={}){
    let mails=this.data.items.map(m=>this.publicMail(m));const query=tidy(input.q,200).toLowerCase();
    if(input.category&&input.category!=='all'){if(input.category==='starred')mails=mails.filter(m=>m.starred);else mails=mails.filter(m=>m.category===input.category);}
    if(input.unread==='true'||input.unread===true)mails=mails.filter(m=>!m.seen);
    if(query)mails=mails.filter(m=>(m.subject+' '+m.from+' '+m.address+' '+(m.bodySample||'')).toLowerCase().includes(query));
    const page=Math.max(1,Math.min(100,Number(input.page)||1)),invoices=this.invoiceRows().filter(row=>!input.month||row.month===input.month);
    return {summary:this.summary(),rules:this.data.rules,categories:MAIL_CATEGORIES,page,pages:Math.max(1,Math.ceil(mails.length/50)),matched:mails.length,items:mails.slice((page-1)*50,page*50).map(({bodySample,textPart,headers,...mail})=>mail),invoices:input.category==='invoice'||this.folder.split('/').at(-1)==='发票' ? invoices : [],months:[...new Set(this.invoiceRows().map(r=>r.month).filter(Boolean))].sort().reverse()};
  }
  async change(input){
    if(input.action==='rules'){
      const parse=value=>{if(!Array.isArray(value)||value.length>40)throw new Error('每组最多设置 40 个关键词');return [...new Set(value.map(w=>tidy(w,80).toLowerCase()).filter(Boolean))];};
      this.data.rules={workKeywords:parse(input.workKeywords),adKeywords:parse(input.adKeywords),autoTasks:input.autoTasks===true};
    }else if(input.action==='invoice'){
      if(!['pending','checked','reimbursed'].includes(input.state)||!this.invoiceRows().some(row=>row.id===input.id))throw new Error('发票状态无效');
      this.data.invoiceReview[input.id]=input.state;
    }else{
      if(!this.get(input.id))throw new Error('邮件已不在本机索引中，请重新同步');
      if(input.action==='category'){if(input.category!=='auto'&&!MAIL_CATEGORIES[input.category])throw new Error('邮件分类无效');if(input.category==='auto')delete this.data.overrides[input.id];else this.data.overrides[input.id]=input.category;}
      else if(['starred','localRead','handled'].includes(input.action)){if(typeof input.value!=='boolean')throw new Error('状态无效');this.data[input.action][input.id]=input.value;}
      else throw new Error('不支持的邮件操作');
    }
    await this.save();
  }
  csv(month=''){
    const rows=this.invoiceRows().filter(row=>!month||row.month===month),lines=[['归档月份','收件日期','发票号码','发票代码','币种','识别金额','状态','可能重复','邮件主题','发件人','附件数']];
    for(const r of rows)lines.push([r.month,r.date ? day(r.date) : '',r.number,r.code,r.currency,r.amount===null ? '' : r.amount.toFixed(2),{pending:'待核对',checked:'已核对',reimbursed:'已报销'}[r.state],r.duplicate ? '是' : '',r.subject,r.address,r.attachmentCount]);
    return '\uFEFF'+lines.map(row=>row.map(csvCell).join(',')).join('\r\n');
  }
}
