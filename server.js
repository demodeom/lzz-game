import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, nowIso, ROOT, SESSION_DIR, COLLECTION_DIR } from './src/db.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  getAuthUser,
} from './src/auth.js';
import {
  startLogin,
  getLoginSession,
  stopLogin,
  publicLogin,
  collectAccount,
  SessionExpiredError,
} from './src/gamesafe.js';
import {
  startCreditLogin,
  getCreditLoginSession,
  stopCreditLogin,
  publicCreditLogin,
  collectCredit,
} from './src/gamecredit.js';
import {
  startCfLogin,
  getCfLoginSession,
  stopCfLogin,
  publicCfLogin,
  collectCfSafe,
} from './src/cfsafe.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5-]{3,32}$/;
const PLATFORMS = ['qq', 'wechat'];

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(ROOT, 'public'), { index: false }));

/* ------------------------------------------------------------------ */
/* 页面                                                                */
/* ------------------------------------------------------------------ */

app.get('/', (req, res) => {
  res.redirect(getAuthUser(req) ? '/console' : '/login');
});

app.get('/login', (req, res) => {
  if (getAuthUser(req)) return res.redirect('/console');
  res.sendFile(path.join(ROOT, 'views', 'login.html'));
});

app.get('/console', (req, res) => {
  if (!getAuthUser(req)) return res.redirect('/login');
  res.sendFile(path.join(ROOT, 'views', 'console.html'));
});

/* ------------------------------------------------------------------ */
/* 认证接口                                                            */
/* ------------------------------------------------------------------ */

app.post('/api/auth/register', (req, res) => {
  const body = req.body || {};
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: '账号需为 3-32 位字母、数字、下划线、短横线或中文' });
  }
  if (password.length < 6 || password.length > 72) {
    return res.status(400).json({ error: '密码长度需为 6-72 位' });
  }
  const exists = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (exists) return res.status(409).json({ error: '该账号已被注册' });

  const info = db
    .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run(username, hashPassword(password), nowIso());
  const user = { id: Number(info.lastInsertRowid), username };
  createSession(res, user.id);
  res.status(201).json({ user });
});

app.post('/api/auth/login', (req, res) => {
  const body = req.body || {};
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password) return res.status(400).json({ error: '请输入账号和密码' });

  const row = db.prepare('SELECT id, username, password_hash FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (!row || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: '账号或密码错误' });
  }
  createSession(res, row.id);
  res.json({ user: { id: row.id, username: row.username } });
});

app.post('/api/auth/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: '未登录', code: 'UNAUTHORIZED' });
  res.json({ user });
});

/* ------------------------------------------------------------------ */
/* 账号数据辅助                                                        */
/* ------------------------------------------------------------------ */

function requireAuth(req, res, next) {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: '请先登录', code: 'UNAUTHORIZED' });
  req.user = user;
  next();
}

function sessionFileFor(accountId) {
  return path.join(SESSION_DIR, `account-${accountId}.json`);
}

function creditSessionFileFor(accountId) {
  return path.join(SESSION_DIR, `credit-account-${accountId}.json`);
}

function cfSessionFileFor(accountId) {
  return path.join(SESSION_DIR, `cf-account-${accountId}.json`);
}

function collectionDirFor(accountId) {
  return path.join(COLLECTION_DIR, `account-${accountId}`);
}

function creditDataFileFor(accountId) {
  return path.join(collectionDirFor(accountId), 'credit.json');
}

function cfDataFileFor(accountId) {
  return path.join(collectionDirFor(accountId), 'cf.json');
}

function getAccountRow(id, userId) {
  const accountId = Number(id);
  if (!Number.isInteger(accountId) || accountId <= 0) return null;
  return db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId) || null;
}

function normalizeAvatar(url) {
  let avatar = String(url || '').trim();
  if (!avatar) return null;
  if (avatar.startsWith('//')) avatar = `https:${avatar}`;
  if (avatar.startsWith('http://')) avatar = `https://${avatar.slice('http://'.length)}`;
  return avatar;
}

function toAccountDTO(row) {
  if (!row) return null;
  return {
    id: row.id,
    platform: row.platform,
    uid: row.uid || null,
    nickname: row.nickname || null,
    avatar: row.avatar || null,
    status: row.status,
    lastLoginAt: row.last_login_at || null,
    lastCollectAt: row.last_collect_at || null,
    collectStatus: row.collect_status || 'idle',
    lastError: row.last_error || null,
    punishCount: row.punish_count || 0,
    reportCount: row.report_count || 0,
    creditStatus: row.credit_status || 'idle',
    creditScore: row.credit_score ?? null,
    creditMtime: row.credit_mtime ?? null,
    creditCollectAt: row.credit_collect_at || null,
    creditError: row.credit_error || null,
    hasCreditSession: !!row.credit_session_file && fs.existsSync(row.credit_session_file),
    cfStatus: row.cf_status || 'idle',
    cfScore: row.cf_score ?? null,
    cfCollectAt: row.cf_collect_at || null,
    cfError: row.cf_error || null,
    cfNickname: row.cf_nickname || null,
    cfAreaName: row.cf_area_name || null,
    hasCfSession: !!row.cf_session_file && fs.existsSync(row.cf_session_file),
    createdAt: row.created_at,
    hasSession: !!row.session_file && fs.existsSync(row.session_file),
  };
}

function readCollection(accountId, kind) {
  const file = path.join(collectionDirFor(accountId), `${kind}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function cleanupAccountFiles(accountId) {
  try {
    fs.rmSync(sessionFileFor(accountId), { force: true });
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(creditSessionFileFor(accountId), { force: true });
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(cfSessionFileFor(accountId), { force: true });
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(collectionDirFor(accountId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 采集                                                                */
/* ------------------------------------------------------------------ */

const collectLocks = new Map();
const creditLocks = new Map();
const cfLocks = new Map();

function collectCreditForAccount(accountId) {
  if (creditLocks.has(accountId)) return creditLocks.get(accountId);
  const task = (async () => {
    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    if (!row) throw new Error('账号不存在');
    const sfile = row.credit_session_file || creditSessionFileFor(accountId);
    if (!row.credit_session_file || !fs.existsSync(sfile)) {
      db.prepare("UPDATE accounts SET credit_status = 'error', credit_error = ? WHERE id = ?").run(
        '本地信用分会话不存在，请重新扫码登录腾讯游戏信用',
        accountId
      );
      throw new SessionExpiredError('本地信用分会话不存在，请重新扫码登录腾讯游戏信用');
    }

    db.prepare("UPDATE accounts SET credit_status = 'running', credit_error = NULL WHERE id = ?").run(accountId);
    try {
      let saved;
      try {
        saved = JSON.parse(fs.readFileSync(sfile, 'utf8'));
      } catch {
        throw new SessionExpiredError('本地信用分会话文件损坏，请重新扫码登录腾讯游戏信用');
      }
      const result = await collectCredit({ cookies: saved.cookies || [] });
      const now = nowIso();
      const dir = collectionDirFor(accountId);
      fs.mkdirSync(dir, { recursive: true });
      // credit_info 业务错误（如 1310 没有五大维度信用分）记录在 credit.json 的 historyError，不影响最新信用分落库
      const fatalErrs = Object.entries(result.errors || {})
        .filter(([k]) => k !== 'creditInfo')
        .map(([, v]) => v);
      const payload = {
        score: result.score,
        mtime: result.mtime,
        evaluatedAt: result.evaluatedAt,
        history: result.history,
        historyError: result.errors?.creditInfo || null,
        subScoreInfo: result.subScoreInfo,
        isHighQuality: result.isHighQuality,
        nickname: result.nickname,
        headUrl: result.headUrl,
        fetchedAt: now,
      };
      fs.writeFileSync(creditDataFileFor(accountId), JSON.stringify(payload, null, 2));
      fs.writeFileSync(sfile, JSON.stringify({ savedAt: now, cookies: result.cookies }, null, 2), {
        mode: 0o600,
      });
      db.prepare(
        `UPDATE accounts
            SET credit_status = 'done', credit_score = ?, credit_mtime = ?, credit_collect_at = ?,
                credit_error = ?, credit_session_file = ?
          WHERE id = ?`
      ).run(
        result.score,
        result.mtime,
        now,
        fatalErrs.length ? fatalErrs.join('；') : null,
        sfile,
        accountId
      );
      return payload;
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        db.prepare("UPDATE accounts SET credit_status = 'expired', credit_error = ? WHERE id = ?").run(
          err.message,
          accountId
        );
      } else {
        db.prepare("UPDATE accounts SET credit_status = 'error', credit_error = ? WHERE id = ?").run(
          err?.message || '信用分采集失败',
          accountId
        );
      }
      throw err;
    }
  })();

  creditLocks.set(accountId, task);
  return task.finally(() => {
    if (creditLocks.get(accountId) === task) creditLocks.delete(accountId);
  });
}

function collectCfForAccount(accountId) {
  if (cfLocks.has(accountId)) return cfLocks.get(accountId);
  const task = (async () => {
    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    if (!row) throw new Error('账号不存在');
    const sfile = row.cf_session_file || cfSessionFileFor(accountId);
    if (!row.cf_session_file || !fs.existsSync(sfile)) {
      db.prepare("UPDATE accounts SET cf_status = 'error', cf_error = ? WHERE id = ?").run(
        '本地穿越火线安全分会话不存在，请重新扫码登录穿越火线安全分',
        accountId
      );
      throw new SessionExpiredError('本地穿越火线安全分会话不存在，请重新扫码登录穿越火线安全分');
    }

    db.prepare("UPDATE accounts SET cf_status = 'running', cf_error = NULL WHERE id = ?").run(accountId);
    try {
      let saved;
      try {
        saved = JSON.parse(fs.readFileSync(sfile, 'utf8'));
      } catch {
        throw new SessionExpiredError('本地穿越火线安全分会话文件损坏，请重新扫码登录穿越火线安全分');
      }
      const result = await collectCfSafe({ cookies: saved.cookies || [] });
      const now = nowIso();
      const dir = collectionDirFor(accountId);
      fs.mkdirSync(dir, { recursive: true });
      const payload = {
        score: result.score,
        nickname: result.nickname,
        areaName: result.areaName,
        day: result.day,
        sumTime: result.sumTime,
        lastSumTime: result.lastSumTime,
        history: result.history,
        fetchedAt: now,
      };
      fs.writeFileSync(cfDataFileFor(accountId), JSON.stringify(payload, null, 2));
      fs.writeFileSync(sfile, JSON.stringify({ savedAt: now, cookies: result.cookies }, null, 2), {
        mode: 0o600,
      });
      db.prepare(
        `UPDATE accounts
            SET cf_status = 'done', cf_score = ?, cf_collect_at = ?, cf_error = ?,
                cf_session_file = ?, cf_nickname = ?, cf_area_name = ?
          WHERE id = ?`
      ).run(
        result.score,
        now,
        null,
        sfile,
        result.nickname || null,
        result.areaName || null,
        accountId
      );
      return payload;
    } catch (err) {
      const status = err instanceof SessionExpiredError ? 'expired' : 'error';
      db.prepare('UPDATE accounts SET cf_status = ?, cf_error = ? WHERE id = ?').run(
        status,
        err?.message || '穿越火线安全分采集失败',
        accountId
      );
      throw err;
    }
  })();

  cfLocks.set(accountId, task);
  return task.finally(() => {
    if (cfLocks.get(accountId) === task) cfLocks.delete(accountId);
  });
}

function collectForAccount(accountId) {
  if (collectLocks.has(accountId)) return collectLocks.get(accountId);
  const task = (async () => {
    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    if (!row) throw new Error('账号不存在');
    if (!row.session_file || !fs.existsSync(row.session_file)) {
      db.prepare(
        "UPDATE accounts SET status = 'expired', collect_status = 'error', last_error = ? WHERE id = ?"
      ).run('本地会话不存在，请重新扫码登录', accountId);
      throw new SessionExpiredError('本地会话不存在，请重新扫码登录');
    }

    db.prepare("UPDATE accounts SET collect_status = 'running', last_error = NULL WHERE id = ?").run(accountId);
    try {
      let saved;
      try {
        saved = JSON.parse(fs.readFileSync(row.session_file, 'utf8'));
      } catch {
        throw new SessionExpiredError('本地会话文件损坏，请重新扫码登录');
      }
      const result = await collectAccount({ cookies: saved.cookies || [] });
      const now = nowIso();
      const dir = collectionDirFor(accountId);
      fs.mkdirSync(dir, { recursive: true });

      if (result.punish) {
        fs.writeFileSync(
          path.join(dir, 'punish.json'),
          JSON.stringify(
            { active: result.punish.active, history: result.punish.history, fetchedAt: now },
            null,
            2
          )
        );
      }
      if (result.report) {
        fs.writeFileSync(
          path.join(dir, 'report.json'),
          JSON.stringify({ items: result.report.items, fetchedAt: now }, null, 2)
        );
      }
      fs.writeFileSync(row.session_file, JSON.stringify({ savedAt: now, cookies: result.cookies }, null, 2), {
        mode: 0o600,
      });

      const platform =
        String(result.me.login_type || '').toUpperCase() === 'WX' ? 'wechat' : row.platform || 'qq';
      const uid = String(result.me.nickname ?? result.me.uin ?? result.me.openid ?? row.uid ?? '').trim();
      const avatar = normalizeAvatar(result.me.head_url || result.me.headimg || row.avatar) || null;
      const errs = Object.values(result.errors || {});
      const anyData = !!(result.punish || result.report);
      const punishCount = result.punish
        ? result.punish.active.length + result.punish.history.length
        : row.punish_count || 0;
      const reportCount = result.report ? result.report.items.length : row.report_count || 0;

      db.prepare(
        `UPDATE accounts
            SET platform = ?, uid = ?, nickname = ?, avatar = ?, status = 'active',
                last_collect_at = ?, collect_status = ?, last_error = ?,
                punish_count = ?, report_count = ?
          WHERE id = ?`
      ).run(
        platform,
        uid || null,
        String(result.me.nickname ?? '').trim() || row.nickname,
        avatar,
        now,
        anyData ? 'done' : 'error',
        errs.length ? errs.join('；') : null,
        punishCount,
        reportCount,
        accountId
      );

      // 已登录腾讯游戏信用时，同时刷新最新信用分与近 15 天数据；失败不影响处罚/举报结果
      if (row.credit_session_file && fs.existsSync(row.credit_session_file)) {
        try {
          await collectCreditForAccount(accountId);
        } catch (err) {
          console.error('[credit] collect error:', err?.message || err);
        }
      }
      // 已登录穿越火线安全分时，同时刷新最新安全分与历史；失败不影响其它结果
      if (row.cf_session_file && fs.existsSync(row.cf_session_file)) {
        try {
          await collectCfForAccount(accountId);
        } catch (err) {
          console.error('[cfsafe] collect error:', err?.message || err);
        }
      }
      return result;
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        db.prepare(
          "UPDATE accounts SET status = 'expired', collect_status = 'error', last_error = ? WHERE id = ?"
        ).run(err.message, accountId);
      } else {
        db.prepare("UPDATE accounts SET collect_status = 'error', last_error = ? WHERE id = ?").run(
          err?.message || '采集失败',
          accountId
        );
      }
      throw err;
    }
  })();

  collectLocks.set(accountId, task);
  return task.finally(() => {
    if (collectLocks.get(accountId) === task) collectLocks.delete(accountId);
  });
}

/* ------------------------------------------------------------------ */
/* 登录成功处理                                                        */
/* ------------------------------------------------------------------ */

/**
 * 扫码登录成功后才落地本地记录：
 *  - 新添加：按 platform + uid 去重，不存在则新建账号
 *  - 重新扫码：优先复用传入的 targetAccountId；若扫出的 uid 已存在于其它记录，则合并到已有记录
 */
function handleLoginSuccess(userId, targetAccountId, me, cookies, session) {
  const platform = String(me.login_type || '').toUpperCase() === 'WX' ? 'wechat' : 'qq';
  const uid = String(me.nickname ?? me.uin ?? me.openid ?? '').trim();
  const nickname = String(me.nickname ?? '').trim() || uid || null;
  const avatar = normalizeAvatar(me.head_url || me.headimg || null);
  const now = nowIso();

  let targetId = targetAccountId || null;
  if (uid) {
    const dup = db
      .prepare('SELECT id FROM accounts WHERE user_id = ? AND platform = ? AND uid = ? AND id <> ?')
      .get(userId, platform, uid, targetId || 0);
    if (dup) targetId = dup.id;
  }

  if (targetId) {
    // 重扫目标账号扫出了另一个已存在的账号：删除原目标记录，合并到已有账号
    if (targetAccountId && targetId !== targetAccountId) {
      cleanupAccountFiles(targetAccountId);
      db.prepare('DELETE FROM accounts WHERE id = ? AND user_id = ?').run(targetAccountId, userId);
    }
  } else {
    const info = db
      .prepare(
        `INSERT INTO accounts (user_id, platform, uid, nickname, avatar, status, collect_status, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', 'running', ?)`
      )
      .run(userId, platform, uid || null, nickname, avatar, now);
    targetId = Number(info.lastInsertRowid);
  }

  // 1. 先保存会话数据，立即结束扫码流程
  const sfile = sessionFileFor(targetId);
  fs.writeFileSync(sfile, JSON.stringify({ savedAt: now, cookies }, null, 2), { mode: 0o600 });
  db.prepare(
    `UPDATE accounts
        SET platform = ?, uid = ?, nickname = ?, avatar = ?, status = 'active',
            session_file = ?, last_login_at = ?, last_error = NULL, collect_status = 'running'
      WHERE id = ? AND user_id = ?`
  ).run(platform, uid || null, nickname, avatar, sfile, now, targetId, userId);

  if (session) session.resultAccountId = targetId;

  // 2. 处罚/举报数据放到后台采集，不阻塞扫码登录；前端通过轮询账号状态获取采集结果
  collectForAccount(targetId).catch((err) => {
    console.error('[collect] background after login failed:', err?.message || err);
  });

  return { accountId: targetId };
}

function startAccountLogin(userId, platform, targetAccountId) {
  // 扫码未完成（关闭弹窗、切换平台、重新获取二维码或服务重启）时不会写入数据库记录
  const sessionId = crypto.randomUUID();
  startLogin(sessionId, platform, {
    userId,
    targetAccountId: targetAccountId || null,
    onSuccess: ({ me, cookies, session: s }) => {
      const res = handleLoginSuccess(userId, targetAccountId || null, me, cookies, s);
      // 游戏安全登录成功后立即进入第二阶段：腾讯游戏信用扫码登录（沿用同一个 sessionId 便于连续轮询）
      const row = db.prepare('SELECT platform FROM accounts WHERE id = ?').get(res.accountId);
      startCreditLoginForAccount(userId, res.accountId, row?.platform || platform, sessionId, { chainCf: true });
      return res;
    },
  });
  return sessionId;
}

/* ------------------------------------------------------------------ */
/* 腾讯游戏信用登录与采集                                              */
/* ------------------------------------------------------------------ */

function handleCreditLoginSuccess(userId, accountId, platform, status, cookies) {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId);
  if (!row) throw new Error('账号不存在或已删除');

  const now = nowIso();
  const sfile = creditSessionFileFor(accountId);
  fs.writeFileSync(sfile, JSON.stringify({ savedAt: now, cookies }, null, 2), { mode: 0o600 });

  const nickname = String(status?.nickname || '').trim() || row.nickname || null;
  const avatar = normalizeAvatar(status?.head_url || row.avatar) || null;
  db.prepare(
    `UPDATE accounts
        SET credit_session_file = ?, credit_status = 'running', credit_error = NULL,
            nickname = COALESCE(?, nickname), avatar = COALESCE(?, avatar)
      WHERE id = ? AND user_id = ?`
  ).run(sfile, nickname, avatar, accountId, userId);

  // 同步采集最新信用分、本次评估时间与近 15 天数据，便于扫码成功后立即在弹窗内展示
  return collectCreditForAccount(accountId)
    .catch((err) => {
      console.error('[credit] collect after login failed:', err?.message || err);
    })
    .then(() => ({ accountId }));
}

function startCreditLoginForAccount(userId, accountId, platform, sessionId = null, { chainCf = false } = {}) {
  const sid = sessionId || crypto.randomUUID();
  startCreditLogin(sid, platform, {
    userId,
    accountId,
    onSuccess: async ({ status, cookies }) => {
      const res = await handleCreditLoginSuccess(userId, accountId, platform, status, cookies);
      // 添加账号 / 重新扫码流程：信用分登录成功后进入第三阶段穿越火线安全分扫码（沿用同一 sid 便于连续轮询）
      if (chainCf) startCfLoginForAccount(userId, accountId, platform, sid);
      return res;
    },
  });
  const started = getCreditLoginSession(sid);
  if (started) {
    started.accountId = accountId;
    started.chainCf = !!chainCf;
  }
  return sid;
}

/* ------------------------------------------------------------------ */
/* 穿越火线安全分登录与采集                                            */
/* ------------------------------------------------------------------ */

function handleCfLoginSuccess(userId, accountId, status, cookies) {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, userId);
  if (!row) throw new Error('账号不存在或已删除');

  const now = nowIso();
  const sfile = cfSessionFileFor(accountId);
  fs.writeFileSync(sfile, JSON.stringify({ savedAt: now, cookies }, null, 2), { mode: 0o600 });
  db.prepare(
    `UPDATE accounts
        SET cf_session_file = ?, cf_status = 'running', cf_error = NULL
      WHERE id = ? AND user_id = ?`
  ).run(sfile, accountId, userId);

  // 同步采集当前最新安全分、绑定大区/角色与安全分历史，便于扫码成功后立即在弹窗内展示
  return collectCfForAccount(accountId)
    .catch((err) => {
      console.error('[cfsafe] collect after login failed:', err?.message || err);
    })
    .then(() => ({ accountId }));
}

function startCfLoginForAccount(userId, accountId, platform, sessionId = null) {
  const sid = sessionId || crypto.randomUUID();
  startCfLogin(sid, platform, {
    userId,
    accountId,
    onSuccess: ({ status, cookies }) => {
      return handleCfLoginSuccess(userId, accountId, status, cookies);
    },
  });
  const started = getCfLoginSession(sid);
  if (started) started.accountId = accountId;
  return sid;
}

/* ------------------------------------------------------------------ */
/* 账号接口                                                            */
/* ------------------------------------------------------------------ */

app.get('/api/accounts', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  res.json({ accounts: rows.map(toAccountDTO) });
});

// 扫码登录会话：扫码成功前不写数据库、不产生账号记录
app.post('/api/login-sessions', requireAuth, (req, res) => {
  const platform = req.body?.platform;
  if (!PLATFORMS.includes(platform)) {
    return res.status(400).json({ error: 'platform 仅支持 qq 或 wechat' });
  }
  const sessionId = startAccountLogin(req.user.id, platform, null);
  res.status(201).json({ sessionId, platform });
});

app.get('/api/login-sessions/:sid', requireAuth, (req, res) => {
  const s = getLoginSession(req.params.sid);
  const sOk = s && s.userId === req.user.id ? s : null;
  const c = getCreditLoginSession(req.params.sid);
  const cOk = c && c.userId === req.user.id ? c : null;
  const cf = getCfLoginSession(req.params.sid);
  const cfOk = cf && cf.userId === req.user.id ? cf : null;
  if (!sOk && !cOk && !cfOk) {
    return res.json({ login: null, creditLogin: null, cfLogin: null, account: null });
  }
  const targetId =
    (cfOk && (cfOk.resultAccountId || cfOk.accountId)) ||
    (cOk && (cOk.resultAccountId || cOk.accountId)) ||
    (sOk && (sOk.resultAccountId || sOk.targetAccountId)) ||
    null;
  const row = targetId
    ? db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(targetId, req.user.id)
    : null;
  res.json({
    login: sOk ? publicLogin(sOk, req.query.qrVersion) : null,
    creditLogin: cOk ? publicCreditLogin(cOk, req.query.creditVersion) : null,
    cfLogin: cfOk ? publicCfLogin(cfOk, req.query.cfVersion) : null,
    account: row ? toAccountDTO(row) : null,
    credit: row ? readCollection(row.id, 'credit') : null,
    cf: row ? readCollection(row.id, 'cf') : null,
  });
});

app.post('/api/login-sessions/:sid/stop', requireAuth, (req, res) => {
  const s = getLoginSession(req.params.sid);
  if (s && s.userId === req.user.id) stopLogin(req.params.sid);
  const c = getCreditLoginSession(req.params.sid);
  if (c && c.userId === req.user.id) stopCreditLogin(req.params.sid);
  const cf = getCfLoginSession(req.params.sid);
  if (cf && cf.userId === req.user.id) stopCfLogin(req.params.sid);
  res.json({ ok: true });
});

// 重新发起第二阶段信用分扫码（沿用游戏安全登录会话 sid；也可用于信用分二维码过期后重试）
app.post('/api/credit-sessions', requireAuth, (req, res) => {
  const sid = String(req.body?.sid || '');
  const s = getLoginSession(sid);
  const credit = getCreditLoginSession(sid);
  const accountId =
    (credit && credit.userId === req.user.id && credit.accountId) ||
    (s && s.userId === req.user.id && (s.resultAccountId || s.targetAccountId)) ||
    null;
  const row = accountId
    ? db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, req.user.id)
    : null;
  if (!row) return res.status(404).json({ error: '登录会话不存在，请重新扫码登录' });

  const platform = row.platform;
  const chainCf =
    typeof req.body?.chainCf === 'boolean'
      ? req.body.chainCf
      : !!(credit && credit.userId === req.user.id && credit.chainCf);
  stopCreditLogin(sid);
  startCreditLoginForAccount(req.user.id, row.id, platform, sid, { chainCf });
  res.status(201).json({ sessionId: sid, platform, accountId: row.id });
});

// 重新发起第三阶段穿越火线安全分扫码（沿用同一 sid；也可用于安全分二维码过期后重试）
app.post('/api/cf-sessions', requireAuth, (req, res) => {
  const sid = String(req.body?.sid || '');
  const s = getLoginSession(sid);
  const credit = getCreditLoginSession(sid);
  const cf = getCfLoginSession(sid);
  const accountId =
    (cf && cf.userId === req.user.id && (cf.accountId || cf.resultAccountId)) ||
    (credit && credit.userId === req.user.id && credit.accountId) ||
    (s && s.userId === req.user.id && (s.resultAccountId || s.targetAccountId)) ||
    null;
  const row = accountId
    ? db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(accountId, req.user.id)
    : null;
  if (!row) return res.status(404).json({ error: '登录会话不存在，请重新扫码登录' });

  stopCfLogin(sid);
  startCfLoginForAccount(req.user.id, row.id, row.platform, sid);
  res.status(201).json({ sessionId: sid, platform: row.platform, accountId: row.id });
});

// 为已有账号单独发起信用分扫码登录
app.post('/api/accounts/:id/credit-login', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  const sessionId = startCreditLoginForAccount(req.user.id, row.id, row.platform);
  res.json({ sessionId, platform: row.platform, accountId: row.id });
});

// 为已有账号单独发起穿越火线安全分扫码登录
app.post('/api/accounts/:id/cf-login', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  const sessionId = startCfLoginForAccount(req.user.id, row.id, row.platform);
  res.json({ sessionId, platform: row.platform, accountId: row.id });
});

app.post('/api/accounts/:id/relogin', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  const sessionId = startAccountLogin(req.user.id, row.platform, row.id);
  res.json({ sessionId, platform: row.platform });
});

app.post('/api/accounts/:id/collect', requireAuth, async (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  if (collectLocks.has(row.id)) {
    return res.status(409).json({ error: '正在采集中，请稍候', code: 'COLLECTING' });
  }
  try {
    await collectForAccount(row.id);
    const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
    const account = toAccountDTO(fresh);
    if (account.collectStatus === 'error' && account.lastError) {
      return res.status(502).json({ error: account.lastError, code: 'COLLECT_ERROR', account });
    }
    res.json({ account });
  } catch (err) {
    const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
    const status = err instanceof SessionExpiredError ? 409 : 502;
    res.status(status).json({
      error: err?.message || '采集失败',
      code: err?.code || 'COLLECT_ERROR',
      account: fresh ? toAccountDTO(fresh) : null,
    });
  }
});

app.post('/api/accounts/:id/credit/collect', requireAuth, async (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  if (creditLocks.has(row.id)) {
    return res.status(409).json({ error: '正在获取信用分数据，请稍候', code: 'COLLECTING' });
  }
  try {
    await collectCreditForAccount(row.id);
    const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
    res.json({ account: toAccountDTO(fresh), credit: readCollection(row.id, 'credit') });
  } catch (err) {
    const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
    const status = err instanceof SessionExpiredError ? 409 : 502;
    res.status(status).json({
      error: err?.message || '获取信用分失败',
      code: err?.code || 'CREDIT_ERROR',
      account: fresh ? toAccountDTO(fresh) : null,
    });
  }
});

app.post('/api/accounts/:id/cf/collect', requireAuth, async (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  if (cfLocks.has(row.id)) {
    return res.status(409).json({ error: '正在获取穿越火线安全分数据，请稍候', code: 'COLLECTING' });
  }
  try {
    await collectCfForAccount(row.id);
    const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
    res.json({ account: toAccountDTO(fresh), cf: readCollection(row.id, 'cf') });
  } catch (err) {
    const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
    const status = err instanceof SessionExpiredError ? 409 : 502;
    res.status(status).json({
      error: err?.message || '获取穿越火线安全分失败',
      code: err?.code || 'CF_ERROR',
      account: fresh ? toAccountDTO(fresh) : null,
    });
  }
});

app.get('/api/accounts/:id/data', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  res.json({
    account: toAccountDTO(row),
    punish: readCollection(row.id, 'punish'),
    report: readCollection(row.id, 'report'),
    credit: readCollection(row.id, 'credit'),
    cf: readCollection(row.id, 'cf'),
  });
});

app.delete('/api/accounts/:id', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  cleanupAccountFiles(row.id);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* 兜底与启动                                                          */
/* ------------------------------------------------------------------ */

app.use('/api', (req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: '请求体不是合法的 JSON' });
  }
  console.error('[server] error:', err);
  res.status(500).json({ error: '服务器内部错误' });
});

// 服务重启后，未完成的采集状态复位（扫码会话只存在内存中，重启即失效）
db.prepare("UPDATE accounts SET collect_status = 'idle' WHERE collect_status = 'running'").run();
db.prepare("UPDATE accounts SET credit_status = 'idle' WHERE credit_status = 'running'").run();
db.prepare("UPDATE accounts SET cf_status = 'idle' WHERE cf_status = 'running'").run();

const server = app.listen(PORT, HOST, () => {
  console.log(`[server] 已启动：http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
