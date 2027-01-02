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
      done: [],
      error: ['获取失败', 'pill red'],
      expired: ['需重新登录', 'pill red'],
    };
    return map[account.creditStatus] || [account.creditStatus || '未登录', 'pill gray'];
  }

  function cfStatusInfo(account) {
    const map = {
      idle: ['未登录', 'pill gray'],
      running: ['获取中…', 'pill amber'],
      done: [],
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
      done: '',
      error: '采集失败',
    };
    return map[account.collectStatus] ?? (account.collectStatus || '未采集');
  }

  function avatarEl(account) {
    if (account.avatar) {
      const img = el('img', { class: 'avatar', src: account.avatar, alt: '', referrerPolicy: 'no-referrer' });
      img.addEventListener('error', () => img.replaceWith(avatarFallback(account)));
      return img;
    }
    return avatarFallback(account);
  }

  function avatarFallback(account) {
    const label = (account.cfNickname || account.nickname || account.uid || PLATFORM_LABEL[account.platform] || '?').slice(0, 1);
    return el('span', { class: `avatar fallback ${account.platform}`, text: label, 'aria-hidden': 'true' });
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
    bulkRefresh: null,
    accountSort: { key: null, direction: 'descending' },
    activeTag: null,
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
    const delay = state.bulkRefresh?.running || hasRunningAccount() ? 1500 : 5000;
    state.listTimer = setTimeout(async () => {
      await refreshAccounts().catch(() => {});
      scheduleListPoll();
    }, delay);
  }

  async function refreshAccounts() {
    const { accounts, refresh } = await api('/api/accounts');
    if (state.bulkRefresh?.running && refresh && !refresh.running) {
      toast(`刷新完成：${refresh.total - refresh.failed}/${refresh.total} 个账号成功${refresh.failed ? `，${refresh.failed} 个账号有采集问题` : ''}`);
    }
    state.bulkRefresh = refresh;
    updateRefreshButton(accounts.length);
    const sig = JSON.stringify(accounts);
    if (sig === state.accountsSig) return;
    state.accounts = accounts;
    state.accountsSig = sig;
    renderAccounts();
    if (state.view === 'detail') {
      const acc = accounts.find((a) => a.id === state.detail.id);
      if (acc) {
        state.detail.account = acc;
        renderDetailHeader();
      }
    }
  }

  function renderTagGroups(wrap, accounts) {
    const groups = new Map();
    for (const account of accounts) {
      for (const tag of account.tags || []) {
        if (!groups.has(tag.label)) groups.set(tag.label, { tag, accounts: [], maxScore: -Infinity, maxEndAt: -Infinity });
        const entry = groups.get(tag.label);
        entry.accounts.push(account);
        if (Number.isFinite(tag.score)) entry.maxScore = Math.max(entry.maxScore, tag.score);
        if (Number.isFinite(tag.endAt)) entry.maxEndAt = Math.max(entry.maxEndAt, tag.endAt);
      }
    }
    if (!groups.size) return;
    if (state.activeTag && !groups.has(state.activeTag)) state.activeTag = null;

    const GROUP_ORDER = { credit: 0, cf: 1, ban: 2, banMatch: 3 };
    const compareTags = (a, b) => {
      const groupDiff = (GROUP_ORDER[a.tag.group] ?? 9) - (GROUP_ORDER[b.tag.group] ?? 9);
      if (groupDiff) return groupDiff;
      if (a.tag.group === 'credit') return b.maxScore - a.maxScore || a.tag.level - b.tag.level;
      if (a.tag.group === 'cf') return b.maxScore - a.maxScore;
      return b.maxEndAt - a.maxEndAt;
    };
    const sortedEntries = [...groups.values()].sort(compareTags);
    const sortedGroups = new Map();
    for (const entry of sortedEntries) {
      if (!sortedGroups.has(entry.tag.group)) sortedGroups.set(entry.tag.group, []);
      sortedGroups.get(entry.tag.group).push(entry);
    }
    const visible = state.activeTag ? groups.get(state.activeTag).accounts : accounts;
    const box = el(
      'div',
      { class: 'tag-groups', role: 'group', 'aria-label': '分组标签' },
      el('div', { class: 'tag-groups-title', text: '分组标签' }),
      el(
        'div',
        { class: 'tag-group-buttons' },
        [...sortedGroups.entries()].map(([groupName, entries]) => el(
          'div',
          { class: `tag-group-cluster tag-cluster-${groupName}` },
          entries.map(({ tag, accounts: taggedAccounts }) => el(
            'button',
            {
              class: `tag-group-btn tag-${tag.group} tag-level-${tag.level}${state.activeTag === tag.label ? ' active' : ''}`,
              type: 'button',
              'aria-pressed': state.activeTag === tag.label ? 'true' : 'false',
              onclick: () => {
                state.activeTag = state.activeTag === tag.label ? null : tag.label;
                renderAccounts();
              },
            },
            el('span', { class: 'tag-group-name', text: tag.label }),
            el('span', { class: 'tag-group-count', text: String(taggedAccounts.length) })
          ))
        ))
      )
    );
    wrap.append(box);
    return visible;
  }

  function renderAccounts() {
    const wrap = $('#accounts');
    const scrollLeft = $('.table-wrap', wrap)?.scrollLeft ?? 0;
    const focusedSortKey = wrap.contains(document.activeElement) ? document.activeElement.dataset.sortKey : null;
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

    const visibleAccounts = renderTagGroups(wrap, state.accounts);

    const columns = [
      ['账号'], ['状态'], ['处罚记录'], ['举报记录'],
      ['腾讯游戏信用分', 'creditScore'], ['近 2 天信用分变化', 'creditChange2d'], ['穿越火线安全分', 'cfScore'], ['数据更新时间'], ['操作'],
    ];
    const { key, direction } = state.accountSort;
    const accounts = key ? [...visibleAccounts].sort((a, b) => {
      const left = a[key];
      const right = b[key];
      if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
      if (!Number.isFinite(right)) return -1;
      return direction === 'ascending' ? left - right : right - left;
    }) : visibleAccounts;
    const tableWrap = el(
      'div',
      { class: 'table-wrap account-table-wrap', tabIndex: 0, role: 'region', 'aria-label': '账号列表' },
      el(
        'table',
        { class: 'data-table account-table' },
        el('thead', null, el('tr', null, columns.map(([text, sortKey]) => {
          if (!sortKey) return el('th', { scope: 'col', text });
          const active = key === sortKey;
          return el(
            'th',
            { scope: 'col', 'aria-sort': active ? direction : null },
            el(
              'button',
              { class: 'account-sort', type: 'button', dataset: { sortKey }, onclick: () => {
                state.accountSort = { key: sortKey, direction: active && direction === 'descending' ? 'ascending' : 'descending' };
                renderAccounts();
              } },
              text,
              el('span', { 'aria-hidden': 'true', text: active ? (direction === 'ascending' ? '↑' : '↓') : '↕' })
            )
          );
        }))),
        el('tbody', null, accounts.map(renderAccountRow))
      )
    );
    wrap.append(tableWrap);
    tableWrap.scrollLeft = scrollLeft;
    if (focusedSortKey) $(`[data-sort-key="${focusedSortKey}"]`, tableWrap)?.focus({ preventScroll: true });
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
      el('strong', { text: hasScore ? `${account.creditScore} 分` : '—' }),
      statusText ? el('span', { class: statusCls, text: statusText }) : null
    );

    let sub;
    if (!hasScore) {
      if (account.creditStatus === 'running') sub = '正在获取最新信用分与最近 15 天数据…';
      else sub = account.creditError || (account.hasCreditSession ? '尚未获取信用分' : '尚未登录腾讯游戏信用');
    }

    let btn = null;
    if (creditNeedsLogin(account)) {
      btn = qrIconButton(account.hasCreditSession ? '重新扫码登录信用分' : '扫码登录腾讯游戏信用', () => openCreditQr(account.id), 'primary', account.creditStatus === 'running');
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
      { class: 'account-cell-details' },
      main,
      sub ? el('div', { class: 'muted small-text', text: sub }) : null,
      btn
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
      el('strong', { text: hasScore ? `${account.cfScore} 分` : '—' }),
      statusText ? el('span', { class: statusCls, text: statusText }) : null
    );

    let sub;
    if (!hasScore) {
      if (account.cfStatus === 'running') sub = '正在获取最新安全分与安全分历史…';
      else sub = account.cfError || (account.hasCfSession ? '尚未获取安全分' : '尚未登录穿越火线安全分');
    }

    let btn = null;
    if (cfNeedsLogin(account)) {
      btn = qrIconButton(account.hasCfSession ? '重新扫码登录安全分' : '扫码登录穿越火线安全分', () => openCfQr(account.id), 'primary', account.cfStatus === 'running');
    }

    return el(
      'div',
      { class: 'account-cell-details' },
      main,
      sub ? el('div', { class: 'muted small-text', text: sub }) : null,
      btn
    );
  }

  function accountActionIcon(path) {
    return svgEl(
      'svg',
      { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      svgEl('path', { d: path })
    );
  }

  function qrIconButton(label, onclick, variant = 'ghost', disabled = false) {
    return el(
      'button',
      { class: `btn ${variant} small icon-btn`, type: 'button', title: label, 'aria-label': label, disabled, onclick },
      accountActionIcon('M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h2v2h-2z M21 13v4 M13 21h4 M21 21h.01')
    );
  }

  function renderAccountRow(account) {
    const change = account.creditChange2d;
    const changeClass = change > 0 ? 'text-up' : change < 0 ? 'text-down' : '';
    const updatedAt = [account.lastCollectAt, account.creditCollectAt, account.cfCollectAt].filter(Boolean).sort().at(-1);
    const collecting = account.collectStatus === 'running';
    const collectLabel = collecting ? '采集中…' : '立即采集';
    const collectStatusText = collectText(account);
    const actions = el('div', { class: 'account-actions' });
    actions.append(
      el(
        'button',
        { class: 'btn ghost small icon-btn', type: 'button', title: collectLabel, 'aria-label': collectLabel, disabled: collecting, onclick: (e) => collectNow(account.id, e) },
        accountActionIcon('M20 7v5h-5 M4 17v-5h5 M4.9 8a8 8 0 0 1 13.5-2L20 8 M4 16l1.6 2a8 8 0 0 0 13.5-2')
      )
    );
    actions.append(
      qrIconButton('重新扫码登录账号', () => relogin(account.id))
    );
    actions.append(
      el(
        'button',
        { class: 'btn danger-ghost small icon-btn', type: 'button', title: '删除账号', 'aria-label': '删除账号', onclick: () => removeAccount(account.id) },
        accountActionIcon('M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7')
      )
    );

    return el(
      'tr',
      { onclick: (event) => {
        if (!event.target.closest('button, .account-row-actions') && !window.getSelection()?.toString()) {
          openDetail(account.id);
        }
      } },
      el(
        'th',
        { scope: 'row' },
        el(
          'button',
          { class: 'account-identity', type: 'button', dataset: { accountId: account.id }, 'aria-haspopup': 'dialog', onclick: () => openDetail(account.id) },
          avatarEl(account),
          el(
            'span',
            null,
            el('span', { text: account.cfNickname || account.nickname || `${PLATFORM_LABEL[account.platform]} 账号` }),
            el('span', { class: 'card-tags' }, platformBadge(account.platform), el('span', { class: 'muted small-text', text: account.cfAreaName || account.uid || '—' }))
          )
        )
      ),
      el(
        'td',
        { class: 'account-status' },
        statusPill(account),
        collectStatusText ? el('div', { class: account.collectStatus === 'error' ? 'text-danger' : 'muted', text: collectStatusText }) : null,
        account.lastError ? el('div', { class: 'text-danger small-text', text: account.lastError }) : null
      ),
      cell(account.punishCount ?? 0),
      cell(account.reportCount ?? 0),
      el('td', null, creditSummaryEl(account)),
      cell(change > 0 ? `+${change}` : change, changeClass),
      el('td', null, cfSummaryEl(account)),
      el(
        'td',
        null,
        el(
          'div',
          { class: 'update-time-cell' },
          el('span', { class: 'update-time-last', text: fmtDateTime(updatedAt) }),
          el('span', { class: 'update-time-next', text: `下次 ${fmtDateTime(account.nextRefreshAt)}` })
        )
      ),
      el('td', { class: 'account-row-actions' }, actions)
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
      const { account } = res;
      const errors = [account.lastError, account.hasCreditSession && account.creditError, account.hasCfSession && account.cfError].filter(Boolean);
      toast(errors.length ? `采集完成，但存在问题：${errors.join('；')}` : '采集完成');
    } catch (err) {
      toast(err.message || '采集失败');
    } finally {
      await refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) await loadDetail().catch(() => {});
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

  async function relogin(accountId) {
    await openReloginQr(accountId);
  }

  async function removeAccount(accountId) {
    if (!confirm('确定删除该账号吗？本地保存的会话和采集数据会一并删除。')) return;
    try {
      await api(`/api/accounts/${accountId}`, { method: 'DELETE' });
      if (state.qr.open && state.qr.targetAccountId === accountId) closeQr();
      toast('已删除');
      await refreshAccounts().catch(() => {});
      if (state.view === 'detail' && state.detail.id === accountId) closeDetail();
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
    if (ev.key === 'Escape' && state.qr.open) {
      ev.preventDefault();
      closeQr();
    }
  });

  /* ---------------------------- 详情 ---------------------------- */

  const detailDrawer = $('#detailView');

  function openDetail(accountId) {
    state.view = 'detail';
    state.detail = {
      id: accountId, tab: 'punish', data: null, sig: '', timer: null, loading: false,
      account: state.accounts.find((a) => a.id === accountId) || null,
    };
    detailDrawer.append(qrModal, $('#toast'));
    detailDrawer.showModal();
    updateTabs();
    $('#detailHead').textContent = '';
    $('#detailContent').textContent = '';
    $('#detailContent').append(el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在加载数据…'));
    loadDetail().catch(() => {});
    scheduleDetailPoll();
  }

  function closeDetail() {
    const accountId = state.detail.id;
    state.view = 'list';
    state.detail.id = null;
    clearTimeout(state.detail.timer);
    if (state.qr.open) closeQr();
    document.body.append(qrModal, $('#toast'));
    detailDrawer.close();
    const trigger = [...document.querySelectorAll('.account-identity')].find((button) => button.dataset.accountId === String(accountId));
    (trigger || $('#addBtn')).focus({ preventScroll: true });
  }

  function scheduleDetailPoll() {
    clearTimeout(state.detail.timer);
    const detail = state.detail;
    if (!detail.id) return;
    detail.timer = setTimeout(async () => {
      if (!document.hidden) await loadDetail().catch(() => {});
      if (state.detail === detail) scheduleDetailPoll();
    }, 2500);
  }

  async function loadDetail() {
    const detail = state.detail;
    const id = detail.id;
    if (!id || detail.loading) return;
    detail.loading = true;
    try {
      const data = await api(`/api/accounts/${id}/data`);
      if (state.detail !== detail || detail.id !== id) return;
      state.detail.account = data.account;
      const sig = JSON.stringify(data);
      if (sig !== state.detail.sig) {
        state.detail.sig = sig;
        state.detail.data = data;
        renderDetailHeader();
        renderDetailContent();
      }
    } catch (err) {
      if (state.detail === detail && detail.id === id && err.status === 404) {
        toast('账号不存在或已删除');
        closeDetail();
      }
    } finally {
      detail.loading = false;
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

  $('#closeDetailBtn').addEventListener('click', closeDetail);
  detailDrawer.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeDetail();
  });
  detailDrawer.addEventListener('click', (event) => {
    if (event.target === detailDrawer) closeDetail();
  });

  function renderDetailHeader() {
    const account = state.detail.account;
    const head = $('#detailHead');
    if (!account) return;
    head.textContent = '';
    const name = account.cfNickname || account.nickname || `${PLATFORM_LABEL[account.platform]} 账号`;
    const subtitle = account.cfAreaName || (account.uid !== name ? account.uid : null);

    const actions = el('div', { class: 'detail-actions' });
    if (creditNeedsLogin(account)) {
      actions.append(
        qrIconButton(account.hasCreditSession ? '重新扫码登录信用分' : '扫码登录腾讯游戏信用', () => openCreditQr(account.id))
      );
    }
    if (cfNeedsLogin(account)) {
      actions.append(
        qrIconButton(account.hasCfSession ? '重新扫码登录安全分' : '扫码登录穿越火线安全分', () => openCfQr(account.id))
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
    actions.append(qrIconButton('重新扫码登录账号', () => relogin(account.id)));
    actions.append(el('button', { class: 'btn danger-ghost small', type: 'button', text: '删除', onclick: () => removeAccount(account.id) }));

    head.append(
      el(
        'div',
        { class: 'detail-head-card' },
        avatarEl(account),
        el(
          'div',
          { class: 'detail-title' },
          el('div', { class: 'detail-name', text: name }),
          el(
            'div',
            { class: 'card-tags' },
            platformBadge(account.platform),
            statusPill(account),
            subtitle ? el('span', { class: 'muted small-text', text: subtitle }) : null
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
    const tab = state.detail.tab;
    const scrollPositions = new Map([...wrap.querySelectorAll('.record-scroll')].map((region) => [
      region.getAttribute('aria-label'),
      [region.scrollTop, $('.table-wrap', region)?.scrollLeft ?? 0],
    ]));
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
            el('div', { text: '处罚、举报、游戏信用和安全分数据会在采集后自动刷新。' })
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
          ? qrIconButton('重新扫码登录账号', () => relogin(account.id), 'primary')
          : el('button', { class: 'btn ghost small', type: 'button', text: '立即重试', onclick: (e) => collectNow(account.id, e) })
      );
      wrap.append(banner);
    }

    if (tab === 'punish') renderPunish(wrap, data.punish);
    else if (tab === 'report') renderReport(wrap, data.report);
    else if (tab === 'cf') renderCf(wrap, data.cf, account);
    else renderCredit(wrap, data.credit, account);
    wrap.querySelectorAll('.record-scroll').forEach((region) => {
      const position = scrollPositions.get(region.getAttribute('aria-label'));
      if (!position) return;
      const [top, left] = position;
      region.scrollTop = top;
      const table = $('.table-wrap', region);
      if (table) table.scrollLeft = left;
    });
  }

  function cell(text, cls) {
    return el('td', { class: cls || '', text: text === undefined || text === null || text === '' ? '—' : String(text) });
  }

  function recordSection(title, count, ...content) {
    return el(
      'section',
      { class: 'data-section record-section' },
      el('h3', { class: 'section-title' }, title, el('span', { class: 'count', text: String(count) })),
      count ? el('div', { class: 'record-scroll', tabIndex: 0, role: 'region', 'aria-label': title }, content) : content[0]
    );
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
      recordSection(
        '生效中处罚', active.length,
        active.length ? punishTable(active, hasExtend, true) : el('p', { class: 'muted empty-line', text: '当前没有生效中的处罚。' })
      ),
      recordSection(
        '历史处罚', history.length,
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

  function renderReport(wrap, report) {
    if (!report) {
      if (state.detail.account && state.detail.account.collectStatus === 'running') {
        wrap.append(el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台采集举报数据…'));
      } else {
        wrap.append(emptyBlock('暂无举报数据', '点击「立即采集」从游戏安全中心获取举报查询数据。'));
      }
      return;
    }
    const reports = Array.isArray(report.items) ? report.items : [];
    const punished = reports.filter((item) => item.result === '有罪');
    const successRate = reports.length ? new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 }).format(punished.length / reports.length) : '—';
    const stats = [['举报次数', reports.length], ['成功次数', punished.length], ['成功概率', successRate]];
    wrap.append(
      el('dl', { class: 'data-section report-stats', 'aria-label': '举报统计' }, stats.map(([label, value]) =>
        el('div', null, el('dt', { text: label }), el('dd', { text: String(value) }))
      ))
    );

    const seen = new Set();
    const items = punished
      .sort((a, b) => (Number(b.report_stmp) || 0) - (Number(a.report_stmp) || 0))
      .filter((item) => {
        const name = String(item.role_name ?? '').trim();
        if (!name) return true;
        if (seen.has(name)) return false;
        seen.add(name);
        return true;
      });
    if (!items.length) {
      wrap.append(el('p', { class: 'muted empty-line', text: '没有已处罚的举报记录。' }));
      wrap.append(el('p', { class: 'fetched-at', text: `数据采集时间：${fmtDateTime(report.fetchedAt)}` }));
      return;
    }
    const rows = items.map((it) =>
      el(
        'tr',
        null,
        cell(it.game_name || (it.game_id ? `游戏 ${it.game_id}` : '—')),
        cell(fmtTimestamp(it.report_stmp)),
        cell(it.role_name),
        el('td', null, el('span', { class: 'pill red', text: '已处罚' })),
        cell(typeof it.rank === 'number' && it.rank > 0 ? `${it.rank} 星` : '—')
      )
    );
    wrap.append(
      recordSection(
        '举报记录', items.length,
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
        el('tbody', null, rows.reverse())
      )
    );
  }

  function renderCredit(wrap, credit, account) {
    const status = account.creditStatus || 'idle';

    if (status === 'running' && !credit) {
      wrap.append(
        el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台获取腾讯游戏信用数据…')
      );
    }

    if (!credit) {
      const desc =
        status === 'error' || status === 'expired'
          ? account.creditError || '获取信用分失败'
          : status === 'running'
            ? '请稍候，信用分与最近 15 天数据获取完成后会自动展示。'
            : account.hasCreditSession
              ? '点击上方「立即采集」获取腾讯游戏信用数据。'
              : '请使用账号标题区的二维码按钮登录腾讯游戏信用。';
      wrap.append(emptyBlock('暂无腾讯游戏信用数据', desc));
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
          )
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
          )
        ),
        el('div', {
          class: 'credit-hero-time',
          text: `本次评估时间：${credit.mtime ? fmtCreditDate(credit.mtime) : '—'}`,
        })
      )
    );

    const history = Array.isArray(credit.history) ? credit.history : [];
    wrap.append(
      history.length
        ? recordSection('最近 15 天信用分变化', history.length, historyChart(history), historyTable(history))
        : recordSection('最近 15 天信用分变化', 0, el('p', { class: 'muted empty-line', text: credit.historyError || '暂无最近 15 天信用分数据。' }))
    );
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

    if (status === 'running' && !cf) {
      wrap.append(
        el('div', { class: 'loading-block' }, el('span', { class: 'spinner dark' }), '正在后台获取穿越火线安全分数据…')
      );
    }

    if (!cf) {
      const desc =
        status === 'error' || status === 'expired'
          ? account.cfError || '获取穿越火线安全分失败'
          : status === 'running'
            ? '请稍候，安全分与历史数据获取完成后会自动展示。'
            : account.hasCfSession
              ? '点击上方「立即采集」获取穿越火线安全分数据。'
              : '请使用账号标题区的二维码按钮登录穿越火线安全分。';
      wrap.append(emptyBlock('暂无穿越火线安全分数据', desc));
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
          )
        )
      );
    }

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
          )
        ),
        el('div', {
          class: 'credit-hero-time cf-time-sub',
          text: `${cf.day || '今日'} 当前角色累计对局时长：${cf.sumTime !== '' && cf.sumTime !== undefined && cf.sumTime !== null ? cf.sumTime : '—'} · 昨日累计对局时长：${cf.lastSumTime !== '' && cf.lastSumTime !== undefined && cf.lastSumTime !== null ? cf.lastSumTime : '—'}`,
        })
      )
    );

    const history = Array.isArray(cf.history) ? cf.history : [];
    wrap.append(
      history.length
        ? recordSection(
          '安全分历史', history.length,
          historyChart([...history].reverse(), { ariaLabel: '穿越火线安全分历史变化曲线', extraClass: 'cf-chart' }),
          cfHistoryTable(history)
        )
        : recordSection('安全分历史', 0, el('p', { class: 'muted empty-line', text: '暂无穿越火线安全分历史记录。' }))
    );
    wrap.append(el('p', { class: 'fetched-at', text: `安全分数据获取时间：${fmtDateTime(cf.fetchedAt)}` }));
  }

  /* ---------------------------- 顶栏与启动 ---------------------------- */

  const refreshAllBtn = $('#refreshAllBtn');
  let startingRefresh = false;
  function updateRefreshButton(accountCount = state.accounts.length) {
    const job = state.bulkRefresh;
    refreshAllBtn.disabled = startingRefresh || !!job?.running || !accountCount;
    $('span', refreshAllBtn).textContent = job?.running ? `刷新中 ${job.completed}/${job.total}` : '一键刷新';
  }

  refreshAllBtn.addEventListener('click', async () => {
    startingRefresh = true;
    updateRefreshButton();
    try {
      const { refresh } = await api('/api/accounts/refresh-all', { method: 'POST' });
      state.bulkRefresh = refresh;
      if (!refresh.running) toast('没有需要刷新的账号');
      scheduleListPoll();
    } catch (err) {
      toast(err.message);
    } finally {
      startingRefresh = false;
      updateRefreshButton();
    }
  });
  updateRefreshButton();

  const consoleLink = $('.console-nav a');
  const settingsBtn = $('#settingsBtn');
  const refreshTime = $('#refreshTime');
  const refreshMode = $('#refreshMode');
  const refreshIntervalDays = $('#refreshIntervalDays');
  const randomStart = $('#randomStart');
  const randomEnd = $('#randomEnd');
  const fixedTimeRow = $('#fixedTimeRow');
  const randomTimeRow = $('#randomTimeRow');
  const saveScheduleBtn = $('#saveScheduleBtn');
  const scheduleInputs = [refreshTime, refreshMode, refreshIntervalDays, randomStart, randomEnd];
  function setScheduleDisabled(disabled) {
    for (const input of scheduleInputs) input.disabled = disabled;
    saveScheduleBtn.disabled = disabled;
  }
  function syncScheduleMode() {
    const random = refreshMode.value === 'random';
    fixedTimeRow.hidden = random;
    randomTimeRow.hidden = !random;
  }
  refreshMode.addEventListener('change', syncScheduleMode);
  function showSettings(show) {
    $('#settingsView').hidden = !show;
    $('#listView').hidden = show;
    (show ? consoleLink : settingsBtn).removeAttribute('aria-current');
    (show ? settingsBtn : consoleLink).setAttribute('aria-current', 'page');
  }

  consoleLink.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showSettings(false);
  });

  settingsBtn.addEventListener('click', async () => {
    if (!$('#settingsView').hidden) return;
    showSettings(true);
    setScheduleDisabled(true);
    try {
      const settings = await api('/api/settings');
      refreshTime.value = settings.refreshTime;
      refreshMode.value = settings.refreshMode;
      refreshIntervalDays.value = settings.refreshIntervalDays;
      randomStart.value = settings.randomStart;
      randomEnd.value = settings.randomEnd;
      syncScheduleMode();
      setScheduleDisabled(false);
    } catch (err) {
      toast(err.message);
      showSettings(false);
    }
  });

  $('#refreshSchedule').addEventListener('submit', async (event) => {
    event.preventDefault();
    saveScheduleBtn.disabled = true;
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: {
          refreshMode: refreshMode.value,
          refreshTime: refreshTime.value,
          refreshIntervalDays: Number(refreshIntervalDays.value),
          randomStart: randomStart.value,
          randomEnd: randomEnd.value,
        },
      });
      toast('定时更新时间已保存');
      await refreshAccounts().catch(() => {});
    } catch (err) {
      toast(err.message);
    } finally {
      saveScheduleBtn.disabled = false;
    }
  });

  const importBtn = $('#importSessionsBtn');
  const sessionFile = $('#sessionFile');
  importBtn.addEventListener('click', () => sessionFile.click());
  sessionFile.addEventListener('change', async () => {
    const file = sessionFile.files[0];
    sessionFile.value = '';
    if (!file) return;
    importBtn.disabled = true;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('会话文件不能超过 10 MB');
      let archive;
      try { archive = JSON.parse(await file.text()); } catch { throw new Error('请选择有效的会话 JSON 文件'); }
      if (!confirm('导入将替换同一平台、同一账号的会话，是否继续？')) return;
      const { imported } = await api('/api/settings/sessions/import', { method: 'POST', body: archive });
      toast(`已导入 ${imported} 个账号的会话`);
      await refreshAccounts().catch(() => {});
    } catch (err) {
      toast(err.message);
    } finally {
      importBtn.disabled = false;
    }
  });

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
