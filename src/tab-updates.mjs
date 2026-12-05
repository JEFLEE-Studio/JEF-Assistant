import {createHash} from 'node:crypto';

const signature=value=>createHash('sha256').update(JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item)).digest('hex').slice(0,24);
const pick=(value,keys)=>keys.map(key=>value?.[key]??null);
const taskKeys=['id','title','due','dueAt','notes','done','needsReview','pendingWechatChange','source','projectId','focusDate','workState','waitingFor','followUpAt','followUpNote','followUpRemind','remindBeforeMinutes','cancelled'];
const MAIL_CONNECTION_MAX_AGE=15*60000,HARDWARE_MAX_AGE=15000;

// A saved credential is not a successful connection. Read only results already
// available to the services; checking badges must never open another session.
export function tabConnections({coolstart={},office={},wechat={},metrics}={},clock=Date.now){
  const now=clock(),fresh=(timestamp,maximumAge)=>Number.isFinite(timestamp)&&timestamp>0&&now-timestamp>=-5000&&now-timestamp<=maximumAge;
  const collector=metrics?.collector,status=collector?.status;
  const selected=wechat.data?.settings?.selected||[];
  return {
    hardware:!!metrics&&(status==='idle'||status==='live'&&(!Number.isFinite(collector.sampledAt)||fresh(collector.sampledAt,HARDWARE_MAX_AGE))),
    api:!!coolstart.session&&coolstart.cached?.status==='live'&&(!Number.isFinite(coolstart.cached.updatedAt)||fresh(coolstart.cached.updatedAt,MAIL_CONNECTION_MAX_AGE)),
    mailbox:!!office.credentials?.qq?.email&&!office.closed&&fresh(office.cache?.qq?.updatedAt,MAIL_CONNECTION_MAX_AGE)&&!office.errors?.qq&&!office.mailLastFailure,
    wechat:wechat.source?.available===true&&wechat.source?.initialized===true&&!wechat.closed&&!wechat.error&&!wechat.metadataError&&!selected.some(id=>wechat.data?.records?.[id]?.syncError)
  };
}

// Read only in-memory results. Sync timestamps and progress ticks must not
// create unread badges or cause another upstream/model request.
export function tabVersions({coolstart={},office={},wechat={},meetings={}}={}){
  const account=coolstart.cached,officeData=office.data,wechatData=wechat.data;
  const email=office.credentials?.qq?.email;
  const archives=[...(office.archives?.values()||[])].filter(archive=>archive.data).sort((a,b)=>String(a.identity).localeCompare(String(b.identity)));
  const meetingRows=meetings.data?.items||[];
  const documents=rows=>rows?.map(doc=>pick(doc,['id','title','url','content','text','excerpt','preview','truncated','status','revision','error']));
  return {
    api:account?signature(pick(account,['username','balanceUsd','todayTokens','totalTokens','totalTokensComplete','averageTpm','todayCostUsd','recentCostUsd','recentCostCny','usdCnyRate','totalCostUsd','totalRequests','daily'])):null,
    mailbox:officeData?signature([email||'',officeData.mailFolders?.items?.map(folder=>pick(folder,['path','name','total','unseen'])),archives.map(archive=>[archive.identity,pick(archive.data,['total','unseen','rules','overrides','localRead','starred','handled','invoiceReview']),archive.data.items?.map(item=>pick(item,['id','seen','subject','from','address','date','attachments','analysis']))])]):null,
    office:officeData?signature([officeData.todos?.map(task=>pick(task,taskKeys)),officeData.projects?.map(project=>pick(project,['id','name','description','color','keywords','archived','documentIds'])),documents(officeData.documents),documents(office.cache?.feishu?.documents)]):null,
    wechat:wechatData?signature([wechatData.settings,wechatData.sessions?.map(session=>pick(session,['id','name','lastMessageAt'])),(wechatData.settings?.selected||[]).map(id=>{const record=wechatData.records?.[id];return [id,record?.latestCursor,record?.latestAt,record?.syncError];}),wechat.error||'',wechat.analysisError||'']):null,
    // While processing, retain the last usable result signature. Completion
    // changes saved text/summary; an error is also a result worth checking.
    meetings:meetings.data?signature(meetingRows.map(item=>[item.id,item.title,item.transcript||'',item.summary||null,item.notes||'',item.audio?.file||null,item.resultUpdatedAt||null,item.resultError??(['error','cancelled'].includes(item.status)?item.error||item.status:'')])):null,
    processing:!!meetings.job
  };
}
