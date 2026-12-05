(() => {
  const root=document.getElementById('newsRoot'),view=document.getElementById('newsView');
  if(!root||!view)return;
  root.innerHTML=`
    <header class="news-heading"><div><h1 class="panel-page-title">看见世界，抓住重点。</h1></div><div class="news-actions"><span id="newsStatus" role="status">正在读取简报…</span><label class="news-scope"><span class="sr-only">新闻范围</span><select id="newsScope" aria-label="新闻范围"><option value="global">全球（含中国）</option><option value="china">中国</option></select></label><button id="newsRefresh" class="mode-button" type="button">↻ 刷新新闻</button><button id="newsSettings" class="mode-button" type="button">兴趣设置</button></div></header>
    <section class="news-overview" aria-label="简报更新时间"><div class="news-overview-intro"><span class="news-overview-mark" aria-hidden="true">N</span><div><strong id="newsOverviewTitle">你的每日关注</strong><span id="newsOverviewNote">按兴趣整理公开来源的标题与摘要</span></div></div><div class="news-time"><span>更新时间</span><strong id="newsUpdated">尚未获取</strong></div><div class="news-time"><span>下次更新</span><strong id="newsNext">每天 08:00</strong></div></section>
    <div id="newsNotice" class="news-notice" role="status" hidden></div>
    <div id="newsTopics" class="news-topics" aria-live="polite"></div>
    <footer class="news-footer"><span>摘要来自新闻来源；未使用 AI 改写。</span><span>电脑与本机服务运行时，每天北京时间 08:00 更新。</span><span id="newsCoverage" class="news-coverage" hidden></span></footer>
    <dialog id="newsSettingsDialog" aria-labelledby="newsSettingsTitle"><form id="newsSettingsForm"><div class="dialog-heading"><div><span class="eyebrow">YOUR INTERESTS</span><h2 id="newsSettingsTitle">设置你的关注</h2></div><button id="newsSettingsClose" class="close-button" type="button" aria-label="关闭兴趣设置">×</button></div><p>保留 1–12 个兴趣词。每个主题展示最多 5 条来源内容，可随时增删。</p><div class="news-keyword-add"><label class="sr-only" for="newsKeywordInput">新兴趣关键词</label><input id="newsKeywordInput" maxlength="40" placeholder="例如：人工智能、太空探索…" autocomplete="off"><button id="newsKeywordAdd" class="mode-button" type="button">添加</button></div><div id="newsKeywordChips" class="news-keyword-chips" aria-label="已选兴趣"></div><div class="news-settings-meta"><span id="newsKeywordCount"></span><span id="newsDraftStatus">修改会保留为本机草稿</span></div><p id="newsSettingsError" class="news-settings-error" role="alert" hidden></p><div class="news-settings-footer"><button id="newsSettingsCancel" class="mode-button" type="button">稍后再改</button><button id="newsSettingsSave" class="primary-button" type="submit">保存并更新</button></div></form></dialog>`;
  const el=id=>document.getElementById(id),node=(tag,cls,value)=>{const element=document.createElement(tag);if(cls)element.className=cls;if(value!==undefined)element.textContent=String(value);return element;};
  const defaults=['AI','科技','机器人','战争','国家政治'],draftKey='jef.newsInterestDraft.v1';
  let snapshot=null,readPending=null,refreshPending=null,pollTimer,activationTimer,requestEpoch=0,topicsKey='',settingsSaving=false,scopeSaving=false,pendingScope=null,lastContentScope='global',draft=null,draftRestored=false;
  const expanded=new Set(),visible=()=>!document.hidden&&!view.hidden;
  const clean=value=>typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').trim():'';
  const keywordText=value=>clean(value).normalize('NFKC').replace(/\s+/g,' ');
  const normalize=values=>{const result=[],seen=new Set();for(const raw of Array.isArray(values)?values:[]){const value=keywordText(raw),key=value.toLocaleLowerCase();if(value&&value.length<=40&&!seen.has(key)&&result.length<12){result.push(value);seen.add(key);}}return result;};
  const keywords=()=>normalize(snapshot?.settings?.keywords).length?normalize(snapshot.settings.keywords):defaults;
  const scopeOf=value=>value==='china'?'china':'global',scopeName=value=>scopeOf(value)==='china'?'中国':'全球（含中国）';
  const selectedScope=()=>pendingScope||scopeOf(snapshot?.settings?.scope);
  const scopeNotice=(data,selected=selectedScope())=>timestamp(data?.lastUpdated)!==null&&selected!==scopeOf(data?.contentScope||lastContentScope)?`已选择${scopeName(selected)}范围；当前仍保留${scopeName(data?.contentScope||lastContentScope)}的上次结果，新范围更新成功后替换。`:'';
  const timestamp=value=>{if(value===null||value===undefined||value==='')return null;const time=typeof value==='number'?value:Date.parse(value);return Number.isFinite(time)&&time>0?time:null;};
  const date=value=>{const time=timestamp(value);return time===null?'尚未获取':new Date(time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});};
  const safeUrl=value=>{try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}};
  function notice(value){el('newsNotice').textContent=value||'';el('newsNotice').hidden=!value;}
  function draftError(value){el('newsSettingsError').textContent=value||'';el('newsSettingsError').hidden=!value;}
  function storeDraft(){try{localStorage.setItem(draftKey,JSON.stringify({keywords:draft,input:el('newsKeywordInput').value}));}catch{}el('newsDraftStatus').textContent='未保存的修改已保留';}
  function restoreDraft(){try{const saved=JSON.parse(localStorage.getItem(draftKey)||'null');if(saved&&Array.isArray(saved.keywords)){draft=normalize(saved.keywords);el('newsKeywordInput').value=clean(saved.input).slice(0,40);draftRestored=true;}}catch{}}
  function controls(){el('newsRefresh').disabled=!!refreshPending||settingsSaving||scopeSaving;el('newsRefresh').textContent=refreshPending?'正在更新…':'↻ 刷新新闻';el('newsScope').disabled=settingsSaving||scopeSaving;el('newsSettingsSave').disabled=settingsSaving||scopeSaving||!draft?.length;el('newsSettingsSave').textContent=settingsSaving?'正在保存…':'保存并更新';el('newsKeywordAdd').disabled=settingsSaving||draft?.length>=12;el('newsKeywordInput').disabled=settingsSaving;}
  function renderDraft(){
    const chips=el('newsKeywordChips');chips.replaceChildren();
    for(const keyword of draft||[]){const chip=node('span','news-keyword-chip'),label=node('span','',keyword),remove=node('button','','×');remove.type='button';remove.disabled=settingsSaving;remove.setAttribute('aria-label','移除兴趣：'+keyword);remove.addEventListener('click',()=>{draft=draft.filter(item=>item!==keyword);draftError('');storeDraft();renderDraft();});chip.append(label,remove);chips.append(chip);}
    el('newsKeywordCount').textContent=`${draft?.length||0} / 12 个兴趣`;controls();
  }
  function openSettings(){
    if(draft===null)draft=[...keywords()];draftError('');renderDraft();el('newsDraftStatus').textContent=draftRestored?'已恢复未保存的兴趣草稿':'修改会保留为本机草稿';el('newsSettingsDialog').showModal();el('newsKeywordInput').focus();
  }
  function addKeyword(){
    const value=keywordText(el('newsKeywordInput').value);if(!value){draftError('请先输入一个兴趣关键词。');return;}
    if(value.length>40){draftError('每个兴趣关键词最多 40 字。');return;}
    if(draft.some(item=>item.toLocaleLowerCase()===value.toLocaleLowerCase())){draftError('这个兴趣已经在列表里。');return;}
    if(draft.length>=12){draftError('最多保留 12 个兴趣，可以先移除不再关注的主题。');return;}
    draft.push(value);el('newsKeywordInput').value='';draftError('');draftRestored=false;storeDraft();renderDraft();el('newsKeywordInput').focus();
  }
  function article(item,keyword,index){
    const entry=node('article','news-article'),head=node('div','news-article-top'),source=node('span','news-source',clean(item.source)||'来源未提供'),time=node('time','news-published',timestamp(item.publishedAt)===null?'发布时间未提供':date(item.publishedAt));
    if(timestamp(item.publishedAt)!==null)time.dateTime=new Date(timestamp(item.publishedAt)).toISOString();head.append(source,time);entry.append(head);
    const url=safeUrl(item.url),title=clean(item.title)||'来源未提供标题',heading=node('h3','news-article-title'),link=node(url?'a':'span','',title);
    if(url){link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.setAttribute('aria-label',title+'，打开来源原文');}heading.append(link);entry.append(heading);
    const summary=clean(item.summary),id=keyword+':'+String(item.id||url||index);
    if(summary&&item.summaryType!=='none'){
      const caption=node('span','news-summary-label','来源摘要'),body=node('p','news-summary',summary);body.classList.toggle('expanded',expanded.has(id));entry.append(caption,body);
      if(summary.length>60){const toggle=node('button','news-expand',expanded.has(id)?'收起摘要':'展开摘要');toggle.type='button';toggle.setAttribute('aria-expanded',String(expanded.has(id)));toggle.addEventListener('click',()=>{const open=!expanded.has(id);if(open)expanded.add(id);else expanded.delete(id);body.classList.toggle('expanded',open);toggle.textContent=open?'收起摘要':'展开摘要';toggle.setAttribute('aria-expanded',String(open));});entry.append(toggle);}
    }else entry.append(node('p','news-summary-missing','来源仅提供标题，完整内容见原文。'));
    const foot=node('div','news-article-bottom');if(item.stale||item.ageBand==='older')foot.append(node('span','news-older','上次保留 · 较早内容'));else if(item.ageBand==='48h')foot.append(node('span','news-older','24–48 小时内'));if(url){const more=node('a','news-original','阅读原文 ↗');more.href=url;more.target='_blank';more.rel='noopener noreferrer';foot.append(more);}else foot.append(node('span','news-summary-missing','原文链接暂不可用'));entry.append(foot);return entry;
  }
  function renderTopics(data){
    const configured=normalize(data.settings?.keywords),topics=Array.isArray(data.topics)?data.topics:[],rows=configured.length?configured.map(keyword=>topics.find(topic=>topic.keyword===keyword)||{keyword,items:[]}):topics.length?topics:defaults.map(keyword=>({keyword,items:[]}));
    const key=JSON.stringify({scope:data.settings?.scope,rows});if(key===topicsKey)return;topicsKey=key;
    const grid=el('newsTopics'),scrolls=new Map([...grid.children].map(card=>[card.dataset.keyword,card.querySelector('.news-topic-body')?.scrollTop||0]));grid.replaceChildren();
    rows.forEach((topic,index)=>{
      const card=node('section','card news-topic-card'),heading=node('header','news-topic-heading'),intro=node('div','news-topic-intro'),number=node('span','news-topic-number',String(index+1).padStart(2,'0')),name=node('h2','',clean(topic.keyword)||'关注主题');card.dataset.keyword=topic.keyword;card.style.setProperty('--news-accent',['var(--mint)','var(--lavender)','var(--peach)','var(--blue)'][index%4]);intro.append(number,name);heading.append(intro);
      const items=(Array.isArray(topic.items)?topic.items:[]).slice(0,5),oldScope=topic.scope&&scopeOf(topic.scope)!==scopeOf(data.settings?.scope);heading.append(node('span','news-topic-count',items.length+' 条'+(oldScope?' · '+scopeName(topic.scope)+'缓存':topic.cached?' · 上次保留':'')));card.append(heading);const body=node('div','news-topic-body');
      if(topic.error)body.append(node('p','news-topic-error',clean(topic.error).slice(0,300)));
      if(items.length)items.forEach((item,n)=>body.append(article(item,topic.keyword,n)));
      else{const empty=node('div','news-topic-empty');empty.append(node('strong','','暂时没有可用条目'),node('span','','来源未提供匹配新闻时会留空。可以稍后刷新，或尝试更具体的兴趣词。'));body.append(empty);}
      card.append(body);grid.append(card);body.scrollTop=scrolls.get(topic.keyword)||0;
    });
  }
  function render(data){
    snapshot=data;if(data.contentScope)lastContentScope=scopeOf(data.contentScope);const hasData=timestamp(data.lastUpdated)!==null,items=Array.isArray(data.items)?data.items:[],count=items.length||new Set((data.topics||[]).flatMap(topic=>(topic.items||[]).map(item=>item.id||item.url||item.title))).size;
    el('newsScope').value=selectedScope();
    el('newsCoverage').textContent=clean(data.coverageNote).slice(0,500);el('newsCoverage').hidden=!data.coverageNote;
    el('newsUpdated').textContent=date(data.lastUpdated);el('newsNext').textContent=timestamp(data.nextUpdate)!==null?date(data.nextUpdate):'每天 08:00';
    el('newsOverviewTitle').textContent=`${keywords().length} 个兴趣 · ${count} 条来源内容`;el('newsOverviewNote').textContent=hasData?`当前内容：${scopeName(data.contentScope||lastContentScope)} · 原标题与来源摘要`:'首次获取后显示新闻内容与来源时间';
    const phase=data.refresh?.status;
    window.jefPageLoading?.report(['news'],'news-sync',{busy:!!data.refreshing,text:'正在收集与整理新闻来源'});
    el('newsStatus').textContent=data.refreshing?'正在收集来源…':phase==='cooldown'?`刷新间隔保护 · ${Math.max(1,Math.ceil(((data.refresh.retryAt||0)-Date.now())/1000))} 秒后可重试`:data.error?'部分来源待恢复':phase==='pending'?'设置已保存 · 正在等待更新':hasData?'简报已就绪':'等待首次更新';
    el('newsStatus').className=data.error?'news-state-warning':hasData?'news-state-live':'';
    notice([scopeNotice(data),data.error?clean(data.error).slice(0,600)+(hasData?' 现有内容保留上次结果，更新时间及发布时间见各条来源。':''):phase==='partial'?'部分来源暂时不可用，已展示本次成功获取的内容；每条均保留来源和发布时间。':''].filter(Boolean).join(' '));
    renderTopics(data);controls();
  }
  async function request(path,options={},timeout=15000){
    const response=await fetch(path,{cache:'no-store',...options,signal:AbortSignal.timeout(timeout)});let data;try{data=await response.json();}catch{throw new Error('本机新闻服务没有返回可读内容。');}if(!response.ok)throw new Error(data.error||'暂时无法更新新闻，请稍后重试。');return data;
  }
  const action=body=>request('/api/news/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},90000);
  function schedule(){clearTimeout(pollTimer);if(visible())pollTimer=setTimeout(()=>load(),snapshot?.refreshing?3000:60000);}
  async function load(){
    if(!visible()||readPending||refreshPending||settingsSaving||scopeSaving)return;const epoch=requestEpoch;
    readPending=(async()=>{try{const data=await request('/api/news');if(epoch===requestEpoch)render(data);}catch(error){if(epoch===requestEpoch){el('newsStatus').textContent='新闻服务暂时未连接';notice(error.message+(snapshot?.lastUpdated?' 已保留上次简报，请参照原更新时间。':''));if(!snapshot)renderTopics({settings:{keywords:defaults},topics:[]});}}finally{readPending=null;schedule();}})();return readPending;
  }
  async function refresh({settingsUpdate=false,scopeUpdate=false}={}){
    if(settingsSaving&&!settingsUpdate||scopeSaving&&!scopeUpdate)return;if(refreshPending)return refreshPending;const epoch=++requestEpoch;clearTimeout(pollTimer);el('newsStatus').textContent='正在收集来源…';notice(scopeNotice(snapshot));
    refreshPending=(async()=>{try{const data=await action({action:'refresh'});if(epoch===requestEpoch){render(data);window.dispatchEvent(new CustomEvent('jef:newsChanged'));}}catch(error){if(epoch===requestEpoch){el('newsStatus').textContent='本次更新未完成';notice([scopeNotice(snapshot),error.message+(snapshot?.lastUpdated?' 上次内容仍保留，原更新时间没有改变。':'')].filter(Boolean).join(' '));}}finally{refreshPending=null;controls();schedule();}})();controls();return refreshPending;
  }
  el('newsRefresh').addEventListener('click',()=>refresh());el('newsSettings').addEventListener('click',openSettings);
  el('newsScope').addEventListener('change',async()=>{
    if(scopeSaving||settingsSaving)return;const desired=scopeOf(el('newsScope').value);if(desired===scopeOf(snapshot?.settings?.scope))return;
    const earlierRefresh=refreshPending;scopeSaving=true;pendingScope=desired;++requestEpoch;clearTimeout(pollTimer);controls();el('newsStatus').textContent='正在切换到'+scopeName(desired)+'…';notice(scopeNotice(snapshot,desired));
    try{if(earlierRefresh)await earlierRefresh;const data=await action({action:'settings',scope:desired});render(data);window.dispatchEvent(new CustomEvent('jef:newsChanged'));await refresh({scopeUpdate:true});}
    catch(error){el('newsScope').value=scopeOf(snapshot?.settings?.scope);el('newsStatus').textContent='范围未能保存';notice(error.message);}
    finally{scopeSaving=false;pendingScope=null;el('newsScope').value=scopeOf(snapshot?.settings?.scope);controls();schedule();}
  });
  for(const id of ['newsSettingsClose','newsSettingsCancel'])el(id).addEventListener('click',()=>el('newsSettingsDialog').close());
  el('newsKeywordAdd').addEventListener('click',addKeyword);el('newsKeywordInput').addEventListener('input',storeDraft);
  el('newsKeywordInput').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();addKeyword();}});
  el('newsSettingsForm').addEventListener('submit',async event=>{
    event.preventDefault();if(settingsSaving)return;if(scopeSaving){draftError('正在更新新闻范围，请稍后保存；兴趣草稿仍会保留。');return;}if(clean(el('newsKeywordInput').value)){addKeyword();if(clean(el('newsKeywordInput').value))return;}if(!draft?.length){draftError('请至少保留一个兴趣关键词。');return;}
    const earlierRefresh=refreshPending;settingsSaving=true;draftError('');renderDraft();++requestEpoch;
    try{if(earlierRefresh)await earlierRefresh;const data=await action({action:'settings',scope:scopeOf(snapshot?.settings?.scope),keywords:[...draft]});render(data);draft=null;draftRestored=false;el('newsKeywordInput').value='';try{localStorage.removeItem(draftKey);}catch{}el('newsSettingsDialog').close();window.dispatchEvent(new CustomEvent('jef:newsChanged'));await refresh({settingsUpdate:true});}
    catch(error){draftError(error.message);storeDraft();}
    finally{settingsSaving=false;if(draft!==null)renderDraft();controls();}
  });
  window.addEventListener('jef:viewchange',event=>{clearTimeout(activationTimer);clearTimeout(pollTimer);if(event.detail?.view==='news')activationTimer=setTimeout(()=>load(),0);});
  window.addEventListener('jef:tabrefresh',event=>{if(event.detail?.view==='news'){clearTimeout(activationTimer);const pending=refresh();event.detail.waitUntil?.(pending);}});
  document.addEventListener('visibilitychange',()=>{clearTimeout(pollTimer);if(visible())load();});
  restoreDraft();if(visible()){const pending=load();window.jefPageLoading?.initial('news',pending);}
})();
