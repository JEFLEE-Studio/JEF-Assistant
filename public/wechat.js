(() => {
  const open = document.getElementById('wechatOpen');
  const dialog = document.getElementById('wechatDialog');
  const view = document.getElementById('wechatView');
  const root = document.getElementById('wechatRoot');
  if (!root || !view && !dialog) return;

  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (text, className, action) => {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  };
  const formatTime = value => {
    if (!value) return '尚无记录';
    const numeric = Number(value);
    const date = new Date(Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', {timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'}) : '时间待核对';
  };
  const count = value => Number.isFinite(Number(value)) && value !== null && value !== undefined
    ? new Intl.NumberFormat('zh-CN').format(Math.max(0, Math.trunc(Number(value)))) : '—';
  const isAutomaticBudgetNotice = value => typeof value === 'string' && /^(今日分析次数已达设定上限|后台自动分析次数已达(?:设定)?上限)/.test(value);

  let state = null;
  let draft = {enabled:false, selected:[], historyDays:90, selfNames:[]};
  let dirty = false;
  let busy = false;
  let loading = false;
  let snapshotRequest = null;
  let tabRefreshRequest = null;
  let tabRefreshPending = false;
  let sessionsFingerprint = '';
  let requestGeneration = 0;
  let modelDirty = false;
  let coverageFingerprint = '';
  let candidatePage = 1;
  let candidatePages = 1;
  let statisticsCandidates = [];
  let statisticsError = '';
  let updateSubmitting = false;
  let submittedUpdateAction = '';
  let updateError = '';
  let updateReadError = '';
  let lastManualFinishedAt = null;
  const updateWidgets = [];
  const CANDIDATE_PAGE_SIZE = 36;
  const MAX_SELECTED = 500;
  const selectionLimitMessage = '最多关注 500 个好友或群组。请先取消一个已勾选对象，再添加新的会话。';

  const heading = node('header', 'wechat-heading');
  const headingText = node('div');
  const title = node('h1', 'panel-page-title', '消息，有迹可循。');
  title.id = 'wechatManagementTitle';
  headingText.append(title);
  const headingActions = node('div', 'wechat-heading-actions');
  heading.append(headingText, headingActions);
  if (dialog) {
    const close = button('×', 'close-button', () => dialog.close());
    close.setAttribute('aria-label', '关闭微信管理');
    heading.append(close);
    dialog.setAttribute('aria-labelledby', title.id);
  }

  const status = node('section', 'wechat-status');
  status.setAttribute('aria-label', '微信接入状态');
  const statusTop = node('div', 'wechat-status-top');
  const statusName = node('strong', '', '正在核对读取服务');
  const statusTag = node('span', 'wechat-status-tag', '等待核对');
  const statusDetail = node('p', 'wechat-status-detail');
  const statusMeta = node('p', 'wechat-status-meta');
  statusTop.append(statusName, statusTag, statusMeta);
  status.append(statusTop, statusDetail);
  const setupGuide = node('p', 'wechat-setup-guide', '先双击项目目录中的“微信首次连接.cmd”，按提示完成一次初始化，再刷新名单。');

  const notice = node('p', 'wechat-notice');
  notice.setAttribute('role', 'status');
  const runtimeDetails = node('details', 'wechat-runtime-details');
  runtimeDetails.append(node('summary', '', '同步方式与分析用量说明'), notice);
  const error = node('p', 'wechat-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;

  const layout = node('div', 'wechat-workspace');
  const sessionsPanel = node('section', 'wechat-panel wechat-sessions-panel');
  const sessionsHeading = node('div', 'wechat-panel-heading');
  const sessionsTitle = node('h3', '', '添加关注');
  const candidateCount = node('span', 'wechat-list-count');
  sessionsHeading.append(sessionsTitle, candidateCount);
  const selectedCount = node('span', 'wechat-selection-count', '已选 0 个');
  const addSession = button('刷新名单', 'mode-button wechat-add-session', () => addSessions());
  addSession.title = '在微信中新加好友或群聊后，刷新这里的名单，再勾选加入关注。';
  const filters = node('div', 'wechat-list-toolbar');
  const searchLabel = node('label', 'wechat-search-label');
  searchLabel.append(node('span', 'sr-only', '搜索好友或群组'));
  const search = node('input');
  search.type = 'search';
  search.placeholder = '搜索尚未关注的好友或群聊';
  search.maxLength = 120;
  search.autocomplete = 'off';
  searchLabel.append(search);
  const type = node('select');
  type.setAttribute('aria-label', '筛选会话类型');
  for (const [value, text] of [['all','全部类型'], ['private','好友'], ['group','群组']]) {
    const option = node('option', '', text);
    option.value = value;
    type.append(option);
  }
  const sort = node('select');
  sort.setAttribute('aria-label', '待选会话排序');
  for (const [value, text] of [['recent','最近聊天'], ['messages','总消息数最多'], ['frequency','近30天频率'], ['name','名称 A–Z'], ['type','群组优先']]) {
    const option = node('option', '', text);option.value = value;sort.append(option);
  }
  sort.title = '总消息数与近30天频率使用本机真实统计；尚未统计的会话排在后面。频率为最近30个自然日（含今天）的消息数 ÷ 30。';
  const statisticsButton = button('统计下一批', 'mode-button wechat-statistics-button', () => requestStatistics());
  statisticsButton.title = '按当前搜索和类型筛选，每次最多统计12个会话；跳过6小时内的有效统计，可连续点击推进名单。只读取数量与日期汇总，不读取聊天正文、不调用模型。';
  filters.append(searchLabel, type, sort, statisticsButton, addSession);
  const sessionList = node('div', 'wechat-session-list wechat-candidate-list');
  sessionList.setAttribute('aria-label', '尚未关注的微信会话，勾选加入下方名单');
  const listFooter = node('p', 'wechat-help');
  const pagePrevious = button('上一页', 'text-button', () => {candidatePage--;renderSessions(true);sessionList.scrollTop = 0;});
  const pageNext = button('下一页', 'text-button', () => {candidatePage++;renderSessions(true);sessionList.scrollTop = 0;});
  const statisticsStatus = node('span', 'wechat-statistics-status');statisticsStatus.setAttribute('role','status');
  const pageControls = node('div', 'wechat-page-controls');pageControls.append(listFooter, statisticsStatus, pagePrevious, pageNext);
  sessionsPanel.append(sessionsHeading, filters, sessionList, pageControls);
  const selectedPanel = node('section', 'wechat-panel wechat-selected-panel');
  const selectedHeading = node('div', 'wechat-panel-heading');
  selectedHeading.append(node('h3', '', '关注名单'), selectedCount);
  const selectedSearch = node('input');selectedSearch.type = 'search';selectedSearch.placeholder = '搜索已选好友或群聊';selectedSearch.maxLength = 120;selectedSearch.autocomplete = 'off';selectedSearch.setAttribute('aria-label', '搜索关注名单');
  const selectedToolbar = node('div', 'wechat-list-toolbar wechat-selected-tools');
  const selectedHelp = node('p', 'wechat-help', '取消勾选可移回待选区；保存后生效。');
  selectedToolbar.append(selectedSearch, selectedHelp);
  const selectedList = node('div', 'wechat-session-list wechat-selected-list');selectedList.setAttribute('aria-label', '关注名单，取消勾选移回待选区');
  selectedPanel.append(selectedHeading, selectedToolbar, selectedList);
  layout.append(sessionsPanel, selectedPanel);
  const selectionSaveBar = node('div', 'wechat-selection-save');
  const selectionSummary = node('p', 'wechat-selection-summary');
  selectionSummary.setAttribute('role', 'status');
  const selectionError = node('p', 'wechat-inline-error');
  selectionError.setAttribute('role', 'alert');
  selectionError.hidden = true;
  const selectionSuccess = node('p', 'wechat-inline-success');
  selectionSuccess.setAttribute('role', 'status');
  selectionSuccess.hidden = true;
  const quickSave = button('保存关注范围', 'primary-button', () => perform('settings', settingsInput(state?.settings?.enabled === true), 'selection'));
  selectionSaveBar.append(selectionSummary, quickSave, selectionError, selectionSuccess);
  const settingsPanel = node('section', 'wechat-panel wechat-settings-panel');
  settingsPanel.id = 'wechatSettingsPanel';settingsPanel.hidden = true;
  const settingsHeading = node('div', 'wechat-panel-heading');
  const settingsToggle = button('设置与模型', 'mode-button', () => {settingsPanel.hidden = !settingsPanel.hidden;settingsToggle.setAttribute('aria-expanded', String(!settingsPanel.hidden));});
  settingsToggle.setAttribute('aria-controls', settingsPanel.id);settingsToggle.setAttribute('aria-expanded', 'false');
  settingsHeading.append(node('h3', '', '跟进设置与分析模型'), button('收起', 'text-button', () => {settingsPanel.hidden = true;settingsToggle.setAttribute('aria-expanded', 'false');settingsToggle.focus();}));
  settingsPanel.append(settingsHeading);
  const historyLabel = node('label', 'wechat-field');
  historyLabel.append(node('span', '', '首次读取的历史范围'));
  const historyDays = node('select');
  for (const days of [30, 90, 365]) {
    const option = node('option', '', '最近 ' + days + ' 天');
    option.value = String(days);
    historyDays.append(option);
  }
  historyDays.value = '90';
  historyLabel.append(historyDays, node('small', '', '历史覆盖以电脑上实际可读的记录为准。'));

  const namesLabel = node('label', 'wechat-field');
  namesLabel.append(node('span', '', '别人对你的称呼'));
  const selfNames = node('input');
  selfNames.type = 'text';
  selfNames.maxLength = 500;
  selfNames.placeholder = '例如：Jef，杰夫，小李';
  selfNames.autocomplete = 'off';
  namesLabel.append(selfNames, node('small', '', '多个称呼用逗号分隔，辅助识别群里与你有关的安排。'));

  const modelNote = node('div', 'wechat-model-note');
  const modelTitle = node('strong');
  const modelDetail = node('p');
  modelNote.append(modelTitle, modelDetail);
  const modelSettings = node('details', 'wechat-model-settings');
  const modelSummary = node('summary', '', '配置 CoolStart 分析模型');
  const modelForm = node('form', 'wechat-model-form');
  const modelNameLabel = node('label', 'wechat-field');
  modelNameLabel.append(node('span', '', '模型名称'));
  const modelName = node('input');
  modelName.type = 'text';
  modelName.required = true;
  modelName.maxLength = 200;
  modelName.autocomplete = 'off';
  modelName.placeholder = '填写 CoolStart 中可调用的模型名称';
  modelNameLabel.append(modelName);
  const modelKeyLabel = node('label', 'wechat-field');
  modelKeyLabel.append(node('span', '', '模型调用 API Key'));
  const modelKey = node('input');
  modelKey.type = 'password';
  modelKey.autocomplete = 'off';
  modelKey.maxLength = 4096;
  modelKey.placeholder = '在本机填写模型调用密钥';
  const keyHint = node('small');
  modelKeyLabel.append(modelKey, keyHint);
  const dailyLimitLabel = node('label', 'wechat-field');
  dailyLimitLabel.append(node('span', '', '后台自动分析上限（次/天）'));
  const dailyLimit = node('input');
  dailyLimit.type = 'number';
  dailyLimit.required = true;
  dailyLimit.min = '1';
  dailyLimit.max = '500';
  dailyLimit.step = '1';
  dailyLimit.inputMode = 'numeric';
  dailyLimit.value = '60';
  dailyLimitLabel.append(dailyLimit, node('small', '', '可设 1～500 次，默认 60 次。仅限制后台自动分析；达到上限仍同步消息，手动“更新待办”和“立即分析”可继续。每次手动最多分析 3 批，费用按实际调用计。'));
  const modelSave = node('button', 'mode-button', '保存分析配置');
  modelSave.type = 'submit';
  const modelForget = button('清除模型与密钥', 'wechat-forget-model', () => perform('forgetModel'));
  const modelActions = node('div', 'wechat-model-actions');
  modelActions.append(modelSave, modelForget);
  modelForm.append(modelNameLabel, modelKeyLabel, dailyLimitLabel,
    node('p', 'wechat-help', '启用跟进后，会把所选会话中分析所需的文字上下文发送到 CoolStart。保存配置本身不会开始读取或分析。'), modelActions);
  modelSettings.append(modelSummary, modelForm);
  const save = button('保存关注范围', 'primary-button', () => perform('settings', settingsInput(state?.settings?.enabled === true), 'settings'));
  const monitor = button('保存并开启跟进', 'mode-button wechat-monitor-button', () => {
    if (state?.settings?.enabled) perform('pause', {}, 'settings');
    else perform('settings', settingsInput(true), 'settings');
  });
  const sync = button('更新待办', 'mode-button wechat-update-primary', () => manualUpdate(true));
  const syncOnly = button('仅同步 · 0 Token', 'mode-button', () => manualUpdate(false));
  sync.title = '先增量同步已保存关注的好友和群组，再分析未处理的新消息；每次最多3批，不受后台自动分析上限限制。没有待分析新消息时不调用模型。';
  syncOnly.title = '本次只从本机增量同步已关注会话，不调用模型；已开启的自动分析设置保持不变。';
  monitor.title = '要按需分析，可暂停后台跟进后使用“更新待办”；手动更新只运行本次，不会重新开启自动跟进。';
  const manualSyncNote = node('p', 'wechat-help');
  const dirtyNote = node('p', 'wechat-help');
  const settingsError = node('p', 'wechat-inline-error');
  settingsError.setAttribute('role', 'alert');
  settingsError.hidden = true;
  const settingsSuccess = node('p', 'wechat-inline-success');
  settingsSuccess.setAttribute('role', 'status');
  settingsSuccess.hidden = true;
  const settingsActions = node('div', 'wechat-settings-actions');
  settingsActions.append(save, manualSyncNote, settingsError, settingsSuccess, dirtyNote);
  settingsPanel.append(historyLabel, namesLabel, modelNote, modelSettings, settingsActions);
  headingActions.append(sync, syncOnly, monitor, settingsToggle);

  const coveragePanel = node('details', 'wechat-panel wechat-coverage-panel');
  const coverageHeading = node('summary', 'wechat-panel-heading');
  const coverageSummary = node('span', 'wechat-help');
  coverageHeading.append(node('span', 'wechat-coverage-title', '实际同步范围'), coverageSummary);
  const coverage = node('div', 'wechat-coverage');
  coveragePanel.append(coverageHeading, coverage);
  const footerDetails = node('div', 'wechat-footer-details');footerDetails.append(coveragePanel, runtimeDetails);
  root.replaceChildren(heading, status, setupGuide, error, layout, selectionSaveBar, footerDetails, settingsPanel);

  function mountUpdateWidget(parent, compact = false) {
    const box = node('section', 'wechat-update-box' + (compact ? ' wechat-update-compact' : ''));
    box.setAttribute('aria-label', '微信数据更新');
    const actions = node('div', 'wechat-update-controls');
    const update = button('更新待办', 'mode-button wechat-update-primary', () => manualUpdate(true));
    const only = button('仅同步 · 0 Token', 'mode-button', () => manualUpdate(false));
    const analyze = button('立即分析', 'mode-button wechat-analyze-now', () => manualAnalyze());
    update.title = sync.title;only.title = syncOnly.title;
    analyze.title = '仅分析本机已同步、尚未处理的新消息，最多3批；不会重新读取微信，不受后台自动分析上限限制，费用按实际模型调用计。';
    actions.append(update, only, analyze);
    const summary = node('p', 'wechat-update-summary', '正在核对消息同步状态');
    const costNote = node('p', 'wechat-update-cost', '手动每次最多 3 批 · 自动上限与手动分析分开');
    const result = node('p', 'wechat-update-result');result.setAttribute('role','status');result.hidden = true;
    box.append(actions, summary, result, costNote);parent.append(box);
    updateWidgets.push({box, update, analyze, only, summary, result});
    return box;
  }
  const officeCard = document.getElementById('wechatTodoList')?.closest('.task-source-card');
  if (officeCard) {
    const widget = mountUpdateWidget(officeCard, true);widget.id = 'officeWechatUpdate';
    document.getElementById('wechatTodoList').before(widget);
  }
  const managementSummary = node('p', 'wechat-update-summary');
  const managementResult = node('p', 'wechat-update-result');managementResult.setAttribute('role','status');managementResult.hidden = true;
  const managementAnalyze = button('立即分析', 'mode-button wechat-analyze-now', () => manualAnalyze());
  managementAnalyze.title = '仅分析本机已同步、尚未处理的新消息，最多3批；不会重新读取微信，不受后台自动分析上限限制，费用按实际模型调用计。';
  const managementActions = node('div','wechat-update-controls');managementActions.append(managementAnalyze);
  const managementUpdate = node('div','wechat-update-monitor');managementUpdate.append(managementSummary,managementActions,managementResult);status.append(managementUpdate);
  updateWidgets.push({box:managementUpdate,update:sync,analyze:managementAnalyze,only:syncOnly,summary:managementSummary,result:managementResult});

  function renderUpdateStatus() {
    const info = state?.monitor || {},manual = info.manual || {},saved = state?.settings?.selected?.length || 0;
    const pending = Number.isInteger(info.pendingLiveMessages) ? count(info.pendingLiveMessages) : '待核对';
    const used = Number.isInteger(info.budgetUsed) ? count(info.budgetUsed) : '待核对';
    const limit = Number.isInteger(info.budgetLimit) ? count(info.budgetLimit) : count(state?.model?.dailyLimit);
    const ready = sourceReady() && saved > 0;
    const updating = updateSubmitting || manual.running === true,locked = updating || busy || loading;
    window.jefPageLoading?.report(['office','wechat'],'wechat-sync',{busy:updating||tabRefreshPending||!!tabRefreshRequest,text:manual.stage==='analyzing'?'正在分析微信新消息与待办':updateSubmitting?'正在提交微信更新请求':'正在同步关注的微信会话'});
    const analysisOnly = manual.mode === 'analyze' || updateSubmitting && submittedUpdateAction === 'manualAnalyze';
    const automaticLimitReached = info.automaticLimitReached === true || Number.isInteger(info.budgetUsed) && Number.isInteger(info.budgetLimit) && info.budgetUsed >= info.budgetLimit;
    const retryAt = Number(info.analysisRetryAt),retrying = Number.isFinite(retryAt) && retryAt > Date.now();
    const retryText = retrying ? '模型服务暂时退避，' + formatTime(retryAt) + ' 后可重试；已同步消息与分析进度保留。' : '';
    const hasPending = !Number.isInteger(info.pendingLiveMessages) || info.pendingLiveMessages > 0;
    const remaining = Number.isInteger(manual.remainingMessages) ? manual.remainingMessages : info.pendingLiveMessages;
    const resultText = updateError || updateReadError || (manual.running ?
      (manual.stage === 'analyzing' ? '正在分析新消息 · 已分析 ' + count(manual.analyzedMessages || 0) + ' 条' : '正在增量同步 ' + count(manual.completed || 0) + ' / ' + count(manual.total || saved) + ' 个关注会话') :
      manual.finishedAt ? ((manual.error ? (analysisOnly ? '本次分析未完成。' : '已检查 ' + count(manual.completed || 0) + '/' + count(manual.total || saved) + ' 个会话。') + manual.error :
        analysisOnly ? '本次分析结束 · 已分析 ' + count(manual.analyzedMessages || 0) + ' 条 · 使用 ' + count(manual.analysisBatches || 0) + ' 批 · 新增 ' + count(manual.createdTasks || 0) + ' 项待办' :
        '本次更新结束 · 新增 ' + count(manual.newMessages || 0) + ' 条消息' + (manual.analyze ? ' · 分析 ' + count(manual.analysisBatches || 0) + ' 批 · 新增 ' + count(manual.createdTasks || 0) + ' 项待办' : ' · 本次未调用模型')) +
        (manual.analyze && remaining > 0 ? '；仍有 ' + count(remaining) + ' 条新消息待分析，可点击“立即分析”继续。' : '') + (manual.notice ? ' ' + manual.notice : '')) : '');
    for (const widget of updateWidgets) {
      widget.update.disabled = locked || !ready || !state?.model?.configured;
      widget.only.disabled = locked || !ready;
      widget.analyze.disabled = locked || !saved || !state?.model?.configured || !hasPending || retrying;
      widget.update.textContent = updating && !analysisOnly ? (manual.stage === 'analyzing' ? '正在分析…' : '正在更新…') : '更新待办';
      widget.analyze.textContent = updating && analysisOnly ? '正在分析…' : '立即分析';
      widget.analyze.title = retryText || (!state?.model?.configured ? '请先配置分析模型。' : !saved ? '请先保存需要关注的好友或群组。' : !hasPending ? '当前没有已同步、尚未分析的新消息。可点击“更新待办”先检查最新消息。' : '只分析本机已同步的新消息，最多3批，不重新读取微信；不受后台自动分析上限限制，按实际模型调用计费。');
      widget.box.setAttribute('aria-busy',String(locked));
      widget.box.dataset.error = String(!!updateError || !!updateReadError || !!manual.error);
      const synced = info.lastSyncedAt ? new Date(info.lastSyncedAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}) : '未同步';
      widget.summary.textContent = !state ? '正在核对消息同步状态' : !saved ? '先到微信管理保存需要关注的好友或群组。' :
        '同步 ' + synced + ' · 新消息待分析 ' + pending + ' · 后台自动 ' + used + '/' + limit + ' 次' + (automaticLimitReached ? '（已达上限，仍可手动分析）' : '');
      widget.summary.title = '最近成功同步：' + formatTime(info.lastSyncedAt) + '。只更新已保存的 ' + saved + ' 个好友或群组，不刷新全部联系人名单。历史背景待分析 ' + count(info.pendingHistoryMessages) + ' 条；最近分析 ' + formatTime(info.lastAnalyzedAt) + '。后台自动分析上限 ' + limit + ' 次/天；手动不受此上限约束，每次最多3批，按实际模型调用计费。立即分析只处理已同步的新消息；更新待办先同步再分析。仅同步本次不调用模型，后台设置保持不变。';
      widget.result.textContent = updateSubmitting && !manual.running ? (submittedUpdateAction === 'manualAnalyze' ? '正在提交分析请求…' : '正在提交更新请求…') : [resultText,retryText].filter(Boolean).join(' ');
      widget.result.hidden = !widget.result.textContent;
    }
    if (manual.finishedAt && manual.finishedAt !== lastManualFinishedAt) {
      const previous = lastManualFinishedAt;lastManualFinishedAt = manual.finishedAt;
      if (previous !== null || manual.running === false) window.dispatchEvent(new CustomEvent('jef:officeChanged',{detail:{force:true}}));
    }
  }

  async function manualUpdate(analyze) {
    return submitManualAction('manualUpdate',{analyze});
  }

  async function manualAnalyze() {
    return submitManualAction('manualAnalyze');
  }

  async function submitManualAction(action, values = {}) {
    if (updateSubmitting || busy || loading || state?.monitor?.manual?.running) return;
    ++requestGeneration;updateSubmitting = true;submittedUpdateAction = action;updateError = '';updateReadError = '';renderUpdateStatus();
    try {
      const response = await fetch('/api/wechat/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...values}),signal:AbortSignal.timeout(20000)});
      const data = await response.json();if (!response.ok) throw new Error(data.error || '请求暂时无法提交');
      render(data);
    } catch (failure) {
      updateError = failure.name === 'TimeoutError' ? '请求等待超时。请稍后核对本次进度，避免重复提交。' : failure.message || '暂时无法更新微信数据';
    } finally {updateSubmitting = false;submittedUpdateAction = '';renderUpdateStatus();readSnapshot();flushTabRefresh();}
  }

  function refreshTabData() {
    if (tabRefreshRequest) return tabRefreshRequest;
    tabRefreshPending = true;renderUpdateStatus();
    return flushTabRefresh();
  }

  function flushTabRefresh() {
    if (!tabRefreshPending || tabRefreshRequest || busy || updateSubmitting || !isVisible()) return tabRefreshRequest;
    tabRefreshPending = false;
    tabRefreshRequest = Promise.resolve().then(async () => {
      const refreshed = await readSnapshot({initial:!state});
      if (!refreshed || !isVisible() || !sourceReady() || !state?.settings?.selected?.length || state?.monitor?.manual?.running) return;
      await manualUpdate(state.model?.configured === true);
    }).finally(() => {tabRefreshRequest = null;renderUpdateStatus();});
    return tabRefreshRequest;
  }

  function settingsInput(enabled) {
    return {
      enabled,
      selected:[...draft.selected],
      historyDays:Number(historyDays.value),
      selfNames:selfNames.value.split(/[,，、;；\n]+/).map(value => value.trim()).filter(Boolean)
    };
  }

  function adoptSettings(settings = {}) {
    draft = {
      enabled:settings.enabled === true,
      selected:Array.isArray(settings.selected) ? [...new Set(settings.selected.filter(id => typeof id === 'string'))] : [],
      historyDays:[30,90,365].includes(Number(settings.historyDays)) ? Number(settings.historyDays) : 90,
      selfNames:Array.isArray(settings.selfNames) ? settings.selfNames.filter(name => typeof name === 'string') : []
    };
    historyDays.value = String(draft.historyDays);
    selfNames.value = draft.selfNames.join('，');
    dirty = false;
  }

  function sourceReady() {
    return state?.source?.available === true && state.source.initialized === true;
  }

  function settingsDiffer() {
    if (!state) return false;
    const current = settingsInput(state.settings?.enabled === true);
    const saved = state.settings || {};
    const names = values => [...new Set(Array.isArray(values) ? values : [])].sort();
    return JSON.stringify(names(current.selected)) !== JSON.stringify(names(saved.selected)) ||
      current.historyDays !== Number(saved.historyDays || 90) ||
      JSON.stringify(names(current.selfNames)) !== JSON.stringify(names(saved.selfNames));
  }

  function markDirty() {
    dirty = settingsDiffer();
    if (dirty) {selectionSuccess.hidden = true; settingsSuccess.hidden = true;}
    controls();
  }

  function controls() {
    const savedCount = state?.settings?.selected?.length || 0;
    selectedCount.textContent = (dirty ? '待保存 ' : '已保存 ') + draft.selected.length + ' / ' + MAX_SELECTED;
    selectedCount.dataset.limit = String(draft.selected.length >= MAX_SELECTED);
    selectionSaveBar.dataset.dirty = String(dirty);
    selectionSummary.textContent = !state ? '正在核对已保存的关注范围。' : dirty ?
      '当前勾选尚未保存。后台仍使用上次保存的 ' + savedCount + ' 个会话。' :
      savedCount ? '已保存 ' + savedCount + ' 个关注对象。' + (state.settings?.enabled ? '后台按此范围跟进。' : '后台当前暂停。') :
      '勾选后请保存才会生效。最多关注 500 个好友或群组。';
    quickSave.textContent = dirty ? '保存已选 ' + draft.selected.length + ' 个' : '关注范围已保存';
    root.setAttribute('aria-busy', String(busy || loading || state?.monitor?.manual?.running));
    const locked = busy || loading || state?.monitor?.manual?.running === true;
    historyDays.disabled = locked;
    selfNames.disabled = locked;
    modelName.disabled = locked;
    modelKey.disabled = locked;
    dailyLimit.disabled = locked;
    modelSave.disabled = locked || !modelName.value.trim();
    modelForget.disabled = locked || !state?.model?.hasSavedKey && !state?.model?.configured && !state?.model?.model;
    for (const checkbox of [...sessionList.querySelectorAll('input[type=checkbox]'), ...selectedList.querySelectorAll('input[type=checkbox]')]) {
      checkbox.disabled = locked;
      checkbox.title = !checkbox.checked && draft.selected.length >= MAX_SELECTED ? selectionLimitMessage : '';
    }
    addSession.disabled = locked || state?.source?.available !== true;
    pagePrevious.disabled = locked || candidatePage <= 1;
    pageNext.disabled = locked || candidatePage >= candidatePages;
    quickSave.disabled = locked || !state || !dirty;
    save.disabled = locked || !state;
    monitor.textContent = state?.settings?.enabled ? '暂停后台跟进' : '保存并开启跟进';
    monitor.disabled = locked || !state || (!state.settings?.enabled && (!sourceReady() || !draft.selected.length));
    renderUpdateStatus();
    const statistics = state?.statistics || {},remaining = statisticsCandidates.filter(item => !item.statistics || item.statistics.stale).length;
    statisticsButton.textContent = statistics.running ? '停止统计' : '统计下一批';
    statisticsButton.disabled = locked || !sourceReady() || !statistics.running && !remaining;
    statisticsStatus.dataset.error = String(!!statisticsError || !!statistics.error);
    statisticsStatus.textContent = statisticsError || statistics.error || (statistics.running ? '统计中 ' + ((statistics.completed || 0) + (statistics.failed || 0)) + ' / ' + statistics.total : statistics.stopped ? '统计已停止 · 已完成数据保留' : statistics.total ? '本批已完成 ' + (statistics.completed || 0) + ' 个 · 缓存6小时' : '按需统计 · 缓存6小时');
    statisticsStatus.title = statisticsStatus.textContent + '。当前筛选还有 ' + remaining + ' 个会话待统计；频率统计含今天在内最近30个自然日，单位条/天。';
    manualSyncNote.hidden = false;
    manualSyncNote.textContent = '“更新待办”先同步已保存的关注会话，再分析新消息；“立即分析”只处理已同步的新消息。手动每次最多3批，不受后台自动分析上限限制，无待分析消息不调用模型。“仅同步”本次不调用模型；手动操作不会重新开启后台跟进，未保存的勾选不参与本次更新。';
    dirtyNote.textContent = dirty ? '当前变动尚未保存。保存后后台才使用新的关注范围。' : '上方添加关注，下方管理已选；刷新名单可找到新加入微信的会话。';
  }

  function renderSessions(force = false) {
    const sessions = Array.isArray(state?.sessions) ? state.sessions : [];
    const query = search.value.trim().toLocaleLowerCase('zh-CN');
    const selectedQuery = selectedSearch.value.trim().toLocaleLowerCase('zh-CN');
    const selected = new Set(draft.selected);
    const saved = new Set(state?.settings?.selected || []);
    const fingerprint = JSON.stringify([sessions, query, selectedQuery, type.value, sort.value, draft.selected, state?.settings?.selected, candidatePage]);
    if (!force && sessionsFingerprint === fingerprint) return;
    sessionsFingerprint = fingerprint;
    const byName = (a,b) => String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-CN', {numeric:true,sensitivity:'base'});
    const byRecent = (a,b) => (Number.isFinite(b.lastMessageAt) ? b.lastMessageAt : -Infinity) - (Number.isFinite(a.lastMessageAt) ? a.lastMessageAt : -Infinity) || byName(a,b);
    const statisticValue = item => sort.value === 'frequency' ? item.statistics?.frequencyPerDay : item.statistics?.messageCount ?? item.messageCount;
    const byStatistics = (a,b) => (Number.isFinite(statisticValue(b)) ? statisticValue(b) : -Infinity) - (Number.isFinite(statisticValue(a)) ? statisticValue(a) : -Infinity) || byRecent(a,b);
    const compare = sort.value === 'name' ? byName : sort.value === 'type' ? (a,b) => Number(b.type === 'group') - Number(a.type === 'group') || byRecent(a,b) : ['messages','frequency'].includes(sort.value) ? byStatistics : byRecent;
    const candidates = sessions.filter(item => item && typeof item.id === 'string' && !selected.has(item.id) &&
      (type.value === 'all' || type.value === item.type) && (!query || String(item.name || item.id).toLocaleLowerCase('zh-CN').includes(query))).sort(compare);
    statisticsCandidates = candidates;
    candidatePages = Math.max(1, Math.ceil(candidates.length / CANDIDATE_PAGE_SIZE));
    candidatePage = Math.max(1, Math.min(candidatePages, candidatePage));
    const firstIndex = (candidatePage - 1) * CANDIDATE_PAGE_SIZE;
    const visible = candidates.slice(firstIndex, firstIndex + CANDIDATE_PAGE_SIZE);
    const oldCandidateScroll = sessionList.scrollTop, oldSelectedScroll = selectedList.scrollTop;
    sessionList.replaceChildren();selectedList.replaceChildren();
    const addEmpty = (target, title, note) => {
      const empty = node('div', 'wechat-empty');
      empty.append(node('strong', '', title), node('span', '', note));target.append(empty);
    };
    if (!visible.length) addEmpty(sessionList, sessions.length ? '没有匹配的待选会话' : '会话名单尚未读取', sessions.length ? '更换搜索或类型筛选；已关注对象在下方。' : '完成初始化后，点击刷新名单。');
    const makeRow = (item, following) => {
      const row = node('label', 'wechat-session' + (following ? ' selected' : ''));
      const check = node('input');
      check.type = 'checkbox';
      check.value = item.id;
      check.checked = following;
      check.setAttribute('aria-label', (following ? '取消关注：' : '添加关注：') + (item.name || item.id));
      check.addEventListener('change', () => {
        const next = new Set(draft.selected);
        if (check.checked && !next.has(item.id) && next.size >= MAX_SELECTED) {
          check.checked = false;
          showError(selectionLimitMessage);
          showNearbyError(selectionLimitMessage, 'selection');
          controls();
          return;
        }
        if (check.checked) next.add(item.id); else next.delete(item.id);
        draft.selected = [...next];
        if (error.textContent === selectionLimitMessage) error.hidden = true;
        if (selectionError.textContent === selectionLimitMessage) selectionError.hidden = true;
        markDirty();
        renderSessions(true);
      });
      const body = node('div', 'wechat-session-body');
      const nameLine = node('div', 'wechat-session-name');
      const name = node('strong', '', item.name || item.id);name.title = item.name || item.id;
      nameLine.append(name, node('span', 'wechat-type', item.type === 'group' ? '群' : '好友'));
      const knownCount = Number.isFinite(item.messageCount) && item.messageCount >= 0;
      const statisticLabel = sort.value === 'frequency' ? (Number.isFinite(item.statistics?.frequencyPerDay) ? item.statistics.frequencyPerDay.toFixed(1) + ' 条/天' : '频率待统计') : knownCount ? count(item.messageCount) + ' 条' : '总数待统计';
      const meta = statisticLabel + (item.statistics?.stale ? '（待更新）' : '') + ' · ' + (item.lastMessageAt ? formatTime(item.lastMessageAt) : '最近聊天待核对');
      const metaNode = node('span', 'wechat-session-meta', meta);metaNode.title = meta + (item.statistics?.checkedAt ? '；统计于 ' + formatTime(item.statistics.checkedAt) + '，频率范围 ' + item.statistics.windowStart + ' 至 ' + item.statistics.windowEnd : '；点击“统计下一批”补齐当前筛选名单的真实统计');
      body.append(nameLine, metaNode);
      if (following && !saved.has(item.id)) body.append(node('span', 'wechat-session-pending', '新增 · 待保存'));
      else if (!following && saved.has(item.id)) body.append(node('span', 'wechat-session-pending', '移除 · 待保存'));
      else if (item.missingFromLatest) body.append(node('span', 'wechat-session-missing', '名单暂未返回 · 保留关注'));
      row.append(check, body);
      return row;
    };
    for (const item of visible) sessionList.append(makeRow(item, false));
    const byId = new Map(sessions.map(item => [item.id, item]));
    const coverageById = new Map((state?.coverage || []).map(item => [item.sessionId, item]));
    const following = draft.selected.map(id => byId.get(id) || {id,name:coverageById.get(id)?.name || id,type:id.endsWith('@chatroom') ? 'group' : 'private',missingFromLatest:true})
      .filter(item => !selectedQuery || String(item.name || item.id).toLocaleLowerCase('zh-CN').includes(selectedQuery))
      .sort((a,b) => Number(saved.has(a.id)) - Number(saved.has(b.id)) || byRecent(a,b));
    if (!following.length) addEmpty(selectedList, draft.selected.length ? '没有匹配的已选会话' : '关注名单还是空的', draft.selected.length ? '更换下方搜索词。' : '在上方勾选好友或群聊，即会出现在这里。');
    for (const item of following) selectedList.append(makeRow(item, true));
    candidateCount.textContent = candidates.length + ' 个待选';
    listFooter.textContent = candidates.length ? '显示 ' + (firstIndex + 1) + '–' + (firstIndex + visible.length) + ' / ' + candidates.length + ' · 第 ' + candidatePage + ' / ' + candidatePages + ' 页' : '已关注对象不会重复显示在待选区';
    selectedHelp.textContent = selectedQuery ? '匹配 ' + following.length + ' / ' + draft.selected.length + ' 个 · 取消勾选可移回上方' : '取消勾选可移回上方；变动需保存后生效。';
    sessionList.scrollTop = oldCandidateScroll;selectedList.scrollTop = oldSelectedScroll;
    controls();
  }

  function renderCoverage() {
    const entries = Array.isArray(state?.coverage) ? state.coverage : [];
    const failed = entries.filter(item => item.error).length;
    const completed = entries.filter(item => item.historyComplete).length;
    coverageSummary.textContent = entries.length ? completed + ' / ' + entries.length + ' 个会话历史已读完' + (failed ? ' · ' + failed + ' 个读取异常' : '') : '保存关注对象后查看';
    coveragePanel.dataset.error = String(failed > 0);
    if (!coveragePanel.open) return;
    const fingerprint = JSON.stringify(entries);
    if (coverageFingerprint === fingerprint) return;
    coverageFingerprint = fingerprint;
    coverage.replaceChildren();
    if (!entries.length) {
      coverage.append(node('p', 'wechat-help', '尚无已完成同步的会话。选定范围并同步后，这里会显示历史条数和最后同步时间。'));
      return;
    }
    for (const item of entries) {
      const row = node('div', 'wechat-coverage-row');
      const truncated = item.truncated === true;
      const complete = item.historyComplete === true;
      const inProgress = !complete && !truncated;
      const backlogFull = item.backlogFull === true;
      const badge = node('span', 'wechat-coverage-state', item.error ? '此会话同步待恢复' : backlogFull ? '容量受限' : truncated ? '已达 2,000 条上限' : complete ? '所选历史已读完' : state?.settings?.enabled || state?.status === 'syncing' ? '历史同步中' : '历史待继续同步');
      row.dataset.state = item.error ? 'error' : backlogFull || truncated ? 'truncated' : inProgress ? 'syncing' : 'complete';
      row.append(node('strong', '', item.name || item.sessionId || '未命名会话'), badge);
      const metrics = node('div', 'wechat-coverage-metrics');
      for (const [label, value] of [
        ['本机保留', count(item.historyCount) + ' 条'],
        ['其中已分析', count(item.analyzedCount) + ' 条'],
        ['最近消息', formatTime(item.lastMessageAt)],
        ['最后同步', formatTime(item.syncedAt)]
      ]) {
        const metric = node('div');
        metric.append(node('span', '', label), node('strong', '', value));
        metrics.append(metric);
      }
      row.append(metrics);
      if (backlogFull) row.append(node('p', 'wechat-coverage-warning', '容量受限，先分析已读内容以释放空间；当前历史尚未全部覆盖。'));
      else if (truncated) row.append(node('p', 'wechat-coverage-warning', '目前只覆盖部分历史，不代表该会话的全部聊天记录。'));
      else if (inProgress) row.append(node('p', 'wechat-help wechat-coverage-warning', '历史仍在分批补全；新增消息可优先分析，已读历史会按进度继续处理。'));
      if (item.error) row.append(node('p', 'wechat-inline-error wechat-coverage-error', item.error));
      coverage.append(row);
    }
  }

  function render(data, acceptSettings = false) {
    state = data;
    renderUpdateStatus();
    if (view?.hidden && !acceptSettings) return;
    if (acceptSettings || !dirty) adoptSettings(data.settings);
    else {draft.enabled = data.settings?.enabled === true; dirty = settingsDiffer();}
    const source = data.source || {};
    const ready = sourceReady();
    setupGuide.hidden = ready;
    const enabled = data.settings?.enabled === true;
    const syncing = data.status === 'syncing';
    const automaticBudgetOnly = isAutomaticBudgetNotice(data.error);
    const hasError = (data.status === 'error' || !!data.error) && !automaticBudgetOnly;
    const analysisError = hasError && data.status !== 'error' && typeof data.diagnostic?.code === 'string' && data.diagnostic.code.startsWith('WECHAT_ANALYSIS_');
    status.dataset.state = hasError ? 'error' : syncing ? 'syncing' : ready ? 'ready' : 'waiting';
    statusName.textContent = hasError ? analysisError ? '微信分析暂未完成' : '微信同步需要恢复' : !source.available ? '本机读取服务尚未就绪' : !source.initialized ? '等待微信数据初始化' : syncing ? data.monitor?.manual?.mode === 'analyze' ? '正在分析已同步消息' : '正在同步关注会话' : enabled ? '后台跟进已开启' : '读取服务已就绪';
    statusTag.textContent = hasError ? analysisError ? '可重试' : '待恢复' : !ready ? '待接入' : syncing ? data.monitor?.manual?.mode === 'analyze' ? '分析中' : '同步中' : enabled ? '已开启' : '已暂停';
    statusDetail.textContent = (!automaticBudgetOnly && data.error) || (!source.available ? '读取来源尚未就绪，当前未监控消息。' : !source.initialized ? '完成一次本机微信初始化，即可读取会话。' : '已保存 ' + (data.settings?.selected?.length || 0) + ' 个会话 · ' + (automaticBudgetOnly || data.monitor?.automaticLimitReached ? '后台自动分析已达上限 · ' + (enabled ? '消息仍会同步，可立即手动分析' : '后台已暂停，可立即手动分析') : enabled ? '分批同步与分析中 · 明确安排汇总到微信待办' : '后台已暂停 · 可手动更新已保存会话'));
    statusMeta.textContent = [source.version ? '读取程序 ' + source.version : '', data.updatedAt ? '最近成功更新 ' + formatTime(data.updatedAt) : '尚无成功同步记录'].filter(Boolean).join(' · ');
    const configured = data.model?.configured === true;
    if (!modelDirty) {
      modelName.value = typeof data.model?.model === 'string' ? data.model.model : '';
      const savedLimit = Number(data.model?.dailyLimit);
      dailyLimit.value = Number.isInteger(savedLimit) && savedLimit >= 1 && savedLimit <= 500 ? String(savedLimit) : '60';
    }
    modelKey.placeholder = data.model?.hasSavedKey ? '已保存密钥；留空则继续使用' : '在本机填写模型调用密钥';
    keyHint.textContent = data.model?.hasSavedKey ? '本机已保存调用密钥，留空可保留；页面不会回显。' : '使用模型调用 API Key，账户网页登录密码无法代替。';
    modelNote.dataset.state = configured ? 'ready' : 'waiting';
    modelTitle.textContent = configured ? '分析模型已配置' : '自动待办尚未启用';
    modelDetail.textContent = configured ? '使用 ' + (data.model.model || '已配置模型') + ' 分析相关事项。请核对待办的原文依据和截止时间。' : '读取历史不需要分析模型。配置模型后，才能理解聊天并提取待办。';
    if (data.notice) notice.textContent = data.notice;
    renderSessions();
    renderCoverage();
    controls();
  }

  function showError(message) {
    error.textContent = message;
    error.hidden = false;
  }

  function showNearbyError(message, target = 'settings') {
    const localError = target === 'selection' ? selectionError : settingsError;
    if (target !== 'selection') {settingsPanel.hidden = false;settingsToggle.setAttribute('aria-expanded', 'true');}
    (target === 'selection' ? selectionSuccess : settingsSuccess).hidden = true;
    localError.textContent = message;
    localError.hidden = false;
    localError.scrollIntoView({block:'nearest', behavior:'auto'});
  }

  function showSuccess(message, target = 'settings') {
    const localSuccess = target === 'selection' ? selectionSuccess : settingsSuccess;
    localSuccess.textContent = '✓ ' + message;
    localSuccess.hidden = false;
  }

  function readSnapshot({acceptSettings = false, initial = false} = {}) {
    if (snapshotRequest) return snapshotRequest;
    if (busy || updateSubmitting || !isVisible()) return Promise.resolve(false);
    loading = true;
    const generation = ++requestGeneration;
    if (initial) {
      error.hidden = true;
      notice.textContent = '正在核对本机读取服务…';
    }
    controls();
    snapshotRequest = (async () => {try {
      const response = await fetch('/api/wechat', {cache:'no-store', signal:AbortSignal.timeout(15000)});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '微信接入状态暂时无法读取');
      if (generation === requestGeneration) {
        updateReadError = '';
        if (initial) notice.textContent = '';
        render(data, acceptSettings);
        error.hidden = true;
        return true;
      }
    } catch (failure) {
      if (generation === requestGeneration) {
        updateReadError = '暂时无法核对后台状态，保留上次同步数据。';renderUpdateStatus();
        status.dataset.state = 'error';
        statusName.textContent = '本机服务连接待恢复';
        statusTag.textContent = '状态未知';
        statusDetail.textContent = '暂时无法核对后台状态。下方保留上次读取的同步记录，连接恢复后会重新核对。';
        notice.textContent = '';
        showError(failure.name === 'TimeoutError' ? '本机服务响应超时，请稍后切回微信管理重试。' : failure.message || '本机服务暂时无法连接');
      }
    } finally {
      loading = false;
      snapshotRequest = null;
      controls();
    }return false;})();
    return snapshotRequest;
  }

  async function perform(action, values = {}, feedbackTarget = 'settings') {
    if (busy || loading) return;
    busy = true;
    ++requestGeneration;
    error.hidden = true;
    selectionError.hidden = true;
    settingsError.hidden = true;
    selectionSuccess.hidden = true;
    settingsSuccess.hidden = true;
    notice.textContent = action === 'refreshSessions' ? '正在读取会话名单…' : action === 'sync' ? '正在发起同步…' : '正在保存…';
    controls();
    try {
      const response = await fetch('/api/wechat/action', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action, ...values}), signal:AbortSignal.timeout(75000)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '微信设置暂时无法更新');
      if (action === 'model' || action === 'forgetModel') modelDirty = false;
      if (data.status && data.settings) render(data, action === 'settings');
      else if (action === 'settings') {
        draft = {...draft, ...values};
        dirty = false;
      }
      notice.textContent = data.notice || (action === 'refreshSessions' ? '会话名单已更新。' : action === 'sync' ? '同步请求已提交，请查看实际同步范围。' : action === 'pause' ? '后台跟进已暂停。' : action === 'model' ? '分析配置已保存；开启跟进后才会使用。' : action === 'forgetModel' ? '模型配置与本机调用密钥已清除。' : '关注范围已保存。');
      if (action === 'settings') {
        const message = Array.isArray(data.settings?.selected) ? '已保存 ' + data.settings.selected.length + ' 个会话' : '关注范围已保存';
        showSuccess(message, 'selection');
        showSuccess(message, 'settings');
      } else if (action === 'model') showSuccess('分析配置已保存' + (data.model?.model ? '：' + data.model.model : '') + '。');
      else if (action === 'forgetModel') showSuccess('模型配置与本机调用密钥已清除。');
      window.dispatchEvent(new Event('jef:officeChanged'));
      return data;
    } catch (failure) {
      notice.textContent = '';
      const message = failure.name === 'TimeoutError' ? '操作等待超时。请刷新状态核对结果后再试。' : failure.message || '暂时无法完成操作';
      showError(message);
      showNearbyError(message, action === 'refreshSessions' ? 'selection' : feedbackTarget);
    } finally {
      if (action === 'model' || action === 'forgetModel') modelKey.value = '';
      busy = false;
      controls();
      readSnapshot();
      flushTabRefresh();
    }
  }

  async function addSessions() {
    const result = await perform('refreshSessions');
    if (!result) return;
    type.value = 'all';
    search.value = '';
    renderSessions(true);
    showSuccess('名单已刷新，已保存关注和未保存勾选均已保留。勾选新对象后，请保存关注范围。', 'selection');
    search.focus();
  }

  async function requestStatistics() {
    if (busy || loading) return;
    const stopping = state?.statistics?.running === true;
    const sessionIds = statisticsCandidates.filter(item => !item.statistics || item.statistics.stale).slice(0,12).map(item => item.id);
    if (!stopping && !sessionIds.length) return;
    busy = true;statisticsError = '';controls();
    try {
      const response = await fetch('/api/wechat/action', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(stopping ? {action:'stopSessionStatistics'} : {action:'sessionStatistics',sessionIds}),signal:AbortSignal.timeout(15000)});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '统计请求暂时无法提交，请稍后重试。');
      render(data);
    } catch (failure) {
      statisticsError = failure.name === 'TimeoutError' ? '统计请求超时，稍后将核对进度。' : failure.message || '统计暂时无法开始。';
    } finally {busy = false;controls();readSnapshot();flushTabRefresh();}
  }

  search.addEventListener('input', () => {candidatePage = 1;renderSessions(true);sessionList.scrollTop = 0;});
  type.addEventListener('change', () => {candidatePage = 1;renderSessions(true);sessionList.scrollTop = 0;});
  sort.addEventListener('change', () => {candidatePage = 1;renderSessions(true);sessionList.scrollTop = 0;});
  selectedSearch.addEventListener('input', () => {renderSessions(true);selectedList.scrollTop = 0;});
  historyDays.addEventListener('change', () => {draft.historyDays = Number(historyDays.value); markDirty();});
  selfNames.addEventListener('input', markDirty);
  modelName.addEventListener('input', () => {modelDirty = true; settingsSuccess.hidden = true; controls();});
  modelKey.addEventListener('input', () => {modelDirty = true; settingsSuccess.hidden = true;});
  dailyLimit.addEventListener('input', () => {modelDirty = true; settingsSuccess.hidden = true;});
  modelForm.addEventListener('submit', event => {
    event.preventDefault();
    const model = modelName.value.trim();
    if (!model) {showNearbyError('请填写 CoolStart 中可调用的模型名称。'); modelName.reportValidity(); return;}
    const analysisLimit = Number(dailyLimit.value);
    if (!Number.isInteger(analysisLimit) || analysisLimit < 1 || analysisLimit > 500) {
      showError('后台自动分析上限应为 1 至 500 次的整数。');
      showNearbyError('后台自动分析上限应为 1 至 500 次的整数。');
      dailyLimit.focus();
      return;
    }
    if (!modelKey.value.trim() && !state?.model?.hasSavedKey) {
      showError('请填写 CoolStart 模型调用 API Key。');
      showNearbyError('请填写 CoolStart 模型调用 API Key。');
      modelKey.focus();
      return;
    }
    perform('model', {model, apiKey:modelKey.value.trim(), dailyLimit:analysisLimit});
  });
  function isVisible() {
    return !document.hidden && (view ? !view.hidden || document.getElementById('officeView')?.hidden === false : dialog.open);
  }
  function activate() {
    if (view) {
      const pending=readSnapshot({initial:!state});window.jefPageLoading?.initial('wechat',pending);
    } else {
      if (!dialog.open) dialog.showModal();
      readSnapshot({initial:!state});
    }
  }
  open?.addEventListener('click', activate);
  window.addEventListener('jef:viewchange', event => {
    if (event.detail?.view === 'wechat') activate();
    else if (event.detail?.view === 'office') readSnapshot({initial:!state});
  });
  window.addEventListener('jef:tabrefresh', event => {
    if (event.detail?.view === 'wechat' || event.detail?.view === 'office') {const pending=refreshTabData();event.detail.waitUntil?.(pending);}
  });
  window.addEventListener('hashchange', () => {
    if (!view && window.location.hash === '#wechat') activate();
  });
  dialog?.addEventListener('close', () => {modelKey.value = '';});
  coveragePanel.addEventListener('toggle', () => {if (coveragePanel.open) renderCoverage();});
  document.addEventListener('visibilitychange', () => {if (isVisible()) readSnapshot();});
  setInterval(() => readSnapshot(), 15000);
  setInterval(() => {if (state?.monitor?.manual?.running) readSnapshot();},2500);
  renderSessions();
  renderCoverage();
  controls();
  if (isVisible() || !view && window.location.hash === '#wechat') activate();
})();
