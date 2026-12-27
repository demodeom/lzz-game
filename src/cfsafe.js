/**
 * 穿越火线安全分（https://cf.qq.com/act/6087/a20210701find/index.html）纯 HTTP 登录与数据采集。
 *
 * 登录流程（Milo SDK）：
 *  - QQ：xlogin → ptqrshow 二维码 + qrsig → ptqrlogin 轮询
 *        → check_sig 换 graph.qq.com cookie → POST oauth2.0/authorize 取 code
 *        → ams.game.qq.com/ams/userLoginSvr?a=qcCodeToOpenId 换 openid/access_token
 *        → 写入 .game.qq.com 登录 cookies（acctype=qc、appid、openid、access_token）
 *        → userLoginSvr checkLogin 校验登录态
 *  - 微信：qrconnect（appid=wxe299a3d7ecc631f1）取 uuid → qrcode/<uuid> 取二维码
 *        → 轮询 l/qrconnect 拿 wxcode
 *        → apps.game.qq.com/ams/ame/codeToOpenId.php 换 openid/access_token
 *        → 写入 .game.qq.com 登录 cookies（acctype=wx、appid、openid、access_token、refresh_token）
 *        → userLoginSvr checkLogin 校验
 *
 * 采集：POST cf.ams.game.qq.com/ams/ame/amesvr，flow 1156464，解析 modRet.jData.data：
 *  - myScore：当前安全分；nickName / areaName：绑定角色与大区；day / sumTime / lastSumTime：对局统计
 *  - list：安全分历史（credit_ts、credit_score、credit_delta、reason_id）
 */

import crypto from 'node:crypto';
import {
  CookieJar,
  SessionExpiredError,
  LoginError,
  __internals as gamesafeInternals,
} from './gamesafe.js';

const { request, sleep, followRedirects, hash33, getGtk, extractHtmlRedirect, parsePtuiCB, parseWxPoll, extractWxUuid } =
  gamesafeInternals;

const CF_BASE = 'https://cf.qq.com';
const CF_PAGE = `${CF_BASE}/act/6087/a20210701find/index.html`;

const QQ_APPID = '102800680';
const QQ_PT_APPID = '716027609';
// WX_APPID 用于微信扫码授权与登录 cookie（milo SDK 以登录 appId 写入 cookie），
// WX_AMS_TARGET_APPID 仅用于 AMS 采集请求的 ams_targetappid（openToOpen 托管转换目标 appid）。
const WX_APPID = 'wxe299a3d7ecc631f1';
const WX_AMS_TARGET_APPID = 'wx79db870bffc454f4';

const QQ_LOGIN_JUMP = 'https://graph.qq.com/oauth2.0/login_jump';
const QQ_REDIRECT_BASE = 'https://milo.qq.com/comm-htdocs/login/qc_redirect.html';
const QQ_REDIRECT = `${QQ_REDIRECT_BASE}?parent_domain=${encodeURIComponent(`${CF_BASE}/`).replace(/%2F$/i, '')}&isMiloSDK=1&isPc=1`;
const WX_REDIRECT =
  `https://cf.qq.com/comm-htdocs/login/milosdk/wx_pc_redirect.html?appid=${WX_APPID}` +
  `&sServiceType=undefined&originalUrl=${encodeURIComponent(CF_PAGE)}&oriOrigin=${encodeURIComponent(CF_BASE)}`;

const AMS_URL =
  'https://cf.ams.game.qq.com/ams/ame/amesvr?sServiceType=cf&iActivityId=825003' +
  '&sServiceDepartment=group_f&sSDID=f35f711d13e340ffc6465c6213dcc835';
const ACT_ID = '825003';
const SERVICE_TYPE = 'cf';
const SERVICE_DEPT = 'group_f';
const FLOW_INIT = '1156464';

const DEBUG = process.env.DEBUG_GAMESAFE === '1';

function debug(...args) {
  if (DEBUG) console.log('[cfsafe]', ...args);
}

function safeDecode(value) {
  const s = String(value ?? '');
  if (!s) return '';
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function extractJson(text) {
  const s = String(text ?? '').trim();
  if (!s) throw new Error('返回内容为空');
  try {
    return JSON.parse(s);
  } catch {
    /* fallthrough */
  }
  // 兼容 JSONP：try{miloJsonpCb_xxx({...});}catch(e){} —— 依次尝试每个 '{' 起始的完整对象
  for (let start = s.indexOf('{'); start >= 0; start = s.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(s.slice(start, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  throw new Error('返回内容不是合法 JSON');
}

function appendGameCookies(jar, values, expiresInSec) {
  const nowSec = Math.floor(Date.now() / 1000);
  const expires = Number(expiresInSec) > 0 ? nowSec + Number(expiresInSec) : nowSec + 60 * 86400;
  for (const [name, value] of Object.entries(values)) {
    jar.set({
      name,
      value: value ?? '',
      // 与 Milo 浏览器一致：domain=qq.com，使 cf.ams.game.qq.com 等子域都可以携带
      domain: 'game.qq.com',
      path: '/',
      expires,
      hostOnly: false,
      secure: false,
      httpOnly: false,
    });
  }
}

function isCodeUrl(u) {
  return /[?&]code=/.test(u);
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
  if (!res.ok) throw new LoginError(`获取穿越火线安全分 QQ 二维码失败 (HTTP ${res.status})`);
  const png = Buffer.from(await res.arrayBuffer());
  const isPng = png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
  if (!isPng) throw new LoginError('获取穿越火线安全分 QQ 二维码失败：返回内容不是图片');
  const qrsig = jar.get('qrsig');
  if (!qrsig) throw new LoginError('获取穿越火线安全分 QQ 二维码失败：未返回 qrsig');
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

async function completeQqLogin(jar, checkSigUrl) {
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
    if (!pSkey) {
      return { ok: false, message: '穿越火线安全分 QQ 登录态获取失败（未拿到 p_skey），请重新扫码登录' };
    }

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

    const redirectUriParam = encodeURIComponent(QQ_REDIRECT);
    const showUrl =
      `https://graph.qq.com/oauth2.0/show?which=Login&display=pc&response_type=code&state=STATE` +
      `&client_id=${QQ_APPID}&redirect_uri=${redirectUriParam}`;
    const form = new URLSearchParams({
      response_type: 'code',
      client_id: QQ_APPID,
      redirect_uri: QQ_REDIRECT,
      scope: '',
      state: 'STATE',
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
      return { ok: false, message: `穿越火线安全分 QQ 授权请求失败：${err.message}` };
    }
    debug('authorize response:', status, location, bodyText.slice(0, 300));

    if (location) {
      const next = new URL(location.replace(/&amp;/g, '&'), 'https://graph.qq.com/oauth2.0/authorize').toString();
      if (isCodeUrl(next)) codeUrl = next;
      else if (next.includes('oauth2.0/show')) {
        return { ok: false, message: '穿越火线安全分 QQ 授权失败：未获得授权，请重新扫码登录' };
      }
    }

    if (!codeUrl && bodyText) {
      try {
        const json = JSON.parse(bodyText);
        if (json && json.ret === 0 && json.callback) {
          const cb = new URL(json.callback, 'https://graph.qq.com').toString();
          if (isCodeUrl(cb)) codeUrl = cb;
        } else if (json && json.ret !== undefined && json.ret !== 0) {
          return { ok: false, message: `穿越火线安全分 QQ 授权失败：${json.msg || `ret=${json.ret}`}` };
        }
      } catch {
        const next = extractHtmlRedirect(bodyText, 'https://graph.qq.com/oauth2.0/authorize');
        if (next && isCodeUrl(next)) codeUrl = next;
      }
    }
  }

  if (!codeUrl) return { ok: false, message: '穿越火线安全分 QQ 授权未返回 code，请重新扫码登录' };
  const code = new URL(codeUrl).searchParams.get('code');
  return exchangeQqCode(jar, code);
}

async function exchangeQqCode(jar, code) {
  if (!code) return { ok: false, message: '穿越火线安全分 QQ 授权未获取到 code，请重试' };
  const url = new URL('https://ams.game.qq.com/ams/userLoginSvr');
  url.searchParams.set('a', 'qcCodeToOpenId');
  url.searchParams.set('qc_code', code);
  url.searchParams.set('appid', QQ_APPID);
  url.searchParams.set('redirect_uri', QQ_REDIRECT_BASE);
  url.searchParams.set('callback', `miloJsonpCb_${Math.floor(10000 + Math.random() * 90000)}`);
  url.searchParams.set('_', String(Date.now()));

  let json;
  try {
    const res = await request(url.toString(), {
      jar,
      headers: { Referer: CF_PAGE, Accept: '*/*' },
    });
    json = extractJson(await res.text());
  } catch (err) {
    return { ok: false, message: `穿越火线安全分登录换取会话请求失败：${err.message}` };
  }
  debug('qcCodeToOpenId response:', JSON.stringify(json).slice(0, 300));
  if (Number(json?.iRet) !== 0 || !json?.openid || !json?.access_token) {
    return { ok: false, message: `穿越火线安全分登录换取会话失败：${json?.sMsg || `iRet=${json?.iRet}`}` };
  }

  appendGameCookies(
    jar,
    {
      acctype: 'qc',
      appid: QQ_APPID,
      openid: json.openid,
      access_token: json.access_token,
      refresh_token: '',
    },
    Number(json.expires_in) || 5184000
  );
  const status = await checkLogin(jar, { mode: 'qq', appid: QQ_APPID, openid: json.openid, accessToken: json.access_token });
  if (!status) return { ok: false, message: '穿越火线安全分登录校验失败：未获取到登录态，请重试' };
  return { ok: true, status };
}

async function runQqLogin(s, { onSuccess } = {}) {
  const jar = new CookieJar();
  const deadline = Date.now() + 5 * 60 * 1000;
  let attempts = 0;

  await initQqLoginPage(jar);

  while (!s.stopped && Date.now() < deadline) {
    s.state = 'starting';
    s.message = '正在获取穿越火线安全分 QQ 登录二维码…';
    const qr = await createQqQr(jar);
    s.qrDataUrl = `data:image/png;base64,${qr.png.toString('base64')}`;
    s.qrVersion++;
    s.state = 'waiting';
    s.message = '请使用手机 QQ 扫描二维码登录穿越火线安全分';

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
        s.message = '请使用手机 QQ 扫描二维码登录穿越火线安全分';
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
      s.message = '扫码成功，正在完成穿越火线安全分登录…';
      const result = await completeQqLogin(jar, checkSigUrl);
      if (result.ok) {
        await finishLogin(s, jar, result, onSuccess);
        return;
      }
      throw new LoginError(result.message || '完成穿越火线安全分 QQ 登录失败');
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

async function exchangeWechatCode(jar, wxCode) {
  if (!wxCode) return { ok: false, message: '穿越火线安全分微信授权未获取到 wx_code，请重试' };
  const url = new URL('https://apps.game.qq.com/ams/ame/codeToOpenId.php');
  url.searchParams.set('appid', WX_APPID);
  url.searchParams.set('wxcode', wxCode);
  url.searchParams.set('originalUrl', CF_PAGE);
  url.searchParams.set('wxcodedomain', 'cf.qq.com');
  url.searchParams.set('acctype', 'wx');
  url.searchParams.set('sServiceType', 'undefined');
  url.searchParams.set('callback', `miloJsonpCb_${Math.floor(10000 + Math.random() * 90000)}`);
  url.searchParams.set('_', String(Date.now()));

  let json;
  try {
    const res = await request(url.toString(), {
      jar,
      headers: { Referer: CF_PAGE, Accept: '*/*' },
    });
    json = extractJson(await res.text());
  } catch (err) {
    return { ok: false, message: `穿越火线安全分微信登录换取会话请求失败：${err.message}` };
  }
  debug('codeToOpenId response:', JSON.stringify(json).slice(0, 300));
  if (Number(json?.iRet) !== 0) {
    return { ok: false, message: `穿越火线安全分微信登录换取会话失败：${json?.sMsg || json?.sErrMsg || `iRet=${json?.iRet}`}` };
  }
  let account = json.sMsg;
  if (typeof account === 'string') {
    try {
      account = JSON.parse(account);
    } catch {
      return { ok: false, message: '穿越火线安全分微信登录返回数据格式异常' };
    }
  }
  if (!account || !account.openid || !account.access_token) {
    return { ok: false, message: '穿越火线安全分微信登录未返回 openid/access_token' };
  }

  appendGameCookies(
    jar,
    {
      acctype: 'wx',
      appid: WX_APPID,
      openid: account.openid,
      access_token: account.access_token,
      refresh_token: account.refresh_token || '',
    },
    Number(account.expires_in) || 5184000
  );
  const status = await checkLogin(jar, {
    mode: 'wx',
    appid: WX_APPID,
    openid: account.openid,
    accessToken: account.access_token,
    refreshToken: account.refresh_token || '',
  });
  if (!status) return { ok: false, message: '穿越火线安全分登录校验失败：未获取到登录态，请重试' };
  return { ok: true, status };
}

async function runWechatLogin(s, { onSuccess } = {}) {
  const jar = new CookieJar();
  const deadline = Date.now() + 6 * 60 * 1000;
  let attempts = 0;

  while (!s.stopped && Date.now() < deadline) {
    s.state = 'starting';
    s.message = '正在获取穿越火线安全分微信登录二维码…';
    const qrconnect =
      `https://open.weixin.qq.com/connect/qrconnect?appid=${WX_APPID}&scope=snsapi_login` +
      `&redirect_uri=${encodeURIComponent(WX_REDIRECT)}&state=1&login_type=jssdk` +
      `&self_redirect=true&styletype=&sizetype=&bgcolor=&rst=&ts=${Date.now()}&style=black`;
    const pageRes = await request(qrconnect, { jar, headers: { Referer: `${CF_BASE}/` } });
    const html = await pageRes.text();
    const uuid = extractWxUuid(html);
    if (!uuid) throw new LoginError('获取穿越火线安全分微信登录二维码失败：未解析到 uuid');

    const imgRes = await request(`https://open.weixin.qq.com/connect/qrcode/${uuid}`, {
      jar,
      headers: { Referer: 'https://open.weixin.qq.com/' },
    });
    const img = Buffer.from(await imgRes.arrayBuffer());
    if (!img.length) throw new LoginError('获取穿越火线安全分微信二维码图片失败');
    const mime = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
    s.qrDataUrl = `data:${mime};base64,${img.toString('base64')}`;
    s.qrVersion++;
    s.state = 'waiting';
    s.message = '请使用微信扫描二维码登录穿越火线安全分';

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
          s.message = '请使用微信扫描二维码登录穿越火线安全分';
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
      s.message = '扫码成功，正在完成穿越火线安全分登录…';
      const result = await exchangeWechatCode(jar, confirmedCode);
      if (result.ok) {
        await finishLogin(s, jar, result, onSuccess);
        return;
      }
      throw new LoginError(result.message || '完成穿越火线安全分微信登录失败');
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
/* 登录态校验                                                          */
/* ------------------------------------------------------------------ */

async function checkLogin(jar, { mode, appid, openid, accessToken, refreshToken = '' }) {
  const url = new URL('https://ams.game.qq.com/ams/userLoginSvr');
  url.searchParams.set('callback', `miloJsonpCb_${Math.floor(10000 + Math.random() * 90000)}`);
  url.searchParams.set('acctype', mode === 'wx' ? 'wx' : 'qc');
  url.searchParams.set('appid', appid);
  url.searchParams.set('access_token', accessToken || '');
  url.searchParams.set('openid', openid || '');
  url.searchParams.set('refresh_token', refreshToken || '');
  url.searchParams.set('ieg_ams_sign', 'null');
  url.searchParams.set('expires_time', 'null');
  url.searchParams.set('_', String(Date.now()));
  try {
    const res = await request(url.toString(), { jar, headers: { Referer: CF_PAGE, Accept: '*/*' } });
    const json = extractJson(await res.text());
    if (Number(json?.errorCode) === 0 && Number(json?.isLogin) === 1) {
      let headUrl = String(json.face || json.headUrl || '').trim();
      if (headUrl.startsWith('//')) headUrl = `https:${headUrl}`;
      else if (headUrl.startsWith('http://')) headUrl = `https://${headUrl.slice('http://'.length)}`;
      return {
        mode,
        nickname: safeDecode(json.nickName || json.nickname || ''),
        headUrl,
        openid: json.openid || openid || '',
        accessToken: json.access_token || accessToken || '',
        loginType: json.loginType || (mode === 'wx' ? 'wx' : 'qc'),
      };
    }
    debug('checkLogin not logged in:', JSON.stringify(json).slice(0, 200));
    return null;
  } catch (err) {
    debug('checkLogin error:', err?.message || err);
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 登录会话管理                                                        */
/* ------------------------------------------------------------------ */

const cfLoginSessions = new Map();
const SESSION_KEEP_MS = 10 * 60 * 1000;

export function pruneSessions(now = Date.now()) {
  for (const [id, s] of cfLoginSessions) {
    const expired = s.finishedAt ? now - s.finishedAt > SESSION_KEEP_MS : now - s.createdAt > 15 * 60 * 1000;
    if (expired) {
      s.stopped = true;
      cfLoginSessions.delete(id);
    }
  }
}

async function finishLogin(s, jar, result, onSuccess) {
  s.state = 'exchanging';
  s.message = '扫码成功，正在完成穿越火线安全分登录…';
  s.qrDataUrl = null;
  let ret = null;
  try {
    if (onSuccess) ret = await onSuccess({ status: result.status, cookies: jar.toJSON(), session: s });
  } catch (err) {
    console.error('[cfsafe] onSuccess error:', err);
    s.error = err?.message || '保存穿越火线安全分会话失败';
  }
  if (ret && ret.accountId && !s.resultAccountId) s.resultAccountId = ret.accountId;
  if (s.stopped) return;
  s.state = 'success';
  s.message = s.error ? `穿越火线安全分登录成功，但保存会话失败：${s.error}` : '穿越火线安全分登录成功';
  s.finishedAt = Date.now();
}

export function startCfLogin(loginId, platform, { userId, accountId = null, onSuccess, onFailure } = {}) {
  pruneSessions();
  stopCfLogin(loginId);
  const s = {
    loginId,
    userId,
    platform: platform === 'wechat' ? 'wechat' : 'qq',
    accountId: accountId || null,
    state: 'starting',
    message: '正在获取穿越火线安全分登录二维码…',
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
  cfLoginSessions.set(loginId, s);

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
      console.error('[cfsafe] onFailure error:', err);
    }
  };

  const runner = s.platform === 'wechat' ? runWechatLogin : runQqLogin;
  Promise.resolve()
    .then(() => runner(s, { onSuccess }))
    .catch((err) => {
      if (s.stopped) return;
      console.error('[cfsafe] login error:', err?.message || err);
      fail(err?.expired ? 'expired' : 'error', err?.message || '穿越火线安全分登录失败，请重试');
    });
  return s;
}

export function getCfLoginSession(loginId) {
  pruneSessions();
  return cfLoginSessions.get(loginId) || null;
}

export function stopCfLogin(loginId) {
  const s = cfLoginSessions.get(loginId);
  if (s) {
    s.stopped = true;
    s.qrDataUrl = null;
    cfLoginSessions.delete(loginId);
  }
}

export function publicCfLogin(s, sinceVersion) {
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

export function hasActiveCfSession(loginId) {
  const s = cfLoginSessions.get(loginId);
  return !!(s && !s.finishedAt);
}

/* ------------------------------------------------------------------ */
/* 穿越火线安全分采集                                                  */
/* ------------------------------------------------------------------ */

function hashGtk(skey) {
  // Milo 的 g_tk：cookie skey（缺省 a1b2c3）做 hash33，初始值 5381（与 QQ 授权 g_tk 一致）
  return hash33(String(skey || 'a1b2c3'), 5381);
}

function buildMiloTag(flowId) {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let rand = '';
  for (let i = 0; i < 6; i++) rand += chars[crypto.randomInt(chars.length)];
  return `AMS-${SERVICE_TYPE}-${stamp}-${rand}-${ACT_ID}-${flowId}`;
}

function buildAmsBody(jar, mode, flowId) {
  const params = new URLSearchParams({
    sServiceType: SERVICE_TYPE,
    iActivityId: ACT_ID,
    sServiceDepartment: SERVICE_DEPT,
    iFlowId: flowId,
    g_tk: String(hashGtk(jar.get('skey'))),
    sMiloTag: buildMiloTag(flowId),
    e_code: '0',
    g_code: '0',
    // 注意：eas_url / eas_refer 在真实抓包中为双重编码，URLSearchParams 序列化时会再编码一层
    eas_url: encodeURIComponent(CF_PAGE),
    eas_refer: encodeURIComponent(CF_PAGE),
    useItopPrdEnv: '1',
  });
  if (mode === 'wx') params.set('ams_targetappid', WX_AMS_TARGET_APPID);
  params.set('needGopenid', '1');
  return params;
}

async function amsRequest(jar, mode, flowId) {
  const res = await request(AMS_URL, {
    method: 'POST',
    jar,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: CF_BASE,
      Referer: CF_PAGE,
      Accept: 'application/json, text/plain, */*',
    },
    body: buildAmsBody(jar, mode, flowId).toString(),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`穿越火线安全分接口返回非 JSON（HTTP ${res.status}）`);
  }
}

function flowError(code, json) {
  const sMsg =
    json?.flowRet?.sMsg || json?.modRet?.sMsg || json?.modRet?.jData?.sMsg || json?.msg || `iRet=${code}`;
  if (String(code) === '101') {
    return new SessionExpiredError('穿越火线安全分会话已失效，请重新扫码登录');
  }
  if (String(code) === '99998') {
    const err = new Error('该账号尚未绑定穿越火线大区/角色，请先在穿越火线安全分页面完成绑定后重试');
    err.code = 'CF_UNBOUND';
    return err;
  }
  if (String(code) === '501') {
    return new Error('穿越火线安全分查询需要验证码校验，暂不支持自动采集，请稍后重试');
  }
  return new Error(sMsg || `穿越火线安全分查询失败 (${code})`);
}

/**
 * 解析 AMS flow 响应，返回 modRet.jData.data。
 * 合法成功：ret === '0' 且 modRet.jData.iRet === '0'。
 */
function parseFlowResponse(json) {
  if (!json || typeof json !== 'object') throw new Error('穿越火线安全分接口返回数据格式异常');
  const codeOf = (v) => (v !== undefined && v !== null && v !== '' ? String(v) : null);
  const check = (code) => {
    // -9999 / -9998 为 AMS 非致命提示，可忽略
    if (code === null || code === '0' || code === '-9999' || code === '-9998') return;
    throw flowError(code, json);
  };
  check(codeOf(json.ret));
  check(codeOf(json.flowRet?.iRet));
  check(codeOf(json.modRet?.iRet));

  let jData = json?.modRet?.jData;
  if (typeof jData === 'string') {
    try {
      jData = JSON.parse(jData);
    } catch {
      throw new Error('穿越火线安全分返回数据格式异常');
    }
  }
  if (jData && jData.iRet !== undefined) check(codeOf(jData.iRet));
  let data = jData?.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error('穿越火线安全分返回数据格式异常');
    }
  }
  if (!data || typeof data !== 'object') {
    throw new Error('穿越火线安全分接口未返回有效数据');
  }
  return data;
}

function normalizeCfData(raw) {
  const scoreRaw = raw?.myScore;
  const score = scoreRaw !== undefined && scoreRaw !== null && scoreRaw !== '' ? Number(scoreRaw) : null;
  const list = Array.isArray(raw?.list) ? raw.list : [];
  const history = [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i] || {};
    const date = String(it.credit_ts || '').trim();
    const s = Number(it.credit_score);
    if (!date || !Number.isFinite(s)) continue;
    history.push({
      index: Number.isFinite(Number(it.index)) ? Number(it.index) : i,
      date,
      score: s,
      delta: Number.isFinite(Number(it.credit_delta)) ? Number(it.credit_delta) : 0,
      reason: String(it.reason_id || ''),
      jsonKv: String(it.json_kv || ''),
    });
  }
  // 按日期从新到旧；同一天保持接口原始顺序
  history.sort((a, b) => (a.date === b.date ? a.index - b.index : b.date.localeCompare(a.date)));

  return {
    score: Number.isFinite(score) ? score : null,
    areaName: safeDecode(raw?.areaName || ''),
    nickname: safeDecode(raw?.nickName || ''),
    day: String(raw?.day || ''),
    sumTime: String(raw?.sumTime ?? ''),
    lastSumTime: String(raw?.lastSumTime ?? ''),
    history,
  };
}

/**
 * 使用保存的穿越火线安全分 cookies 采集当前安全分、绑定大区/角色与安全分历史。
 * @param {{cookies: Array}} opts
 */
export async function collectCfSafe({ cookies }) {
  const jar = new CookieJar(cookies || []);
  const acctype = String(jar.get('acctype') || '').toLowerCase();
  if (!acctype || !jar.get('openid') || !jar.get('access_token')) {
    throw new SessionExpiredError('本地穿越火线安全分会话不存在，请重新扫码登录');
  }
  const mode = acctype === 'wx' ? 'wx' : 'qc';
  const json = await amsRequest(jar, mode, FLOW_INIT);
  const data = parseFlowResponse(json);
  const normalized = normalizeCfData(data);
  return {
    mode: mode === 'wx' ? 'wx' : 'qq',
    ...normalized,
    cookies: jar.toJSON(),
  };
}

export { FLOW_INIT };

export const __internals = {
  extractJson,
  safeDecode,
  hashGtk,
  buildMiloTag,
  buildAmsBody,
  parseFlowResponse,
  normalizeCfData,
  checkLogin,
  exchangeQqCode,
  exchangeWechatCode,
};
