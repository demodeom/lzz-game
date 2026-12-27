/**
 * 腾讯游戏安全中心（https://gamesafe.qq.com）纯 HTTP 登录与数据采集。
 *
 * 流程：
 *  1. QQ：ptqrshow 取二维码 + qrsig → ptqrlogin 轮询 → check_sig 换 cookie
 *         → graph.qq.com 授权拿 code → gamesafe /connect 换登录态
 *     微信：qrconnect 页面取 uuid → qrcode/<uuid> 取二维码 → 长轮询 l/qrconnect
 *         → 拿到 wx_code → gamesafe /connect 换登录态
 *  2. 把 cookie 保存到本地文件，后续直接带 cookie 调处罚/举报接口。
 */

import crypto from 'node:crypto';

const BASE = 'https://gamesafe.qq.com';
const INDEX_URL = `${BASE}/index.shtml`;
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const QQ_APPID = '101944512';
const QQ_PT_APPID = '716027609';
const WX_APPID = 'wxc24cbd6a6458e207';

const DEBUG = process.env.DEBUG_GAMESAFE === '1';

export class SessionExpiredError extends Error {
  constructor(message = '本地会话已失效，请重新扫码登录') {
    super(message);
    this.name = 'SessionExpiredError';
    this.code = 'SESSION_EXPIRED';
  }
}

export class LoginError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LoginError';
    this.code = 'LOGIN_ERROR';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function debug(...args) {
  if (DEBUG) console.log('[gamesafe]', ...args);
}

/* ------------------------------------------------------------------ */
/* Cookie Jar                                                          */
/* ------------------------------------------------------------------ */

function defaultCookiePath(pathname) {
  if (!pathname || !pathname.startsWith('/')) return '/';
  const idx = pathname.lastIndexOf('/');
  return idx <= 0 ? '/' : pathname.slice(0, idx);
}

export class CookieJar {
  constructor(cookies = []) {
    this.cookies = new Map();
    for (const c of cookies) {
      if (c && c.name) this.cookies.set(CookieJar.key(c), { ...c });
    }
  }

  static key(c) {
    return `${c.name}|${c.domain}|${c.path || '/'}`;
  }

  set(c) {
    const now = Math.floor(Date.now() / 1000);
    const key = CookieJar.key(c);
    if (c.expires !== null && c.expires !== undefined && Number(c.expires) <= now) {
      this.cookies.delete(key);
      return;
    }
    this.cookies.set(key, {
      name: c.name,
      value: c.value ?? '',
      domain: String(c.domain || '').toLowerCase().replace(/^\./, ''),
      path: c.path || '/',
      expires: c.expires ?? null,
      hostOnly: !!c.hostOnly,
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
    });
  }

  setFromHeader(header, requestUrl) {
    const url = new URL(requestUrl);
    const parts = String(header).split(';');
    const nv = parts.shift() || '';
    const eq = nv.indexOf('=');
    if (eq <= 0) return;
    const name = nv.slice(0, eq).trim();
    const value = nv.slice(eq + 1).trim();
    if (!name) return;

    let domain = null;
    let cookiePath = null;
    let expires = null;
    let secure = false;
    let httpOnly = false;
    for (const raw of parts) {
      const i = raw.indexOf('=');
      const k = (i === -1 ? raw : raw.slice(0, i)).trim().toLowerCase();
      const v = i === -1 ? '' : raw.slice(i + 1).trim();
      if (k === 'domain') domain = v.toLowerCase().replace(/^\./, '');
      else if (k === 'path') cookiePath = v || '/';
      else if (k === 'max-age') {
        const n = parseInt(v, 10);
        if (!Number.isNaN(n)) expires = Math.floor(Date.now() / 1000) + n;
      } else if (k === 'expires') {
        const t = Date.parse(v);
        if (!Number.isNaN(t)) expires = Math.floor(t / 1000);
      } else if (k === 'secure') secure = true;
      else if (k === 'httponly') httpOnly = true;
    }

    const hostOnly = !domain;
    if (!domain) domain = url.hostname.toLowerCase();
    if (!cookiePath) cookiePath = defaultCookiePath(url.pathname);
    this.set({ name, value, domain, path: cookiePath, expires, hostOnly, secure, httpOnly });
  }

  match(hostname, pathname) {
    const host = hostname.toLowerCase();
    const out = [];
    for (const c of this.cookies.values()) {
      const domainOk = c.hostOnly ? host === c.domain : host === c.domain || host.endsWith(`.${c.domain}`);
      if (!domainOk) continue;
      const p = c.path || '/';
      const pathOk = p === '/' || pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`);
      if (!pathOk) continue;
      out.push(c);
    }
    out.sort((a, b) => (b.path || '/').length - (a.path || '/').length);
    return out;
  }

  headerFor(urlStr) {
    const u = new URL(urlStr);
    return this.match(u.hostname, u.pathname)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  get(name) {
    for (const c of this.cookies.values()) {
      if (c.name === name) return c.value;
    }
    return undefined;
  }

  toJSON() {
    return [...this.cookies.values()];
  }
}

/* ------------------------------------------------------------------ */
/* 基础 HTTP                                                           */
/* ------------------------------------------------------------------ */

async function request(url, { method = 'GET', headers = {}, body, jar, timeout = 20000 } = {}) {
  const h = { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', ...headers };
  if (jar) {
    const cookie = jar.headerFor(url);
    if (cookie) h.Cookie = cookie;
  }
  const res = await fetch(url, {
    method,
    headers: h,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
  });
  if (jar && typeof res.headers.getSetCookie === 'function') {
    for (const sc of res.headers.getSetCookie()) jar.setFromHeader(sc, url);
  }
  return res;
}

function extractHtmlRedirect(html, baseUrl) {
  const patterns = [
    /(?:window|top|self|parent|document)?\.?location(?:\.href|\.replace|\.assign)?\s*(?:=|\(\s*)["']([^"']+)["']/i,
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (!m) continue;
    try {
      const next = new URL(m[1].replace(/&amp;/g, '&'), baseUrl).toString();
      if (/^https?:\/\//.test(next)) return next;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * 跟随 3xx 与 HTML 自动跳转。stopWhen(url) 为 true 时直接返回该 URL（不再请求）。
 */
async function followRedirects(startUrl, { jar, headers = {}, maxHops = 20, stopWhen } = {}) {
  let url = startUrl;
  const visited = [];
  for (let hop = 0; hop < maxHops; hop++) {
    if (hop > 0 && stopWhen && stopWhen(url)) {
      return { url, visited, last: null, stopped: true };
    }
    visited.push(url);
    let res;
    try {
      res = await request(url, { jar, headers });
    } catch (err) {
      return { url, visited, last: null, error: err };
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      await res.arrayBuffer().catch(() => {});
      if (!loc) return { url, visited, last: { status: res.status } };
      url = new URL(loc, url).toString();
      continue;
    }
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      const html = await res.text();
      const next = extractHtmlRedirect(html, url);
      if (next && next !== url) {
        url = next;
        continue;
      }
      return { url, visited, last: { status: res.status, html } };
    }
    await res.arrayBuffer().catch(() => {});
    return { url, visited, last: { status: res.status } };
  }
  return { url, visited, last: null };
}

async function fetchMe(jar) {
  try {
    const res = await request(`${BASE}/me?level=2`, {
      jar,
      headers: { Referer: INDEX_URL, Accept: 'application/json, text/plain, */*' },
      timeout: 15000,
    });
    const json = await res.json();
    if (json && json.ret === 0 && json.data) return json.data;
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* QQ 扫码登录                                                         */
/* ------------------------------------------------------------------ */

function hash33(str, init = 0) {
  let e = init;
  for (let i = 0; i < str.length; i++) {
    e += (e << 5) + str.charCodeAt(i);
  }
  return e & 0x7fffffff;
}

// QQ 授权接口的 g_tk：对 p_skey 做 hash33，初始值 5381（与浏览器 qlogin_v2.js 一致）
function getGtk(pSkey) {
  return hash33(String(pSkey || ''), 5381);
}

const QQ_LOGIN_JUMP = 'https://graph.qq.com/oauth2.0/login_jump';

// 与浏览器一致：先访问 xlogin 页面拿到 pt_login_sig 等 cookie，后续 check_sig 依赖它们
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
    `&t=${Math.random()}&daid=383&pt_3rd_aid=${QQ_APPID}` +
    `&u1=${encodeURIComponent('https://graph.qq.com/oauth2.0/login_jump')}`;
  const res = await request(url, { jar, headers: { Referer: 'https://xui.ptlogin2.qq.com/' } });
  if (!res.ok) throw new LoginError(`获取 QQ 二维码失败 (HTTP ${res.status})`);
  const png = Buffer.from(await res.arrayBuffer());
  const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
  if (!isPng) throw new LoginError('获取 QQ 二维码失败：返回内容不是图片');
  const qrsig = jar.get('qrsig');
  if (!qrsig) throw new LoginError('获取 QQ 二维码失败：未返回 qrsig');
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

async function exchangeCode(jar, code, appId, atype) {
  if (!code) return { ok: false, message: '未获取到授权 code，请重试' };
  const referer =
    `${BASE}/login-ui/index.html?cPageName=middle&type=${atype}&backUrl=reload` +
    `&appId=${encodeURIComponent(appId)}&code=${encodeURIComponent(code)}`;
  const url = `${BASE}/connect?code=${encodeURIComponent(code)}&appId=${encodeURIComponent(appId)}&atype=${encodeURIComponent(atype)}`;
  let text = '';
  try {
    const res = await request(url, {
      jar,
      headers: { Referer: referer, Accept: 'application/json, text/plain, */*' },
    });
    text = await res.text();
  } catch (err) {
    return { ok: false, message: `登录换取会话请求失败：${err.message}` };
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
    return { ok: false, message: `登录换取会话失败：${detail} (ret=${json.ret})` };
  }
  const me = await fetchMe(jar);
  if (!me) return { ok: false, message: '登录校验失败：/me 未返回登录态，请重试' };
  return { ok: true, me };
}

async function completeQqLogin(jar, checkSigUrl) {
  const isCodeUrl = (u) => u.startsWith(BASE) && /[?&]code=/.test(u);

  // 1. check_sig → 写入 graph.qq.com 域 cookie（p_uin / p_skey 等），并跳到 login_jump
  const r1 = await followRedirects(checkSigUrl, {
    jar,
    headers: { Referer: 'https://xui.ptlogin2.qq.com/' },
    maxHops: 20,
    stopWhen: isCodeUrl,
  });
  debug('check_sig chain:', r1.visited);
  let codeUrl = r1.visited.find(isCodeUrl) || null;

  // 2. 带 p_skey 等登录态 POST graph.qq.com/oauth2.0/authorize，拿到跳回 gamesafe 的 code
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
      return { ok: false, message: 'QQ 登录态获取失败（未拿到 p_skey），请重新扫码登录' };
    }

    const redirectUri = `${BASE}/login-ui/index.html?cPageName=middle&type=QQ&backUrl=reload&appId=${QQ_APPID}`;
    const state = 'qqconnect_2';
    const showUrl =
      `https://graph.qq.com/oauth2.0/show?which=Login&display=pc&state=${state}` +
      `&client_id=${QQ_APPID}&response_type=code&scope=all&redirect_uri=${encodeURIComponent(redirectUri)}`;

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
      redirect_uri: redirectUri,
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
      return { ok: false, message: `QQ 授权请求失败：${err.message}` };
    }
    debug('authorize response:', status, location, bodyText.slice(0, 300));

    if (location) {
      const next = new URL(location.replace(/&amp;/g, '&'), 'https://graph.qq.com/oauth2.0/authorize').toString();
      if (isCodeUrl(next)) {
        codeUrl = next;
      } else if (next.includes('oauth2.0/show')) {
        return { ok: false, message: 'QQ 授权失败：未获得授权，请重新扫码登录' };
      }
    }

    if (!codeUrl && bodyText) {
      try {
        const json = JSON.parse(bodyText);
        if (json && json.ret === 0 && json.callback) {
          const cb = new URL(json.callback, 'https://graph.qq.com').toString();
          if (isCodeUrl(cb)) codeUrl = cb;
        } else if (json && json.ret !== undefined && json.ret !== 0) {
          return { ok: false, message: `QQ 授权失败：${json.msg || `ret=${json.ret}`}` };
        }
      } catch {
        const next = extractHtmlRedirect(bodyText, 'https://graph.qq.com/oauth2.0/authorize');
        if (next && isCodeUrl(next)) codeUrl = next;
      }
    }
  }

  if (!codeUrl) {
    return { ok: false, message: 'QQ 授权未返回 code，请重新扫码登录' };
  }

  const u = new URL(codeUrl);
  return exchangeCode(
    jar,
    u.searchParams.get('code'),
    u.searchParams.get('appId') || QQ_APPID,
    u.searchParams.get('type') || 'QQ'
  );
}

async function runQqLogin(s, { onSuccess } = {}) {
  const jar = new CookieJar();
  const deadline = Date.now() + 5 * 60 * 1000;
  let attempts = 0;

  await initQqLoginPage(jar);

  while (!s.stopped && Date.now() < deadline) {
    s.state = 'starting';
    s.message = '正在获取 QQ 登录二维码…';
    const qr = await createQqQr(jar);
    s.qrDataUrl = `data:image/png;base64,${qr.png.toString('base64')}`;
    s.qrVersion++;
    s.state = 'waiting';
    s.message = '请使用手机 QQ 扫描二维码';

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
        s.message = '请使用手机 QQ 扫描二维码';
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
      s.message = '扫码成功，正在完成登录…';
      const result = await completeQqLogin(jar, checkSigUrl);
      if (result.ok) {
        await finishLogin(s, jar, result, onSuccess);
        return;
      }
      throw new LoginError(result.message || '完成 QQ 登录失败');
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
    s.message = '正在获取微信登录二维码…';
    const redirectUri =
      `${BASE}/login-ui/index.html?cPageName=middle&type=WX&backUrl=reload&appId=${WX_APPID}`;
    const qrconnect =
      `https://open.weixin.qq.com/connect/qrconnect?appid=${WX_APPID}&scope=snsapi_login` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}&state=wxlogin_1&login_type=jssdk` +
      `&self_redirect=true&styletype=&sizetype=&bgcolor=&rst=${Date.now()}&style=black`;
    const pageRes = await request(qrconnect, { jar, headers: { Referer: `${BASE}/` } });
    const html = await pageRes.text();
    const uuid = extractWxUuid(html);
    if (!uuid) throw new LoginError('获取微信登录二维码失败：未解析到 uuid');

    const imgRes = await request(`https://open.weixin.qq.com/connect/qrcode/${uuid}`, {
      jar,
      headers: { Referer: 'https://open.weixin.qq.com/' },
    });
    const img = Buffer.from(await imgRes.arrayBuffer());
    if (!img.length) throw new LoginError('获取微信二维码图片失败');
    const mime = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
    s.qrDataUrl = `data:${mime};base64,${img.toString('base64')}`;
    s.qrVersion++;
    s.state = 'waiting';
    s.message = '请使用微信扫描二维码';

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
        continue; // 长轮询超时，继续
      }
      const { errcode, wxCode } = parseWxPoll(text);
      debug('WX poll errcode:', errcode);
      if (errcode === 408) {
        if (s.state === 'scanned') {
          s.state = 'waiting';
          s.message = '请使用微信扫描二维码';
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
      s.message = '扫码成功，正在完成登录…';
      const result = await exchangeCode(jar, confirmedCode, WX_APPID, 'WX');
      if (result.ok) {
        await finishLogin(s, jar, result, onSuccess);
        return;
      }
      throw new LoginError(result.message || '完成微信登录失败');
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
/* 登录会话管理                                                        */
/* ------------------------------------------------------------------ */

const loginSessions = new Map(); // loginId(sessionId) -> session
const LOGIN_SESSION_KEEP_MS = 10 * 60 * 1000;

function pruneLoginSessions(now = Date.now()) {
  for (const [id, s] of loginSessions) {
    if (s.finishedAt && now - s.finishedAt > LOGIN_SESSION_KEEP_MS) loginSessions.delete(id);
  }
}

async function finishLogin(s, jar, result, onSuccess) {
  s.state = 'collecting';
  s.message = '扫码成功，正在完成登录…';
  s.qrDataUrl = null;
  let ret = null;
  try {
    if (onSuccess) ret = await onSuccess({ me: result.me, cookies: jar.toJSON(), session: s });
  } catch (err) {
    console.error('[gamesafe] onSuccess error:', err);
    s.error = err?.message || '保存会话失败';
  }
  if (!s.resultAccountId && ret && ret.accountId) s.resultAccountId = ret.accountId;
  if (s.stopped) return;
  s.state = 'success';
  s.message = s.error ? `登录成功，但保存会话失败：${s.error}` : '登录成功，正在后台采集数据…';
  s.finishedAt = Date.now();
}

export const __internals = {
  CookieJar,
  request,
  sleep,
  followRedirects,
  parsePtuiCB,
  parseWxPoll,
  extractWxUuid,
  extractHtmlRedirect,
  hash33,
  getGtk,
};

export function startLogin(loginId, platform, { userId, onSuccess, onFailure, targetAccountId = null } = {}) {
  pruneLoginSessions();
  stopLogin(loginId);
  const s = {
    loginId,
    userId,
    platform,
    targetAccountId: targetAccountId || null,
    state: 'starting',
    message: '正在获取二维码…',
    qrDataUrl: null,
    qrVersion: 0,
    error: null,
    resultAccountId: null,
    createdAt: Date.now(),
    finishedAt: null,
    stopped: false,
  };
  s.stop = () => {
    s.stopped = true;
  };
  loginSessions.set(loginId, s);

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
      console.error('[gamesafe] onFailure error:', err);
    }
  };

  const runner = platform === 'wechat' ? runWechatLogin : runQqLogin;
  Promise.resolve()
    .then(() => runner(s, { onSuccess }))
    .catch((err) => {
      if (s.stopped) return;
      console.error('[gamesafe] login error:', err?.message || err);
      fail(err?.expired ? 'expired' : 'error', err?.message || '登录失败，请重试');
    });
  return s;
}

export function getLoginSession(loginId) {
  pruneLoginSessions();
  return loginSessions.get(loginId) || null;
}

export function stopLogin(loginId) {
  const s = loginSessions.get(loginId);
  if (s) {
    s.stopped = true;
    s.qrDataUrl = null;
    loginSessions.delete(loginId);
  }
}

export function publicLogin(s, sinceVersion) {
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

/* ------------------------------------------------------------------ */
/* 数据采集                                                            */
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
    throw new Error(`接口返回非 JSON（HTTP ${res.status}）`);
  }
  if (json && (json.err === -6 || json.ret === -6)) {
    throw new SessionExpiredError(json.errmsg || '会话已失效，请重新扫码登录');
  }
  return json;
}

async function collectPunish(jar, maxPages) {
  const active = [];
  const history = [];
  const seen = new Set();
  let queryType = 3;
  let endDate = null;

  for (let page = 0; page < maxPages; page++) {
    const params = { query_type: queryType, limit: 10 };
    if (endDate !== null) params.end_date = endDate;
    const json = await apiGetJson(jar, '/api/proxy/punish_query', params, `${BASE}/query_punish.shtml`);
    if (!json || json.err !== 0) {
      throw new Error(json?.errmsg || `处罚查询失败 (err=${json?.err})`);
    }
    const curActive = Array.isArray(json.data) ? json.data : [];
    const curHistory = Array.isArray(json.history_list) ? json.history_list : [];
    for (const item of curActive) {
      const k = `a:${item.game_id}|${item.zone}|${item.type}|${item.start_stmp}|${item.reason}`;
      if (!seen.has(k)) {
        seen.add(k);
        active.push(item);
      }
    }
    for (const item of curHistory) {
      const k = `h:${item.game_id}|${item.zone}|${item.type}|${item.start_stmp}|${item.reason}`;
      if (!seen.has(k)) {
        seen.add(k);
        history.push(item);
      }
    }
    if (curActive.length + curHistory.length < 10) break;

    const prevType = queryType;
    const prevEnd = endDate;
    if (curHistory.length > 0) {
      queryType = 2;
      endDate = curHistory[curHistory.length - 1].start_stmp;
    } else if (queryType === 3 && curActive.length > 0) {
      endDate = curActive[curActive.length - 1].start_stmp;
    } else {
      break;
    }
    if (queryType === prevType && endDate === prevEnd) break;
  }
  return { active, history };
}

async function collectReport(jar) {
  const json = await apiGetJson(jar, '/api/proxy/user_report', { plat: 'all' }, `${BASE}/report.shtml`);
  if (!json || json.err !== 0) {
    throw new Error(json?.errmsg || `举报查询失败 (err=${json?.err})`);
  }
  return { items: Array.isArray(json.data) ? json.data : [] };
}

/**
 * 使用本地保存的 cookies 采集处罚 + 举报数据。
 * @param {{cookies: Array, maxPages?: number}} opts
 */
export async function collectAccount({ cookies, maxPages = 5 }) {
  const jar = new CookieJar(cookies || []);
  const me = await fetchMe(jar);
  if (!me) throw new SessionExpiredError('本地会话已失效，请重新扫码登录');

  const errors = {};
  let punish = null;
  let report = null;
  try {
    punish = await collectPunish(jar, maxPages);
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    errors.punish = err.message || '处罚查询失败';
  }
  try {
    report = await collectReport(jar);
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    errors.report = err.message || '举报查询失败';
  }
  return { me, punish, report, errors, cookies: jar.toJSON() };
}
