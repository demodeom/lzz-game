# 需求记录

## 原始需求

> 开发 web 服务，支持账号、密码注册、登录。登录之后进入控制台。

记录日期：2026-12-27

## 功能拆解

| 编号 | 功能 | 说明 |
| --- | --- | --- |
| R1 | 账号注册 | 用户使用账号 + 密码创建账户，账号需唯一 |
| R2 | 账号登录 | 用户使用已注册的账号 + 密码登录 |
| R3 | 控制台 | 登录成功后进入控制台页面；未登录访问控制台应被拦截 |
| R4 | 添加 QQ / 微信账号 | 支持添加 QQ 或微信账号，展示登录二维码；登录二维码从 https://gamesafe.qq.com/index.shtml 网站获取 |
| R5 | 采集「处罚查询」数据 | 登录成功后自动采集 `/api/proxy/punish_query` 接口数据；浏览器由后台打开，由用户在浏览器中登录账号 |
| R6 | 采集「举报查询」数据 | 登录成功后自动采集 `/api/proxy/user_report` 接口数据 |
| R7 | 会话本地持久化 | 登录成功后将会话数据保存到本地；下次直接复用会话通过接口获取数据，无需重新登录 |
| R8 | 控制台默认视图 | 后台控制台默认展示已添加的 QQ / 微信账号列表 |
| R9 | 两阶段扫码登录 | 添加账号时先扫码登录腾讯游戏安全中心，成功后再扫码登录腾讯游戏信用 |
| R10 | 最新信用分与评估时间 | 信用分登录成功后展示最新信用分与「本次评估时间」，并记录到本地 |
| R11 | 近 15 天信用分数据 | 通过信用分接口拉取最近 15 天信用分数据并保存到本地 |
| R12 | 穿越火线安全分 | 添加账号时增加第三阶段扫码登录 https://cf.qq.com/act/6087/a20210701find/index.html 「穿越火线安全分」；记录并展示当前最新安全分、绑定大区/角色与安全分历史；已有账号可单独扫码登录/刷新安全分 |

## 技术调研记录（2026-12-27，匿名访问）

- 登录入口：`https://gamesafe.qq.com/index.shtml` 顶部「登录」按钮 → 弹出 `https://gamesafe.qq.com/login-ui/index.html` 弹层，内含「QQ登录」「微信扫码登录」两个选项
  - QQ：内嵌 `graph.qq.com/oauth2.0/authorize` → `xui.ptlogin2.qq.com`，二维码为 `<img class="qrImg" id="qrlogin_img" src="https://xui.ptlogin2.qq.com/ssl/ptqrshow?...">`
  - 微信：内嵌 `open.weixin.qq.com/connect/qrconnect`，二维码为 `<img class="qrcode js_qrcode_img" src="https://open.weixin.qq.com/connect/qrcode/...">`
- 登录态判断：`GET https://gamesafe.qq.com/me?level=2`，已登录返回 `{ ret: 0, data: { nickname, head_url, login_type } }`，`login_type` 为 `QQ` / `WX`；未登录返回 `{ ret: -6, data: "未登录，请重新登录。" }`
- 处罚查询接口：`GET https://gamesafe.qq.com/api/proxy/punish_query?query_type=3&limit=10`
  - 参数：`query_type`（1 生效中 / 2 历史 / 3 两者）、`limit`、`end_date`（翻页用上一页最后一条的 `start_stmp`）；微信登录需额外带 `user_id`（QQ 号或微信 openid，自动从 cookie 取）
  - 返回：`{ err, data: [生效中处罚], history_list: [历史处罚] }`，`err === -6` 表示登录态失效
- 举报查询接口：`GET https://gamesafe.qq.com/api/proxy/user_report?plat=all`
  - 返回：`{ err, data: [举报记录] }`，`err === -6` 表示登录态失效
- 未登录直接请求以上接口均返回 `err: -6`，说明采集必须在已登录的浏览器上下文中进行
- 本机环境：`/usr/bin/chromium-browser` 可用，可用 Playwright 驱动

## 无浏览器服务器方案（已确认，2026-12-27）

**结论：不需要浏览器也能拿到二维码、完成登录并采集数据，全流程可纯 HTTP 实现。**

### 1. 二维码获取（纯 HTTP，已验证）

- **QQ**：先 `GET https://xui.ptlogin2.qq.com/cgi-bin/xlogin?...&s_url=https%3A%2F%2Fgraph.qq.com%2Foauth2.0%2Flogin_jump&pt_3rd_aid=101944512` 拿 `pt_login_sig` 等 cookie
  - 二维码：`GET https://xui.ptlogin2.qq.com/ssl/ptqrshow?appid=716027609&e=2&l=M&s=3&d=72&v=4&t=<随机>&daid=383&pt_3rd_aid=101944512&u1=https%3A%2F%2Fgraph.qq.com%2Foauth2.0%2Flogin_jump`，响应即二维码 PNG，响应头 `Set-Cookie: qrsig=...`
  - 轮询：`GET https://xui.ptlogin2.qq.com/ssl/ptqrlogin?...&ptqrtoken=hash33(qrsig)&login_sig=<pt_login_sig>...`（携带 `qrsig` cookie），返回 `ptuiCB('66'|'67'|'65'|'0', ..., url, ...)`；`'0'` 时 url 为 `check_sig` 地址（含 `ptsigx`）
  - 完成授权：跟随 `check_sig`（种下 `p_uin`/`p_skey` 等 cookie，跳到 `https://graph.qq.com/oauth2.0/login_jump`）后，用 `p_skey` 计算 `g_tk = hash33(p_skey, 5381)`，`POST https://graph.qq.com/oauth2.0/authorize`（表单字段：`response_type=code&client_id=101944512&redirect_uri=...&scope=all&state=qqconnect_2&switch=&from_ptlogin=1&src=1&update_auth=1&openapi=1010&g_tk=...&auth_time=<ms>&ui=<uuid>`），成功返回 302 到 `redirect_uri?...&code=<code>`（未带完整表单的 GET 只会 302 回 `oauth2.0/show` 登录页，拿不到 code）
- **微信**：`GET https://open.weixin.qq.com/connect/qrconnect?appid=wxc24cbd6a6458e207&scope=snsapi_login&redirect_uri=<gamesafe 回调>&state=wxlogin_1&login_type=jssdk&self_redirect=true&styletype=&sizetype=&bgcolor=&rst=&style=black`
  - 页面 HTML 中提取 `uuid`，二维码图：`GET https://open.weixin.qq.com/connect/qrcode/<uuid>`
  - 轮询：`GET https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=<uuid>`，返回 `window.wx_errcode=408|404|405;window.wx_code='...'`，`405` 时 `wx_code` 即一次性 code

### 2. 用 code 换登录态（纯 HTTP）

- 两个平台扫码确认后都跳到 `https://gamesafe.qq.com/login-ui/index.html?cPageName=middle&type=QQ|WX&backUrl=reload&appId=<appId>&code=<code>`
- 登录层随后请求 `GET https://gamesafe.qq.com/connect?code=<code>&appId=<appId>&atype=QQ|WX` 完成登录并种下 cookie
- 验证：`GET https://gamesafe.qq.com/me?level=2`

### 3. 会话持久化与数据采集（纯 HTTP）

- 登录成功后把 `/me` 返回的 `Set-Cookie`（`uin`/`skey`/`p_skey`/`access_token`/`openid` 等）按账号保存到本地（如 `data/sessions/<id>.json`）
- 扫码确认后先保存会话并立即结束扫码流程；处罚/举报数据由后台异步采集，前端通过轮询账号状态自动刷新采集结果
- 之后直接带 cookie 调 `GET /api/proxy/punish_query`、`GET /api/proxy/user_report`，无需浏览器
- 接口返回 `err === -6` 视为会话失效，标记该账号需要重新扫码

### 4. 控制台交互约定

- 账号列表右上角只保留一个「添加账号」按钮
- 点击后弹出扫码登录弹窗，默认展示 QQ 二维码，可在弹窗内切换「QQ / 微信」标签获取对应平台的二维码
- 扫码成功前不写入数据库、不产生本地账号记录；仅在扫码确认并换取到登录态后才创建/更新账号记录并保存会话
- 关闭弹窗、切换平台、重新获取二维码时，对应的内存登录会话立即停止

### 5. 浏览器驱动的定位

- 开发/本机阶段可用 Playwright + 系统 Chromium 辅助调试；生产环境不依赖浏览器
- 若后续遇到腾讯风控升级（如需要滑块/设备指纹），再启用可选的 Playwright 内置 Chromium 作为兜底

## 待确认项

- 技术栈与部署方式
- 数据存储（数据库选型）
- 密码规则与账号格式限制
- 登录态方案（Session / Token）与有效期
- 控制台首版需要展示的内容

## 状态

- [ ] R1 账号注册
- [ ] R2 账号登录
- [ ] R3 控制台

## 腾讯游戏信用接入（2026-12-27，已确认）

### 1. 流程

- 添加账号时，弹窗先展示腾讯游戏安全中心登录二维码（QQ / 微信）；游戏安全登录成功后**不关闭弹窗**，自动进入第 2 步，展示腾讯游戏信用（https://gamecredit.qq.com/static/web/index.html#/index）登录二维码，沿用同一平台。
- 信用分登录成功后展示当前最新信用分与「本次评估时间」，并把评估时间、信用分、近 15 天记录写入本地；弹窗内结果面板点「完成」后关闭。
- 已有账号可在账号卡片 / 详情页「腾讯游戏信用」中单独扫码登录信用分或刷新信用分。
- 任一步扫码未成功前不写入账号记录；游戏安全扫码成功后创建账号并后台采集处罚/举报，随后进入信用分扫码阶段。

### 2. 信用分协议（纯 HTTP）

- 登录入口：`https://gamecredit.qq.com/login-ui/index.html?cPageName=middle&type=QQ|WX&backUrl=reload&appId=<appId>&code=<code>`，登录层调用 `GET https://gamecredit.qq.com/connect?code=<code>&appId=<appId>&atype=QQ|WX` 换登录态（`ret === 0` 成功）。
- QQ OAuth：`appId=102053620`，`redirect_uri=https://gamecredit.qq.com/login-ui/index.html?cPageName=middle&type=QQ&backUrl=reload&appId=102053620`；`xlogin` 参数 `appid=716027609&daid=383&style=33...&s_url=graph.qq.com/oauth2.0/login_jump&pt_3rd_aid=102053620`；`ptqrshow`/`ptqrlogin` 带 `pt_3rd_aid=102053620`；`check_sig` 后在 `graph.qq.com/oauth2.0/authorize`（POST 表单，`client_id=102053620`、`state=qqconnect_1`、`g_tk=hash33(p_skey,5381)`）取 code。
- 微信 OAuth：`qrconnect` 使用 `appid=wxfe1251bd1e58b19e`，`redirect_uri=https://gamecredit.qq.com/login-ui/index.html?cPageName=middle&type=WX&backUrl=reload&appId=wxfe1251bd1e58b19e`；`/connect` 使用 `appId=wxfe1251bd1e58b19e&atype=WX`。
- 登录态校验：`GET /api/credit/login_status` → `{ err: 0, data: { login_type, nickname, head_url } }`（`login_type === 1` 为 QQ，2 为微信）。
- 最新信用分：`GET /api/{qq|wx}/proxy/query_common_credit` → `data: { mtime, score }`；`mtime` 为秒级时间戳，页面按 `YYYY.MM.DD` 显示为「本次评估时间」。
- 近 15 天数据：`GET /api/{qq|wx}/proxy/credit_info` → `data: { sub_score_info, is_highquality, score_change: [{ timestamp, score }] }`；按北京时间取最近 15 天，升序去重。业务错误时（如 `1310` 没有五大维度信用分）以 `query_common_credit` 的最新分为准，15 天历史为空并记录 `historyError`。
- 未登录或会话失效：`/api/credit/login_status`、`/api/{qq|wx}/proxy/query_common_credit`、`/api/{qq|wx}/proxy/credit_info` 返回 `err === -6`，视为会话失效，需重新扫码。

### 3. 本地存储

- 信用分 cookies：`data/sessions/credit-account-<id>.json`（0600）；账号表新增 `credit_status`、`credit_score`、`credit_mtime`、`credit_collect_at`、`credit_error`、`credit_session_file`。
- 信用分数据：`data/collections/account-<id>/credit.json`，包含 `score`、`mtime`、`evaluatedAt`、`history: [{ timestamp, date, score }]`、`historyError`、`fetchedAt` 等。
- 账号列表卡片展示腾讯游戏信用分与「本次评估时间」；详情页新增「腾讯游戏信用」标签展示当前信用分、本次评估时间、最近 15 天曲线与明细表。

## 穿越火线安全分接入（2026-12-27，已确认）

### 1. 流程

- 添加账号 / 重新扫码时，弹窗依次完成三阶段扫码：第 1 步腾讯游戏安全中心 → 第 2 步腾讯游戏信用 → 第 3 步穿越火线安全分（https://cf.qq.com/act/6087/a20210701find/index.html），沿用同一平台与同一 `sessionId`。
- 安全分登录成功后展示当前最新安全分、绑定大区/角色与安全分历史，并把安全分、大区/角色、对局时长与历史写入本地；弹窗内结果面板点「完成」后关闭。
- 已有账号可在账号卡片「穿越火线安全分」摘要条、详情页顶部按钮或「穿越火线安全分」标签中单独扫码登录安全分或刷新安全分。
- 一般用户已绑定大区/角色，直接使用默认绑定大区采集即可，不实现大区绑定流程；若接口返回 `99998`（未绑定大区/角色）则提示用户先到穿越火线安全分页面完成绑定后重试。

### 2. 安全分协议（纯 HTTP）

- QQ 扫码：`xlogin`/`ptqrshow`/`ptqrlogin`（`appid=716027609&daid=383`、`pt_3rd_aid=102800680`、`s_url=https://graph.qq.com/oauth2.0/login_jump`）→ `check_sig` 拿 `p_skey` → `POST https://graph.qq.com/oauth2.0/authorize`（`client_id=102800680`、`redirect_uri=https://milo.qq.com/comm-htdocs/login/qc_redirect.html?parent_domain=https%3A%2F%2Fcf.qq.com&isMiloSDK=1&isPc=1`、`g_tk=hash33(p_skey,5381)`、`state=STATE`）取 302 `Location` 中的 `code` → `GET https://ams.game.qq.com/ams/userLoginSvr?a=qcCodeToOpenId&qc_code=<code>&appid=102800680&redirect_uri=<encodeURIComponent('https://milo.qq.com/comm-htdocs/login/qc_redirect.html')>&callback=miloJsonpCb_<rand>` 换 `openid`/`access_token`/`expires_in`。
- 微信扫码：`https://open.weixin.qq.com/connect/qrconnect?appid=wxe299a3d7ecc631f1&scope=snsapi_login&redirect_uri=<encodeURIComponent('https://cf.qq.com/comm-htdocs/login/milosdk/wx_pc_redirect.html?appid=wxe299a3d7ecc631f1&sServiceType=undefined&originalUrl=<encodeURIComponent(cf页)>&oriOrigin=<encodeURIComponent('https://cf.qq.com')>')>` 取 `uuid` → `connect/qrcode/<uuid>` → 轮询 `l/qrconnect` 拿 `wxcode` → `GET https://apps.game.qq.com/ams/ame/codeToOpenId.php?appid=wxe299a3d7ecc631f1&wxcode=<wxcode>&originalUrl=<encodeURIComponent(cf页)>&wxcodedomain=cf.qq.com&acctype=wx&sServiceType=undefined`，`iRet=0` 时 `JSON.parse(sMsg)` 取 `openid`/`access_token`/`refresh_token`/`expires_in`。
- 登录态 cookies：写入 `.game.qq.com` 域（`domain=game.qq.com`、`hostOnly=false`、`path=/`）的 `acctype`（QQ 为 `qc`，微信为 `wx`）、`appid`（QQ 为 `102800680`，微信为 `wxe299a3d7ecc631f1`）、`openid`、`access_token`、`refresh_token`（QQ 为空）。
- 登录态校验：`GET https://ams.game.qq.com/ams/userLoginSvr?callback=miloJsonpCb_<rand>&acctype=qc|wx&appid=<appid>&access_token=...&openid=...&refresh_token=...&ieg_ams_sign=null&expires_time=null` → JSONP `{ errorCode: "0", isLogin: 1, nickName, loginType, face }` 为已登录；`isLogin: 0` / `errorCode: "-1"` 为未登录。
- 安全分查询（AMS flow）：`POST https://cf.ams.game.qq.com/ams/ame/amesvr?sServiceType=cf&iActivityId=825003&sServiceDepartment=group_f&sSDID=f35f711d13e340ffc6465c6213dcc835`，表单 `sServiceType=cf&iActivityId=825003&sServiceDepartment=group_f&iFlowId=1156464&g_tk=<hash33(cookie skey || 'a1b2c3', 5381)>&sMiloTag=AMS-cf-<MMDDHHmmss>-<6位随机字母数字>-825003-1156464&e_code=0&g_code=0&eas_url=<双重编码 cf 页>&eas_refer=<双重编码 cf 页>&useItopPrdEnv=1`，微信额外 `ams_targetappid=wx79db870bffc454f4`，最后 `needGopenid=1`。
- 安全分响应：`ret === "0"` 且 `modRet.jData.iRet === "0"` 时 `modRet.jData.data` 包含 `myScore`（当前安全分，字符串）、`nickName`（URL 编码，需 `decodeURIComponent`）、`areaName`（绑定大区）、`day`、`sumTime`（当前角色累计对局时长）、`lastSumTime`（昨日累计对局时长）、`list: [{ credit_ts: "YYYY.MM.DD", credit_score, credit_delta, reason_id, index, json_kv }]`（安全分历史，按日期从新到旧）。
- 异常码：`101` 未登录/会话失效（需重新扫码）；`99998` 未绑定大区/角色；`-9999` / `-9998` 为 AMS 非致命提示可忽略；`501` 需要验证码（不支持自动采集）；其它返回 `sMsg` 错误提示。

### 3. 本地存储

- 安全分 cookies：`data/sessions/cf-account-<id>.json`（0600）；账号表新增 `cf_status`、`cf_score`、`cf_collect_at`、`cf_error`、`cf_session_file`、`cf_nickname`、`cf_area_name`。
- 安全分数据：`data/collections/account-<id>/cf.json`，包含 `score`、`nickname`、`areaName`、`day`、`sumTime`、`lastSumTime`、`history: [{ index, date, score, delta, reason, jsonKv }]`、`fetchedAt`。
- 账号列表卡片展示穿越火线安全分、绑定大区/角色与状态，未登录/失效时提供登录入口；详情页新增「穿越火线安全分」标签展示当前安全分、绑定大区/角色、对局时长、安全分历史曲线与明细表。
