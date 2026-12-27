import express from 'express';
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

function collectionDirFor(accountId) {
  return path.join(COLLECTION_DIR, `account-${accountId}`);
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
  const s = getLoginSession(row.id);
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
    createdAt: row.created_at,
    hasSession: !!row.session_file && fs.existsSync(row.session_file),
    loginState: s ? s.state : null,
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
    fs.rmSync(collectionDirFor(accountId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 采集                                                                */
/* ------------------------------------------------------------------ */

const collectLocks = new Map();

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

async function handleLoginSuccess(accountId, userId, me, cookies, session) {
  const platform = String(me.login_type || '').toUpperCase() === 'WX' ? 'wechat' : 'qq';
  const uid = String(me.nickname ?? me.uin ?? me.openid ?? '').trim();
  const nickname = String(me.nickname ?? '').trim() || uid || null;
  const avatar = normalizeAvatar(me.head_url || me.headimg || null);
  const now = nowIso();

  let targetId = accountId;
  if (uid) {
    const dup = db
      .prepare('SELECT id FROM accounts WHERE user_id = ? AND platform = ? AND uid = ? AND id <> ?')
      .get(userId, platform, uid, accountId);
    if (dup) {
      targetId = dup.id;
      cleanupAccountFiles(accountId);
      db.prepare('DELETE FROM accounts WHERE id = ?').run(accountId);
      if (session) session.resultAccountId = targetId;
    }
  }

  // 1. 先保存会话数据，立即结束扫码流程
  const sfile = sessionFileFor(targetId);
  fs.writeFileSync(sfile, JSON.stringify({ savedAt: now, cookies }, null, 2), { mode: 0o600 });
  db.prepare(
    `UPDATE accounts
        SET platform = ?, uid = ?, nickname = ?, avatar = ?, status = 'active',
            session_file = ?, last_login_at = ?, last_error = NULL, collect_status = 'running'
      WHERE id = ?`
  ).run(platform, uid || null, nickname, avatar, sfile, now, targetId);

  // 2. 处罚/举报数据放到后台采集，不阻塞扫码登录；前端通过轮询账号状态获取采集结果
  collectForAccount(targetId).catch((err) => {
    console.error('[collect] background after login failed:', err?.message || err);
  });
}

function beginLogin(accountId, userId) {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
  if (!row) throw new Error('账号不存在');
  db.prepare("UPDATE accounts SET status = 'pending', collect_status = 'idle', last_error = NULL WHERE id = ?").run(
    accountId
  );
  const session = startLogin(accountId, row.platform, {
    userId,
    onSuccess: async ({ me, cookies, session: s }) => {
      await handleLoginSuccess(accountId, userId, me, cookies, s);
    },
    onFailure: (s) => {
      // 扫码超时/失败：保留 pending 状态，前端可一键重新获取二维码
      const msg = s.state === 'expired' ? '二维码已过期，请重新获取二维码' : s.error || '登录失败，请重试';
      db.prepare("UPDATE accounts SET status = 'pending', last_error = ? WHERE id = ? AND status = 'pending'").run(
        msg,
        accountId
      );
    },
  });
  session.userId = userId;
  return session;
}

/* ------------------------------------------------------------------ */
/* 账号接口                                                            */
/* ------------------------------------------------------------------ */

app.get('/api/accounts', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  res.json({ accounts: rows.map(toAccountDTO) });
});

app.post('/api/accounts', requireAuth, (req, res) => {
  const platform = req.body?.platform;
  if (!PLATFORMS.includes(platform)) {
    return res.status(400).json({ error: 'platform 仅支持 qq 或 wechat' });
  }
  const info = db
    .prepare(
      "INSERT INTO accounts (user_id, platform, status, collect_status, created_at) VALUES (?, ?, 'pending', 'idle', ?)"
    )
    .run(req.user.id, platform, nowIso());
  const id = Number(info.lastInsertRowid);
  beginLogin(id, req.user.id);
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  res.status(201).json({ account: toAccountDTO(row) });
});

app.get('/api/accounts/:id/login', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const s = getLoginSession(id);
  if (s && s.userId === req.user.id) {
    const targetId = s.resultAccountId || id;
    const row = db.prepare('SELECT * FROM accounts WHERE id = ? AND user_id = ?').get(targetId, req.user.id);
    return res.json({
      login: publicLogin(s, req.query.qrVersion),
      account: row ? toAccountDTO(row) : null,
    });
  }
  const row = getAccountRow(id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  res.json({ login: null, account: toAccountDTO(row) });
});

app.post('/api/accounts/:id/relogin', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  beginLogin(row.id, req.user.id);
  const fresh = db.prepare('SELECT * FROM accounts WHERE id = ?').get(row.id);
  res.json({ account: toAccountDTO(fresh) });
});

app.post('/api/accounts/:id/collect', requireAuth, async (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  const s = getLoginSession(row.id);
  if (s && ['starting', 'waiting', 'scanned', 'exchanging', 'collecting'].includes(s.state)) {
    return res.status(409).json({ error: '账号正在扫码登录中，请稍候', code: 'LOGIN_IN_PROGRESS' });
  }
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

app.get('/api/accounts/:id/data', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  res.json({
    account: toAccountDTO(row),
    punish: readCollection(row.id, 'punish'),
    report: readCollection(row.id, 'report'),
  });
});

app.delete('/api/accounts/:id', requireAuth, (req, res) => {
  const row = getAccountRow(req.params.id, req.user.id);
  if (!row) return res.status(404).json({ error: '账号不存在' });
  stopLogin(row.id);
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

// 服务重启后，未完成的扫码与采集状态复位
db.prepare(
  "UPDATE accounts SET status = 'expired', last_error = '服务已重启，请重新扫码登录' WHERE status = 'pending'"
).run();
db.prepare("UPDATE accounts SET collect_status = 'idle' WHERE collect_status = 'running'").run();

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
