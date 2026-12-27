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
      mode: 'add', // add | relogin
      targetAccountId: null,
      version: -1,
      timer: null,
      open: false,
      lastQrVersion: -1,
      switching: false,
    },
  };

  /* ---------------------------- 列表 ---------------------------- */

  function hasRunningAccount() {
    return state.accounts.some((a) => a.collectStatus === 'running');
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
            '点击右上角「添加账号」，选择 QQ 或微信并扫码登录。登录成功后会自动采集「处罚查询」和「举报查询」数据。'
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
  const qrLoading = $('#qrLoading');
  const qrLoadingText = $('#qrLoadingText');
  const qrOverlay = $('#qrOverlay');
  const qrOverlayText = $('#qrOverlayText');
  const qrStatus = $('#qrStatus');
  const qrRetryBtn = $('#qrRetryBtn');
  const qrTitle = $('#qrTitle');
  const qrSub = $('#qrSub');
  const qrTabs = $('#qrTabs');

  function qrResetUI() {
    qrImg.hidden = true;
    qrImg.removeAttribute('src');
    qrLoading.hidden = false;
    qrLoadingText.textContent = '正在获取二维码…';
    qrOverlay.hidden = true;
    qrOverlay.classList.remove('static');
    qrRetryBtn.hidden = true;
    qrStatus.className = 'qr-status';
    qrStatus.textContent = '正在获取二维码…';
  }

  function applyQrPlatformUI() {
    const platform = state.qr.platform;
    qrTitle.textContent = platform === 'wechat' ? '微信扫码登录' : 'QQ 扫码登录';
    qrSub.textContent =
      platform === 'wechat'
        ? '打开微信「扫一扫」，扫描下方二维码并在手机上确认登录'
        : '打开手机 QQ「扫一扫」，扫描下方二维码并在手机上确认登录';
    qrTabs.hidden = state.qr.mode !== 'add';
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

  function openQrModal(platform) {
    state.qr.platform = PLATFORMS.includes(platform) ? platform : 'qq';
    state.qr.open = true;
    applyQrPlatformUI();
    qrResetUI();
    qrModal.hidden = false;
  }

  async function createLoginSession(platform, targetAccountId) {
    const url = targetAccountId ? `/api/accounts/${targetAccountId}/relogin` : '/api/login-sessions';
    const res = await api(url, {
      method: 'POST',
      body: targetAccountId ? undefined : { platform },
    });
    return res.sessionId;
  }

  /** 为当前弹窗创建扫码会话（新添加不写库；重新扫码针对已有账号） */
  async function startQrSession() {
    const platform = state.qr.platform;
    const targetAccountId = state.qr.mode === 'relogin' ? state.qr.targetAccountId : null;
    const token = (state.qr.reqToken = (state.qr.reqToken || 0) + 1);
    state.qr.version = -1;
    state.qr.lastQrVersion = -1;
    try {
      const sessionId = await createLoginSession(platform, targetAccountId);
      // 弹窗可能已关闭、已切换平台或已重新请求，丢弃过期结果
      if (state.qr.reqToken !== token || !state.qr.open || state.qr.platform !== platform) {
        api(`/api/login-sessions/${sessionId}/stop`, { method: 'POST' }).catch(() => {});
        return;
      }
      state.qr.sessionId = sessionId;
      scheduleQrPoll(0);
    } catch (err) {
      if (state.qr.reqToken !== token || !state.qr.open || state.qr.platform !== platform) return;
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
    state.qr.lastQrVersion = -1;
    if (sid) api(`/api/login-sessions/${sid}/stop`, { method: 'POST' }).catch(() => {});
  }

  async function openAddQr(platform) {
    state.qr.mode = 'add';
    state.qr.targetAccountId = null;
    state.qr.platform = PLATFORMS.includes(platform) ? platform : 'qq';
    dropQrSession();
    openQrModal(state.qr.platform);
    await startQrSession();
  }

  async function openReloginQr(accountId) {
    const account = state.accounts.find((a) => a.id === accountId);
    state.qr.mode = 'relogin';
    state.qr.targetAccountId = accountId;
    state.qr.platform = account?.platform || 'qq';
    dropQrSession();
    openQrModal(state.qr.platform);
    await startQrSession();
  }

  function closeQr() {
    state.qr.open = false;
    state.qr.targetAccountId = null;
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
    if (state.qr.mode === 'relogin') {
      // 重新扫码的账号平台是固定的，不支持切换
      return;
    }
    if (state.qr.platform === platform && state.qr.sessionId) return;
    setQrPlatformBusy(true);
    dropQrSession();
    state.qr.platform = platform;
    applyQrPlatformUI();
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

  async function pollQr() {
    if (!state.qr.open || !state.qr.sessionId) return;
    const sessionId = state.qr.sessionId;
    let data;
    try {
      data = await api(`/api/login-sessions/${sessionId}?qrVersion=${state.qr.version}`);
    } catch (err) {
      if (state.qr.open && state.qr.sessionId === sessionId) {
        qrLoading.hidden = true;
        qrOverlay.hidden = true;
        qrRetryBtn.hidden = false;
        qrStatus.className = 'qr-status error';
        qrStatus.textContent = err.message || '获取二维码失败';
      }
      return;
    }
    if (!state.qr.open || state.qr.sessionId !== sessionId) return;

    const login = data.login;

    if (!login) {
      // 服务端已无该登录会话（被停止或服务重启）
      qrLoading.hidden = true;
      qrOverlay.hidden = true;
      qrRetryBtn.hidden = false;
      qrStatus.className = 'qr-status error';
      qrStatus.textContent = '登录会话已结束，请重新获取二维码';
      return;
    }

    if (login.state === 'success') {
      const isRelogin = state.qr.mode === 'relogin';
      const resultAccountId = login.resultAccountId || null;
      closeQr();
      toast(login.error ? `登录成功，但保存会话失败：${login.error}` : '登录成功，正在后台采集数据…');
      await refreshAccounts().catch(() => {});
      if (isRelogin && state.view === 'detail') await loadDetail().catch(() => {});
      return;
    }

    if (login.state === 'error' || login.state === 'expired') {
      qrLoading.hidden = true;
      qrOverlay.hidden = true;
      qrRetryBtn.hidden = false;
      qrStatus.className = 'qr-status error';
      qrStatus.textContent = login.error || login.message || '登录失败，请重试';
      return;
    }

    applyQrLogin(login);
    if (login.qrVersion > state.qr.version) state.qr.version = login.qrVersion;
    scheduleQrPoll(login.state === 'waiting' ? 700 : 500);
  }

  qrTabs.addEventListener('click', (ev) => {
    const tab = ev.target.closest('.qr-tab');
    if (!tab || tab.disabled) return;
    switchQrPlatform(tab.dataset.platform);
  });

  qrRetryBtn.addEventListener('click', async () => {
    if (!state.qr.open) return;
    dropQrSession();
    qrResetUI();
    await startQrSession();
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
            el('span', { text: `处罚 ${account.punishCount ?? 0} 条 · 举报 ${account.reportCount ?? 0} 条` })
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
    else renderReport(wrap, data.report);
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
