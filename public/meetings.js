(async () => {
  const {meetingHighlights,meetingMindmap,speakerStats,speakerName}=await import('/meeting-content.js');
  const root=document.getElementById('meetingsRoot'),view=document.getElementById('meetingsView');
  if(!root||!view)return;
  root.innerHTML=`
    <header class="meetings-heading"><div><h1 class="panel-page-title">会议，留住重点。</h1></div><span id="meetingStatus" role="status">录音与文字记录保存在本机</span></header>
    <section class="card meeting-recorder" aria-label="录音控制">
      <div class="meeting-recorder-main"><span id="meetingRecordState" class="meeting-record-state">麦克风录音</span><strong id="meetingRecordClock" class="meeting-record-clock">00:00</strong><canvas id="meetingWave" aria-label="麦克风音量波形"></canvas><button id="meetingRecord" class="primary-button">● 开始录音</button><button id="meetingPause" class="mode-button" disabled>暂停</button><button id="meetingStop" class="mode-button" disabled>停止并保存</button><label class="mode-button meeting-upload">导入音频<input id="meetingFile" type="file" accept=".webm,.wav,.mp3,.mp4,.m4a,.ogg,.opus,.flac,.aac,.aiff,.aif,.wma,audio/*"></label><button id="meetingNewText" class="mode-button">新建文字记录</button></div>
      <details id="meetingRecorderSettings" class="meeting-recorder-settings"><summary>录音设置 <span>设备 / 语言 / 模板</span></summary><div class="meeting-recorder-options"><label class="sr-only" for="meetingRecordTitle">新录音名称</label><input id="meetingRecordTitle" maxlength="160" placeholder="录音名称（可选）"><label class="sr-only" for="meetingDevice">麦克风设备</label><select id="meetingDevice" aria-label="麦克风设备"><option value="">系统默认麦克风</option></select><button id="meetingDevicesRefresh" class="text-button">刷新设备</button><select id="meetingLanguage" aria-label="转写语言"><option value="zh">中文</option><option value="en">英语</option><option value="auto">自动识别语言</option></select><select id="meetingDefaultTemplate" aria-label="新记录纪要模板"><option value="general">通用会议</option><option value="project">项目讨论</option><option value="interview">访谈记录</option></select></div></details>
      <div class="meeting-bookmark-tools"><label class="sr-only" for="meetingBookmarkLabel">此刻的重点</label><input id="meetingBookmarkLabel" maxlength="100" placeholder="此刻的重点（可选）"><button id="meetingBookmark" class="mode-button" disabled>标记重点</button><span id="meetingBookmarkCount"></span></div>
      <p id="meetingRecordError" class="meeting-error" role="alert" hidden></p>
      <div id="meetingLocalDraft" class="meeting-draft-banner" hidden><span id="meetingDraftText"></span><button id="meetingDraftSave" class="mode-button">继续保存</button><button id="meetingDraftDiscard" class="text-button">丢弃草稿</button></div>
    </section>
    <div class="meetings-layout">
      <aside class="card meeting-library"><header><h2>录音库 <span id="meetingCount" class="office-count">0</span></h2><button id="meetingRefresh" class="text-button">刷新</button></header><label class="sr-only" for="meetingSearch">搜索录音</label><input id="meetingSearch" type="search" placeholder="搜索记录标题…" maxlength="200"><select id="meetingFilter" aria-label="筛选记录"><option value="all">全部记录</option><option value="audio">有音频</option><option value="transcript">有逐字稿</option><option value="error">处理异常</option></select><div id="meetingList" class="meeting-list"></div><details id="meetingEngineDetails" class="meeting-engine"><summary><strong id="meetingEngineState">正在检查转写引擎</strong></summary><p id="meetingEngineNote">转写模型已保存在本机。音频无需上传，仅在点击转写时使用处理资源，较长录音可能需要一些时间。</p><button id="meetingEngineSetup" class="mode-button">检查转写引擎</button><p id="meetingEngineError" class="meeting-error" role="alert" hidden></p></details><details class="meeting-engine" id="meetingTranscriptionSettings"><summary>转写与发言人设置</summary><div class="meeting-config-grid"><label>转写位置<select id="meetingMode"><option value="local">本地 · 音频不上传</option><option value="cloud">云端 · 上传音频转写</option></select></label><label><input id="meetingDiarize" type="checkbox" checked> 本地说话人分离</label><label>发言人数<select id="meetingSpeakerCount"><option value="0">自动判断</option><option value="1">1 人</option><option value="2">2 人</option><option value="3">3 人</option><option value="4">4 人</option><option value="5">5 人</option><option value="6">6 人</option><option value="7">7 人</option><option value="8">8 人</option><option value="9">9 人</option><option value="10">10 人</option><option value="11">11 人</option><option value="12">12 人</option></select></label><div id="meetingCloudConfig"><label>云转写地址<input id="meetingCloudUrl" type="url" placeholder="https://api.openai.com/v1/audio/transcriptions"></label><label>模型<input id="meetingCloudModel" placeholder="whisper-1 / gpt-4o-transcribe-diarize"></label><label>转写API Key<input id="meetingCloudKey" type="password" autocomplete="new-password" placeholder="留空保留已保存密钥"></label><label><input id="meetingCloudDiarized" type="checkbox"> 服务支持 diarized_json 说话人结果</label><small>云转写需服务商支持音频接口；已有聊天模型Key不一定可用。点击云端转写才上传，分片内说话人编号独立。</small></div><button id="meetingConfigSave" class="mode-button">保存转写设置</button><p id="meetingConfigState" role="status"></p></div></details><details class="meeting-engine"><summary>使用说明</summary><p>① 录音或导入音频。② 一键转写并整理，或先转写、在“发言人”改名后再生成纪要。③ 在行动清单勾选事项加入待办。④ 可分别导出纪要、清单、思维导图PDF，也可下载完整报告。</p><p>本地转写免费且不上传音频；AI纪要使用CoolStart并按实际用量计费。云转写需要单独配置支持音频接口的服务。关闭网页后已开始的处理仍由本机后台继续；关闭电脑或后台则会中断，原录音保留。</p><p>音频可下载原始格式或转换副本；转换不会提高原有音质。重新转写会重新分组发言人，请核对姓名。</p></details></aside>
      <section class="card meeting-workspace">
        <div id="meetingEmpty" class="office-empty"><strong>把讨论变成清楚的下一步</strong><span>开始录音、导入音频，或新建一份文字记录。</span></div>
        <div id="meetingDetail" class="meeting-detail" hidden>
          <header class="meeting-detail-heading"><div><label class="sr-only" for="meetingTitle">记录标题</label><input id="meetingTitle" maxlength="160" aria-label="记录标题"><span id="meetingMeta"></span></div><button id="meetingSave" class="mode-button" disabled>保存修改</button><button id="meetingDelete" class="text-button meeting-danger">删除</button></header>
          <div id="meetingAudioGroup" class="meeting-audio" hidden><audio id="meetingAudio" controls preload="metadata"></audio><span id="meetingPlaybackState" class="meeting-analysis-note" role="status"></span><a id="meetingAudioDownload" class="text-button" download>下载原始录音</a><select id="meetingAudioFormat" aria-label="音频导出格式"><option value="original">原始格式</option><option value="mp3">MP3</option><option value="wav">WAV</option><option value="m4a">M4A</option><option value="flac">FLAC</option><option value="ogg">OGG</option></select><button id="meetingAudioExport" class="mode-button">导出音频</button></div>
          <div id="meetingBookmarks" class="meeting-bookmarks"></div>
          <div class="meeting-process-actions"><button id="meetingProcess" class="primary-button">一键转写并整理</button><button id="meetingTranscribe" class="mode-button">本机转写</button><button id="meetingSummarize" class="primary-button">生成会议纪要</button><label class="sr-only" for="meetingTemplate">当前记录模板</label><select id="meetingTemplate" aria-label="当前记录纪要模板"><option value="general">通用会议</option><option value="project">项目讨论</option><option value="interview">访谈记录</option></select><button id="meetingRetry" class="text-button" hidden>重试处理</button><button id="meetingCancel" class="text-button" hidden>取消处理</button><a id="meetingExportMd" hidden class="text-button" download>导出 Markdown</a><a id="meetingExportTxt" hidden class="text-button" download>导出文字</a></div>
          <p id="meetingAnalysisNote" class="meeting-analysis-note"></p><div id="meetingJob" class="meeting-job" hidden><span id="meetingJobLabel" role="status"></span><progress id="meetingJobProgress" max="100" value="0"></progress></div><p id="meetingDetailError" class="meeting-error" role="alert" hidden></p><p id="meetingSaveState" class="meeting-save-state" role="status"></p>
          <nav class="meeting-content-tabs" role="tablist" aria-label="记录内容"><button id="meetingSummaryTab" role="tab" aria-selected="true" aria-controls="meetingSummaryPanel">会议纪要</button><button id="meetingTranscriptTab" role="tab" aria-selected="false" aria-controls="meetingTranscriptPanel" tabindex="-1">逐字稿</button><button id="meetingTasksTab" role="tab" aria-selected="false" aria-controls="meetingTasksPanel" tabindex="-1">行动清单</button><button id="meetingMindmapTab" role="tab" aria-selected="false" aria-controls="meetingMindmapPanel" tabindex="-1">思维导图</button><button id="meetingSpeakersTab" role="tab" aria-selected="false" aria-controls="meetingSpeakersPanel" tabindex="-1">发言人</button><button id="meetingNotesTab" role="tab" aria-selected="false" aria-controls="meetingNotesPanel" tabindex="-1">个人笔记</button></nav>
          <div class="meeting-export-tools"><select id="meetingPdfSection" aria-label="PDF导出范围"><option value="all">完整会议报告</option><option value="summary">仅会议纪要</option><option value="actions">仅行动清单</option><option value="mindmap">仅思维导图</option><option value="transcript">仅逐字稿</option></select><button id="meetingPdfExport" class="mode-button">导出 PDF</button><select id="meetingOtherFormat" aria-label="其他导出格式"><option value="html">离线网页 HTML</option><option value="md">Markdown</option><option value="txt">纯文本 TXT</option><option value="srt">字幕 SRT</option><option value="json">完整数据 JSON</option><option value="mindmap">思维导图 JSON</option></select><button id="meetingOtherExport" class="text-button">导出</button><span id="meetingExportState" role="status"></span></div>
          <div id="meetingTasksPanel" class="meeting-content-panel" role="tabpanel" aria-labelledby="meetingTasksTab" hidden></div><div id="meetingMindmapPanel" class="meeting-content-panel" role="tabpanel" aria-labelledby="meetingMindmapTab" hidden></div><div id="meetingSpeakersPanel" class="meeting-content-panel" role="tabpanel" aria-labelledby="meetingSpeakersTab" hidden></div>
          <div id="meetingSummaryPanel" class="meeting-content-panel meeting-summary" role="tabpanel" aria-labelledby="meetingSummaryTab"></div>
          <div id="meetingTranscriptPanel" class="meeting-content-panel meeting-transcript" role="tabpanel" aria-labelledby="meetingTranscriptTab" hidden><label class="sr-only" for="meetingTranscript">逐字稿内容</label><textarea id="meetingTranscript" spellcheck="false" maxlength="100000" placeholder="转写后显示文字，也可以直接粘贴会议内容…"></textarea><p>修改文字会清空旧时间轴和旧纪要。发言人编号为声学分组，可在“发言人”改名；重叠发言需人工核对。</p><input id="meetingTranscriptSearch" type="search" placeholder="搜索时间轴中的原话…"><details id="meetingSegments" open><summary>查看音频时间段落</summary><div id="meetingSegmentList"></div></details></div>
          <div id="meetingNotesPanel" class="meeting-content-panel meeting-notes" role="tabpanel" aria-labelledby="meetingNotesTab" hidden><label class="sr-only" for="meetingNotes">个人会议笔记</label><textarea id="meetingNotes" spellcheck="false" maxlength="10000" placeholder="补充背景、自己的想法或会后跟进…"></textarea><p>个人笔记可单独保存；后台更新不会覆盖未保存的编辑。</p></div>
        </div>
      </section>
    </div>`;
  window.mountPlaudArchive?.(root);
  const el=id=>document.getElementById(id),node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=String(text);return n;};
  const text=(id,value)=>{el(id).textContent=value;},showError=(id,value)=>{text(id,value||'');el(id).hidden=!value;};
  const duration=value=>{const seconds=Math.max(0,Math.floor(Number(value)||0)),h=Math.floor(seconds/3600),m=Math.floor(seconds/60)%60,s=seconds%60;return (h?h+':':'')+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');};
  const date=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'';
  const statusName=value=>({created:'草稿',draft:'草稿',recorded:'音频已保存',uploaded:'音频已保存',audio:'音频已保存',transcribing:'转写中',transcribed:'逐字稿就绪',summarizing:'生成纪要中',summarized:'纪要就绪',ready:'纪要就绪',completed:'已完成',error:'处理异常',failed:'处理异常',cancelled:'已取消'}[value]||'已保存');
  let snapshot=null,current=null,selected='',pollTimer=null,detailGeneration=0,libraryKey='',detailKey='',summaryKey='',contentTab='summary',operation=false,restoring=true,localDraft=null;
  let refreshRequest=null,refreshDetailRequested=false;
  let recorder=null,stream=null,audioContext=null,analyser=null,waveFrame=0,lastWaveFrame=0,chunks=[],recordSeconds=0,recordStartedAt=null,recordBytes=0,recordBookmarks=[],recordStopping=false;
  const edits=new Map(),chosenActions=new Map(),editSaveTimers=new Map(),MAX_AUDIO=128*1024*1024;let devicesBusy=false,lastActivated=0,draftPersistent=false;
  const visible=()=>!document.hidden&&!view.hidden;
  window.jefMeetingCanRestart=()=>!recording()&&!recordStopping&&!operation&&!exportBusy&&!localDraft;
  const recording=()=>recorder&&recorder.state!=='inactive';
  const elapsed=()=>recordSeconds+(recordStartedAt===null?0:(Date.now()-recordStartedAt)/1000);
  const draftFor=id=>{if(!edits.has(id))edits.set(id,{fields:{},dirty:new Set()});return edits.get(id);};
  const hasEdits=()=>!!selected&&!!edits.get(selected)?.dirty.size;
  const processHelp=node('div','meeting-process-help');processHelp.id='meetingProcessHelp';processHelp.setAttribute('role','tooltip');processHelp.hidden=true;document.body.append(processHelp);let helpOwner=null;
  const helpCopy=id=>{
    const cloud=snapshot?.settings?.transcriptionMode==='cloud',audio=!!current?.hasAudio,model=!!snapshot?.settings?.hasModelKey,words=String(edits.get(selected)?.dirty.has('transcript')?edits.get(selected).fields.transcript:current?.transcript||'').trim();
    const text=id==='meetingProcess'?'从原音频重新转写'+(snapshot?.settings?.diarize||cloud?'并按配置区分发言人':'')+'，再用文字生成核心预览、纪要、行动项和思维导图。需要音频及纪要模型；已有修改会先保存。重新转写会替换旧逐字稿和发言人分组，原录音保留。':id==='meetingTranscribe'?'仅把音频转成带时间戳的文字，按配置区分发言人；不生成AI纪要。已有逐字稿会重新转写并替换，原录音保留。':'只分析现有文字，生成核心预览、会议纪要、行动项和思维导图，不重新读取或转写音频。文字可来自本地/云端转写、手动粘贴或外部纪要导入，不要求先做本地转写。修改会先保存。';
    const cost=id==='meetingSummarize'?'费用：使用现有CoolStart纪要模型，按用量计费。':(cloud?'转写：按云端配置上传音频，费用由服务商收取。':'转写：本机处理，音频不上传，无转写API费用。')+(id==='meetingProcess'?' 纪要使用CoolStart，按用量计费。':'');
    const disabled=el(id).disabled,reason=!current?'请先选择一份记录。':snapshot?.job?'已有会议正在处理，请完成或取消后重试。':operation||recordStopping||exportBusy?'正在执行其他操作，请稍候。':id!=='meetingSummarize'&&!audio?'当前记录没有音频，可使用“生成会议纪要”整理已有文字。':id!=='meetingTranscribe'&&!model?'请先配置CoolStart纪要模型。':id==='meetingSummarize'&&!words?'请先转写音频、粘贴文字或导入会议纪要。':id!=='meetingSummarize'&&!cloud&&!snapshot?.engine?.ready?'本地转写引擎未就绪，请检查转写引擎。':'';
    return {title:el(id).textContent,text,cost,state:disabled?'暂不可用：'+(reason||'请检查当前配置。'):'可以使用'+(hasEdits()?' · 点击后先保存修改':'')};
  };
  const hideProcessHelp=()=>{processHelp.hidden=true;helpOwner=null;};
  function showProcessHelp(id,event){helpOwner=id;const copy=helpCopy(id);processHelp.replaceChildren(node('strong','',copy.title),node('p','',copy.text),node('p','meeting-help-cost',copy.cost),node('small','',copy.state));processHelp.hidden=false;const rect=el(id).getBoundingClientRect(),x=event?.clientX??rect.left,y=event?.clientY??rect.bottom;const width=processHelp.offsetWidth||350,height=processHelp.offsetHeight||210;processHelp.style.left=Math.max(8,Math.min(x+14,window.innerWidth-width-8))+'px';processHelp.style.top=Math.max(8,Math.min(window.innerHeight-height-8,y+18+height>window.innerHeight?y-height-12:y+18))+'px';}
  for(const id of ['meetingProcess','meetingTranscribe','meetingSummarize']){const button=el(id),wrap=node('span','meeting-help-trigger');button.before(wrap);wrap.append(button);wrap.tabIndex=0;wrap.setAttribute('aria-describedby',processHelp.id);button.setAttribute('aria-describedby',processHelp.id);wrap.setAttribute('aria-label',button.textContent+' · 查看功能说明');wrap.addEventListener('pointerenter',event=>showProcessHelp(id,event));wrap.addEventListener('pointermove',event=>showProcessHelp(id,event));wrap.addEventListener('pointerleave',hideProcessHelp);wrap.addEventListener('focusin',()=>showProcessHelp(id));wrap.addEventListener('focusout',hideProcessHelp);}
  window.addEventListener('blur',hideProcessHelp);document.addEventListener('visibilitychange',hideProcessHelp);document.addEventListener('scroll',hideProcessHelp,true);document.addEventListener('keydown',event=>{if(event.key==='Escape')hideProcessHelp();});window.addEventListener('jef:viewchange',hideProcessHelp);
  async function request(url,options={},timeout=30000){
    const response=await fetch(url,{cache:'no-store',...options,signal:AbortSignal.timeout(timeout)});let value;
    try{value=await response.json();}catch{throw new Error('本机服务没有返回可读取的结果，请稍后重试');}
    if(!response.ok)throw new Error(value.error||'暂时无法完成这项操作');return value;
  }
  const action=input=>request('/api/meetings/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)},120000);
  let database;
  function db(){
    if(!database)database=new Promise((resolve,reject)=>{if(!window.indexedDB){reject(new Error('本机草稿存储不可用'));return;}const r=window.indexedDB.open('JEF.meetings.drafts',1);r.onupgradeneeded=()=>r.result.createObjectStore('drafts');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(new Error('本机草稿存储不可用'));});
    return database;
  }
  async function localStore(kind,key,value){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction('drafts',kind==='get'?'readonly':'readwrite'),s=tx.objectStore('drafts'),r=kind==='get'?s.get(key):kind==='delete'?s.delete(key):s.put(value,key);r.onsuccess=()=>{if(kind==='get')resolve(r.result);};tx.oncomplete=()=>{if(kind!=='get')resolve();};tx.onerror=tx.onabort=()=>reject(new Error('本机草稿未能保存'));});}
  async function persistAudioDraft(){try{await localStore('put','audio',localDraft);draftPersistent=true;}catch{draftPersistent=false;}}
  function saveEditDraft(id=selected){
    if(!id)return;clearTimeout(editSaveTimers.get(id));const draft=draftFor(id);
    editSaveTimers.set(id,setTimeout(()=>{editSaveTimers.delete(id);localStore('put','edit:'+id,{fields:draft.fields,dirty:[...draft.dirty]}).catch(()=>{});},500));
  }
  function setDirty(field,value){if(!selected)return;const draft=draftFor(selected);if(value===(current?.[field]||(field==='template'?'general':''))){delete draft.fields[field];draft.dirty.delete(field);}else{draft.fields[field]=value;draft.dirty.add(field);}renderControls();text('meetingSaveState',draft.dirty.size?'有未保存修改 · 处理时会自动保存':'');saveEditDraft();}
  async function restoreEdit(id){if(edits.has(id))return;try{const value=await localStore('get','edit:'+id);if(value?.fields&&Array.isArray(value.dirty))edits.set(id,{fields:value.fields,dirty:new Set(value.dirty.filter(x=>['title','notes','transcript','template'].includes(x)))});}catch{}if(!edits.has(id))draftFor(id);}
  function setContentTab(name){
    contentTab=name;for(const key of ['summary','transcript','notes','tasks','mindmap','speakers']){const cap=key[0].toUpperCase()+key.slice(1),tab=el('meeting'+cap+'Tab');tab.setAttribute('aria-selected',String(key===name));tab.tabIndex=key===name?0:-1;el('meeting'+cap+'Panel').hidden=key!==name;}
  }
  let recordingIndicator=false;
  function publishRecordingState(forceOff=false){const active=!forceOff&&recorder?.state==='recording'&&!recordStopping;if(active===recordingIndicator)return;recordingIndicator=active;window.dispatchEvent(new CustomEvent('jef:recordingState',{detail:{recording:active}}));}
  function renderControls(){
    publishRecordingState();
    const rec=recording(),paused=rec&&recorder.state==='paused',job=!!snapshot?.job,saving=operation||recordStopping||exportBusy;
    el('meetingRecord').disabled=rec||saving||restoring||!!localDraft||!window.MediaRecorder;
    el('meetingPause').disabled=!rec||recordStopping;el('meetingPause').textContent=paused?'继续录音':'暂停';el('meetingStop').disabled=!rec||recordStopping;
    el('meetingFile').disabled=rec||saving||!!localDraft;el('meetingNewText').disabled=saving;
    for(const id of ['meetingDevice','meetingRecordTitle','meetingLanguage','meetingDefaultTemplate'])el(id).disabled=rec||saving;
    el('meetingBookmark').disabled=!rec||recordStopping;
    text('meetingRecordState',recordStopping?'正在保存录音…':paused?'录音已暂停':rec?'正在录音':'麦克风录音');
    el('meetingRecordState').dataset.recording=String(!!rec&&!paused);
    el('meetingSave').disabled=!current||!hasEdits()||saving;
    el('meetingDelete').disabled=!current||saving||!!snapshot?.job&&snapshot.job.meetingId===selected;
    el('meetingTranscribe').disabled=!current?.hasAudio||(snapshot?.settings?.transcriptionMode!=='cloud'&&!snapshot?.engine?.ready)||job||saving;el('meetingTranscribe').textContent=snapshot?.settings?.transcriptionMode==='cloud'?'云端转写 · 上传音频':(snapshot?.settings?.diarize?'本地转写 · 区分发言人':'本地转写');for(const id of ['meetingConfigSave','meetingMode','meetingDiarize','meetingSpeakerCount','meetingCloudUrl','meetingCloudModel','meetingCloudKey','meetingCloudDiarized'])el(id).disabled=job||saving;for(const id of ['meetingPdfExport','meetingOtherExport'])el(id).disabled=!current||saving;el('meetingAudioExport').disabled=!current?.hasAudio||saving;
    el('meetingSummarize').disabled=!current||!String((edits.get(selected)?.dirty.has('transcript')?edits.get(selected).fields.transcript:current.transcript)||'').trim()||!snapshot?.settings?.hasModelKey||job||saving;
    el('meetingProcess').disabled=el('meetingTranscribe').disabled||!snapshot?.settings?.hasModelKey;for(const id of ['meetingProcess','meetingTranscribe','meetingSummarize']){el(id).removeAttribute('title');el(id).parentElement.setAttribute('aria-label',el(id).textContent+' · 查看功能说明');}if(helpOwner)showProcessHelp(helpOwner);el('meetingRetry').hidden=!current?.error;el('meetingRetry').disabled=job||saving;
    el('meetingCancel').hidden=!snapshot?.job||snapshot.job.meetingId!==selected;el('meetingCancel').disabled=saving;
    el('meetingEngineSetup').hidden=!!snapshot?.engine?.ready;el('meetingEngineSetup').disabled=!!snapshot?.engine?.installing||saving;
    el('meetingLocalDraft').hidden=!localDraft;text('meetingDraftText',localDraft?'有一份尚未保存的录音：'+localDraft.title+' · '+duration(localDraft.durationSeconds)+(draftPersistent?' · 已保留本机草稿':' · 请保持此页打开，避免丢失'):'');
    text('meetingAnalysisNote',snapshot?.settings?.hasModelKey?'纪要使用 CoolStart'+(snapshot.settings.model?' · '+snapshot.settings.model:'')+'，仅发送本条记录的标题、逐字稿和笔记；音频转写按所选本地或云端配置执行。纪要仅使用当前会议内容。':'生成纪要需先在“微信管理”配置 CoolStart 分析模型；文字记录仍可正常保存。');
    el('meetingDraftSave').disabled=saving;el('meetingDraftDiscard').disabled=saving;
  }
  let meetingConfigKey='',exportBusy=false;
  const importNotesButton=node('button','mode-button','导入外部纪要');importNotesButton.id='meetingImportNotes';importNotesButton.type='button';el('meetingNewText').after(importNotesButton);
  importNotesButton.onclick=()=>{
    if(document.getElementById('meetingImportDialog'))return;const dialog=node('dialog','meeting-import-dialog');dialog.id='meetingImportDialog';
    dialog.innerHTML='<h2>把纪要变成下一步</h2><p>导入PLAUD等公开分享链接，或TXT、MD、HTML、JSON、DOCX、PDF纪要文件。登录保护的链接可先导出文件。原录音不会被替换。</p><label>纪要链接<input id="meetingImportUrl" type="url" placeholder="https://web.plaud.cn/share/…"></label><label>或选择文件<input id="meetingImportFile" type="file" accept=".txt,.md,.html,.htm,.json,.pdf,.docx"></label><label>标题（文件可选）<input id="meetingImportTitle" maxlength="200" placeholder="会议名称"></label><label>或粘贴纪要<textarea id="meetingImportText" maxlength="100000" placeholder="粘贴外部AI生成的会议纪要…"></textarea></label><label class="meeting-import-check"><input id="meetingImportAnalyze" type="checkbox" checked> 导入后自动分析（使用现有CoolStart模型）</label><label class="meeting-import-check"><input id="meetingImportAddTasks" type="checkbox" checked> 将有原文依据的行动项加入“待办事项”</label><small>外部AI纪要可能有误，负责人和日期不明确时保留待确认。相同正文重复导入复用记录，避免重复待办。PDF需包含可选择的文字，扫描件请先转文本。</small><p id="meetingImportState" role="status"></p><div><button id="meetingImportSubmit" class="primary-button">导入并整理</button><button id="meetingImportCancel" class="mode-button">取消</button></div>';
    document.body.append(dialog);dialog.showModal();let busy=false;const controls=()=>[...dialog.querySelectorAll('input,textarea,button')];const close=()=>{if(!busy){dialog.remove();}};dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();else close();});el('meetingImportCancel').onclick=close;
    el('meetingImportSubmit').onclick=async()=>{if(busy)return;const url=el('meetingImportUrl').value.trim(),file=el('meetingImportFile').files[0],paste=el('meetingImportText').value.trim(),title=el('meetingImportTitle').value.trim();if([!!url,!!file,!!paste].filter(Boolean).length!==1){el('meetingImportState').textContent='请在链接、文件或粘贴文本中选择一种导入方式。';return;}busy=true;for(const control of controls())control.disabled=true;el('meetingImportSubmit').classList.add('meeting-is-busy');el('meetingImportState').textContent='正在读取并保存纪要，完成后会在后台分析…';
      try{let input={action:url?'import-link':'import-document',analyze:el('meetingImportAnalyze').checked,addTasks:el('meetingImportAddTasks').checked,title};if(url)input.url=url;else if(file){if(file.size>6*1024*1024)throw Error('纪要文件最大6MB');input.filename=file.name;input.format=file.name.split('.').at(-1).toLowerCase();if(['pdf','docx'].includes(input.format)){const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));input.base64=btoa(binary);}else{const bytes=await file.arrayBuffer();let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{text=new TextDecoder('gb18030').decode(bytes);}input.content=text;}}else input.content=paste;
        const result=await action(input);busy=false;dialog.remove();selected=result.meeting.id;summaryKey='';detailKey='';await refresh({forceDetail:true});await loadDetail(selected);setContentTab('summary');text('meetingSaveState',result.duplicate?'已找到相同纪要，复用现有记录。':'纪要已导入，分析和待办整理将在后台继续。');window.dispatchEvent(new Event('jef:officeChanged'));
      }catch(error){el('meetingImportState').textContent=error.message;busy=false;for(const control of controls())control.disabled=false;el('meetingImportSubmit').classList.remove('meeting-is-busy');}
    };
  };
  function updateMeetingConfig(){
    const value=snapshot?.settings||{},cloud=value.cloud||{},key=JSON.stringify(value);if(key===meetingConfigKey)return;
    if(el('meetingTranscriptionSettings').contains(document.activeElement))return;meetingConfigKey=key;
    el('meetingMode').value=value.transcriptionMode||'local';el('meetingDiarize').checked=value.diarize!==false;el('meetingSpeakerCount').value=String(value.numSpeakers||0);el('meetingCloudUrl').value=cloud.endpoint||'https://api.openai.com/v1/audio/transcriptions';el('meetingCloudModel').value=cloud.model||'whisper-1';el('meetingCloudDiarized').checked=!!cloud.diarized;el('meetingCloudKey').placeholder=cloud.hasKey?'密钥已加密保存 · 留空保留':'填写该音频转写服务的API Key';el('meetingCloudConfig').hidden=el('meetingMode').value!=='cloud';
    el('meetingEngineNote').textContent='本地 Whisper 转写'+(snapshot?.engine?.diarizationReady?'与说话人分离模型均已就绪。':'已配置，说话人模型需检查。')+' 云转写仅在手动点击后上传音频；AI纪要使用现有CoolStart配置。';
  }
  function filterTranscript(){const query=el('meetingTranscriptSearch').value.trim().toLowerCase();for(const row of el('meetingSegmentList').children)row.hidden=!!query&&!row.textContent.toLowerCase().includes(query);}
  function renderMeetingExtras(meeting){
    const mapHost=el('meetingMindmapPanel'),people=el('meetingSpeakersPanel');mapHost.replaceChildren();people.replaceChildren();
    const map=meetingMindmap(meeting),tools=node('div','meeting-map-tools');for(const [label,open]of [['展开全部',true],['收起分支',false]]){const b=node('button','text-button',label);b.type='button';b.onclick=()=>{for(const d of mapHost.querySelectorAll('details'))d.open=open;};tools.append(b);}mapHost.append(tools);
    const draw=(value,depth=0)=>{const li=node('li'),details=node('details'),title=node('summary','',value.title);if(value.children?.length){details.open=depth<2;details.append(title);const ul=node('ul');for(const c of value.children)ul.append(draw(c,depth+1));details.append(ul);li.append(details);}else li.append(node('span','',value.title));return li;};const tree=node('ul','meeting-mindmap');tree.append(draw(map));mapHost.append(tree);if(!map.children.length)mapHost.append(node('p','meeting-analysis-note','生成纪要后自动整理思维导图，不会额外调用模型。'));
    people.append(node('p','meeting-analysis-note',meeting.diarization?.chunkScoped?'云分片中的说话人编号独立，不代表跨分片的同一个人；核对后可改成相同姓名。':'发言人来自声音分组，不是身份认证。可按实际与会者改名，改名后需重新生成纪要。'));
    const stats=speakerStats(meeting),names={...meeting.speakerNames};if(!stats.length)people.append(node('p','office-empty','完成带说话人分离的转写后，在此查看发言人。'));
    for(const person of stats){const row=node('label','meeting-speaker-card'),input=node('input');input.value=person.id==='unknown'?'未识别':person.name;input.maxLength=80;input.disabled=person.id==='unknown';input.setAttribute('aria-label','重命名 '+person.name);input.addEventListener('input',()=>{names[person.id]=input.value;});row.append(input,node('small','',Math.round(person.seconds)+'秒 · '+person.segments+'段'));people.append(row);}
    if(stats.some(p=>p.id!=='unknown')){const save=node('button','mode-button','保存发言人姓名');save.onclick=async()=>{save.disabled=true;try{const valid=Object.fromEntries(Object.entries(names).filter(([id])=>id!=='unknown'));await perform('speaker-names',{names:valid});}finally{save.disabled=false;}};people.append(save);}
  }
  async function exportMeeting(kind){
    if(!current||exportBusy)return;exportBusy=true;const button=el(kind==='audio'?'meetingAudioExport':kind==='pdf'?'meetingPdfExport':'meetingOtherExport'),label=button.textContent,id=selected;button.disabled=true;button.classList.add('meeting-is-busy');button.textContent=kind==='audio'?'正在转换…':'正在生成…';text('meetingExportState','正在准备导出，请稍候…');
    try{if(kind!=='audio'){await commitEdits(id);if(draftFor(id).dirty.size)throw Error('保存期间又有新修改，请稍后重试');}const route=kind==='audio'?'/api/meetings/audio-export?'+new URLSearchParams({id,format:el('meetingAudioFormat').value}):'/api/meetings/export?'+new URLSearchParams({id,format:kind==='pdf'?'pdf':el('meetingOtherFormat').value,section:el('meetingPdfSection').value});const response=await fetch(route,{cache:'no-store',signal:AbortSignal.timeout(2*3600000)});if(!response.ok){const error=await response.json().catch(()=>({}));throw Error(error.error||'导出暂未完成');}const blob=await response.blob(),url=URL.createObjectURL(blob),a=node('a');const filename=response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];a.href=url;a.download=filename?decodeURIComponent(filename):'会议导出';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);text('meetingExportState','导出已完成 · 原始录音保持不变');}
    catch(error){text('meetingExportState',error.message||'导出未完成，请重试');}finally{exportBusy=false;button.textContent=label;button.classList.remove('meeting-is-busy');renderControls();}
  }
  el('meetingMode').addEventListener('change',()=>{el('meetingCloudConfig').hidden=el('meetingMode').value!=='cloud';});
  el('meetingConfigSave').addEventListener('click',async()=>{const button=el('meetingConfigSave');button.disabled=true;text('meetingConfigState','正在加密保存设置…');try{await action({action:'settings',transcriptionMode:el('meetingMode').value,diarize:el('meetingDiarize').checked,numSpeakers:Number(el('meetingSpeakerCount').value),cloud:{endpoint:el('meetingCloudUrl').value,model:el('meetingCloudModel').value,apiKey:el('meetingCloudKey').value,diarized:el('meetingCloudDiarized').checked}});el('meetingCloudKey').value='';meetingConfigKey='';text('meetingConfigState','设置已加密保存');await refresh();}catch(error){text('meetingConfigState',error.message);}finally{button.disabled=false;}});
  for(const type of ['loadstart','loadedmetadata','durationchange','error'])el('meetingAudio').addEventListener(type,()=>{const audio=el('meetingAudio');text('meetingPlaybackState',type==='error'?'播放器暂不可用，可先下载原始录音。':Number.isFinite(audio.duration)&&audio.duration>0?'总时长 '+duration(audio.duration):'正在准备播放时长与索引…');});
  el('meetingTranscriptSearch').addEventListener('input',filterTranscript);el('meetingAudioExport').onclick=()=>exportMeeting('audio');el('meetingPdfExport').onclick=()=>exportMeeting('pdf');el('meetingOtherExport').onclick=()=>exportMeeting('other');
  function renderLibrary(){
    const query=el('meetingSearch').value.trim().toLowerCase(),filter=el('meetingFilter').value,items=(snapshot?.items||[]).filter(item=>(!query||String(item.title||'').toLowerCase().includes(query))&&(filter==='all'||filter==='audio'&&item.hasAudio||filter==='transcript'&&item.hasTranscript||filter==='error'&&item.error));
    text('meetingCount',items.length);const key=JSON.stringify({items,selected});if(key===libraryKey)return;libraryKey=key;
    const list=el('meetingList'),scroll=list.scrollTop;list.replaceChildren();
    if(!items.length){const empty=node('div','meeting-list-empty');empty.append(node('strong','',snapshot?.items?.length?'没有匹配的记录':'还没有记录'),node('span','','录音和文字笔记都可以从上方开始。'));list.append(empty);}
    for(const item of items){const row=node('button','meeting-library-item'+(item.id===selected?' selected':''));row.type='button';row.setAttribute('aria-current',item.id===selected?'true':'false');row.append(node('strong','',item.title||'未命名记录'),node('span','',date(item.createdAt)+(item.durationSeconds?' · '+duration(item.durationSeconds):'')),node('small',item.error?'meeting-item-error':'',statusName(item.status)));row.addEventListener('click',()=>selectItem(item.id));list.append(row);}list.scrollTop=scroll;
  }
  function renderSummary(meeting){
    const key=JSON.stringify([meeting.summary,meeting.speakerNames,meeting.segments]);if(key===summaryKey)return;summaryKey=key;
    const target=el('meetingSummaryPanel');target.replaceChildren();el('meetingTasksPanel').replaceChildren(node('p','meeting-analysis-note','行动项仅根据明确的会议承诺生成，勾选后可加入个人待办。'));renderMeetingExtras(meeting);const value=meeting.summary;
    if(!value){const empty=node('div','office-empty');empty.append(node('strong','','让讨论更容易跟进'),node('span','','先转写音频或保存文字，再生成会议纪要。'));target.append(empty);return;}
    function block(title,content){if(!content)return;const section=node('section','meeting-summary-section');section.append(node('h3','',title));if(Array.isArray(content)){const list=node('ul');for(const entry of content){const textValue=typeof entry==='string'?entry:entry?.content||entry?.title||'';if(textValue)list.append(node('li','',textValue));}section.append(list);}else section.append(node('p','',content));target.append(section);}
    block('核心预览',meetingHighlights(value));block('会议概览',value.overview);for(const person of value.speakerNotes||[])block(person.speaker+' · 发言要点',person.points);
    for(const topic of value.topics||[]){const section=node('section','meeting-summary-section');section.append(node('h3','',topic.title||'讨论要点'),node('p','',topic.content||''));target.append(section);}
    block('已形成的决定',value.decisions);block('风险与待确认',value.risks);block('下一步',value.nextSteps);
    if(value.actions?.length){
      const section=node('section','meeting-action-section'),heading=node('div','meeting-action-heading');heading.append(node('h3','','行动项'),node('span','','勾选明确属于你的事项，再加入待办。'));section.append(heading);
      const chosen=chosenActions.get(meeting.id)||new Set();chosenActions.set(meeting.id,chosen);
      for(const item of value.actions){const label=node('label','meeting-action-item'),check=node('input'),body=node('div');check.type='checkbox';check.disabled=!!item.importedTaskId;check.checked=!!item.importedTaskId||chosen.has(item.id);check.addEventListener('change',()=>{if(check.checked)chosen.add(item.id);else chosen.delete(item.id);importButton.disabled=!chosen.size;});body.append(node('strong','',item.title||''),node('small','',[item.owner?'负责人：'+item.owner:'负责人待确认',item.due?'截止 '+item.due:'日期待确认',item.importedTaskId?'已加入待办':''].filter(Boolean).join(' · ')));if(item.evidence)body.append(node('p','',item.evidence));label.append(check,body);section.append(label);}
      const importButton=node('button','primary-button','将勾选项加入我的待办');importButton.type='button';importButton.disabled=!chosen.size;importButton.addEventListener('click',()=>perform('import-tasks',{actionIds:[...chosen]}));section.append(importButton);el('meetingTasksPanel').append(section);
    }
  }
  function renderDetail(meeting){
    current=meeting;el('meetingEmpty').hidden=true;el('meetingDetail').hidden=false;const draft=draftFor(meeting.id);
    for(const [field,id]of [['title','meetingTitle'],['transcript','meetingTranscript'],['notes','meetingNotes'],['template','meetingTemplate']]){if(draft.dirty.has(field)&&draft.fields[field]===(meeting[field]||(field==='template'?'general':''))){draft.dirty.delete(field);delete draft.fields[field];}const value=draft.dirty.has(field)?draft.fields[field]:meeting[field]|| (field==='template'?'general':'');if(el(id).value!==value)el(id).value=value;}
    text('meetingMeta',[date(meeting.createdAt),meeting.durationSeconds?duration(meeting.durationSeconds):meeting.hasAudio?'音频记录':'文字记录',statusName(meeting.status),meeting.importSource?'导入的AI纪要 · '+(meeting.importSource.type==='plaud'?'PLAUD':'外部文件/链接'):'',meeting.importSource?.relatedMeetingId?'已关联原录音':''].filter(Boolean).join(' · '));if(meeting.autoImportTasks&&meeting.status==='ready')window.dispatchEvent(new Event('jef:officeChanged'));
    const audio=el('meetingAudio'),url='/api/meetings/audio?id='+encodeURIComponent(meeting.id);el('meetingAudioGroup').hidden=!meeting.hasAudio;
    if(meeting.hasAudio&&audio.dataset.meeting!==meeting.id){audio.pause();audio.src=url+'&playback=1';audio.dataset.meeting=meeting.id;}
    if(!meeting.hasAudio&&audio.dataset.meeting){audio.pause();audio.removeAttribute('src');delete audio.dataset.meeting;}
    el('meetingAudioDownload').href=url+'&download=1';el('meetingAudioDownload').download='';
    const marks=el('meetingBookmarks');marks.replaceChildren();for(const mark of meeting.bookmarks||[]){const b=node('button','meeting-bookmark-chip',duration(mark.time)+' · '+(mark.label||'重点'));b.type='button';b.disabled=!meeting.hasAudio;b.addEventListener('click',()=>{audio.currentTime=Math.max(0,Number(mark.time)||0);audio.play().catch(()=>{});});marks.append(b);}
    const segmentKey=JSON.stringify([meeting.segments||[],meeting.speakerNames]),segments=el('meetingSegmentList');if(segments.dataset.key!==segmentKey){segments.dataset.key=segmentKey;segments.replaceChildren();for(const part of meeting.segments||[]){const b=node('button','meeting-segment');b.type='button';b.append(node('span','',duration(part.start)+(part.speaker?' · '+speakerName(part.speaker,meeting.speakerNames):'')+(part.overlap?' · 可能重叠':'')),node('p','',part.text||''));b.disabled=!meeting.hasAudio;b.addEventListener('click',()=>{audio.currentTime=Math.max(0,Number(part.start)||0);audio.play().catch(()=>{});});segments.append(b);}}el('meetingSegments').hidden=!meeting.segments?.length;filterTranscript();
    el('meetingExportMd').href='/api/meetings/export?'+new URLSearchParams({id:meeting.id,format:'md'});el('meetingExportTxt').href='/api/meetings/export?'+new URLSearchParams({id:meeting.id,format:'txt'});
    showError('meetingDetailError',meeting.error||'');text('meetingSaveState',draft.dirty.size?'有未保存修改 · 已保留当前编辑':'');renderSummary(meeting);renderJob();renderControls();
  }
  function renderJob(){const job=snapshot?.job,active=!!job&&job.meetingId===selected;el('meetingJob').hidden=!active;if(active){text('meetingJobLabel',({transcribe:'正在本机转写',transcribing:'正在本机转写',summarize:'正在生成纪要',summarizing:'正在生成纪要',prepare:'正在准备处理'}[job.stage]||'正在处理')+' · '+Math.round(Math.max(0,Math.min(100,Number(job.progress)||0)))+'%');el('meetingJobProgress').value=Math.max(0,Math.min(100,Number(job.progress)||0));}}
  async function loadDetail(id,{force=false}={}){
    const generation=++detailGeneration;
    try{await restoreEdit(id);const data=await request('/api/meetings/item?'+new URLSearchParams({id}));if(generation!==detailGeneration||selected!==id)return;detailKey=JSON.stringify(snapshot?.items?.find(item=>item.id===id));renderDetail(data.meeting);}
    catch(error){if(generation===detailGeneration)showError('meetingDetailError',error.message);}
  }
  async function selectItem(id){selected=id;current=null;summaryKey='';detailKey='';el('meetingAudio').pause();el('meetingDetail').hidden=true;el('meetingEmpty').hidden=false;renderLibrary();renderControls();await loadDetail(id);}
  function refresh({forceDetail=false}={}){
    if(!visible())return Promise.resolve();
    if(forceDetail)refreshDetailRequested=true;
    if(refreshRequest)return refreshRequest;
    refreshRequest=(async()=>{try{
      snapshot=await request('/api/meetings');showError('meetingEngineError',snapshot.engine?.error||'');if(snapshot.engine?.error)el('meetingEngineDetails').open=true;text('meetingEngineState',snapshot.engine?.ready?'本地转写已就绪':snapshot.engine?.installing?'正在检查转写引擎…':'转写引擎待检查');
      updateMeetingConfig();text('meetingStatus',snapshot.job?'后台正在处理记录':'共 '+(snapshot.items?.length||0)+' 份本机记录 · 麦克风需手动开启');
      if(!recording()){if(!el('meetingLanguage').matches(':focus'))el('meetingLanguage').value=snapshot.settings?.language||'zh';if(!el('meetingDefaultTemplate').matches(':focus'))el('meetingDefaultTemplate').value=snapshot.settings?.template||'general';}
      renderLibrary();renderJob();renderControls();
      if(!selected&&snapshot.items?.length)await selectItem(snapshot.items[0].id);
      else if(selected){const item=snapshot.items?.find(item=>item.id===selected);if(!item){selected='';current=null;el('meetingEmpty').hidden=false;el('meetingDetail').hidden=true;renderControls();}else if(refreshDetailRequested||JSON.stringify(item)!==detailKey)await loadDetail(selected);}
    }catch(error){text('meetingStatus',error.message||'本机服务暂时无法连接');}
    finally{refreshRequest=null;refreshDetailRequested=false;schedulePoll();}})();
    return refreshRequest;
  }
  function schedulePoll(){clearTimeout(pollTimer);if(visible())pollTimer=setTimeout(refresh,snapshot?.job?3000:15000);}
  async function perform(name,extra={}){
    if(operation)return;const id=selected;operation=true;showError('meetingDetailError','');renderControls();
    try{
      if(!id&&name!=='settings'&&name!=='setup-engine')throw new Error('请先选择一份记录');
      if(['process','transcribe','summarize','retry'].includes(name)){await commitEdits(id);if(draftFor(id).dirty.size)throw Error('保存期间又有新修改，请停止输入后重试');}
      const result=await action({action:name,...(id?{id}:{}),...extra});
      if(name==='import-tasks'){chosenActions.delete(id);summaryKey='';window.dispatchEvent(new Event('jef:officeChanged'));if(selected===id)text('meetingSaveState','已加入 '+(result.added||0)+' 项待办');}
      await refresh();if(selected)await loadDetail(selected);return result;
    }catch(error){showError(name==='setup-engine'?'meetingEngineError':'meetingDetailError',error.message);if(name==='setup-engine')el('meetingEngineDetails').open=true;}
    finally{operation=false;renderControls();}
  }
  async function commitEdits(id){
    const draft=draftFor(id),changes={};for(const field of draft.dirty)changes[field]=draft.fields[field];if(!Object.keys(changes).length)return;
    text('meetingSaveState','正在保存修改…');const result=await action({action:'update',id,...changes});
    for(const [field,value]of Object.entries(changes))if(draft.fields[field]===value){draft.dirty.delete(field);delete draft.fields[field];}
    clearTimeout(editSaveTimers.get(id));editSaveTimers.delete(id);if(!draft.dirty.size)await localStore('delete','edit:'+id).catch(()=>{});else saveEditDraft(id);
    if(selected===id&&result.meeting)current=result.meeting;text('meetingSaveState',draft.dirty.size?'仍有未保存修改':'修改已保存');
  }
  async function saveEdits(){if(!current||operation)return;operation=true;renderControls();try{await commitEdits(selected);await refresh({forceDetail:true});}catch(error){showError('meetingDetailError',error.message);}finally{operation=false;renderControls();}}
  function stopWave(){cancelAnimationFrame(waveFrame);waveFrame=0;}
  function drawWave(stamp){
    if(!visible()||!recording()||recorder.state==='paused'){stopWave();return;}waveFrame=requestAnimationFrame(drawWave);if(stamp-lastWaveFrame<33)return;lastWaveFrame=stamp;text('meetingRecordClock',duration(elapsed()));
    const canvas=el('meetingWave'),ctx=canvas.getContext('2d'),rect=canvas.getBoundingClientRect(),scale=Math.min(2,window.devicePixelRatio||1);if(!ctx||!rect.width)return;const w=Math.round(rect.width*scale),h=Math.round(rect.height*scale);if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}ctx.clearRect(0,0,w,h);const points=new Uint8Array(analyser?.frequencyBinCount||128);if(analyser)analyser.getByteTimeDomainData(points);else points.fill(128);ctx.strokeStyle=getComputedStyle(root).getPropertyValue('--mint').trim()||'#8defc1';ctx.lineWidth=1.5*scale;ctx.beginPath();for(let i=0;i<points.length;i++){const x=i/(points.length-1)*w,y=points[i]/255*h;if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);}ctx.stroke();
  }
  function startWave(){stopWave();if(visible()&&recording()&&recorder.state==='recording')waveFrame=requestAnimationFrame(drawWave);}
  async function releaseMicrophone(){stopWave();for(const track of stream?.getTracks()||[])track.stop();stream=null;analyser=null;await audioContext?.close().catch(()=>{});audioContext=null;}
  function microphoneError(error){
    if(error?.name==='NotAllowedError'&&/Mac/i.test(navigator.userAgentData?.platform||navigator.platform||'')){
      return '请在浏览器地址栏允许当前网页使用麦克风，并在 macOS「系统设置 → 隐私与安全性 → 麦克风」允许当前浏览器，然后重试。也可以直接导入音频。';
    }
    return {NotAllowedError:'麦克风权限未开启。请在浏览器地址栏允许麦克风，然后重试。',NotFoundError:'没有找到麦克风，请连接设备后刷新设备列表。',NotReadableError:'麦克风正被其他程序占用，或设备暂不可用。',OverconstrainedError:'所选麦克风已不可用，请切换到系统默认设备。',SecurityError:'浏览器暂不允许使用麦克风，请使用本机网页地址。'}[error?.name]||'录音未能启动，请检查麦克风设备和浏览器支持。';
  }
  async function refreshDevices(){if(devicesBusy||!navigator.mediaDevices?.enumerateDevices)return;devicesBusy=true;try{const previous=el('meetingDevice').value,devices=await navigator.mediaDevices.enumerateDevices(),select=el('meetingDevice');select.replaceChildren();const base=node('option','','系统默认麦克风');base.value='';select.append(base);let index=0;for(const item of devices.filter(x=>x.kind==='audioinput')){const option=node('option','',item.label||'麦克风 '+(++index));option.value=item.deviceId;select.append(option);}if([...select.options].some(option=>option.value===previous))select.value=previous;}catch{showError('meetingRecordError','暂时无法读取麦克风列表，可尝试系统默认设备。');}finally{devicesBusy=false;}}
  async function startRecording(){
    if(recording()||operation||localDraft||restoring)return;showError('meetingRecordError','');
    if(!window.MediaRecorder||!navigator.mediaDevices?.getUserMedia){showError('meetingRecordError','当前浏览器不支持麦克风录音，可通过“导入音频”继续。');return;}
    operation=true;renderControls();
    try{
      const deviceId=el('meetingDevice').value;stream=await navigator.mediaDevices.getUserMedia({audio:{...(deviceId?{deviceId:{exact:deviceId}}:{}),echoCancellation:true,noiseSuppression:true}});
      const type=['audio/webm;codecs=opus','audio/webm','audio/ogg;codecs=opus'].find(type=>MediaRecorder.isTypeSupported?.(type));recorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);chunks=[];recordBytes=0;recordBookmarks=[];recordSeconds=0;recordStartedAt=Date.now();recordStopping=false;text('meetingBookmarkCount','');text('meetingRecordClock','00:00');
      recorder.addEventListener('dataavailable',event=>{if(event.data?.size){chunks.push(event.data);recordBytes+=event.data.size;if(recordBytes>120*1024*1024&&recorder.state!=='inactive'){showError('meetingRecordError','录音接近文件大小上限，已自动停止并保存。');stopRecording();}}});
      recorder.addEventListener('stop',finishRecording,{once:true});recorder.addEventListener('error',()=>{showError('meetingRecordError','录音设备出现异常，正在保留已录制的内容。');if(recorder.state!=='inactive')stopRecording();});
      for(const type of ['start','pause','resume','stop','error'])recorder.addEventListener(type,()=>publishRecordingState(type==='error'));
      recorder.start(1000);publishRecordingState();const Audio=window.AudioContext||window.webkitAudioContext;if(Audio){try{audioContext=new Audio();analyser=audioContext.createAnalyser();analyser.fftSize=256;audioContext.createMediaStreamSource(stream).connect(analyser);await audioContext.resume();}catch{analyser=null;}}
      await refreshDevices();startWave();
    }catch(error){await releaseMicrophone();recorder=null;recordStartedAt=null;showError('meetingRecordError',microphoneError(error));}
    finally{operation=false;renderControls();}
  }
  function pauseRecording(){if(!recording())return;if(recorder.state==='recording'){recordSeconds=elapsed();recordStartedAt=null;recorder.pause();stopWave();}else{recorder.resume();recordStartedAt=Date.now();startWave();}text('meetingRecordClock',duration(elapsed()));renderControls();}
  function stopRecording(){if(!recording()||recordStopping)return;recordSeconds=elapsed();recordStartedAt=null;recordStopping=true;recorder.stop();renderControls();}
  async function finishRecording(){
    const mimeType=recorder.mimeType||chunks[0]?.type||'audio/webm',blob=new Blob(chunks,{type:mimeType});recorder=null;chunks=[];await releaseMicrophone();
    localDraft={blob,mimeType,durationSeconds:recordSeconds,title:el('meetingRecordTitle').value.trim()||'会议录音 '+new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),template:el('meetingDefaultTemplate').value,language:el('meetingLanguage').value,bookmarks:recordBookmarks};recordStopping=false;
    if(!blob.size){localDraft=null;showError('meetingRecordError','没有录到可保存的音频，请检查麦克风输入。');renderControls();return;}
    await persistAudioDraft();renderControls();await saveAudioDraft();
  }
  async function saveAudioDraft(){
    if(!localDraft||operation)return;const draft=localDraft;if(draft.blob.size>MAX_AUDIO){showError('meetingRecordError','音频超过 128MB，请拆分文件后再导入。');return;}operation=true;showError('meetingRecordError','');renderControls();
    try{
      if(!draft.meetingId){const created=await action({action:'create',title:draft.title,durationSeconds:draft.durationSeconds||0,mimeType:draft.mimeType,template:draft.template,language:draft.language});draft.meetingId=created.meeting.id;await persistAudioDraft();}
      await request('/api/meetings/audio?'+new URLSearchParams({id:draft.meetingId}),{method:'POST',headers:{'Content-Type':draft.mimeType},body:draft.blob},120000);
      if(draft.bookmarks?.length)await action({action:'update',id:draft.meetingId,bookmarks:draft.bookmarks});
      localDraft=null;await localStore('delete','audio').catch(()=>{});selected=draft.meetingId;summaryKey='';detailKey='';await refresh();await loadDetail(selected);text('meetingStatus','录音已保存，可选择本机转写。');
    }catch(error){showError('meetingRecordError','音频尚未保存：'+error.message+(draftPersistent?'；本机草稿已保留，可继续保存。':'；音频仍在当前页面，请勿关闭或刷新，稍后继续保存。'));}
    finally{operation=false;renderControls();}
  }
  async function importFile(file){if(!file)return;if(file.size>MAX_AUDIO){showError('meetingRecordError','单个音频最大 128MB，请先拆分文件。');return;}if(localDraft||recording()||operation)return;const extension=file.name.split('.').at(-1).toLowerCase(),mimes={webm:'audio/webm',wav:'audio/wav',mp3:'audio/mpeg',m4a:'audio/mp4',mp4:'audio/mp4',ogg:'audio/ogg',opus:'audio/ogg',flac:'audio/flac',aac:'audio/aac',aif:'audio/aiff',aiff:'audio/aiff',wma:'audio/x-ms-wma'};if(!mimes[extension]){showError('meetingRecordError','支持 MP3 / WAV / M4A / MP4 / WebM / OGG / OPUS / FLAC / AAC / AIFF / WMA。');return;}localDraft={blob:file,mimeType:mimes[extension],durationSeconds:0,title:file.name.replace(/\.[^.]+$/,'').slice(0,160),template:el('meetingDefaultTemplate').value,language:el('meetingLanguage').value,bookmarks:[]};await persistAudioDraft();await saveAudioDraft();}
  el('meetingRecord').addEventListener('click',startRecording);el('meetingPause').addEventListener('click',pauseRecording);el('meetingStop').addEventListener('click',stopRecording);
  el('meetingDevicesRefresh').addEventListener('click',refreshDevices);el('meetingFile').addEventListener('change',event=>{const file=event.target.files?.[0];event.target.value='';importFile(file);});
  el('meetingBookmark').addEventListener('click',()=>{if(!recording())return;recordBookmarks.push({time:Math.floor(elapsed()),label:el('meetingBookmarkLabel').value.trim()||'重点 '+(recordBookmarks.length+1)});el('meetingBookmarkLabel').value='';text('meetingBookmarkCount','已标记 '+recordBookmarks.length+' 处');});
  el('meetingDraftSave').addEventListener('click',saveAudioDraft);el('meetingDraftDiscard').addEventListener('click',async()=>{if(!localDraft||!confirm('丢弃这份尚未保存的本机音频草稿？'))return;localDraft=null;await localStore('delete','audio').catch(()=>{});renderControls();});
  el('meetingNewText').addEventListener('click',async()=>{if(operation)return;operation=true;renderControls();try{const data=await action({action:'create',title:'文字记录 '+date(Date.now()),durationSeconds:0,mimeType:'',template:el('meetingDefaultTemplate').value,language:el('meetingLanguage').value});selected=data.meeting.id;summaryKey='';await refresh();await loadDetail(selected);setContentTab('transcript');el('meetingTranscript').focus();}catch(error){showError('meetingRecordError',error.message);}finally{operation=false;renderControls();}});
  el('meetingRefresh').addEventListener('click',()=>refresh({forceDetail:true}));el('meetingSearch').addEventListener('input',renderLibrary);el('meetingFilter').addEventListener('change',renderLibrary);
  el('meetingProcess').addEventListener('click',()=>perform('process'));el('meetingSave').addEventListener('click',saveEdits);el('meetingTranscribe').addEventListener('click',()=>perform('transcribe'));el('meetingSummarize').addEventListener('click',()=>perform('summarize'));el('meetingRetry').addEventListener('click',()=>perform('retry'));el('meetingCancel').addEventListener('click',()=>perform('cancel'));el('meetingEngineSetup').addEventListener('click',()=>perform('setup-engine'));
  el('meetingDelete').addEventListener('click',async()=>{if(!current||operation||!confirm('删除“'+current.title+'”及它在本机保存的音频和文字？'))return;const id=selected;operation=true;renderControls();try{await action({action:'delete',id});clearTimeout(editSaveTimers.get(id));editSaveTimers.delete(id);edits.delete(id);chosenActions.delete(id);await localStore('delete','edit:'+id).catch(()=>{});if(selected===id){el('meetingAudio').pause();el('meetingAudio').removeAttribute('src');selected='';current=null;detailKey='';summaryKey='';el('meetingDetail').hidden=true;el('meetingEmpty').hidden=false;}await refresh();}catch(error){showError('meetingDetailError',error.message);}finally{operation=false;renderControls();}});
  for(const [field,id]of [['title','meetingTitle'],['transcript','meetingTranscript'],['notes','meetingNotes'],['template','meetingTemplate']])el(id).addEventListener(field==='template'?'change':'input',()=>setDirty(field,el(id).value));
  for(const name of ['summary','transcript','notes','tasks','mindmap','speakers'])el('meeting'+name[0].toUpperCase()+name.slice(1)+'Tab').addEventListener('click',()=>setContentTab(name));
  root.querySelector('.meeting-content-tabs').addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const order=['summary','transcript','notes','tasks','mindmap','speakers'],index=event.key==='Home'?0:event.key==='End'?order.length-1:(order.indexOf(contentTab)+(event.key==='ArrowRight'?1:order.length-1))%order.length;setContentTab(order[index]);el('meeting'+order[index][0].toUpperCase()+order[index].slice(1)+'Tab').focus();});
  for(const id of ['meetingLanguage','meetingDefaultTemplate'])el(id).addEventListener('change',async()=>{try{await action({action:'settings',language:el('meetingLanguage').value,template:el('meetingDefaultTemplate').value});}catch(error){showError('meetingRecordError',error.message);}});
  function activate(){if(!visible()||Date.now()-lastActivated<150)return;lastActivated=Date.now();const pending=refresh();window.jefPageLoading?.initial('meetings',pending);refreshDevices();startWave();}
  window.addEventListener('jef:viewchange',event=>{if(event.detail?.view==='meetings')activate();else{clearTimeout(pollTimer);stopWave();}});
  window.addEventListener('jef:tabrefresh',event=>{if(event.detail?.view==='meetings'){const pending=refresh({forceDetail:true});event.detail.waitUntil?.(pending);refreshDevices();}});
  window.addEventListener('pulse:view',event=>{if(event.detail==='meetings')activate();});
  document.addEventListener('visibilitychange',()=>{if(visible())activate();else{clearTimeout(pollTimer);stopWave();}});
  navigator.mediaDevices?.addEventListener?.('devicechange',()=>{if(visible()&&!recording())refreshDevices();});
  window.addEventListener('beforeunload',event=>{if(recording()||recordStopping||localDraft||[...edits.values()].some(d=>d.dirty.size)){event.preventDefault();event.returnValue='';}});
  (async()=>{try{const saved=await localStore('get','audio');if(saved?.blob instanceof Blob){localDraft=saved;draftPersistent=true;}}catch{}finally{restoring=false;renderControls();if(visible())activate();}})();
  renderControls();setContentTab('summary');
})();
