(() => {
  const $ = (sel, root = document) => root.querySelector(sel);

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k in node && k !== 'list') node[k] = v;
        else node.setAttribute(k, v);
      }
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  /* ---------------------------- 工具函数 ---------------------------- */

  const PLATFORMS = ['qq', 'wechat'];
  const PLATFORM_LABEL = { qq: 'QQ', wechat: '微信' };

  function fmtDateTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtTimestamp(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '—';
    return fmtDateTime(n * 1000);
  }

  function fmtCreditDate(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const d = new Date(n * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  }

  function creditStatusInfo(account) {
    const map = {
      idle: ['未登录', 'pill gray'],
      running: ['获取中…', 'pill amber'],
      done: ['已评估', 'pill green'],
      error: ['获取失败', 'pill red'],
      expired: ['需重新登录', 'pill red'],
    };
    return map[account.creditStatus] || [account.creditStatus || '未登录', 'pill gray'];
  }

  function cfStatusInfo(account) {
    const map = {
      idle: ['未登录', 'pill gray'],
      running: ['获取中…', 'pill amber'],
      done: ['已获取', 'pill green'],
      error: ['获取失败', 'pill red'],
      expired: ['需重新登录', 'pill red'],
    };
    return map[account.cfStatus] || [account.cfStatus || '未登录', 'pill gray'];
  }

  function fmtDuration(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const d = Math.floor(n / 86400);
    const h = Math.floor((n % 86400) / 3600);
    const m = Math.floor((n % 3600) / 60);
    const s = Math.floor(n % 60);
    if (d > 0) return `${d} 天 ${h} 小时`;
    if (h > 0) return `${h} 小时 ${m} 分钟`;
    if (m > 0) return `${m} 分钟`;
    return `${s} 秒`;
  }

  function cleanZone(zone) {
    if (!zone) return '—';
    return String(zone).replace(/_.+$/, '');
  }

  function statusPill(account) {
    const map = {
      active: ['正常', 'pill green'],
      expired: ['会话失效', 'pill red'],
    };
    const [text, cls] = map[account.status] || [account.status || '未知', 'pill gray'];
    return el('span', { class: cls, text });
  }

  function collectText(account) {
    const map = {
      idle: '未采集',
      running: '采集中…',
      done: '已采集',
      error: '采集失败',
    };
    return map[account.collectStatus] || account.collectStatus || '未采集';
  }

  function avatarEl(account, size = '') {
    if (account.avatar) {
      const img = el('img', { class: `avatar ${size}`, src: account.avatar, alt: '', referrerPolicy: 'no-referrer' });
      img.addEventListener('error', () => img.replaceWith(avatarFallback(account, size)));
      return img;
    }
    return avatarFallback(account, size);
  }

  function avatarFallback(account, size = '') {
    const label = (account.nickname || account.uid || PLATFORM_LABEL[account.platform] || '?').slice(0, 1);
    return el('span', { class: `avatar fallback ${account.platform} ${size}`, text: label });
  }

  function platformBadge(platform) {
    return el('span', { class: `badge ${platform}`, text: PLATFORM_LABEL[platform] || platform });
  }

  async function api(url, options = {}) {
    const opts = { credentials: 'same-origin', ...options };
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    if (res.status === 401) {
      location.href = '/login';
      throw new Error('未登录');
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `请求失败 (${res.status})`);
      err.data = data;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  let toastTimer = null;
  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      node.hidden = true;
    }, 2600);
  }

  /* ---------------------------- 状态 ---------------------------- */

  const state = {
    accounts: [],
    accountsSig: '',
    listTimer: null,
    view: 'list',
    detail: { id: null, tab: 'punish', data: null, sig: '', timer: null, loading: false },
    qr: {
      sessionId: null,
      platform: 'qq',
      mode: 'add', // add | relogin | credit | cf
      targetAccountId: null,
      stage: 'gamesafe', // gamesafe | credit | cf
      accountId: null,
      version: -1,
      creditVersion: -1,
      cfVersion: -1,
      timer: null,
      open: false,
      lastQrVersion: -1,
      switching: false,
    },
  };

  /* ---------------------------- 列表 ---------------------------- */

  function hasRunningAccount() {
    return state.accounts.some(
      (a) => a.collectStatus === 'running' || a.creditStatus === 'running' || a.cfStatus === 'running'
    );
  }

  function scheduleListPoll() {
    clearTimeout(state.listTimer);
    if (document.hidden) return;
    const delay = hasRunningAccount() ? 1500 : 5000;
    state.listTimer = setTimeout(async () => {
      await refreshAccounts().catch(() => {});
      scheduleListPoll();
    }, delay);
  }

  async function refreshAccounts() {
    const { accounts } = await api('/api/accounts');
    const sig = JSON.stringify(accounts);
    if (sig === state.accountsSig) return;
    state.accounts = accounts;
    state.accountsSig = sig;
    if (state.view === 'list') renderAccounts();
    if (state.view === 'detail') {
      const acc = accounts.find((a) => a.id === state.detail.id);
      if (acc) {
        state.detail.account = acc;
        renderDetailHeader();
      }
    }
  }

  function renderAccounts() {
    const wrap = $('#accounts');
    wrap.textContent = '';

    if (!state.accounts.length) {
      wrap.append(
        el(
          'div',
          { class: 'empty' },
          el('div', { class: 'empty-icon', text: '🔐' }),
          el('h3', { text: '还没有添加游戏账号' }),
          el(
            'p',
            { class: 'muted' },
            '点击右上角「添加账号」，选择 QQ 或微信并扫码登录。登录成功后会自动采集「处罚查询」「举报查询」「腾讯游戏信用」与「穿越火线安全分」数据。'
          ),
          el(
            'div',
            { class: 'empty-actions' },
            el('button', { class: 'btn primary', type: 'button', text: '＋ 添加账号', onclick: () => addAccount() })
          )
        )
      );
      return;
    }

    const grid = el('div', { class: 'account-grid' });
    for (const account of state.accounts) grid.append(renderAccountCard(account));
    wrap.append(grid);
  }

  function creditNeedsLogin(account) {
    return !account.hasCreditSession || account.creditStatus === 'expired' || account.creditStatus === 'error';
  }

  function creditSummaryEl(account) {
    const hasScore = account.creditScore !== null && account.creditScore !== undefined;
    const [statusText, statusCls] = creditStatusInfo(account);
    const main = el(
      'div',
      { class: 'credit-main' },
      el('span', { class: 'credit-label', text: '腾讯游戏信用' }),
      el('strong', { class: `credit-score${hasScore ? '' : ' empty'}`, text: hasScore ? String(account.creditScore) : '—' }),
      hasScore ? el('span', { class: 'credit-unit', text: '分' }) : null,
      el('span', { class: `pill ${statusCls}`, text: statusText })
    );

    let sub;
    if (hasScore) sub = `本次评估时间：${fmtCreditDate(account.creditMtime)}`;
    else if (account.creditStatus === 'running') sub = '正在获取最新信用分与最近 15 天数据…';
    else sub = account.creditError || (account.hasCreditSession ? '尚未获取信用分' : '尚未登录腾讯游戏信用');

    let btn = null;
    if (creditNeedsLogin(account)) {
      btn = el('button', {
        class: 'btn primary small',
        type: 'button',
        text: account.hasCreditSession ? '重新登录信用分' : '登录腾讯游戏信用',
        disabled: account.creditStatus === 'running',
        onclick: (e) => {
          e.stopPropagation();
          openCreditQr(account.id);
        },
      });
    } else if (account.hasCreditSession && !hasScore && account.creditStatus !== 'running') {
      btn = el('button', {
        class: 'btn ghost small',
        type: 'button',
        text: '获取信用分',
        onclick: (e) => refreshCredit(account.id, e),
      });
    }

    return el(
      'div',
      { class: 'credit-strip' },
      main,
      el('div', { class: 'credit-strip-foot' }, el('div', { class: `credit-sub${hasScore ? '' : ' muted'}`, text: sub }), btn)
    );
  }

  function cfNeedsLogin(account) {
    return !account.hasCfSession || account.cfStatus === 'expired' || account.cfStatus === 'error';
  }

  function cfSummaryEl(account) {
    const hasScore = account.cfScore !== null && account.cfScore !== undefined;
    const [statusText, statusCls] = cfStatusInfo(account);
    const main = el(
      'div',
      { class: 'credit-main' },
      el('span', { class: 'credit-label cf-label', text: '穿越火线安全分' }),
      el('strong', { class: `credit-score${hasScore ? '' : ' empty'}`, text: hasScore ? String(account.cfScore) : '—' }),
      hasScore ? el('span', { class: 'credit-unit', text: '分' }) : null,
      el('span', { class: `pill ${statusCls}`, text: statusText })
    );

    let sub;
    if (hasScore) {
      const who = [account.cfAreaName, account.cfNickname].filter(Boolean).join(' · ');
      sub = who ? `${who}${account.cfCollectAt ? ` · 更新于 ${fmtDateTime(account.cfCollectAt)}` : ''}` : `更新于 ${fmtDateTime(account.cfCollectAt)}`;
    } else if (account.cfStatus === 'running') sub = '正在获取最新安全分与安全分历史…';
    else sub = account.cfError || (account.hasCfSession ? '尚未获取安全分' : '尚未登录穿越火线安全分');

    let btn = null;
    if (cfNeedsLogin(account)) {
      btn = el('button', {
        class: 'btn primary small',
        type: 'button',
        text: account.hasCfSession ? '重新登录安全分' : '登录穿越火线安全分',
        disabled: account.cfStatus === 'running',
        onclick: (e) => {
          e.stopPropagation();
          openCfQr(account.id);
        },
      });
    } else if (account.hasCfSession && account.cfStatus !== 'running') {
      btn = el('button', {
        class: 'btn ghost small',
        type: 'button',
        text: '刷新安全分',
        onclick: (e) => refreshCf(account.id, e),
      });
    }

    return el(
      'div',
      { class: 'credit-strip cf-strip' },
      main,
      el('div', { class: 'credit-strip-foot' }, el('div', { class: `credit-sub${hasScore ? '' : ' muted'}`, text: sub }), btn)
    );
  }

  function renderAccountCard(account) {
    const actions = el('div', { class: 'card-actions' });
    actions.append(
      el('button', { class: 'btn primary small', type: 'button', text: '查看数据', onclick: () => openDetail(account.id) })
    );
    actions.append(
      el('button', {
        class: 'btn ghost small',
        type: 'button',
        text: account.collectStatus === 'running' ? '采集中…' : '立即采集',
        disabled: account.collectStatus === 'running',
        onclick: (e) => collectNow(account.id, e),
      })
    );
    actions.append(
      el('button', { class: 'btn ghost small', type: 'button', text: '重新扫码', onclick: (e) => relogin(account.id, e) })
    );
    actions.append(
      el('button', { class: 'btn danger-ghost small', type: 'button', text: '删除', onclick: () => removeAccount(account.id) })
    );

    const meta = el(
      'div',
      { class: 'card-meta' },
      el('div', { class: 'meta-row' }, el('span', { class: 'meta-label', text: '账号' }), el('span', { text: account.uid || '—' })),
      el('div', { class: 'meta-row' }, el('span', { class: 'meta-label', text: '登录时间' }), el('span', { text: fmtDateTime(account.lastLoginAt) })),
      el('div', { class: 'meta-row' }, el('span', { class: 'meta-label', text: '最近采集' }), el('span', { text: fmtDateTime(account.lastCollectAt) })),
      el(
        'div',
        { class: 'meta-row' },
        el('span', { class: 'meta-label', text: '采集状态' }),
        el('span', { class: account.collectStatus === 'error' ? 'text-danger' : '', text: collectText(account) })
      )
    );

    if (account.lastError) {
      meta.append(el('div', { class: 'card-error', text: account.lastError }));
    }

    const stats = el(
      'div',
      { class: 'card-stats' },
      el('div', { class: 'stat' }, el('strong', { text: String(account.punishCount ?? 0) }), el('span', { text: '处罚记录' })),
      el('div', { class: 'stat' }, el('strong', { text: String(account.reportCount ?? 0) }), el('span', { text: '举报记录' }))
    );

    return el(
      'article',
      { class: `account-card ${account.status}` },
      el(
        'div',
        { class: 'card-head' },
        avatarEl(account),
        el(
          'div',
          { class: 'card-title' },
          el('div', { class: 'card-name', text: account.nickname || `${PLATFORM_LABEL[account.platform]} 账号` }),
          el('div', { class: 'card-tags' }, platformBadge(account.platform), statusPill(account))
        )
      ),
      creditSummaryEl(account),
      cfSummaryEl(account),
      stats,
      meta,
      actions
    );
  }

  /* ---------------------------- 操作 ---------------------------- */

  async function addAccount() {
    await openAddQr('qq');
  }

  async function collectNow(accountId, ev) {
    if (ev) ev.stopPropagation();
    try {
      const res = await api(`/api/accounts/${accountId}/collect`, { method: 'POST' });
      toast('采集完成');
      if (res.account && res.account.lastError) toast(`采集完成，但存在问题：${res.account.lastError}`);
      await refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) await loadDetail();
    } catch (err) {
      toast(err.message || '采集失败');
      await refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) await loadDetail();
    }
  }

  async function refreshCredit(accountId, ev) {
    if (ev) ev.stopPropagation();
    try {
      await api(`/api/accounts/${accountId}/credit/collect`, { method: 'POST' });
      toast('信用分已更新');
    } catch (err) {
      toast(err.message || '获取信用分失败');
    }
    await refreshAccounts().catch(() => {});
    if (state.view === 'detail' && state.detail.id === accountId) await loadDetail().catch(() => {});
  }

  async function refreshCf(accountId, ev) {
    if (ev) ev.stopPropagation();
    try {
      await api(`/api/accounts/${accountId}/cf/collect`, { method: 'POST' });
      toast('穿越火线安全分已更新');
    } catch (err) {
      toast(err.message || '获取穿越火线安全分失败');
    }
    await refreshAccounts().catch(() => {});
    if (state.view === 'detail' && state.detail.id === accountId) await loadDetail().catch(() => {});
  }

  async function relogin(accountId, ev) {
    if (ev) ev.stopPropagation();
    await openReloginQr(accountId);
  }

  async function removeAccount(accountId) {
    if (!confirm('确定删除该账号吗？本地保存的会话和采集数据会一并删除。')) return;
    try {
      await api(`/api/accounts/${accountId}`, { method: 'DELETE' });
      if (state.qr.open && state.qr.targetAccountId === accountId) closeQr();
      toast('已删除');
      await refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) backToList();
    } catch (err) {
      toast(err.message || '删除失败');
    }
  }

  /* ---------------------------- 二维码弹窗 ---------------------------- */

  const qrModal = $('#qrModal');
  const qrImg = $('#qrImg');
  const qrBox = $('#qrBox');
  const qrLoading = $('#qrLoading');
  const qrLoadingText = $('#qrLoadingText');
  const qrOverlay = $('#qrOverlay');
  const qrOverlayText = $('#qrOverlayText');
  const qrStatus = $('#qrStatus');
  const qrActions = $('#qrActions');
  const qrRetryBtn = $('#qrRetryBtn');
  const qrTitle = $('#qrTitle');
  const qrSub = $('#qrSub');
  const qrSteps = $('#qrSteps');
  const qrTabs = $('#qrTabs');
  const qrResult = $('#qrResult');
  const qrResultBadge = $('#qrResultBadge');
  const qrResultScore = $('#qrResultScore');
  const qrResultTimeLabel = $('#qrResultTimeLabel');
  const qrResultTime = $('#qrResultTime');
  const qrResultHistory = $('#qrResultHistory');
  const qrResultError = $('#qrResultError');
  const qrDoneBtn = $('#qrDoneBtn');

  function qrResetUI() {
    const stage = state.qr.stage;
    const loadingText =
      stage === 'cf'
        ? '正在获取穿越火线安全分登录二维码…'
        : stage === 'credit'
          ? '正在获取腾讯游戏信用登录二维码…'
          : '正在获取二维码…';
    qrImg.hidden = true;
    qrImg.removeAttribute('src');
    qrLoading.hidden = false;
    qrLoadingText.textContent = loadingText;
    qrOverlay.hidden = true;
    qrOverlay.classList.remove('static');
    qrRetryBtn.hidden = true;
    qrStatus.className = 'qr-status';
    qrStatus.textContent = loadingText;
    qrBox.hidden = false;
    qrStatus.hidden = false;
    qrActions.hidden = false;
    qrResult.hidden = true;
  }

  function applyQrStageUI() {
    const platform = state.qr.platform;
    const stage = state.qr.stage;
    const who = platform === 'wechat' ? '微信' : '手机 QQ';
    if (stage === 'cf') {
      qrTitle.textContent = '穿越火线安全分扫码登录';
      qrSub.textContent = `请使用${who}扫描二维码登录穿越火线安全分`;
      qrSteps.textContent = state.qr.mode === 'cf' ? '穿越火线安全分' : '第 3 / 3 步 · 穿越火线安全分';
    } else if (stage === 'credit') {
      qrTitle.textContent = '腾讯游戏信用扫码登录';
      qrSub.textContent = `请使用${who}扫描二维码登录腾讯游戏信用`;
      qrSteps.textContent = state.qr.mode === 'credit' ? '腾讯游戏信用' : '第 2 / 3 步 · 腾讯游戏信用';
    } else {
      qrTitle.textContent = platform === 'wechat' ? '微信扫码登录' : 'QQ 扫码登录';
      qrSub.textContent =
        platform === 'wechat'
          ? '打开微信「扫一扫」，扫描下方二维码并在手机上确认登录'
          : '打开手机 QQ「扫一扫」，扫描下方二维码并在手机上确认登录';
      qrSteps.textContent = '第 1 / 3 步 · 腾讯游戏安全中心';
    }
    qrTabs.hidden = state.qr.mode !== 'add' || stage !== 'gamesafe';
    qrTabs.querySelectorAll('.qr-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.platform === platform);
    });
  }

  function setQrPlatformBusy(busy) {
    state.qr.switching = busy;
    qrTabs.querySelectorAll('.qr-tab').forEach((tab) => {
      tab.disabled = busy;
    });
  }

  function openQrModal(platform, stage) {
    state.qr.platform = PLATFORMS.includes(platform) ? platform : 'qq';
    state.qr.stage = stage === 'credit' ? 'credit' : stage === 'cf' ? 'cf' : 'gamesafe';
    state.qr.open = true;
    setQrPlatformBusy(false);
    applyQrStageUI();
    qrResetUI();
    qrModal.hidden = false;
  }

  async function createLoginSession(platform, targetAccountId, mode = 'add') {
    if (mode === 'credit' && targetAccountId) {
      const res = await api(`/api/accounts/${targetAccountId}/credit-login`, { method: 'POST' });
      return res.sessionId;
    }
    if (mode === 'cf' && targetAccountId) {
      const res = await api(`/api/accounts/${targetAccountId}/cf-login`, { method: 'POST' });
      return res.sessionId;
    }
    const url = targetAccountId ? `/api/accounts/${targetAccountId}/relogin` : '/api/login-sessions';
    const res = await api(url, {
      method: 'POST',
      body: targetAccountId ? undefined : { platform },
    });
    return res.sessionId;
  }

  /** 为当前弹窗创建扫码会话（新添加不写库；重新扫码针对已有账号；credit 为已有账号单独登录信用分） */
  async function startQrSession() {
    const platform = state.qr.platform;
    const mode = state.qr.mode;
    const targetAccountId = mode === 'add' ? null : state.qr.targetAccountId;
    const token = (state.qr.reqToken = (state.qr.reqToken || 0) + 1);
    state.qr.version = -1;
    state.qr.creditVersion = -1;
    state.qr.cfVersion = -1;
    state.qr.lastQrVersion = -1;
    try {
      const sessionId = await createLoginSession(platform, targetAccountId, mode);
      // 弹窗可能已关闭、已切换平台或已重新请求，丢弃过期结果
      if (state.qr.reqToken !== token || !state.qr.open || state.qr.platform !== platform || state.qr.mode !== mode) {
        api(`/api/login-sessions/${sessionId}/stop`, { method: 'POST' }).catch(() => {});
        return;
      }
      state.qr.sessionId = sessionId;
      state.qr.stage = mode === 'credit' ? 'credit' : mode === 'cf' ? 'cf' : 'gamesafe';
      state.qr.accountId = mode === 'add' ? null : targetAccountId;
      applyQrStageUI();
      qrResetUI();
      scheduleQrPoll(0);
    } catch (err) {
      if (state.qr.reqToken !== token || !state.qr.open || state.qr.platform !== platform || state.qr.mode !== mode) return;
      qrLoading.hidden = true;
      qrOverlay.hidden = true;
      qrRetryBtn.hidden = false;
      qrStatus.className = 'qr-status error';
      qrStatus.textContent = err.message || '获取二维码失败';
    }
  }

  function stopQrPoll() {
    clearTimeout(state.qr.timer);
    state.qr.timer = null;
  }

  function dropQrSession() {
    stopQrPoll();
    state.qr.reqToken = (state.qr.reqToken || 0) + 1;
    const sid = state.qr.sessionId;
    state.qr.sessionId = null;
    state.qr.version = -1;
    state.qr.creditVersion = -1;
    state.qr.cfVersion = -1;
    state.qr.lastQrVersion = -1;
    if (sid) api(`/api/login-sessions/${sid}/stop`, { method: 'POST' }).catch(() => {});
  }

  async function openAddQr(platform) {
    state.qr.mode = 'add';
    state.qr.targetAccountId = null;
    state.qr.accountId = null;
    state.qr.platform = PLATFORMS.includes(platform) ? platform : 'qq';
    state.qr.stage = 'gamesafe';
    dropQrSession();
    openQrModal(state.qr.platform, 'gamesafe');
    await startQrSession();
  }

  async function openReloginQr(accountId) {
    const account = state.accounts.find((a) => a.id === accountId);
    state.qr.mode = 'relogin';
    state.qr.targetAccountId = accountId;
    state.qr.accountId = null;
    state.qr.platform = account?.platform || 'qq';
    state.qr.stage = 'gamesafe';
    dropQrSession();
    openQrModal(state.qr.platform, 'gamesafe');
    await startQrSession();
  }

  async function openCreditQr(accountId) {
    const account = state.accounts.find((a) => a.id === accountId) || state.detail.account;
    state.qr.mode = 'credit';
    state.qr.targetAccountId = accountId;
    state.qr.accountId = accountId;
    state.qr.platform = account?.platform || 'qq';
    state.qr.stage = 'credit';
    dropQrSession();
    openQrModal(state.qr.platform, 'credit');
    await startQrSession();
  }

  async function openCfQr(accountId) {
    const account = state.accounts.find((a) => a.id === accountId) || state.detail.account;
    state.qr.mode = 'cf';
    state.qr.targetAccountId = accountId;
    state.qr.accountId = accountId;
    state.qr.platform = account?.platform || 'qq';
    state.qr.stage = 'cf';
    dropQrSession();
    openQrModal(state.qr.platform, 'cf');
    await startQrSession();
  }

  function closeQr() {
    state.qr.open = false;
    state.qr.targetAccountId = null;
    state.qr.accountId = null;
    dropQrSession();
    qrModal.hidden = true;
    qrImg.removeAttribute('src');
  }

  function scheduleQrPoll(delay) {
    stopQrPoll();
    if (!state.qr.open || !state.qr.sessionId) return;
    state.qr.timer = setTimeout(pollQr, delay);
  }

  async function switchQrPlatform(platform) {
    if (!PLATFORMS.includes(platform) || state.qr.switching) return;
    // 重新扫码 / 信用分登录 / 安全分登录的账号平台是固定的；进入后续阶段后也不支持切换
    if (state.qr.mode !== 'add' || state.qr.stage !== 'gamesafe' || state.qr.accountId) return;
    if (state.qr.platform === platform && state.qr.sessionId) return;
    setQrPlatformBusy(true);
    dropQrSession();
    state.qr.platform = platform;
    applyQrStageUI();
    qrResetUI();
    try {
      await startQrSession();
    } finally {
      setQrPlatformBusy(false);
    }
  }

  function applyQrLogin(login) {
    const st = login.state;
    if (st === 'waiting') {
      if (login.qrDataUrl && state.qr.lastQrVersion !== login.qrVersion) {
        state.qr.lastQrVersion = login.qrVersion;
        qrImg.src = login.qrDataUrl;
        qrImg.hidden = false;
        qrLoading.hidden = true;
      }
      qrOverlay.hidden = true;
      qrOverlay.classList.remove('static');
      qrRetryBtn.hidden = true;
      qrStatus.className = 'qr-status';
      qrStatus.textContent = login.message || '请使用手机扫描二维码';
    } else if (st === 'scanned') {
      if (!qrImg.hidden) {
        qrOverlay.hidden = false;
        qrOverlay.classList.add('static');
        qrOverlayText.textContent = login.message || '已扫描，请在手机上确认登录';
      }
      qrStatus.className = 'qr-status info';
      qrStatus.textContent = login.message || '已扫描，请在手机上确认登录';
    } else if (st === 'starting') {
      qrLoading.hidden = false;
      qrLoadingText.textContent = login.message || '正在刷新二维码…';
      qrOverlay.hidden = true;
      qrRetryBtn.hidden = true;
      qrStatus.className = 'qr-status';
      qrStatus.textContent = login.message || '正在刷新二维码…';
    } else if (st === 'exchanging' || st === 'collecting') {
      qrOverlay.hidden = false;
      qrOverlay.classList.remove('static');
      qrOverlayText.textContent = login.message || '正在完成登录…';
      qrStatus.className = 'qr-status info';
      qrStatus.textContent = login.message || '正在完成登录…';
    }
  }

  function showQrError(message) {
    qrLoading.hidden = true;
    qrOverlay.hidden = true;
    qrImg.hidden = true;
    qrResult.hidden = true;
    qrRetryBtn.hidden = false;
    qrStatus.className = 'qr-status error';
    qrStatus.textContent = message;
  }

  function showQrCreditResult(credit, account, loginError) {
    const hasScore = account?.creditScore !== null && account?.creditScore !== undefined;
    qrTitle.textContent = '腾讯游戏信用登录成功';
    qrSub.textContent = '已保存腾讯游戏信用会话，并同步记录信用分与评估时间';
    qrSteps.textContent = state.qr.mode === 'credit' ? '腾讯游戏信用' : '第 2 / 3 步 · 腾讯游戏信用';
    qrResultBadge.textContent = '腾讯游戏信用';
    qrResultTimeLabel.textContent = '本次评估时间：';
    qrBox.hidden = true;
    qrStatus.hidden = true;
    qrActions.hidden = true;
    qrResult.hidden = false;
    qrResultScore.textContent = hasScore ? String(account.creditScore) : credit?.score != null ? String(credit.score) : '—';
    const mtime = account?.creditMtime ?? credit?.mtime;
    qrResultTime.textContent = mtime ? fmtCreditDate(mtime) : '—';
    const history = Array.isArray(credit?.history) ? credit.history : [];
    qrResultHistory.textContent = history.length
      ? `最近 15 天共 ${history.length} 条记录：${history[0].date}（${history[0].score} 分）→ ${history[history.length - 1].date}（${history[history.length - 1].score} 分）`
      : credit?.historyError || '暂无最近 15 天信用分数据';
    const errMsg = loginError || account?.creditError || credit?.historyError || '';
    qrResultError.hidden = !errMsg;
    qrResultError.textContent = errMsg;
  }

  function showQrCfResult(cf, account, loginError) {
    const hasScore = account?.cfScore !== null && account?.cfScore !== undefined;
    qrTitle.textContent = '穿越火线安全分登录成功';
    qrSub.textContent = '已保存穿越火线安全分会话，并同步记录安全分与历史';
    qrSteps.textContent = state.qr.mode === 'cf' ? '穿越火线安全分' : '第 3 / 3 步 · 穿越火线安全分';
    qrResultBadge.textContent = '穿越火线安全分';
    qrResultTimeLabel.textContent = '绑定大区/角色：';
    qrBox.hidden = true;
    qrStatus.hidden = true;
    qrActions.hidden = true;
    qrResult.hidden = false;
    qrResultScore.textContent = hasScore ? String(account.cfScore) : cf?.score != null ? String(cf.score) : '—';
    const area = account?.cfAreaName || cf?.areaName || '—';
    const role = account?.cfNickname || cf?.nickname || '—';
    qrResultTime.textContent = `${area} · ${role}`;
    const history = Array.isArray(cf?.history) ? cf.history : [];
    qrResultHistory.textContent = history.length
      ? `安全分历史共 ${history.length} 条，最近 ${history[0].date}（${history[0].score} 分）`
      : '暂无穿越火线安全分历史记录';
    const errMsg = loginError || account?.cfError || '';
    qrResultError.hidden = !errMsg;
    qrResultError.textContent = errMsg;
  }

  async function handleCreditPoll(credit, account, creditData) {
    if (!credit) {
      showQrError('信用分登录会话已结束，请重新获取二维码');
      return;
    }
    if (credit.state === 'success') {
      const sessionId = state.qr.sessionId;
      const accountId = credit.resultAccountId || state.qr.accountId;
      let acc = account;
      let data = creditData;
      // 等待服务端同步采集完成（账号状态从 running 变为 done/error）
      for (let i = 0; i < 20 && acc?.creditStatus === 'running'; i++) {
        if (!state.qr.open || state.qr.sessionId !== sessionId) return;
        qrOverlay.hidden = false;
        qrOverlay.classList.remove('static');
        qrOverlayText.textContent = '正在获取腾讯游戏信用数据…';
        qrStatus.className = 'qr-status info';
        qrStatus.textContent = '信用分登录成功，正在获取最新信用分与最近 15 天数据…';
        await new Promise((r) => setTimeout(r, 600));
        try {
          const res = await api(`/api/accounts/${accountId}/data`);
          acc = res.account || acc;
          data = res.credit || data;
        } catch {
          break;
        }
      }
      if (!state.qr.open || state.qr.sessionId !== sessionId) return;
      refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) loadDetail().catch(() => {});
      showQrCreditResult(data, acc, credit.error);
      return;
    }
    if (credit.state === 'error' || credit.state === 'expired') {
      showQrError(credit.error || credit.message || '腾讯游戏信用登录失败，请重试');
      return;
    }
    applyQrLogin(credit);
    if (credit.qrVersion > state.qr.creditVersion) state.qr.creditVersion = credit.qrVersion;
    scheduleQrPoll(credit.state === 'waiting' ? 700 : 500);
  }

  async function handleCfPoll(cfLogin, account, cfData) {
    if (!cfLogin) {
      showQrError('穿越火线安全分登录会话已结束，请重新获取二维码');
      return;
    }
    if (cfLogin.state === 'success') {
      const sessionId = state.qr.sessionId;
      const accountId = cfLogin.resultAccountId || state.qr.accountId;
      let acc = account;
      let data = cfData;
      // 等待服务端同步采集完成（账号状态从 running 变为 done/error）
      for (let i = 0; i < 20 && acc?.cfStatus === 'running'; i++) {
        if (!state.qr.open || state.qr.sessionId !== sessionId) return;
        qrOverlay.hidden = false;
        qrOverlay.classList.remove('static');
        qrOverlayText.textContent = '正在获取穿越火线安全分数据…';
        qrStatus.className = 'qr-status info';
        qrStatus.textContent = '安全分登录成功，正在获取最新安全分与安全分历史…';
        await new Promise((r) => setTimeout(r, 600));
        try {
          const res = await api(`/api/accounts/${accountId}/data`);
          acc = res.account || acc;
          data = res.cf || data;
        } catch {
          break;
        }
      }
      if (!state.qr.open || state.qr.sessionId !== sessionId) return;
      refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) loadDetail().catch(() => {});
      showQrCfResult(data, acc, cfLogin.error);
      return;
    }
    if (cfLogin.state === 'error' || cfLogin.state === 'expired') {
      showQrError(cfLogin.error || cfLogin.message || '穿越火线安全分登录失败，请重试');
      return;
    }
    applyQrLogin(cfLogin);
    if (cfLogin.qrVersion > state.qr.cfVersion) state.qr.cfVersion = cfLogin.qrVersion;
    scheduleQrPoll(cfLogin.state === 'waiting' ? 700 : 500);
  }

  async function pollQr() {
    if (!state.qr.open || !state.qr.sessionId) return;
    const sessionId = state.qr.sessionId;
    let data;
    try {
      data = await api(
        `/api/login-sessions/${sessionId}?qrVersion=${state.qr.version}&creditVersion=${state.qr.creditVersion}&cfVersion=${state.qr.cfVersion}`
      );
    } catch (err) {
      if (state.qr.open && state.qr.sessionId === sessionId) {
        showQrError(err.message || '获取二维码失败');
      }
      return;
    }
    if (!state.qr.open || state.qr.sessionId !== sessionId) return;

    const { login, creditLogin, cfLogin, account } = data;

    // 第一阶段：腾讯游戏安全中心
    if (state.qr.stage === 'gamesafe') {
      // 游戏安全登录成功后服务端会立刻创建信用分登录会话，此时自动切换为第二阶段二维码
      if (creditLogin) {
        state.qr.stage = 'credit';
        state.qr.accountId = creditLogin.resultAccountId || account?.id || state.qr.accountId;
        state.qr.creditVersion = -1;
        state.qr.lastQrVersion = -1;
        applyQrStageUI();
        qrResetUI();
        toast('腾讯游戏安全登录成功，请继续扫码登录腾讯游戏信用');
        refreshAccounts().catch(() => {});
        await handleCreditPoll(creditLogin, account, data.credit);
        return;
      }
      if (!login) {
        showQrError('登录会话已结束，请重新获取二维码');
        return;
      }
      if (login.state === 'success') {
        // 兜底：正常情况下应已进入第二阶段
        const isRelogin = state.qr.mode === 'relogin';
        closeQr();
        toast(login.error ? `登录成功，但保存会话失败：${login.error}` : '登录成功，正在后台采集数据…');
        await refreshAccounts().catch(() => {});
        if (isRelogin && state.view === 'detail') await loadDetail().catch(() => {});
        return;
      }
      if (login.state === 'error' || login.state === 'expired') {
        showQrError(login.error || login.message || '登录失败，请重试');
        return;
      }
      applyQrLogin(login);
      if (login.qrVersion > state.qr.version) state.qr.version = login.qrVersion;
      scheduleQrPoll(login.state === 'waiting' ? 700 : 500);
      return;
    }

    // 第二阶段：腾讯游戏信用
    if (state.qr.stage === 'credit') {
      // 添加/重新扫码流程：信用分登录成功后服务端会立即启动第三阶段穿越火线安全分扫码，
      // 检测到 cfLogin 后自动切换为安全分二维码
      const chained = state.qr.mode === 'add' || state.qr.mode === 'relogin';
      if (chained && cfLogin && !creditLogin?.error) {
        state.qr.stage = 'cf';
        state.qr.accountId = cfLogin.resultAccountId || account?.id || state.qr.accountId;
        state.qr.cfVersion = -1;
        state.qr.lastQrVersion = -1;
        applyQrStageUI();
        qrResetUI();
        toast('腾讯游戏信用登录成功，请继续扫码登录穿越火线安全分');
        refreshAccounts().catch(() => {});
        await handleCfPoll(cfLogin, account, data.cf);
        return;
      }
      await handleCreditPoll(creditLogin, account, data.credit);
      return;
    }

    // 第三阶段：穿越火线安全分
    await handleCfPoll(cfLogin, account, data.cf);
  }

  qrTabs.addEventListener('click', (ev) => {
    const tab = ev.target.closest('.qr-tab');
    if (!tab || tab.disabled) return;
    switchQrPlatform(tab.dataset.platform);
  });

  qrRetryBtn.addEventListener('click', async () => {
    if (!state.qr.open) return;
    // 后续阶段二维码过期/失败：沿用当前 sessionId 重新发起对应阶段扫码
    if ((state.qr.stage === 'credit' || state.qr.stage === 'cf') && state.qr.sessionId) {
      const sid = state.qr.sessionId;
      const endpoint = state.qr.stage === 'credit' ? '/api/credit-sessions' : '/api/cf-sessions';
      try {
        await api(endpoint, { method: 'POST', body: { sid, platform: state.qr.platform } });
        if (!state.qr.open || state.qr.sessionId !== sid) return;
        if (state.qr.stage === 'credit') state.qr.creditVersion = -1;
        else state.qr.cfVersion = -1;
        state.qr.lastQrVersion = -1;
        applyQrStageUI();
        qrResetUI();
        scheduleQrPoll(0);
        return;
      } catch {
        // 会话不存在（如服务重启），回退到重新创建登录会话
      }
    }
    dropQrSession();
    qrResetUI();
    await startQrSession();
  });

  qrDoneBtn.addEventListener('click', () => {
    closeQr();
    refreshAccounts().catch(() => {});
  });

  $('#qrCloseBtn').addEventListener('click', closeQr);
  $('#qrCancelBtn').addEventListener('click', closeQr);
  qrModal.addEventListener('click', (ev) => {
    if (ev.target === qrModal) closeQr();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.qr.open) closeQr();
  });

  /* ---------------------------- 详情 ---------------------------- */

  function openDetail(accountId) {
    state.view = 'detail';
    state.detail.id = accountId;
    state.detail.tab = 'punish';
    state.detail.data = null;
    state.detail.sig = '';
    state.detail.account = state.accounts.find((a) => a.id === accountId) || null;
    $('#listView').hidden = true;
    $('#detailView').hidden = false;
    updateTabs();
    $('#detailHead').textContent = '';
    $('#detailContent').textContent = '';
    $('#detailContent').append(el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在加载数据…'));
    loadDetail().catch(() => {});
    scheduleDetailPoll();
  }

  function backToList() {
    state.view = 'list';
    state.detail.id = null;
    clearTimeout(state.detail.timer);
    $('#detailView').hidden = true;
    $('#listView').hidden = false;
    renderAccounts();
  }

  function scheduleDetailPoll() {
    clearTimeout(state.detail.timer);
    if (state.view !== 'detail' || !state.detail.id) return;
    state.detail.timer = setTimeout(async () => {
      if (state.view === 'detail' && !document.hidden) await loadDetail().catch(() => {});
      scheduleDetailPoll();
    }, 2500);
  }

  async function loadDetail() {
    const id = state.detail.id;
    if (!id || state.detail.loading) return;
    state.detail.loading = true;
    try {
      const data = await api(`/api/accounts/${id}/data`);
      if (state.detail.id !== id) return;
      state.detail.account = data.account;
      const sig = JSON.stringify(data);
      if (sig !== state.detail.sig) {
        state.detail.sig = sig;
        state.detail.data = data;
        renderDetailHeader();
        renderDetailContent();
      }
    } catch (err) {
      if (err.status === 404) {
        toast('账号不存在或已删除');
        backToList();
      }
    } finally {
      state.detail.loading = false;
    }
  }

  function updateTabs() {
    document.querySelectorAll('#detailTabs .tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === state.detail.tab);
    });
  }

  document.querySelectorAll('#detailTabs .tab').forEach((t) => {
    t.addEventListener('click', () => {
      state.detail.tab = t.dataset.tab;
      updateTabs();
      renderDetailContent();
    });
  });

  $('#backBtn').addEventListener('click', backToList);

  function renderDetailHeader() {
    const account = state.detail.account;
    const head = $('#detailHead');
    if (!account) return;
    head.textContent = '';

    const actions = el('div', { class: 'detail-actions' });
    if (creditNeedsLogin(account)) {
      actions.append(
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: account.hasCreditSession ? '重新登录信用分' : '登录信用分',
          onclick: (e) => {
            e.stopPropagation();
            openCreditQr(account.id);
          },
        })
      );
    }
    if (cfNeedsLogin(account)) {
      actions.append(
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: account.hasCfSession ? '重新登录安全分' : '登录安全分',
          onclick: (e) => {
            e.stopPropagation();
            openCfQr(account.id);
          },
        })
      );
    }
    actions.append(
      el('button', {
        class: 'btn primary small',
        type: 'button',
        text: account.collectStatus === 'running' ? '采集中…' : '立即采集',
        disabled: account.collectStatus === 'running',
        onclick: (e) => collectNow(account.id, e),
      })
    );
    actions.append(el('button', { class: 'btn ghost small', type: 'button', text: '重新扫码', onclick: (e) => relogin(account.id, e) }));
    actions.append(el('button', { class: 'btn danger-ghost small', type: 'button', text: '删除', onclick: () => removeAccount(account.id) }));

    head.append(
      el(
        'div',
        { class: 'detail-head-card' },
        avatarEl(account, 'large'),
        el(
          'div',
          { class: 'detail-title' },
          el('div', { class: 'detail-name', text: account.nickname || `${PLATFORM_LABEL[account.platform]} 账号` }),
          el(
            'div',
            { class: 'card-tags' },
            platformBadge(account.platform),
            statusPill(account),
            el('span', { class: 'muted small-text', text: account.uid ? `ID：${account.uid}` : '' })
          ),
          el(
            'div',
            { class: 'detail-meta' },
            el('span', { text: `登录时间：${fmtDateTime(account.lastLoginAt)}` }),
            el('span', { text: `最近采集：${fmtDateTime(account.lastCollectAt)}` }),
            el('span', { text: `处罚 ${account.punishCount ?? 0} 条 · 举报 ${account.reportCount ?? 0} 条` }),
            el('span', {
              text:
                account.creditScore !== null && account.creditScore !== undefined
                  ? `信用分 ${account.creditScore} · 评估时间 ${fmtCreditDate(account.creditMtime)}`
                  : '信用分 未获取',
            }),
            el('span', {
              text:
                account.cfScore !== null && account.cfScore !== undefined
                  ? `穿越火线安全分 ${account.cfScore}${account.cfAreaName ? ` · ${account.cfAreaName}` : ''}`
                  : '穿越火线安全分 未获取',
            })
          )
        ),
        actions
      )
    );
  }

  function emptyBlock(title, desc, action) {
    return el(
      'div',
      { class: 'empty small' },
      el('h3', { text: title }),
      desc ? el('p', { class: 'muted', text: desc }) : null,
      action || null
    );
  }

  function renderDetailContent() {
    const wrap = $('#detailContent');
    const account = state.detail.account;
    const data = state.detail.data;
    if (!account || !data) return;
    wrap.textContent = '';

    if (account.collectStatus === 'running') {
      wrap.append(
        el(
          'div',
          { class: 'banner info' },
          el(
            'div',
            {},
            el('strong', { text: '正在后台采集数据' }),
            el('div', { text: '处罚查询与举报查询数据会在采集完成后自动刷新显示。' })
          )
        )
      );
    }

    if (account.status === 'expired' || account.lastError) {
      const banner = el(
        'div',
        { class: `banner ${account.status === 'expired' ? 'danger' : 'warn'}` },
        el('div', {}, el('strong', { text: account.status === 'expired' ? '会话已失效' : '采集出现问题' }), el('div', { text: account.lastError || '请重新扫码登录后再采集' })),
        account.status === 'expired'
          ? el('button', { class: 'btn primary small', type: 'button', text: '重新扫码', onclick: (e) => relogin(account.id, e) })
          : el('button', { class: 'btn ghost small', type: 'button', text: '立即重试', onclick: (e) => collectNow(account.id, e) })
      );
      wrap.append(banner);
    }

    if (state.detail.tab === 'punish') renderPunish(wrap, data.punish);
    else if (state.detail.tab === 'report') renderReport(wrap, data.report);
    else if (state.detail.tab === 'cf') renderCf(wrap, data.cf, account);
    else renderCredit(wrap, data.credit, account);
  }

  function cell(text, cls) {
    return el('td', { class: cls || '', text: text === undefined || text === null || text === '' ? '—' : String(text) });
  }

  function renderPunish(wrap, punish) {
    if (!punish) {
      if (state.detail.account && state.detail.account.collectStatus === 'running') {
        wrap.append(el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台采集处罚数据…'));
      } else {
        wrap.append(emptyBlock('暂无处罚数据', '点击「立即采集」从游戏安全中心获取处罚查询数据。'));
      }
      return;
    }
    const active = Array.isArray(punish.active) ? punish.active : [];
    const history = Array.isArray(punish.history) ? punish.history : [];
    const hasExtend = active.some((it) => it && it.extend && (it.extend.scene_punish_remain !== undefined || it.extend.scene_punish_num !== undefined));

    wrap.append(
      el(
        'section',
        { class: 'data-section' },
        el('h3', { class: 'section-title' }, '生效中处罚', el('span', { class: 'count', text: String(active.length) })),
        active.length ? punishTable(active, hasExtend, true) : el('p', { class: 'muted empty-line', text: '当前没有生效中的处罚。' })
      )
    );
    wrap.append(
      el(
        'section',
        { class: 'data-section' },
        el('h3', { class: 'section-title' }, '历史处罚', el('span', { class: 'count', text: String(history.length) })),
        history.length ? punishTable(history, false, false) : el('p', { class: 'muted empty-line', text: '没有历史处罚记录。' })
      )
    );
    wrap.append(el('p', { class: 'fetched-at', text: `数据采集时间：${fmtDateTime(punish.fetchedAt)}` }));
  }

  function punishTable(items, withExtend, isActive) {
    const headCells = ['游戏', '大区', '处罚类型', '处罚时间', '处罚时长'];
    if (withExtend) headCells.push('剩余/局数');
    headCells.push('处罚原因');

    const rows = items.map((it) => {
      const ext = it.extend || {};
      const unit = Number(ext.scene_punish_type) === 1 ? '局' : '次';
      const tr = el(
        'tr',
        null,
        cell(it.game_name || (it.game_id ? `游戏 ${it.game_id}` : '—')),
        cell(cleanZone(it.zone)),
        cell(it.type),
        cell(fmtTimestamp(it.start_stmp)),
        cell(fmtDuration(it.duration))
      );
      if (withExtend) {
        const parts = [];
        if (isActive && ext.scene_punish_remain !== undefined) parts.push(`剩余 ${ext.scene_punish_remain} ${unit}`);
        if (ext.scene_punish_num !== undefined) parts.push(`共 ${ext.scene_punish_num} ${unit}`);
        tr.append(cell(parts.join(' / ')));
      }
      tr.append(cell(it.reason || it.strategy_desc || '—', 'reason-cell'));
      return tr;
    });

    return el(
      'div',
      { class: 'table-wrap' },
      el('table', { class: 'data-table' }, el('thead', null, el('tr', null, headCells.map((c) => el('th', { text: c })))), el('tbody', null, rows))
    );
  }

  function reportResult(result) {
    if (result === '有罪') return ['已处罚', 'pill red'];
    if (result === '无罪') return ['监控中', 'pill blue'];
    return ['已受理', 'pill gray'];
  }

  function renderReport(wrap, report) {
    if (!report) {
      if (state.detail.account && state.detail.account.collectStatus === 'running') {
        wrap.append(el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台采集举报数据…'));
      } else {
        wrap.append(emptyBlock('暂无举报数据', '点击「立即采集」从游戏安全中心获取举报查询数据。'));
      }
      return;
    }
    const items = Array.isArray(report.items) ? report.items : [];
    if (!items.length) {
      wrap.append(el('p', { class: 'muted empty-line', text: '没有举报记录。' }));
      wrap.append(el('p', { class: 'fetched-at', text: `数据采集时间：${fmtDateTime(report.fetchedAt)}` }));
      return;
    }
    const rows = items.map((it) => {
      const [label, cls] = reportResult(it.result);
      return el(
        'tr',
        null,
        cell(it.game_name || (it.game_id ? `游戏 ${it.game_id}` : '—')),
        cell(fmtTimestamp(it.report_stmp)),
        cell(it.role_name),
        el('td', null, el('span', { class: cls, text: label })),
        cell(typeof it.rank === 'number' && it.rank > 0 ? `${it.rank} 星` : '—')
      );
    });
    wrap.append(
      el(
        'section',
        { class: 'data-section' },
        el('h3', { class: 'section-title' }, '举报记录', el('span', { class: 'count', text: String(items.length) })),
        el(
          'div',
          { class: 'table-wrap' },
          el(
            'table',
            { class: 'data-table' },
            el('thead', null, el('tr', null, ['游戏', '举报时间', '角色', '处理结果', '我的评价'].map((c) => el('th', { text: c })))),
            el('tbody', null, rows)
          )
        )
      )
    );
    wrap.append(el('p', { class: 'fetched-at', text: `数据采集时间：${fmtDateTime(report.fetchedAt)}` }));
  }

  /* ---------------------------- 腾讯游戏信用 ---------------------------- */

  function svgEl(tag, attrs = {}, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function historyChart(history, { ariaLabel = '最近 15 天信用分变化曲线', extraClass = '' } = {}) {
    const W = 620;
    const H = 180;
    const padL = 44;
    const padR = 18;
    const padT = 18;
    const padB = 32;
    const scores = history.map((h) => Number(h.score));
    let min = Math.min(...scores);
    let max = Math.max(...scores);
    if (min === max) {
      min -= 5;
      max += 5;
    }
    const span = max - min || 1;
    const x = (i) =>
      history.length === 1 ? padL + (W - padL - padR) / 2 : padL + ((W - padL - padR) * i) / (history.length - 1);
    const y = (v) => padT + ((max - v) / span) * (H - padT - padB);

    const svg = svgEl('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: `credit-chart${extraClass ? ` ${extraClass}` : ''}`,
      role: 'img',
      'aria-label': ariaLabel,
    });
    for (const v of [max, (max + min) / 2, min]) {
      const yy = y(v);
      svg.append(svgEl('line', { x1: padL, y1: yy, x2: W - padR, y2: yy, class: 'chart-grid' }));
      svg.append(
        svgEl('text', { x: padL - 8, y: yy + 4, class: 'chart-label', 'text-anchor': 'end' }, String(Math.round(v)))
      );
    }
    if (history.length > 1) {
      const pts = history
        .map((h, i) => `${x(i).toFixed(1)},${y(Number(h.score)).toFixed(1)}`)
        .join(' ');
      svg.append(svgEl('polyline', { points: pts, class: 'chart-line', fill: 'none' }));
    }
    history.forEach((h, i) => {
      const cx = x(i);
      const cy = y(Number(h.score));
      svg.append(svgEl('circle', { cx, cy, r: 3.5, class: 'chart-dot' }));
      if (i === 0 || i === history.length - 1 || history.length <= 5) {
        svg.append(
          svgEl(
            'text',
            {
              x: cx,
              y: H - 10,
              class: 'chart-label',
              'text-anchor': i === 0 ? 'start' : i === history.length - 1 ? 'end' : 'middle',
            },
            h.date || ''
          )
        );
      }
    });
    return el('div', { class: 'credit-chart-wrap' }, svg);
  }

  function historyTable(history) {
    const rows = history.map((h, i) => {
      const prev = i > 0 ? Number(history[i - 1].score) : null;
      const delta = prev === null ? null : Number(h.score) - prev;
      const deltaText = delta === null ? '—' : delta > 0 ? `+${delta}` : String(delta);
      const deltaCls = delta === null ? '' : delta > 0 ? 'text-up' : delta < 0 ? 'text-down' : '';
      return el('tr', null, cell(h.date), cell(h.score), el('td', { class: deltaCls, text: deltaText }));
    });
    return el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table compact' },
        el('thead', null, el('tr', null, ['日期', '信用分', '较前一日'].map((c) => el('th', { text: c })))),
        el('tbody', null, rows)
      )
    );
  }

  function renderCredit(wrap, credit, account) {
    const status = account.creditStatus || 'idle';
    const hasSession = !!account.hasCreditSession;

    if (status === 'running' && !credit) {
      wrap.append(
        el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台获取腾讯游戏信用数据…')
      );
    }

    const actions = el('div', { class: 'credit-actions' });
    if (hasSession) {
      actions.append(
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: status === 'running' ? '获取中…' : '刷新信用分',
          disabled: status === 'running',
          onclick: (e) => refreshCredit(account.id, e),
        })
      );
    }
    actions.append(
      el('button', {
        class: 'btn primary small',
        type: 'button',
        text: hasSession ? '重新扫码登录信用分' : '扫码登录腾讯游戏信用',
        onclick: (e) => {
          e.stopPropagation();
          openCreditQr(account.id);
        },
      })
    );

    if (!credit) {
      const desc =
        status === 'error' || status === 'expired'
          ? account.creditError || '获取信用分失败'
          : status === 'running'
            ? '请稍候，信用分与最近 15 天数据获取完成后会自动展示。'
            : '请扫码登录腾讯游戏信用，登录成功后将展示最新信用分、本次评估时间与最近 15 天信用分变化。';
      wrap.append(el('div', { class: 'empty small' }, el('h3', { text: '暂无腾讯游戏信用数据' }), el('p', { class: 'muted', text: desc }), el('div', { class: 'empty-actions' }, actions)));
      return;
    }

    if (account.creditError) {
      wrap.append(
        el(
          'div',
          { class: 'banner warn' },
          el(
            'div',
            {},
            el('strong', { text: status === 'expired' ? '腾讯游戏信用会话已失效' : '信用分数据获取存在问题' }),
            el('div', { text: account.creditError })
          ),
          el('button', {
            class: 'btn ghost small',
            type: 'button',
            text: '重新扫码登录信用分',
            onclick: (e) => {
              e.stopPropagation();
              openCreditQr(account.id);
            },
          })
        )
      );
    }

    wrap.append(
      el(
        'section',
        { class: 'data-section credit-hero' },
        el(
          'div',
          { class: 'credit-hero-main' },
          el('div', { class: 'credit-hero-label', text: '当前信用分' }),
          el(
            'div',
            { class: 'credit-hero-score' },
            el('strong', { text: credit.score !== null && credit.score !== undefined ? String(credit.score) : '—' }),
            el('span', { text: '分' })
          ),
          el('div', {
            class: 'credit-hero-time',
            text: `本次评估时间：${credit.mtime ? fmtCreditDate(credit.mtime) : '—'}`,
          })
        ),
        actions
      )
    );

    const history = Array.isArray(credit.history) ? credit.history : [];
    const section = el('section', { class: 'data-section' });
    section.append(
      el('h3', { class: 'section-title' }, '最近 15 天信用分变化', el('span', { class: 'count', text: String(history.length) }))
    );
    if (!history.length) {
      section.append(el('p', { class: 'muted empty-line', text: credit.historyError || '暂无最近 15 天信用分数据。' }));
    } else {
      section.append(historyChart(history));
      section.append(historyTable(history));
    }
    wrap.append(section);
    wrap.append(el('p', { class: 'fetched-at', text: `信用分数据获取时间：${fmtDateTime(credit.fetchedAt)}` }));
  }

  /* ---------------------------- 穿越火线安全分 ---------------------------- */

  function cfHistoryTable(history) {
    const rows = history.map((h) => {
      const delta = Number(h.delta);
      const deltaText = Number.isFinite(delta) ? (delta > 0 ? `+${delta}` : String(delta)) : '—';
      const deltaCls = Number.isFinite(delta) ? (delta > 0 ? 'text-up' : delta < 0 ? 'text-down' : '') : '';
      return el(
        'tr',
        null,
        cell(h.date),
        cell(h.score),
        el('td', { class: deltaCls, text: deltaText }),
        cell(h.reason || '—', 'reason-cell')
      );
    });
    return el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table compact' },
        el(
          'thead',
          null,
          el('tr', null, ['日期', '安全分', '变动', '原因'].map((c) => el('th', { text: c })))
        ),
        el('tbody', null, rows)
      )
    );
  }

  function renderCf(wrap, cf, account) {
    const status = account.cfStatus || 'idle';
    const hasSession = !!account.hasCfSession;

    if (status === 'running' && !cf) {
      wrap.append(
        el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台获取穿越火线安全分数据…')
      );
    }

    const actions = el('div', { class: 'credit-actions' });
    if (hasSession) {
      actions.append(
        el('button', {
          class: 'btn ghost small',
          type: 'button',
          text: status === 'running' ? '获取中…' : '刷新安全分',
          disabled: status === 'running',
          onclick: (e) => refreshCf(account.id, e),
        })
      );
    }
    actions.append(
      el('button', {
        class: 'btn primary small',
        type: 'button',
        text: hasSession ? '重新扫码登录安全分' : '扫码登录穿越火线安全分',
        onclick: (e) => {
          e.stopPropagation();
          openCfQr(account.id);
        },
      })
    );

    if (!cf) {
      const desc =
        status === 'error' || status === 'expired'
          ? account.cfError || '获取穿越火线安全分失败'
          : status === 'running'
            ? '请稍候，安全分与历史数据获取完成后会自动展示。'
            : '请扫码登录穿越火线安全分，登录成功后将展示当前最新安全分、绑定大区/角色与安全分历史。';
      wrap.append(
        el(
          'div',
          { class: 'empty small' },
          el('h3', { text: '暂无穿越火线安全分数据' }),
          el('p', { class: 'muted', text: desc }),
          el('div', { class: 'empty-actions' }, actions)
        )
      );
      return;
    }

    if (account.cfError) {
      wrap.append(
        el(
          'div',
          { class: 'banner warn' },
          el(
            'div',
            {},
            el('strong', { text: status === 'expired' ? '穿越火线安全分会话已失效' : '安全分数据获取存在问题' }),
            el('div', { text: account.cfError })
          ),
          el('button', {
            class: 'btn ghost small',
            type: 'button',
            text: '重新扫码登录安全分',
            onclick: (e) => {
              e.stopPropagation();
              openCfQr(account.id);
            },
          })
        )
      );
    }

    const area = cf.areaName || account.cfAreaName || '—';
    const role = cf.nickname || account.cfNickname || '—';
    const scoreText = cf.score !== null && cf.score !== undefined ? String(cf.score) : account.cfScore != null ? String(account.cfScore) : '—';
    wrap.append(
      el(
        'section',
        { class: 'data-section credit-hero cf-hero' },
        el(
          'div',
          { class: 'credit-hero-main' },
          el('div', { class: 'credit-hero-label', text: '当前穿越火线安全分' }),
          el(
            'div',
            { class: 'credit-hero-score' },
            el('strong', { text: scoreText }),
            el('span', { text: '分' })
          ),
          el('div', { class: 'credit-hero-time', text: `绑定大区/角色：${area} · ${role}` }),
          el('div', {
            class: 'credit-hero-time cf-time-sub',
            text: `${cf.day || '今日'} 当前角色累计对局时长：${cf.sumTime !== '' && cf.sumTime !== undefined && cf.sumTime !== null ? cf.sumTime : '—'} · 昨日累计对局时长：${cf.lastSumTime !== '' && cf.lastSumTime !== undefined && cf.lastSumTime !== null ? cf.lastSumTime : '—'}`,
          })
        ),
        actions
      )
    );

    const history = Array.isArray(cf.history) ? cf.history : [];
    // 接口返回按日期从新到旧，图表按时间升序展示
    const ascending = [...history].reverse();
    const section = el('section', { class: 'data-section' });
    section.append(
      el('h3', { class: 'section-title' }, '安全分历史', el('span', { class: 'count', text: String(history.length) }))
    );
    if (!history.length) {
      section.append(el('p', { class: 'muted empty-line', text: '暂无穿越火线安全分历史记录。' }));
    } else {
      section.append(historyChart(ascending, { ariaLabel: '穿越火线安全分历史变化曲线', extraClass: 'cf-chart' }));
      section.append(cfHistoryTable(ascending));
    }
    wrap.append(section);
    wrap.append(el('p', { class: 'fetched-at', text: `安全分数据获取时间：${fmtDateTime(cf.fetchedAt)}` }));
  }

  /* ---------------------------- 顶栏与启动 ---------------------------- */

  $('#addBtn').addEventListener('click', () => addAccount());

  $('#logoutBtn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    location.href = '/login';
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshAccounts().catch(() => {});
      scheduleListPoll();
      if (state.view === 'detail') loadDetail().catch(() => {});
    }
  });

  async function boot() {
    try {
      const { user } = await api('/api/auth/me');
      $('#userName').textContent = user.username;
    } catch {
      return;
    }
    await refreshAccounts().catch((err) => toast(err.message || '加载账号列表失败'));
    scheduleListPoll();
  }

  boot();
})();
