# AETHERIS Remote Viewer 与 Service 部署

正式部署以 Service 为唯一账号、业务数据和影像数据源。Tauri Viewer 与 Web Viewer 只通过 HTTPS API 访问 Service，任何客户端都不应获得 PostgreSQL 连接串或直接访问数据库端口。

## 交付物

- `AETHERIS Service`：`docker-compose.service.yml`，包含 PostgreSQL 与 `pacsd`，不包含 Viewer。
- `AETHERIS Viewer Remote`：Tauri 客户端，不包含 `pacsd`、PostgreSQL、`local-stack` 或本地启动器。
- `AETHERIS Web Viewer`：`apps/viewer/dist` 静态文件，由 Nginx 或独立 Web 服务托管。

现有 Local Edition 仅用于单机演示、离线使用或开发。Local Edition 的账号、影像、报告和标注不会自动迁移到中心 Service。

## 启动 Service

```bash
cp .env.service.example .env.service
openssl rand -base64 48
# 编辑 .env.service，替换密码、JWT、PACS_WEB_ORIGINS 和 TLS 配置。
docker compose --env-file .env.service -f docker-compose.service.yml up -d --build
docker compose --env-file .env.service -f docker-compose.service.yml ps
curl --cacert /path/to/ca.crt https://service.example.com:8443/readyz
```

需要 DCMTK 模拟器验收时显式启用 profile：

```bash
docker compose --env-file .env.service -f docker-compose.service.yml --profile simulator up -d --build
```

打开 `http://127.0.0.1:8787` 后选择脱敏 DICOM 文件即可发送；Compose profile 已将默认目标设为内部的 `pacsd:11112` 和当前 `PACS_AE_TITLE`。模拟器只用于开发/验收，不应在生产环境启用。

生产网络只向 Viewer 开放 HTTPS，按设备网段开放 DIMSE。PostgreSQL 没有宿主机端口映射，只在 Compose 内部网络中供 `pacsd` 使用。

## 构建 Remote Viewer

```bash
cd apps/viewer
npm ci
AETHERIS_SERVICE_URL=https://service.example.com:8443 npm run tauri:build:remote
npm run check:remote-artifact -- src-tauri/target/release/bundle
```

不设置 `AETHERIS_SERVICE_URL` 时，用户在首次登录页面填写 Service HTTPS 地址。公共证书使用系统信任链。部署使用机构私有 CA 时，由管理员将根证书加入客户端系统或浏览器的信任库，用户登录时只需填写账号和密码。

需要构建保留原单机栈的 Local Edition 时使用：

```bash
npm run tauri:build:local
```

Windows Remote Viewer 在准备好的 Windows x64 构建机上执行：

```powershell
$env:AETHERIS_SERVICE_URL = 'https://service.example.com:8443'
.\packaging\windows\build-remote.cmd
```

该安装器只放入 `AETHERIS-Viewer.exe`，不会调用本地服务初始化脚本，也不会携带 `pacsd.exe`、PostgreSQL 或 `aetheris-launcher.exe`。原有 `packaging/windows/build-installer.cmd` 继续生成 Local Edition 一体化安装包。

Remote Edition 使用默认 `tauri.conf.json`；Local Edition 的资源覆盖位于 `tauri.local.conf.json`，防止普通远程发布意外携带本地 Service。

开发时使用 `npm run tauri:dev:remote` 验证远程模式；只有需要启动内嵌本地栈时才使用 `npm run tauri:dev:local`。

## 构建 Web Viewer

```bash
cd apps/viewer
npm ci
AETHERIS_SERVICE_URL=https://service.example.com:8443 npm run build:remote
```

将 `dist/` 部署到独立 Web 服务器。推荐采用同域反向代理；示例见 `deploy/nginx/aetheris-web.conf.example`。不同域部署时，必须在 Service 的 `PACS_WEB_ORIGINS` 中列出完整 Viewer origin，不要使用通配来源。

## 备份、恢复和升级

日志通过 `docker compose logs pacsd` 获取，并由 Compose 日志轮转限制单文件大小。备份必须同时包含 PostgreSQL 和影像存储：

```bash
docker compose --env-file .env.service -f docker-compose.service.yml exec -T postgres \
  pg_dump -U pacs -d pacs -Fc > aetheris-pacs.dump
tar -C data -czf aetheris-storage.tar.gz service-storage
```

恢复前停止 `pacsd`，恢复数据库与对应影像目录后再启动 Service，并核对 `/readyz`、患者/检查数量和代表性 DICOM 帧。升级前必须制作数据库与影像快照；`pacsd` 启动时自动应用 SQLx 迁移，出现异常时使用原镜像与配套备份回退。

## 验收边界

同一 Service 上至少验证：Tauri/Web 使用同一账号登录；DCMTK 上传后两端能查询和阅片；报告、标注、权限和快捷键同步；错误 Service 地址和错误证书被明确拒绝。真实医疗设备、生产 PKI、签名、公证、高可用及机构合规仍由目标部署环境单独验收。
