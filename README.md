# 游戏安全数据控制台

管理 QQ / 微信游戏账号，采集处罚、举报、腾讯游戏信用与穿越火线安全分。控制台支持批量刷新、每日定时更新，以及游戏账号会话导入和导出。

## Docker 部署

需要 Docker 和 Docker Compose v2（`docker compose version`）。部署主机需要能访问镜像仓库、npm registry 及腾讯游戏服务。

### 1. 获取代码并启动

```bash
git clone git@github.com:demodeom/lzz-game.git
cd lzz-game
docker compose up -d --build
docker compose ps
```

默认在部署主机的 `127.0.0.1:3000` 提供服务。打开 <http://127.0.0.1:3000>，注册并登录控制台，然后扫码添加游戏账号。查看启动或采集日志：

```bash
docker compose logs -f console
```

### 2. 自定义访问地址

可在项目根目录创建 `.env`，Compose 会自动读取：

```dotenv
BIND_IP=127.0.0.1
WEB_PORT=3000
```

| 变量 | 用途 |
| --- | --- |
| `BIND_IP` | 宿主机监听地址。默认仅本机可访问，配置为 `0.0.0.0` 后可通过宿主机地址访问。 |
| `WEB_PORT` | 宿主机端口，例如改为 `8080` 后访问 `http://127.0.0.1:8080`。 |

修改配置后执行 `docker compose up -d` 使其生效，使用 `http://` 访问。

### 3. 数据持久化、升级与停止

Compose 命名卷 `console-data` 挂载到容器的 `/app/data`，保存 SQLite 数据库、扫码会话和采集记录。默认为北京时间每天 `01:00` 固定更新数据，可在控制台「设置」里修改更新间隔天数、固定更新时间或随机时间范围（随机模式下每个账号的更新时间独立随机）；定时更新需要容器持续运行。

```bash
# 拉取最新代码并重建容器，保留数据卷
git pull --ff-only
docker compose up -d --build

# 停止并移除容器，保留数据卷
docker compose down
```

备份完整数据时请先停止服务，再备份数据卷。控制台「导出」仅导出游戏账号会话，文件含登录凭据，请妥善保管。`docker compose down -v` 会删除数据卷。

### 不使用 Compose

也可以手动构建镜像并用 `docker run` 部署：

```bash
docker build -t lzz-game:local .
docker run -d --name lzz-game --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -v lzz-game-data:/app/data \
  lzz-game:local
```
