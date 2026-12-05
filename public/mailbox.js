// Pure text segmentation: mail HTML is never interpreted or inserted into the DOM.
function splitMailBodyLinks(value) {
  const text=String(value??''),parts=[],starts=/https?:\/\//gi;
  const stop=/[\s<>"'`\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u3000-\u303f\uff01-\uff65]/u;
  const trailing=/[.,;:!?…]/u;
  const appendText=value=>{if(value)parts.push({text:value});};
  let cursor=0,match;
  while((match=starts.exec(text))){
    const start=match.index,prefix=text.slice(Math.max(cursor,start-160),start),token=prefix.split(/[\s<>"'`]/).at(-1);
    if(/^(?:javascript|data|vbscript):/i.test(token)||/[A-Za-z0-9_]$/.test(prefix)||/[A-Za-z][A-Za-z0-9+.-]*:$/.test(prefix))continue;
    const chunks=[];let end=start,joined='';
    for(let line=0;line<20;line++){
      const chunkStart=end;while(end<text.length&&!stop.test(text[end]))end++;
      const chunk=text.slice(chunkStart,end);chunks.push({start:chunkStart,text:chunk});joined+=chunk;
      const newline=text.slice(end).match(/^\r?\n[ \t]*/);if(!newline)break;
      let next=end+newline[0].length,nextEnd=next;while(nextEnd<text.length&&!stop.test(text[nextEnd]))nextEnd++;
      const continuation=text.slice(next,nextEnd);
      const parameter=/^[?&][A-Za-z0-9_.%~-]+=/u.test(continuation)&&(!joined.includes('?')||continuation.startsWith('&'));
      const encoded=joined.includes('?')&&chunk.length>=60&&continuation.length>=16&&/^[A-Za-z0-9_%+/.~=&?#@!$*-]+$/u.test(continuation)&&/[0-9%_=]/u.test(continuation);
      if(!parameter&&!encoded)break;end=next;
    }
    // Keep sentence punctuation and unbalanced closing brackets outside the link.
    const sentence=joined.search(/[,;!](?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/u);
    let length=sentence>=0&&!joined.slice(0,sentence).includes('?')?sentence:joined.length;
    const balance={'(':0,'[':0,'{':0};for(const char of joined.slice(0,length)){if(char in balance)balance[char]++;else if(char===')')balance['(']--;else if(char===']')balance['[']--;else if(char==='}')balance['{']--;}
    while(length){const char=joined[length-1],open={')':'(',']':'[','}':'{'}[char];if(trailing.test(char)){length--;continue;}if(open&&balance[open]<0){balance[open]++;length--;continue;}break;}
    const address=joined.slice(0,length);let url;
    try{url=new URL(address);if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password){starts.lastIndex=end;continue;}}catch{starts.lastIndex=end;continue;}
    // Map the joined URL back onto the untouched source, preserving all surrounding prose.
    let remaining=length,linkEnd=start;for(const chunk of chunks){if(remaining<=chunk.text.length){linkEnd=chunk.start+remaining;break;}remaining-=chunk.text.length;}
    let label='',linkStart=start;
    const markdown=text.slice(cursor,start).match(/\[([^\]\n]{1,200})\]\([ \t]*$/u);
    if(markdown&&text[linkEnd]===')'){label=markdown[1];linkStart=start-markdown[0].length;linkEnd++;}
    if(!label){const path=url.pathname==='/'?'':url.pathname;let readablePath='';try{readablePath=decodeURIComponent(path);}catch{}label=url.host+(readablePath.length<=28&&/^[\p{L}\p{N}\s/._~-]*$/u.test(readablePath)?readablePath:'');}
    appendText(text.slice(cursor,linkStart));parts.push({text:label,href:url.href});cursor=linkEnd;starts.lastIndex=linkEnd;
  }
  appendText(text.slice(cursor));return parts;
}

// Fold recipient headers only; ordinary message text stays untouched.
function splitMailRecipientBlocks(value){
  const text=String(value??''),parts=[],headers=/^[ \t]*(?:>[ \t]*)*(To|Cc|Bcc|收件人|抄送|密送)[ \t]*[:：][ \t]*/gim;let cursor=0,match;
  const split=value=>{const entries=[];let start=0,depth=0,quoted=false;for(let i=0;i<value.length;i++){const c=value[i];if(c==='"'&&value[i-1]!=='\\')quoted=!quoted;if(!quoted){if(c==='<')depth++;if(c==='>')depth=Math.max(0,depth-1);if(!depth&&/[;,；，]/.test(c)){if(value.slice(start,i).trim())entries.push(value.slice(start,i).trim());start=i+1;}}}if(value.slice(start).trim())entries.push(value.slice(start).trim());return entries;};
  while((match=headers.exec(text))){if(match.index<cursor)continue;let end=text.indexOf('\n',headers.lastIndex);if(end<0)end=text.length;
    // Only consume additional lines that consist of recipient-list syntax, never prose.
    while(end<text.length){const start=end+1,next=text.indexOf('\n',start),limit=next<0?text.length:next,line=text.slice(start,limit).replace(/^[ \t]*(?:>[ \t]*)*/,''),remainder=line.replace(/"(?:[^"\\]|\\.)*"/g,'').replace(/[^\s<>;,；，]+@[^\s<>;,；，]+/g,'').replace(/mailto:/gi,'').replace(/[\s<>;,；，]/g,'');if(!line.trim()||!line.includes('@')||remainder)break;end=limit;}
    const recipients=split(text.slice(headers.lastIndex,end));if(!recipients.length||recipients.some(r=>!r.includes('@')))continue;
    if(match.index>cursor)parts.push({text:text.slice(cursor,match.index)});parts.push({text:text.slice(match.index,end),label:match[1]+': ',recipients});cursor=end;headers.lastIndex=end;
  }if(cursor<text.length)parts.push({text:text.slice(cursor)});return parts;
}

(() => {
  const el=id=>document.getElementById(id);
  const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const sidebarFoot=document.querySelector('.mailbox-sidebar-foot');
  if(sidebarFoot){
    const tools=node('details','mailbox-tools'),summary=node('summary','','同步与整理工具');
    tools.append(summary);
    for(const child of [...sidebarFoot.children])if(child.id!=='mailboxCoverage')tools.append(child);
    sidebarFoot.append(tools);
  }
  const safe=fn=>async()=>{try{await fn();}catch(e){toast(e.message);}};
  const button=(text,fn,cls='mode-button')=>{const b=node('button',cls,text);b.type='button';b.addEventListener('click',safe(async()=>{b.disabled=true;try{await fn();}finally{b.disabled=false;}}));return b;};
  const date=v=>v?new Date(v).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'时间未知';
  const labels={all:'已整理邮件',work:'工作邮件',invoice:'发票',ads:'广告推广',notification:'账户通知',other:'其他邮件',starred:'星标邮件'};
  let state=null,folder='INBOX',page=1,month='',selected='',bodyData=null,account='',listRequest=0,bodyRequest=0,loading=false,organizing=false,listController,bodyController;
  let tabRefreshPending=null,tabRefreshing=false,tabRefreshNotice='';
  function empty(box,title,note){const e=node('div','office-empty');e.append(node('strong','',title),node('span','',note));box.replaceChildren(e);}
  async function request(url,options={}){const r=await fetch(url,{signal:AbortSignal.timeout(75000),...options});const d=await r.json();if(!r.ok)throw new Error(d.error||'暂时无法读取邮件');return d;}
  async function change(input){
    const result=await request('/api/mailbox/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({folder,...input})});
    if(result.notice)toast(result.notice);window.dispatchEvent(new Event('jef:mailChanged'));await update(true);
    if(selected&&bodyData){const id=selected,revision=bodyRequest;try{const detail=await request('/api/mailbox/body?'+new URLSearchParams({id,folder}));if(id===selected&&revision===bodyRequest){bodyData=detail;renderReader();}}catch{}}
    return result;
  }
  async function update(force=false){
    if(!force&&(paused||document.hidden||activeView!=='mailbox'||loading))return;
    const revision=++listRequest;listController?.abort();listController=new AbortController();loading=true;
    try{
      const query=new URLSearchParams({folder,category:'all',page:String(page),month,q:el('mailSearch').value,unread:String(el('mailUnread').checked)});
      const data=await request('/api/mailbox?'+query,{signal:AbortSignal.any([listController.signal,AbortSignal.timeout(12000)])});if(revision!==listRequest)return;
      if(account!==(data.email||'')){account=data.email||'';selected='';bodyData=null;bodyRequest++;bodyController?.abort();empty(el('mailReader'),'留一份清晰给重要的事','选择邮件，查看正文、附件与待办建议。');}
      state=data;render();return true;
    }catch(e){if(e.name!=='AbortError')el('mailboxStatus').textContent=e.message;return false;}finally{if(revision===listRequest)loading=false;}
  }
  function refreshTab(){
    if(tabRefreshPending)return tabRefreshPending;
    tabRefreshing=true;tabRefreshNotice='';el('mailboxStatus').textContent='正在更新邮件、文件夹与待办…';
    const requestedFolder=folder;
    tabRefreshPending=(async()=>{
      try{
        const data=await request('/api/office/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:'qq',folder:requestedFolder})});
        const results=Object.values(data.sync||{}),error=results.find(result=>result.status==='error');
        tabRefreshNotice=error?error.message:results.some(result=>result.status==='updated')?'邮箱数据已更新':results.some(result=>result.status==='cooldown')?'刚刚已同步 · 已读取最新本机记录':data.qq?.connected?'邮件数据已读取':'请先连接 QQ 邮箱';
        window.dispatchEvent(new Event('jef:mailChanged'));
      }catch(error){tabRefreshNotice=error.message||'邮箱更新未完成，已保留原有记录';}
      finally{tabRefreshing=false;const loaded=await update(true);if(loaded)el('mailboxStatus').textContent=tabRefreshNotice;tabRefreshPending=null;}
    })();
    return tabRefreshPending;
  }
  function render(){
    const s=state,summary=s.summary;paintWorkProgress();
    el('mailboxEmail').textContent=s.email||'尚未连接';el('mailboxEmail').title=s.email||'';el('qqConnect').textContent=s.connected?'管理连接':'连接邮箱';el('qqSync').disabled=!s.connected||s.syncing||organizing;
    window.jefPageLoading?.report(['mailbox'],'mail-sync',{busy:!!s.syncing,text:({connect:'正在连接邮箱',open:'正在打开邮件文件夹',status:'正在核对邮件数量',search:'正在检查新邮件',unread:'正在更新已读状态',metadata:'正在读取邮件资料',save:'正在保存本机记录',analysis:'正在整理邮件与待办'})[s.progress?.phase]||'正在同步邮件'});
    const phases={connect:'正在连接邮箱',open:'正在打开收件箱',status:'正在核对邮件总数',search:s.progress?.mode==='history'?'正在核对历史记录':'正在检查近 20 天和新到邮件',unread:'正在更新已读状态',metadata:`正在补充邮件资料 ${s.progress?.scanned||0} / ${s.progress?.target||0}`,save:'正在保存本机记录',analysis:'正在整理内容与待办'};
    el('mailboxStatus').textContent=tabRefreshing?'正在更新邮件、文件夹与待办…':!s.connected?'连接邮箱，开始整理':s.syncing?(phases[s.progress?.phase]||'正在只读同步…'):s.error?(s.error+(s.nextSyncAt?' · 约 1 分钟后重试':'')):s.nextSyncAt?`已排队，约 ${Math.max(1,Math.ceil((s.nextSyncAt-Date.now())/1000))} 秒后同步`:paused?'页面刷新已暂停':summary?.unavailableCount?`已整理 ${summary.scanned} 封 · ${summary.unavailableCount} 封暂不可读`:'近 20 天每 5 分钟 · 历史每 2 天核对';
    el('mailboxUpdated').textContent=summary?.updatedAt?'同步于 '+date(summary.updatedAt):'连接后每 5 分钟同步';
    el('mailboxUpdated').title=`近 20 天和新到邮件每 5 分钟更新；历史每 2 天核对一次。${summary?.sync?.historyNextAt?'下次历史核对：'+new Date(summary.sync.historyNextAt).toLocaleString('zh-CN'):''}`;
    el('mailboxCoverage').textContent=summary?`本机整理 ${summary.scanned} / ${summary.total} 封`:'正在核对同步范围';
    el('mailboxCounts').replaceChildren(...(summary?[node('span','',`全部 ${summary.total} 封`),node('span','',`未读 ${summary.unseen} 封`)]:[]));
    const day=v=>new Date(v).toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'});
    el('mailboxRange').textContent=summary?.scope?.oldestIndexedAt?`已整理：${day(summary.scope.oldestIndexedAt)} 起`:'';
    el('mailboxScopeWarning').hidden=!summary?.scope?.possibleRecentLimit;el('mailboxScopeSync').disabled=!s.connected||s.syncing||organizing;
    const synced=!!summary?.updatedAt,remaining=Math.max(0,(summary?.total||0)-(summary?.scanned||0));
    const indexLimit=summary?.indexLimit||5000,unavailable=summary?.unavailableCount||0,blocked=unavailable>0&&remaining<=unavailable;
    const complete=synced&&remaining===0,waiting=synced&&remaining>0&&!blocked&&summary.scanned<Math.min(summary.scanLimit,summary.total),limited=summary?.scanLimit>=indexLimit;
    const older=el('mailboxOlder'),archiveStatus=el('mailboxArchiveStatus'),all=el('mailboxAll');
    older.hidden=!organizing&&(!s.connected||!synced||complete||blocked||waiting||limited);
    older.disabled=organizing||!!s.syncing;older.textContent=organizing||s.syncing?'正在整理…':`再整理 ${Math.min(200,remaining,indexLimit-(summary?.scanLimit||0))} 封`;
    all.hidden=older.hidden||remaining<=200;all.disabled=older.disabled;all.textContent=organizing||s.syncing?'正在分批整理…':summary?.total>indexLimit?`整理最近 ${indexLimit} 封`:'整理全部可读邮件';
    archiveStatus.hidden=organizing||!s.connected||(!complete&&!blocked&&!waiting&&!limited);
    archiveStatus.classList.toggle('complete',complete&&!summary?.scope?.possibleRecentLimit);archiveStatus.textContent=blocked?`已整理可返回记录 · ${unavailable} 封接口暂不可读`:complete?(summary?.scope?.possibleRecentLimit?'当前可读邮件已整理，范围疑似受限':'✓ 接口可读邮件已整理'):waiting?(s.error?'整理暂未完成，请重新同步邮件':'已安排继续整理，等待邮箱同步'):`已达 ${indexLimit} 封整理上限`;
    archiveStatus.title=blocked?'QQ 返回了这些邮件的编号，但逐封查询仍为空；后续同步会重试，可在 QQ 网页中核对':complete?'仅表示接口开放的收件箱邮件已整理，不代表网页邮箱全部历史邮件':waiting?'同步会自动排队执行；两次同步至少间隔 30 秒':'其余邮件可在 QQ 邮箱中查看';
    el('mailboxRules').disabled=!s.connected;
    const nav=el('mailboxCategories');nav.replaceChildren();
    nav.append(node('div','mail-folder-heading','QQ 文件夹 · 全部 / 未读'));
    const folders=s.folders?.length?s.folders:[{path:'INBOX',name:'收件箱',selectable:true,total:summary?.total,unseen:summary?.unseen}];
    for(const item of folders){
      if(!item.selectable){nav.append(node('div','mail-folder-group',item.name));continue;}
      const b=button('',()=>selectFolder(item.path),'mailbox-category'+(folder===item.path?' selected':''));b.title=item.path+' · '+(item.total??'—')+' 封 / 未读 '+(item.unseen??'—')+' 封';b.setAttribute('aria-pressed',String(folder===item.path));
      if(item.path.includes(item.delimiter||'/'))b.classList.add('mail-folder-child');
      b.append(node('span','',item.name),node('b','',`${item.total??'—'} / ${item.unseen??'—'}`));nav.append(b);
    }
    el('mailCurrentFolder').textContent=s.folderName||'收件箱';
    el('mailFilingState').textContent=s.filing?.running?'正在归档…':s.filing?.error?'归档待核对':s.filing?.enabled?(s.filing?.workHistoryAll?'工作历史+新邮件 · 其他近20天':'自动归档已开启 · 近 20 天'):'自动归档未开启';
    const list=el('mailboxList');list.replaceChildren();
    if(!s.connected)empty(list,'连接你的 QQ 邮箱','点击右上角“连接邮箱”，填写本机连接信息。');
    else if(!s.items.length)empty(list,'这里没有符合条件的邮件','试试其他文件夹，或清除搜索和未读筛选。');
    for(const mail of s.items){
      const b=button('',()=>openMail(mail.id),'mailbox-item'+(selected===mail.id?' selected':'')+(!mail.seen&&!mail.localRead?' unread':''));b.dataset.mailId=mail.id;
      const top=node('div','mailbox-item-top');top.append(node('strong','',mail.from),node('time','',date(mail.date)));
      const title=node('span','mailbox-item-subject',mail.subject),foot=node('div','mailbox-item-tags');foot.append(node('span','mail-category-tag '+mail.category,labels[mail.category]));
      if(mail.starred)foot.append(node('span','mint','★'));if(mail.handled)foot.append(node('span','','已处理'));if(!mail.seen)foot.append(node('span','',mail.localRead?'原邮箱未读 · 本机已阅':'原邮箱未读'));if(mail.attachments?.length)foot.append(node('span','',mail.attachments.length+' 个附件'));
      b.append(top,title,foot);list.append(b);
    }
    page=s.page||1;el('mailMatched').textContent=(s.matched||0)+' 封';el('mailPage').textContent=page+' / '+(s.pages||1);el('mailPrev').disabled=page<=1;el('mailNext').disabled=page>=(s.pages||1);
    if(selected&&bodyData){const latest=s.items.find(m=>m.id===selected);if(latest){bodyData.mail={...bodyData.mail,...latest};renderReader();}}
    renderInvoices();
  }
  function renderInvoices(){
    const panel=el('invoicePanel');panel.hidden=!folder.endsWith('发票')||!state.connected;if(panel.hidden)return;
    const select=el('invoiceMonth');select.replaceChildren(new Option('全部月份',''));for(const m of state.months||[])select.add(new Option(m,m));select.value=month;
    const rows=state.invoices||[],totals={};let unknown=0,duplicates=0;
    for(const row of rows){if(row.duplicate){duplicates++;continue;}if(row.amount===null)unknown++;else totals[row.currency]=(totals[row.currency]||0)+row.amount;}
    const amounts=Object.entries(totals).map(([unit,n])=>unit+' '+n.toLocaleString('zh-CN',{minimumFractionDigits:1,maximumFractionDigits:1}));
    el('invoiceSummary').textContent=`${rows.length} 张记录 · 已识别 ${amounts.join(' / ')||'暂无金额'} · ${unknown} 张金额待核对 · ${duplicates} 张可能重复`;
    el('invoiceExport').href='/api/mailbox/invoices.csv?'+new URLSearchParams({month,folder});
    const ledger=el('invoiceLedger');ledger.replaceChildren();if(!rows.length)empty(ledger,'暂无发票记录','发票邮件同步后，会按月份显示在这里。');
    let lastMonth='';for(const row of [...rows].sort((a,b)=>b.month.localeCompare(a.month))){
      if(lastMonth!==row.month){lastMonth=row.month;ledger.append(node('h3','invoice-month',row.month||'日期待核对'));}
      const line=node('div','invoice-row'),info=node('div'),status=node('select');info.append(button(row.number||row.subject,()=>openMail(row.mailId),'invoice-open'),node('small','',row.from+(row.duplicate?' · 可能重复':'')));
      for(const [v,t]of [['pending','待核对'],['checked','已核对'],['reimbursed','已报销']])status.add(new Option(t,v));status.value=row.state;status.setAttribute('aria-label','发票核对状态');status.addEventListener('change',safe(()=>change({action:'invoice',id:row.id,state:status.value})));
      line.append(info,node('strong','',row.amount===null?'金额待核对':row.currency+' '+row.amount.toFixed(1)),status);ledger.append(line);
    }
  }
  async function openMail(id){
    selected=id;const revision=++bodyRequest;bodyController?.abort();bodyController=new AbortController();bodyData=null;
    el('mailboxList').querySelectorAll('[data-mail-id]').forEach(e=>e.classList.toggle('selected',e.dataset.mailId===id));
    empty(el('mailReader'),'正在读取邮件…','仅下载正文；附件需要手动下载。');
    try{
      const data=await request('/api/mailbox/body?'+new URLSearchParams({id,folder}),{signal:AbortSignal.any([bodyController.signal,AbortSignal.timeout(75000)])});if(revision!==bodyRequest)return;
      bodyData=data;renderReader();window.dispatchEvent(new Event('jef:mailChanged'));update();
    }catch(e){if(e.name==='AbortError'||revision!==bodyRequest)return;empty(el('mailReader'),'暂时未能读取',e.message);el('mailReader').append(button('重试',()=>openMail(id)));}
  }
  const recipientLayouts=new WeakMap(),recipientObserver=new ResizeObserver(entries=>{for(const {target}of entries){if(target.isConnected)recipientLayouts.get(target)?.();else recipientObserver.unobserve(target);}});
  function renderReader(){
    if(!bodyData)return;const {mail,body,task}=bodyData,reader=el('mailReader');recipientObserver.disconnect();reader.replaceChildren();
    const header=node('header','mail-reader-header'),actions=node('div','mail-reader-actions');
    actions.append(button(mail.starred?'★ 已标星':'☆ 标星',()=>change({action:'starred',id:mail.id,value:!mail.starred})),button(mail.handled?'已处理 ✓':'标为已处理',()=>change({action:'handled',id:mail.id,value:!mail.handled})),button(task?(task.needsReview?'确认待办':'已有待办'):'生成待办',async()=>{await change({action:'todo',id:mail.id});await openMail(mail.id);}));
    const categorySelect=node('select');categorySelect.add(new Option('恢复自动分类','auto'));for(const [v,t]of Object.entries(labels))if(!['all','starred'].includes(v))categorySelect.add(new Option(t,v));categorySelect.value=mail.category;categorySelect.setAttribute('aria-label','调整邮件分类');categorySelect.addEventListener('change',safe(()=>change({action:'category',id:mail.id,category:categorySelect.value})));
    actions.append(categorySelect);header.append(node('h2','',mail.subject),node('p','',mail.from+' <'+mail.address+'> · '+date(mail.date)),actions,node('small','mail-classify-reason',mail.reasons.join('；')));reader.append(header);
    if(mail.analysis?.summary){const excerpt=node('section','mail-excerpt');excerpt.append(node('h3','','内容摘录'),node('p','',mail.analysis.summary));const suggestion=mail.analysis.suggestion;
      if(suggestion)excerpt.append(node('small','',`待办依据：${suggestion.evidence}${suggestion.due?' · 推算截止 '+suggestion.due:''}`));reader.append(excerpt);}
    const files=mail.attachments||[],imageFile=file=>/^image\//i.test(file.type||'')||/\.(?:png|jpe?g|gif|webp|bmp|svg|avif|heic|tiff?|ico)$/i.test(file.name||''),sizeText=size=>{size=Number(size);return Number.isFinite(size)&&size>0?(size>=1048576?(size/1048576).toFixed(1)+' MB':Math.max(1,Math.round(size/1024))+' KB'):'';};
    if(files.length){const attachments=node('section','mail-attachments');attachments.setAttribute('aria-label','邮件附件');attachments.append(node('div','mail-attachments-heading','附件 · '+files.length+' 个'));for(const [title,group,images]of [['文件附件',files.filter(f=>!imageFile(f)),false],['图片附件',files.filter(imageFile),true]]){if(!group.length)continue;const panel=node('details','mail-attachment-group');panel.open=!images&&group.length<=3;const summary=node('summary'),total=sizeText(group.reduce((sum,f)=>sum+(Math.max(0,Number(f.size))||0),0));summary.append(node('strong','',title+' · '+group.length+' 个'),node('span','',total));panel.append(summary);if(images)panel.append(node('p','mail-attachment-hint','可能包含正文插图或签名图片；展开后可逐个下载。'));const list=node('div','mail-attachment-list');for(const file of group){const a=node('a','mail-attachment'),name=node('span','mail-attachment-name',file.name||'未命名附件'),size=node('small','',sizeText(file.size));a.title=file.name||'未命名附件';a.href='/api/mailbox/attachment?'+new URLSearchParams({id:mail.id,part:file.part,folder});a.download=file.name;a.append(name,size);list.append(a);}panel.append(list);attachments.append(panel);}reader.append(attachments);}
    if(body.truncated)reader.append(node('p','mail-reader-note','正文较长，当前显示前 256KB；完整内容请在 QQ 邮箱中查看。'));
    const content=node('pre','mail-body');
    const appendText=(target,text)=>{for(const part of splitMailBodyLinks(text)){if(!part.href){target.append(document.createTextNode(part.text));continue;}const link=node('a','mail-body-link',part.text);link.href=part.href;link.target='_blank';link.rel='noopener noreferrer';link.title=part.href;link.setAttribute('aria-label',part.text+'，在新标签页打开');target.append(link);}};
    for(const part of splitMailRecipientBlocks(body.text||'这封邮件没有可显示的正文。')){if(!part.recipients){appendText(content,part.text);continue;}const block=node('span','mail-recipient-block'),text=node('span','mail-recipient-text'),toggle=node('button','mail-recipient-toggle');toggle.type='button';let expanded=false;const updateOverflow=()=>{if(!block.isConnected||!block.getClientRects().length)return;toggle.hidden=false;if(expanded)return;toggle.hidden=true;toggle.hidden=text.scrollWidth<=text.clientWidth+1;};recipientLayouts.set(block,updateOverflow);const render=()=>{text.replaceChildren();appendText(text,expanded?part.text:part.label+part.recipients.join('; '));toggle.textContent=expanded?'收起名单':'展开全部 '+part.recipients.length+' 位';toggle.setAttribute('aria-expanded',String(expanded));block.classList.toggle('expanded',expanded);updateOverflow();};toggle.onclick=()=>{expanded=!expanded;render();};render();block.append(text,toggle);content.append(block);}
    reader.append(content);for(const block of content.querySelectorAll('.mail-recipient-block')){recipientLayouts.get(block)();recipientObserver.observe(block);}
  }
  el('mailSearchForm').addEventListener('submit',e=>{e.preventDefault();page=1;update(true);});
  el('mailSearch').addEventListener('search',()=>{page=1;update(true);});el('mailUnread').addEventListener('change',()=>{page=1;update(true);});
  el('mailPrev').addEventListener('click',()=>{page--;update(true);});el('mailNext').addEventListener('click',()=>{page++;update(true);});
  el('invoiceMonth').addEventListener('change',()=>{month=el('invoiceMonth').value;update(true);});
  async function organize(action){
    if(organizing||!state?.connected||state.syncing)return;
    const before=state.summary;if(['older','all'].includes(action)&&(!before?.updatedAt||before.scanned>=before.total||before.scanLimit>=(before.indexLimit||5000)))return;
    organizing=true;render();
    try{const result=await change({action});if(state.error)throw new Error(state.error);const added=Math.max(0,(state.summary?.scanned||0)-(before?.scanned||0));if(!result.notice)toast(added?`已继续整理 ${added} 封邮件`:'邮箱同步已完成');}
    finally{organizing=false;render();}
  }
  el('qqSync').addEventListener('click',safe(()=>organize('sync')));el('mailboxOlder').addEventListener('click',safe(()=>organize('older')));el('mailboxAll').addEventListener('click',safe(()=>organize('all')));
  el('mailboxScopeInfo').addEventListener('click',()=>{const s=state?.summary;el('mailboxScopeNumbers').textContent=s?`当前接口列出 ${s.total} 封，未读 ${s.unseen} 封；本机已整理 ${s.scanned} 封。${s.unavailableCount?`其中 ${s.unavailableCount} 封逐封查询仍返回空记录，已列为暂不可读。`:''}`:'连接 QQ 邮箱后显示当前同步范围。';el('mailboxScopeDialog').showModal();});
  el('mailboxScopeSync').addEventListener('click',safe(async()=>{el('mailboxScopeDialog').close();await organize('history');}));
  el('mailboxRules').addEventListener('click',()=>{const rules=state?.rules;if(!rules)return;el('workKeywords').value=rules.workKeywords.join('\n');el('adKeywords').value=rules.adKeywords.join('\n');el('mailAutoTasks').checked=rules.autoTasks;el('mailRulesDialog').showModal();});
  el('mailRulesForm').addEventListener('submit',async e=>{e.preventDefault();const submit=e.target.querySelector('button');submit.disabled=true;try{const words=id=>el(id).value.split(/[,，;；\n]+/).map(w=>w.trim()).filter(Boolean);await change({action:'rules',workKeywords:words('workKeywords'),adKeywords:words('adKeywords'),autoTasks:el('mailAutoTasks').checked});el('mailRulesDialog').close();toast('分类规则已更新');}catch(err){toast(err.message);}finally{submit.disabled=false;}});
  function paintWorkProgress(){const p=state?.filing?.workHistory;el('mailWorkProgress').textContent=p?(p.error||('工作历史整理：已移动 '+(p.moved||0)+' 封 · 待读取正文 '+(p.remaining??'统计中')+' 封'+(p.completedAt?' · 当前历史整理完成':' · 分批进行'))):'';}
  function renderFiling(){
    const config=state?.filing||{};el('mailFilingEnabled').checked=!!config.enabled;const box=el('mailFilingRules');box.replaceChildren();
    for(const rule of config.rules||[]){const row=node('label','mail-filing-rule'),check=node('input'),select=node('select');check.type='checkbox';check.checked=rule.enabled;row.dataset.rule=rule.id;for(const f of state.folders||[])if(f.selectable&&!f.specialUse)select.add(new Option(f.path,f.path));select.value=rule.target;row.append(check,node('span','',rule.label),select);box.append(row);}
    paintWorkProgress();el('mailWorkFolder').textContent=config.workHistoryAll?'已启用牛马工作 · 重新核对':'启用牛马工作文件夹';
    const history=el('mailFilingHistory');history.replaceChildren();for(const move of config.history||[]){const row=node('div','mail-filing-entry');row.append(node('span','',move.subject),node('small','',move.target+' · '+date(move.at)+' · '+({moved:'已移动',undone:'已撤回',pending:'处理中',uncertain:'结果待核对'}[move.status]||move.status)));if(move.status==='moved'&&move.destinationUid&&!move.undoStatus)row.append(button('撤回到收件箱',async()=>{const result=await change({action:'filingUndo',moveId:move.id});el('mailFilingNotice').textContent=result.notice||'';renderFiling();}));history.append(row);}if(!history.childNodes.length)history.append(node('p','','暂无移动记录'));
  }
  el('mailWorkFolder').addEventListener('click',safe(async()=>{const result=await change({action:'ensureWorkFolder'});renderFiling();el('mailFilingNotice').textContent=result.notice;}));el('mailWorkContinue').addEventListener('click',safe(async()=>{const result=await change({action:'workHistoryRun'});renderFiling();el('mailFilingNotice').textContent=result.notice;}));
  el('mailFiling').addEventListener('click',()=>{renderFiling();el('mailFilingNotice').textContent=state?.filing?.error||'';el('mailFilingPlan').replaceChildren();el('mailFilingDialog').showModal();});
  el('mailFilingSave').addEventListener('click',safe(async()=>{const rules=[...el('mailFilingRules').children].map(row=>({id:row.dataset.rule,target:row.querySelector('select').value,enabled:row.querySelector('input').checked}));const result=await change({action:'filingRules',enabled:el('mailFilingEnabled').checked,rules});el('mailFilingNotice').textContent=result.notice;renderFiling();}));
  el('mailFilingPreview').addEventListener('click',safe(async()=>{const result=await change({action:'filingPreview'}),box=el('mailFilingPlan');box.replaceChildren();el('mailFilingNotice').textContent=`已保存规则匹配 ${result.plan.length} 封；每轮最多移动 20 封。`;for(const mail of result.plan){const row=node('div','mail-filing-entry');row.append(node('span','',mail.subject),node('small','',mail.rule+' → '+mail.target));box.append(row);}}));
  el('mailFilingRun').addEventListener('click',safe(async()=>{const b=el('mailFilingRun');b.disabled=true;try{const result=await change({action:'filingRun'});el('mailFilingNotice').textContent=result.notice||'';renderFiling();}finally{b.disabled=false;}}));
  async function selectFolder(path){folder=path;page=1;month='';selected='';bodyData=null;bodyRequest++;bodyController?.abort();empty(el('mailReader'),'选择一封邮件','这里显示 QQ 实际文件夹中的邮件。');await update(true);}
  window.addEventListener('jef:openMail',e=>{folder=e.detail.folder||'INBOX';page=1;month='';if(e.detail.id){const id=e.detail.id;update(true).then(()=>openMail(id));}else update(true);});
  window.addEventListener('jef:officeChanged',()=>{bodyData=null;if(selected)openMail(selected);update();});
  window.addEventListener('jef:tabrefresh',event=>{if(event.detail?.view==='mailbox'){const pending=refreshTab();event.detail.waitUntil?.(pending);}});
  window.addEventListener('pulse:view',()=>{if(activeView==='mailbox')update();});document.addEventListener('visibilitychange',()=>update());el('pauseButton').addEventListener('click',()=>update());
  setInterval(()=>update(),30000);if(activeView==='mailbox'){const pending=update();window.jefPageLoading?.initial('mailbox',pending);}
  setInterval(()=>{if(organizing||state?.syncing||state?.nextSyncAt)update();},2000);
})();
