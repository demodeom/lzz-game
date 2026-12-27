/**
 * 腾讯游戏信用（https://gamecredit.qq.com）纯 HTTP 登录与数据采集。
 *
 * 流程（与官网 login-ui 弹层一致）：
 *  - QQ：xlogin 取 cookie → ptqrshow 二维码 + qrsig → ptqrlogin 轮询
 *        → check_sig 换 graph.qq.com cookie → POST oauth2.0/authorize 取 code
 *        → GET /connect?code=&appId=102053620&atype=QQ 换登录态
 *  - 微信：qrconnect 取 uuid → qrcode/<uuid> 取二维码 → 轮询 l/qrconnect
 *        → 拿到 wx_code → GET /connect?code=&appId=wxfe1251bd1e58b19e&atype=WX 换登录态
 *
 * 登录成功后：
 *  - GET /api/credit/login_status 校验登录态（login_type: 1=QQ, 2=微信）
 *  - GET /api/{qq|wx}/proxy/query_common_credit 获取最新信用分 score 与评估时间 mtime
 *  - GET /api/{qq|wx}/proxy/credit_info 获取 score_change（近 15 天信用分变化）
 */

import crypto from 'node:crypto';
import {
  CookieJar,
  SessionExpiredError,
  LoginError,
  __internals as gamesafeInternals,
} from './gamesafe.js';

const { request, sleep, followRedirects, hash33, getGtk, extractHtmlRedirect } = gamesafeInternals;

const BASE = 'https://gamecredit.qq.com';
const INDEX_URL = `${BASE}/static/web/index.html#/index`;
const LOGIN_UI = `${BASE}/login-ui/index.html`;

const QQ_APPID = '102053620';
const QQ_PT_APPID = '716027609';
const WX_APPID = 'wxfe1251bd1e58b19e';

const QQ_REDIRECT = `${LOGIN_UI}?cPageName=middle&type=QQ&backUrl=reload&appId=${QQ_APPID}`;
const WX_REDIRECT = `${LOGIN_UI}?cPageName=middle&type=WX&backUrl=reload&appId=${WX_APPID}`;
const QQ_LOGIN_JUMP = 'https://graph.qq.com/oauth2.0/login_jump';

const DEBUG = process.env.DEBUG_GAMESAFE === '1';
const HISTORY_DAYS = 15;

function debug(...args) {
  if (DEBUG) console.log('[gamecredit]', ...args);
}

function platformToAtype(platform) {
  return platform === 'wechat' ? 'WX' : 'QQ';
}

function platformToMode(platform) {
  return platform === 'wechat' ? 'wx' : 'qq';
}

/* ------------------------------------------------------------------ */
/* QQ 扫码登录                                                         */
/* ------------------------------------------------------------------ */

async function initQqLoginPage(jar) {
  const url =
    `https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=${QQ_PT_APPID}&daid=383&style=33` +
    `&login_text=${encodeURIComponent('登录')}&hide_title_bar=1&hide_border=1&target=self` +
    `&s_url=${encodeURIComponent(QQ_LOGIN_JUMP)}&pt_3rd_aid=${QQ_APPID}` +
    `&pt_feedback_link=${encodeURIComponent(`https://support.qq.com/products/77942?customInfo=.appid${QQ_APPID}`)}` +
    `&theme=2&verify_theme=`;
  try {
    const res = await request(url, { jar, headers: { Referer: 'https://graph.qq.com/' } });
    await res.arrayBuffer().catch(() => {});
  } catch (err) {
    debug('xlogin failed:', err?.message || err);
  }
}

async function createQqQr(jar) {
  const url =
    `https://xui.ptlogin2.qq.com/ssl/ptqrshow?appid=${QQ_PT_APPID}&e=2&l=M&s=3&d=72&v=4` +
    `&t=${Math.random()}&daid=383&pt_3rd_aid=${QQ_APPID}&u1=${encodeURIComponent(QQ_LOGIN_JUMP)}`;
  const res = await request(url, { jar, headers: { Referer: 'https://xui.ptlogin2.qq.com/' } });
  if (!res.ok) throw new LoginError(`获取信用分 QQ 二维码失败 (HTTP ${res.status})`);
  const png = Buffer.from(await res.arrayBuffer());
  const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
  if (!isPng) throw new LoginError('获取信用分 QQ 二维码失败：返回内容不是图片');
  const qrsig = jar.get('qrsig');
  if (!qrsig) throw new LoginError('获取信用分 QQ 二维码失败：未返回 qrsig');
  return { png, qrsig };
}

async function qqPoll(jar, qrsig) {
  const params = new URLSearchParams({
    u1: QQ_LOGIN_JUMP,
    ptqrtoken: String(hash33(qrsig)),
    ptredirect: '0',
    h: '1',
    t: '1',
    g: '1',
    from_ui: '1',
    ptlang: '2052',
    action: `0-0-${Date.now()}`,
    js_ver: '26111016',
    js_type: '1',
    login_sig: jar.get('pt_login_sig') || '',
    pt_uistyle: '40',
    aid: QQ_PT_APPID,
    daid: '383',
    pt_3rd_aid: QQ_APPID,
    pt_js_version: '526f1ebd',
  });
  const res = await request(`https://xui.ptlogin2.qq.com/ssl/ptqrlogin?${params.toString()}`, {
    jar,
    headers: { Referer: 'https://xui.ptlogin2.qq.com/' },
    timeout: 10000,
  });
  return await res.text();
}

function parsePtuiCB(text) {
  const m = String(text || '').match(/ptuiCB\(([\s\S]*?)\)/);
  if (!m) return null;
  const args = [];
  const re = /'((?:\\.|[^'\\])*)'/g;
  let mm;
  while ((mm = re.exec(m[1]))) {
    args.push(mm[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
  }
  return args.length >= 5 ? args : null;
}

async function completeQqLogin(jar, checkSigUrl) {
  const isCodeUrl = (u) => u.startsWith(BASE) && /[?&]code=/.test(u);

  const r1 = await followRedirects(checkSigUrl, {
    jar,
    headers: { Referer: 'https://xui.ptlogin2.qq.com/' },
    maxHops: 20,
    stopWhen: isCodeUrl,
  });
  debug('check_sig chain:', r1.visited);
  let codeUrl = r1.visited.find(isCodeUrl) || null;

  if (!codeUrl) {
    const pSkey = jar.get('p_skey') || '';
    debug(
      'cookies after check_sig:',
      jar
        .toJSON()
        .map((c) => `${c.name}@${c.domain}`)
        .join(', ')
    );
    if (!pSkey) {
      return { ok: false, message: '信用分 QQ 登录态获取失败（未拿到 p_skey），请重新扫码登录' };
    }

    const state = 'qqconnect_1';
    const showUrl =
      `https://graph.qq.com/oauth2.0/show?which=Login&display=pc&state=${state}` +
      `&client_id=${QQ_APPID}&response_type=code&scope=all&redirect_uri=${encodeURIComponent(QQ_REDIRECT)}`;

    let ui = jar.get('ui');
    if (!ui) {
      ui = crypto.randomUUID().toUpperCase();
      jar.set({
        name: 'ui',
        value: ui,
        domain: 'graph.qq.com',
        path: '/',
        expires: null,
        hostOnly: false,
        secure: false,
        httpOnly: false,
      });
    }

    const form = new URLSearchParams({
      response_type: 'code',
      client_id: QQ_APPID,
      redirect_uri: QQ_REDIRECT,
      scope: 'all',
      state,
      switch: '',
      from_ptlogin: '1',
      src: '1',
      update_auth: '1',
      openapi: '1010',
      g_tk: String(getGtk(pSkey)),
      auth_time: String(Date.now()),
      ui,
    });

    let status = 0;
    let location = '';
    let bodyText = '';
    try {
      const res = await request('https://graph.qq.com/oauth2.0/authorize', {
        method: 'POST',
        jar,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://graph.qq.com',
          Referer: showUrl,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        body: form.toString(),
      });
      status = res.status;
      location = res.headers.get('location') || '';
      bodyText = await res.text();
    } catch (err) {
      return { ok: false, message: `信用分 QQ 授权请求失败：${err.message}` };
    }
    debug('authorize response:', status, location, bodyText.slice(0, 300));

    if (location) {
      const next = new URL(location.replace(/&amp;/g, '&'), 'https://graph.qq.com/oauth2.0/authorize').toString();
      if (isCodeUrl(next)) {
        codeUrl = next;
      } else if (next.includes('oauth2.0/show')) {
        return { ok: false, message: '信用分 QQ 授权失败：未获得授权，请重新扫码登录' };
      }
    }

    if (!codeUrl && bodyText) {
      try {
        const json = JSON.parse(bodyText);
        if (json && json.ret === 0 && json.callback) {
          const cb = new URL(json.callback, 'https://graph.qq.com').toString();
          if (isCodeUrl(cb)) codeUrl = cb;
        } else if (json && json.ret !== undefined && json.ret !== 0) {
          return { ok: false, message: `信用分 QQ 授权失败：${json.msg || `ret=${json.ret}`}` };
        }
      } catch {
        const next = extractHtmlRedirect(bodyText, 'https://graph.qq.com/oauth2.0/authorize');
        if (next && isCodeUrl(next)) codeUrl = next;
      }
    }
  }

  if (!codeUrl) return { ok: false, message: '信用分 QQ 授权未返回 code，请重新扫码登录' };
  const u = new URL(codeUrl);
  return exchangeCode(jar, u.searchParams.get('code'), QQ_APPID, 'QQ');
}

async function runQqLogin(s, { onSuccess } = {}) {
  const jar = new CookieJar();
  const deadline = Date.now() + 5 * 60 * 1000;
  let attempts = 0;

  await initQqLoginPage(jar);

  while (!s.stopped && Date.now() < deadline) {
    s.state = 'starting';
    s.message = '正在获取信用分 QQ 登录二维码…';
    const qr = await createQqQr(jar);
    s.qrDataUrl = `data:image/png;base64,${qr.png.toString('base64')}`;
    s.qrVersion++;
    s.state = 'waiting';
    s.message = '请使用手机 QQ 扫描二维码登录腾讯游戏信用';

    let checkSigUrl = null;
    let lastCode = '';
    while (!s.stopped && Date.now() < deadline) {
      await sleep(1600);
      if (s.stopped) return;
      let text = '';
      try {
        text = await qqPoll(jar, qr.qrsig);
      } catch {
        continue;
      }
      const parsed = parsePtuiCB(text);
      if (!parsed) continue;
      const [code, , url, , msg] = parsed;
      if (code === lastCode && (code === '66' || code === '67')) continue;
      lastCode = code;
      debug('QQ poll code:', code, msg);

      if (code === '66') {
        s.state = 'waiting';
        s.message = '请使用手机 QQ 扫描二维码登录腾讯游戏信用';
      } else if (code === '67') {
        s.state = 'scanned';
        s.message = '已扫描，请在手机上确认登录';
      } else if (code === '65') {
        s.state = 'starting';
        s.message = '二维码已过期，正在刷新…';
        break;
      } else if (code === '0') {
        checkSigUrl = url;
        break;
      } else if (msg) {
        s.state = 'waiting';
        s.message = msg;
      }
    }

    if (s.stopped) return;
    if (checkSigUrl) {
      s.state = 'exchanging';
      s.message = '扫码成功，正在完成信用分登录…';
      const result = await completeQqLogin(jar, checkSigUrl);
      if (result.ok) {
        await finishLogin(s, jar, result, onSuccess);
        return;
      }
      throw new LoginError(result.message || '完成信用分 QQ 登录失败');
    }
    attempts++;
    if (attempts >= 5) {
      const err = new LoginError('二维码多次过期，请重新获取');
      err.expired = true;
      throw err;
    }
  }

  if (!s.stopped) {
    const err = new LoginError('二维码已过期，请重新获取');
    err.expired = true;
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 微信扫码登录                                                        */
/* ------------------------------------------------------------------ */

function extractWxUuid(html) {
  const m1 = html.match(/connect\/qrcode\/([A-Za-z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = html.match(/uuid\s*[=:]\s*["']?([A-Za-z0-9_-]{10,})/);
  return m2 ? m2[1] : null;
}

function parseWxPoll(text) {
  const errcode = Number((text.match(/wx_errcode\s*=\s*(\d+)/) || [])[1]);
  const wxCode =
    (text.match(/wx_code\s*=\s*'([^']*)'/) || [])[1] ||
    (text.match(/wx_code\s*=\s*"([^"]*)"/) || [])[1] ||
    '';
  return { errcode, wxCode };
}

async function runWechatLogin(s, { onSuccess } = {}) {
  const jar = new CookieJar();
  const deadline = Date.now() + 6 * 60 * 1000;
  let attempts = 0;

  while (!s.stopped && Date.now() < deadline) {
    s.state = 'starting';
    s.message = '正在获取信用分微信登录二维码…';
    const qrconnect =
      `https://open.weixin.qq.com/connect/qrconnect?appid=${WX_APPID}&scope=snsapi_login` +
      `&redirect_uri=${encodeURIComponent(WX_REDIRECT)}&state=wxlogin_1&login_type=jssdk` +
      `&self_redirect=true&styletype=&sizetype=&bgcolor=&rst=&ts=${Date.now()}&style=black`;
    const pageRes = await request(qrconnect, { jar, headers: { Referer: `${BASE}/` } });
    const html = await pageRes.text();
    const uuid = extractWxUuid(html);
    if (!uuid) throw new LoginError('获取信用分微信登录二维码失败：未解析到 uuid');

    const imgRes = await request(`https://open.weixin.qq.com/connect/qrcode/${uuid}`, {
      jar,
      headers: { Referer: 'https://open.weixin.qq.com/' },
    });
    const img = Buffer.from(await imgRes.arrayBuffer());
    if (!img.length) throw new LoginError('获取信用分微信二维码图片失败');
    const mime = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
    s.qrDataUrl = `data:${mime};base64,${img.toString('base64')}`;
    s.qrVersion++;
    s.state = 'waiting';
    s.message = '请使用微信扫描二维码登录腾讯游戏信用';

    let confirmedCode = null;
    while (!s.stopped && Date.now() < deadline) {
      let text = '';
      try {
        const res = await request(
          `https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=${encodeURIComponent(uuid)}&_=${Date.now()}`,
          { jar, headers: { Referer: 'https://open.weixin.qq.com/' }, timeout: 35000 }
        );
        text = await res.text();
      } catch {
        if (s.stopped) return;
        continue;
      }
      const { errcode, wxCode } = parseWxPoll(text);
      debug('WX poll errcode:', errcode);
      if (errcode === 408) {
        if (s.state === 'scanned') {
          s.state = 'waiting';
          s.message = '请使用微信扫描二维码登录腾讯游戏信用';
        }
        continue;
      }
      if (errcode === 404) {
        s.state = 'scanned';
        s.message = '已扫描，请在手机上确认登录';
        continue;
      }
      if (errcode === 405) {
        confirmedCode = wxCode;
        break;
      }
      if ([400, 402, 403, 500].includes(errcode)) {
        s.state = 'starting';
        s.message = '二维码已过期，正在刷新…';
        break;
      }
      await sleep(1000);
    }

    if (s.stopped) return;
    if (confirmedCode) {
      s.state = 'exchanging';
      s.message = '扫码成功，正在完成信用分登录…';
      const result = await exchangeCode(jar, confirmedCode, WX_APPID, 'WX');
      if (result.ok) {
        await finishLogin(s, jar, result, onSuccess);
        return;
      }
      throw new LoginError(result.message || '完成信用分微信登录失败');
    }
    attempts++;
    if (attempts >= 5) {
      const err = new LoginError('二维码多次过期，请重新获取');
      err.expired = true;
      throw err;
    }
  }

  if (!s.stopped) {
    const err = new LoginError('二维码已过期，请重新获取');
    err.expired = true;
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* 登录态与接口                                                        */
/* ------------------------------------------------------------------ */

async function apiGetJson(jar, pathname, params = {}, referer = INDEX_URL) {
  const url = new URL(BASE + pathname);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const res = await request(url.toString(), {
    jar,
    headers: { Referer: referer, Accept: 'application/json, text/plain, */*' },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`信用分接口返回非 JSON（HTTP ${res.status}）`);
  }
  return json;
}

export async function fetchCreditStatus(jar) {
  try {
    const json = await apiGetJson(jar, '/api/credit/login_status');
    if (json && json.err === 0 && json.data) return json.data;
    return null;
  } catch {
    return null;
  }
}

function modeFromStatus(status) {
  const t = status?.login_type;
  if (Number(t) === 1) return 'qq';
  if (Number(t) === 2) return 'wx';
  const s = String(t || '').toUpperCase();
  if (s === 'QQ') return 'qq';
  if (s === 'WX' || s === 'WECHAT') return 'wx';
  return null;
}

async function exchangeCode(jar, code, appId, atype) {
  if (!code) return { ok: false, message: '未获取到授权 code，请重试' };
  const url = `${BASE}/connect?code=${encodeURIComponent(code)}&appId=${encodeURIComponent(appId)}&atype=${encodeURIComponent(atype)}`;
  let text = '';
  try {
    const res = await request(url, {
      jar,
      headers: {
        Referer: `${LOGIN_UI}?cPageName=middle&type=${atype}&backUrl=reload&appId=${appId}&code=${encodeURIComponent(code)}`,
        Accept: 'application/json, text/plain, */*',
      },
    });
    text = await res.text();
  } catch (err) {
    return { ok: false, message: `信用分登录换取会话请求失败：${err.message}` };
  }
  debug('connect response:', text.slice(0, 300));
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* ignore */
  }
  if (json && json.ret !== undefined && json.ret !== 0) {
    const detail = typeof json.data === 'string' ? json.data : JSON.stringify(json).slice(0, 120);
    return { ok: false, message: `信用分登录换取会话失败：${detail} (ret=${json.ret})` };
  }
  const status = await fetchCreditStatus(jar);
  if (!status) return { ok: false, message: '信用分登录校验失败：未获取到登录态，请重试' };
  return { ok: true, status };
}

/* ------------------------------------------------------------------ */
/* 信用分登录会话管理                                                  */
/* ------------------------------------------------------------------ */

const creditLoginSessions = new Map();
const SESSION_KEEP_MS = 10 * 60 * 1000;

function pruneSessions(now = Date.now()) {
  for (const [id, s] of creditLoginSessions) {
    if (s.finishedAt && now - s.finishedAt > SESSION_KEEP_MS) creditLoginSessions.delete(id);
  }
}

async function finishLogin(s, jar, result, onSuccess) {
  s.state = 'exchanging';
  s.message = '扫码成功，正在完成信用分登录…';
  s.qrDataUrl = null;
  let ret = null;
  try {
    if (onSuccess) ret = await onSuccess({ status: result.status, cookies: jar.toJSON(), session: s });
  } catch (err) {
    console.error('[gamecredit] onSuccess error:', err);
    s.error = err?.message || '保存信用分会话失败';
  }
  if (ret && ret.accountId && !s.resultAccountId) s.resultAccountId = ret.accountId;
  if (s.stopped) return;
  s.state = 'success';
  s.message = s.error ? `信用分登录成功，但保存会话失败：${s.error}` : '腾讯游戏信用登录成功';
  s.finishedAt = Date.now();
}

export function startCreditLogin(loginId, platform, { userId, accountId = null, onSuccess, onFailure } = {}) {
  pruneSessions();
  stopCreditLogin(loginId);
  const s = {
    loginId,
    userId,
    platform: platform === 'wechat' ? 'wechat' : 'qq',
    accountId: accountId || null,
    state: 'starting',
    message: '正在获取信用分登录二维码…',
    qrDataUrl: null,
    qrVersion: 0,
    error: null,
    resultAccountId: accountId || null,
    createdAt: Date.now(),
    finishedAt: null,
    stopped: false,
  };
  s.stop = () => {
    s.stopped = true;
  };
  creditLoginSessions.set(loginId, s);

  const fail = (state, message) => {
    if (s.stopped) return;
    s.state = state;
    s.error = message;
    s.message = message;
    s.qrDataUrl = null;
    s.finishedAt = Date.now();
    try {
      onFailure?.(s);
    } catch (err) {
      console.error('[gamecredit] onFailure error:', err);
    }
  };

  const runner = s.platform === 'wechat' ? runWechatLogin : runQqLogin;
  Promise.resolve()
    .then(() => runner(s, { onSuccess }))
    .catch((err) => {
      if (s.stopped) return;
      console.error('[gamecredit] login error:', err?.message || err);
      fail(err?.expired ? 'expired' : 'error', err?.message || '信用分登录失败，请重试');
    });
  return s;
}

export function getCreditLoginSession(loginId) {
  pruneSessions();
  return creditLoginSessions.get(loginId) || null;
}

export function stopCreditLogin(loginId) {
  const s = creditLoginSessions.get(loginId);
  if (s) {
    s.stopped = true;
    s.qrDataUrl = null;
    creditLoginSessions.delete(loginId);
  }
}

export function publicCreditLogin(s, sinceVersion) {
  if (!s) return null;
  const out = {
    state: s.state,
    message: s.message,
    qrVersion: s.qrVersion,
    error: s.error || null,
    resultAccountId: s.resultAccountId || null,
  };
  if (s.qrDataUrl && Number(sinceVersion) !== s.qrVersion) out.qrDataUrl = s.qrDataUrl;
  return out;
}

export function hasActiveCreditSession(loginId) {
  const s = creditLoginSessions.get(loginId);
  return !!(s && !s.finishedAt);
}

/* ------------------------------------------------------------------ */
/* 信用分采集                                                          */
/* ------------------------------------------------------------------ */

function formatDate(tsSec) {
  // 腾讯游戏信用按北京时间（UTC+8）展示日期
  const d = new Date((Number(tsSec) + 8 * 3600) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/**
 * 归一化 score_change：兼容秒/毫秒时间戳，只保留最近 days 天，升序去重并补上北京时间日期。
 */
function normalizeScoreChange(raw, { days = HISTORY_DAYS, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const list = Array.isArray(raw) ? raw : [];
  const cutoff = nowSec - days * 86400;
  const seen = new Set();
  return list
    .map((it) => {
      const rawTs = Number(it?.timestamp);
      const timestamp = rawTs > 1e12 ? Math.floor(rawTs / 1000) : rawTs;
      return { timestamp, score: Number(it?.score) };
    })
    .filter((it) => Number.isFinite(it.timestamp) && it.timestamp > 0 && Number.isFinite(it.score))
    .filter((it) => it.timestamp >= cutoff && it.timestamp <= nowSec + 86400)
    .sort((a, b) => a.timestamp - b.timestamp)
    .filter((it) => {
      if (seen.has(it.timestamp)) return false;
      seen.add(it.timestamp);
      return true;
    })
    .map((it) => ({ ...it, date: formatDate(it.timestamp) }));
}

/**
 * 使用信用分会话 cookies 采集最新信用分、评估时间与近 15 天信用分变化。
 * @param {{cookies: Array, days?: number}} opts
 */
export async function collectCredit({ cookies, days = HISTORY_DAYS }) {
  const jar = new CookieJar(cookies || []);
  const status = await fetchCreditStatus(jar);
  if (!status) throw new SessionExpiredError('腾讯游戏信用会话已失效，请重新扫码登录');
  const mode = modeFromStatus(status);
  if (!mode) throw new SessionExpiredError('无法识别腾讯游戏信用登录类型，请重新扫码登录');

  const errors = {};

  const creditJson = await apiGetJson(jar, `/api/${mode}/proxy/query_common_credit`);
  if (creditJson?.err === -6) throw new SessionExpiredError(creditJson.errmsg || '腾讯游戏信用会话已失效');
  if (!creditJson || creditJson.err !== 0 || !creditJson.data) {
    throw new Error(creditJson?.errmsg || `信用分查询失败 (err=${creditJson?.err})`);
  }
  const score = Number(creditJson.data.score);
  const rawMtime = Number(creditJson.data.mtime);
  const mtime = rawMtime > 1e12 ? Math.floor(rawMtime / 1000) : rawMtime;

  let scoreChange = [];
  let subScoreInfo = null;
  let isHighQuality = null;
  try {
    const infoJson = await apiGetJson(jar, `/api/${mode}/proxy/credit_info`);
    if (infoJson?.err === -6) throw new SessionExpiredError(infoJson.errmsg || '腾讯游戏信用会话已失效');
    if (!infoJson || infoJson.err !== 0 || !infoJson.data) {
      errors.creditInfo = infoJson?.errmsg || `信用详情查询失败 (err=${infoJson?.err})`;
    } else {
      scoreChange = normalizeScoreChange(infoJson.data.score_change, { days });
      subScoreInfo = infoJson.data.sub_score_info || null;
      if (typeof infoJson.data.is_highquality !== 'undefined') isHighQuality = !!infoJson.data.is_highquality;
    }
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    errors.creditInfo = err.message || '信用详情查询失败';
  }

  return {
    mode,
    nickname: status.nickname || '',
    headUrl: status.head_url || '',
    loginType: status.login_type,
    score: Number.isFinite(score) ? score : null,
    mtime: Number.isFinite(mtime) && mtime > 0 ? mtime : null,
    evaluatedAt: Number.isFinite(mtime) && mtime > 0 ? new Date(mtime * 1000).toISOString() : null,
    history: scoreChange,
    subScoreInfo,
    isHighQuality,
    errors,
    cookies: jar.toJSON(),
  };
}

export { HISTORY_DAYS, platformToAtype, platformToMode, modeFromStatus };

export const __internals = { parsePtuiCB, parseWxPoll, extractWxUuid, formatDate, normalizeScoreChange };
