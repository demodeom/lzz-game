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

## 部署约束与方案（2026-12-27 追加）

- 生产环境为服务器，**没有安装浏览器**，不能依赖系统 Chromium
- 方案：
  - 使用 `playwright` 完整包自带 Chromium（`npx playwright install chromium`，或用官方 Playwright Docker 镜像），不依赖服务器上的浏览器
  - 二维码登录阶段才需要无头浏览器；登录成功后保存 cookies（storageState），数据采集直接用 HTTP 请求携带 cookies 调用接口，无需浏览器
  - 可选：通过 `connectOverCDP` / `BROWSER_WS_ENDPOINT` 连接独立的 browserless / Chromium 容器，或部署在另一台机器上的浏览器，进一步降低主服务资源占用
  - 会话文件需放在持久化卷（或后续改为加密存储），多实例部署时不能只存本机磁盘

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
