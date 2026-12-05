import {createHash} from 'node:crypto';

export const folderKey=folder=>createHash('sha256').update(folder).digest('hex').slice(0,16);
export function folderPath(value='INBOX'){
  if(typeof value!=='string'||!value||value.length>512||/[\u0000-\u001f]/.test(value))throw new Error('邮件文件夹无效');
  return value;
}
export function mailboxFolders(list){
  const names={'\\Inbox':'收件箱','\\Sent':'已发送','\\Drafts':'草稿箱','\\Junk':'垃圾箱','\\Trash':'已删除'};
  return list.slice(0,150).filter(f=>typeof f.path==='string'&&f.path.length<=512&&!/[\u0000-\u001f]/.test(f.path)).map(f=>({
    path:f.path,name:names[f.specialUse]||f.name||f.path,delimiter:f.delimiter||'/',specialUse:f.specialUse||'',selectable:!f.flags?.has('\\NoSelect'),
    total:Number.isSafeInteger(f.status?.messages)?f.status.messages:null,unseen:Number.isSafeInteger(f.status?.unseen)?f.status.unseen:null,uidValidity:f.status?.uidValidity==null?null:String(f.status.uidValidity)
  }));
}
const definitions=[
  {id:'invoice',label:'电子发票',folder:'发票'},
  {id:'work',label:'工作协作邮件',folder:'牛马工作'},
  {id:'linkedin',label:'领英官方邮件',folder:'领英',domains:['linkedin.com','linkedin.cn']},
  {id:'dji',label:'DJI 官方邮件',folder:'DJI',domains:['dji.com']},
  {id:'zhaopin',label:'智联招聘官方邮件',folder:'智联招聘',domains:['zhaopin.com','zhaopinmail.com']},
  {id:'hsbc',label:'HSBC 官方邮件',folder:'HSBC',domains:['hsbc.com.hk','hsbc.com']},
  {id:'longbridge',label:'长桥官方邮件',folder:'长桥',domains:['longbridge.sg','longbridgeapp.com','lbkrs.com']},
  {id:'verification',label:'验证码通知',folder:'验证码'},
  {id:'ads',label:'明确促销推广',folder:'广告'}
];
export function defaultFilingRules(folders){
  return definitions.flatMap(def=>{
    const target=folders.filter(f=>f.selectable&&!f.specialUse&&f.name.toLowerCase()===def.folder.toLowerCase()).sort((a,b)=>(b.total||0)-(a.total||0))[0];
    return target?[{id:def.id,label:def.label,target:target.path,enabled:true}]:[];
  });
}
export const mailFingerprint=mail=>createHash('sha256').update(mail.messageId||[mail.address,mail.subject,mail.date,mail.size].join('|')).digest('hex').slice(0,24);
export function filingMatch(mail,rules){
  const title=mail.subject||'',domain=(mail.address||'').split('@').at(-1).toLowerCase();
  for(const rule of rules||[]){
    if(!rule.enabled)continue;const def=definitions.find(d=>d.id===rule.id);if(!def)continue;
    const match=def.domains?def.domains.some(d=>domain===d||domain.endsWith('.'+d)):
      rule.id==='invoice'?mail.category==='invoice':
      rule.id==='work'?mail.category==='work'&&!!mail.analyzedAt:
      rule.id==='verification'?mail.category==='notification'&&/验证码|verification code|one.time (?:password|code)/i.test(title+' '+(mail.bodySample||'').slice(0,1500)):
      // Use the same resolved category shown in the reader (including body,
      // unsubscribe markers, configured keywords and manual corrections).
      // A second promotion-only regex previously stranded subscription ads.
      rule.id==='ads'?mail.category==='ads'&&!mail.workRelated:false;
    if(match)return rule;
  }
  return null;
}
export function filingPlan(archive,folders,now=Date.now()){
  if(archive.folder&&archive.folder!=='INBOX')return [];
  const config=archive.data.filing||{},rules=config.rules||defaultFilingRules(folders),allowed=new Set(folders.filter(f=>f.selectable&&!f.specialUse&&f.path!=='INBOX').map(f=>f.path));
  const ignored=new Set(config.ignored||[]),pending=new Set((config.history||[]).filter(m=>['pending','uncertain','moved'].includes(m.status)).map(m=>m.fingerprint));
  return archive.data.items.filter(m=>(m.receivedAt||m.date||0)<=now+86400000).flatMap(raw=>{
    const mail=archive.publicMail(raw),fingerprint=mailFingerprint(mail);if(ignored.has(fingerprint)||pending.has(fingerprint))return [];
    const rule=filingMatch(mail,[...rules].sort((a,b)=>(a.id==='invoice'?0:a.id==='work'?1:2)-(b.id==='invoice'?0:b.id==='work'?1:2))),recent=(mail.receivedAt||mail.date||0)>=now-20*86400000;return rule&&allowed.has(rule.target)&&(recent||rule.id==='work'&&config.workHistoryAll)?[{id:mail.id,uid:mail.uid,subject:mail.subject,from:mail.from,target:rule.target,rule:rule.label,fingerprint}]:[];
  });
}
