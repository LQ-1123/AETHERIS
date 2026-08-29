<p align="center">
  <img src="./logo.jpg" width="112" alt="AETHERIS 标志">
</p>

<h1 align="center">AETHERIS</h1>

<p align="center">
  <strong>从影像接入到审核签发，让医学影像工作流完整连通。</strong><br>
  自托管 PACS · 原生桌面阅片器 · 临床工作流 · 本地 AI
</p>

<p align="center">
  <a href="https://github.com/LQ-1123/AETHERIS/releases">下载安装</a>
  ·
  <a href="doc/releases/v1.0.0.md">发布说明</a>
  ·
  <a href="doc/api-reference.md">API 参考</a>
  ·
  <a href="README.md">English</a>
</p>

<p align="center">

![Release](https://img.shields.io/badge/Release-v1.0.0-58b8c7)
![Rust](https://img.shields.io/badge/Rust-1.97%2B-e7e9eb?logo=rust&logoColor=white)
![Tauri](https://img.shields.io/badge/Tauri-2-58b8c7?logo=tauri&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-14%2B-336791?logo=postgresql&logoColor=white)
![DICOM](<https://img.shields.io/badge/DICOM-DIMSE%20%7C%20DICOMweb-58b8c7>)
![Platform](<https://img.shields.io/badge/Desktop-Windows%20%7C%20macOS-e7e9eb>)
![License](https://img.shields.io/badge/License-MIT-58b8c7)

</p>

[English](README.md) · [简体中文](README.zh-CN.md)

---

## 产品一览

**AETHERIS** 是一套以 Rust PACS 核心以及 Tauri/Web 共用 Viewer 为基础的自托管医学影像平台。它把 DICOM 接入、持久存储、患者检查队列、诊断可视化、检查申请单、报告书写、独立审核、机构管理和本地 AI 集成在同一套机构级系统中。

| 产品界面               | 已交付工作流                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **PACS 核心**    | DIMSE / DICOMweb 接入、元数据索引、影像对象持久存储、认证、审计、路由、生命周期任务和临床 API                    |
| **桌面阅片器**   | 患者队列、本地 DICOM 打开、2D 阅片、多序列分屏、GPU 斜切 MPR、MIP/MinIP、体渲染、测量、标注、Mask 和本地 AI 分割 |
| **临床工作台**   | 检查申请、Study 匹配、独立质控窗口、独立报告窗口、草稿提交、报告退回重审和不可变签发版本                         |
| **管理员工作台** | 独立窗口内集中设备、外部 PACS、观测对端、Router、转换任务、生命周期、账号权限、密码审核、工作量和机构设置        |

Viewer 专注影像显示与交互；工作流状态和权限由服务端统一管理，并在机构范围内隔离和审计。

系统分为三个交付物：**AETHERIS Service** 是 PostgreSQL、DICOM 影像、账号、权限、报告、标注和审计数据的唯一持有者；**AETHERIS Viewer Remote** 是适用于 Windows 和 macOS 的 Tauri 桌面客户端，通过 HTTPS 连接 Service，不包含 `pacsd`、PostgreSQL、`local-stack` 或数据库凭据；**AETHERIS Web Viewer** 是独立部署的浏览器静态版，通过同一套 Service API 工作。项目同时保留 **Local Edition**，用于单机演示、离线阅片和开发；本地账号及影像不会自动迁移到中心 Service。

## 最新版本 v1.0.0

v1.0.0 是受控单机构稳定版：在 v0.6 临床/报告基线之上补齐生产配置校验、健康检查、可重复 DCMTK 全链路互操作验收、`0045` 迁移升级覆盖、Viewer 快捷键设置与 PNG 截图，以及备份/恢复/回退操作手册。发布门禁使用合成数据和 DCMTK 模拟器；不宣称真实医院设备、法规/临床验收，也不替代核心 PACS。

| 交付物                                    | 状态                                               |
| ----------------------------------------- | -------------------------------------------------- |
| 源码、迁移、API、权限、工程检查和 DCMTK 模拟验收 | 已完成，见[v1.0.0 发布说明](doc/releases/v1.0.0.md) |
| Linux Docker Service-only 栈 | 已提供配置与部署手册；镜像构建、现场 TLS 和备份验证仍需在部署环境完成 |
| macOS Apple Silicon Remote Viewer DMG | `1.0.0` DMG 已在本机生成，并通过 `hdiutil`/SHA-256 校验（`78e458da7b1e592c9e92a2478689a73fc035da1080c289dc0fcd2aa2262c021d`）；尚未签名、公证或上传 Release |
| Windows x64 Remote Viewer | 已配置手动触发的 [GitHub Actions 工作流](.github/workflows/build-windows-remote.yml)，尚未在 GitHub Actions 实际运行 |
| Windows Local Edition 一体化安装器 | 保留旧的手动/工作流构建，但它不是 Remote 产品 |
| 目标平台签名、公证、干净机器安装/升级及真实设备/临床验收 | 必须由发布或部署环境在正式分发前完成 |

Phase 1 仍应与医院核心 PACS 并行运行，不能替代核心 PACS 或作为唯一正式诊断依据。

## 临床工作流

<p align="center">
  <img src="doc/diagrams/readme/clinical-workflow.svg" width="100%" alt="AETHERIS 从检查申请到报告审核签发的临床工作流">
</p>

同一个 Study 身份贯穿完整流程：创建申请单、接收或匹配影像、诊断阅片、报告草拟、提交审核、审核签发、申请单完成和工作量入账。

### 患者队列与检查申请单

患者检查队列是桌面端的业务入口。它支持服务端分页、排序，以及患者、日期、模态、部位、报告状态和来源机构组合筛选。双击检查即可在 Viewer 中打开完整的检查与序列上下文。

检查申请单支持两种业务顺序：

- 先创建申请单，随后接收影像，再由技师手动匹配检查。
- 直接从已有检查创建申请单；患者信息和 Study 关联由服务端解析。

申请单记录模态、部位、检查类型、临床指征、预约信息和关联检查，并按待执行、已执行、已完成状态留痕。

<table>
  <tr>
    <td width="50%"><img src="doc/screenshots/queue-page-desktop.png" alt="带筛选条件和报告状态的患者检查队列"></td>
    <td width="50%"><img src="doc/screenshots/03-new-request-form.png" alt="检查申请单创建表单"></td>
  </tr>
  <tr>
    <td align="center"><sub>患者检查队列 · 筛选、排序、报告状态和来源机构</sub></td>
    <td align="center"><sub>检查申请单 · 患者、模态、部位、检查类型和临床指征</sub></td>
  </tr>
</table>

### 医学影像阅片

原生 Viewer 以同一套阅片工具处理本地文件和远程 PACS 检查：

- 窗宽窗位、窗预设、缩放、平移、序列播放、反色、翻转和旋转。
- 最多 3×3 多序列分屏，每个窗格维护独立交互状态。
- 基于患者物理空间的 GPU 斜切 MPR，联动横断、冠状和矢状面。
- MIP、MinIP、GPU 体渲染和真实物理尺度测量。
- 长度、角度、箭头、矩形、椭圆、ROI 统计和共享标注同步。
- 3D 稀疏 Mask 与本地 AI 分割，影像推理在本机执行。

<table>
  <tr>
    <td width="50%"><img src="doc/img/多窗口图像.png" alt="AETHERIS 多序列分屏阅片"></td>
    <td width="50%"><img src="doc/img/多角度MPR重建.png" alt="AETHERIS GPU 斜切 MPR"></td>
  </tr>
  <tr>
    <td align="center"><sub>多序列对比 · 独立窗格与统一检查上下文</sub></td>
    <td align="center"><sub>GPU 斜切 MPR · 可旋转参考线与患者空间三平面联动</sub></td>
  </tr>
</table>

### 报告书写与独立审核

报告在独立桌面窗口中打开，影像交互不会被报告表单打断。一份报告对应一次检查，包含结构化影像所见、意见、建议、阳性标记、报告模板、关联申请信息和完整审核时间线。

机构开启审核闭环后，报告医生可以**保存草稿**或**提交审核**。拥有 `review_report` 权限的审核人开始审核后，可以直接签发原报告，也可以修改后签发。系统保留报告医生、审核医生、审核意见、审计事件和不可变签发版本；报告作者不能审核自己的报告。

审核人可以填写原因将报告退回原作者修改。退回期间只有原作者可以编辑，修改后必须重新提交审核；旧的作者直签入口不能绕过审核。影像质控由独立技师窗口处理，明确异常 Study 会从普通医生诊断入口退出；异常查看权不会授予领取、写报告或签发权限。

<table>
  <tr>
    <td width="50%" align="center"><img src="doc/screenshots/standalone-author-report.png" width="300" alt="带保存草稿和提交审核按钮的独立医生报告窗口"></td>
    <td width="50%" align="center"><img src="doc/screenshots/standalone-reviewer-report.png" width="300" alt="带审核和签发操作的独立审核报告窗口"></td>
  </tr>
  <tr>
    <td align="center"><sub>报告医生工作台 · 保存草稿 / 提交审核</sub></td>
    <td align="center"><sub>审核医生工作台 · 无需修改直接签发 / 修改后签发</sub></td>
  </tr>
</table>

### 独立管理员工作台

管理员工作台从 Viewer 单独开窗，左侧是固定功能区，右侧是当前详情区，集中提供设备、外部 PACS、观测对端、Router 目的地与监控、转换任务、生命周期、账号、密码重置审核、用户授权、工作量和机构设置。工作台内部不再保留模态框关闭叉，由原生窗口管理关闭。正常入站影像按 Calling AE Title 与来源 IP 自动归属；只有历史未归属或来源冲突时才从运行概览进入异常复核。

- 创建、启用、停用机构账号并吊销会话。
- 设置首次登录强制修改密码。
- 用户在登录页提交用户名和新密码；管理员只能批准或驳回请求，无法查看密码内容。
- 注册、批准 DICOM 设备并查看其自动关联的序列数量，向用户授予设备可见范围；历史未归属或来源冲突只进入异常复核。
- 可把观测到的 DIMSE 对端采纳为待批准设备，并把已批准设备可选关联到 Router 目的地；入站设备身份和出站目的地仍保持各自语义。
- Router 健康检查缓慢时仍可立即切换其他栏目；请求有明确超时，旧栏目响应不会覆盖当前详情。
- 授予报告审核权限并开启机构报告审核闭环。
- 按用户和日期统计草稿、待审核、审核中、签发版本、完成审核、审核修改和申请单数量，并导出 CSV。

<table>
  <tr>
    <td width="50%"><img src="doc/screenshots/11-admin-workload-report.png" alt="AETHERIS 管理员工作量报表"></td>
    <td width="50%"><img src="doc/screenshots/admin-password-reset-review.png" alt="AETHERIS 密码重置审核队列"></td>
  </tr>
  <tr>
    <td align="center"><sub>工作量报表 · 报告、审核、版本和申请单统计</sub></td>
    <td align="center"><sub>密码重置审核 · 管理员审批请求但不读取新密码</sub></td>
  </tr>
</table>

## 系统架构

<p align="center">
  <img src="doc/diagrams/readme/system-architecture.svg" width="100%" alt="AETHERIS 系统架构">
</p>

Rust 服务统一承载 DIMSE、DICOMweb、认证和临床 API。PostgreSQL 保存影像索引与工作流元数据，影像对象存储保留 DICOM 数据集，后台 Worker 执行路由、生命周期、传输、修订和 AI 任务。桌面端通过认证后的 HTTPS 访问服务边界，数据库连接信息只存在于服务端。

## 医学影像数据流

<p align="center">
  <img src="doc/diagrams/readme/imaging-data-flow.svg" width="100%" alt="AETHERIS DICOM 医学影像数据流">
</p>

接收的 Part 10 对象先进入持久存储，再写入患者、检查、序列和实例层级索引。QIDO-RS 提供元数据查询，WADO-RS 向 Viewer 返回对象与帧。可视化、报告、标注和本地 AI 都使用服务端解析的 Study 身份，原始 DICOM 对象始终作为持久数据源保留。

## 安全与权限边界

<p align="center">
  <img src="doc/diagrams/readme/security-boundary.svg" width="100%" alt="AETHERIS 权限与安全边界">
</p>

所有安全决策都在服务端边界执行：

- TLS 保护 HTTP 端点，用户会话使用签名令牌。
- 密码采用 Argon2id 哈希，密码重置请求由服务端审核流处理。
- 固定角色配合显式权限授权，保护敏感操作。
- 患者队列、DICOMweb 取回、报告、申请单、设备、任务和管理 API 全部执行机构过滤。
- 影像进入机构范围前校验设备身份和来源归属。
- 认证、数据访问、报告审核、密码重置、设备、权限、路由、修订和生命周期操作全部写入审计事件。

## 标准与互操作

此处只列出已经交付的协议能力。

| 协议族   | 服务             | 已交付行为                                           |
| -------- | ---------------- | ---------------------------------------------------- |
| DIMSE    | C-ECHO SCP       | 连通性验证                                           |
| DIMSE    | C-STORE SCP      | 持久接收 DICOM 对象并协商传输语法，包括 RLE Lossless |
| DIMSE    | C-FIND SCP       | 患者、检查、序列和实例层级查询                       |
| DIMSE    | C-MOVE SCP / SCU | Study Root 检索、目的 AE 白名单与 C-STORE 回传入库   |
| DIMSE    | C-GET SCP        | 同一 association 内的 Study Root 检索与子操作计数    |
| DICOMweb | QIDO-RS          | 认证后按机构范围查询元数据                           |
| DICOMweb | WADO-RS          | 认证后取回对象、实例、元数据和帧                     |
| DICOMweb | STOW-RS          | Multipart DICOM Part 10 接入                         |

服务端保留原始 DICOM 字节，兼容常见字符集差异，执行幂等索引，并在持久存储路径成功后才确认 C-STORE 对象接收。

## 安装与运行

### 桌面安装包

正式桌面产品是 **Remote Viewer**：它连接已经部署的 AETHERIS Service，不初始化本地数据库、不启动 `pacsd`，也不监听本地 Service 端口。只有已经上传的资产才可从 [GitHub Releases](https://github.com/LQ-1123/AETHERIS/releases) 下载；本地生成文件或 Actions Artifact 不会自动成为 Release 资产。

| 版本 | macOS | Windows |
| --- | --- | --- |
| Remote Viewer | 使用 `npm run tauri:build:remote` 构建 Apple Silicon DMG；当前本地 `1.0.0` DMG 未签名/公证，也未发布 | 通过手动触发的 [Build Windows Remote Viewer](.github/workflows/build-windows-remote.yml) 工作流构建 x64 安装器，并作为 Actions Artifact 上传 |
| Local Edition | 使用 `npm run tauri:build:local`，为演示/离线开发打包本地栈 | 使用手动触发的 [Build Windows Installer](.github/workflows/build-windows.yml) 或 `packaging/windows/build.ps1`，包含 `pacsd`、PostgreSQL 和启动器 |

Remote Viewer 安装包只包含桌面客户端及 Viewer 资源。Local Edition 数据保存在本机，不会自动合并到中心 Service 数据库。

### Docker 服务栈

根目录 Compose 文件用于本地开发和 DCMTK 验收，默认包含模拟器并只绑定回环地址：

```bash
cp .env.example .env
# 设置强 POSTGRES_PASSWORD、PACS_ADMIN_PASSWORD 和 PACS_JWT_SECRET。
# 仅本地 DCMTK 模拟可设置 PACS_TLS_ALLOW_SELF_SIGNED=true；生产必须提供真实证书路径。
docker compose up -d --build
docker compose logs -f pacsd
```

本地验收端点：

- PACS API 与 DICOMweb：`https://127.0.0.1:8443`
- DIMSE SCP：`127.0.0.1:11112`，AE Title 为 `REMOTE_PACS`
- API 检测页面：`https://127.0.0.1:8443/api-checker`
- DCMTK 模拟器：`http://127.0.0.1:8787`

正式 Linux 后端使用 Service-only Compose；它不包含 Viewer 前端，只有显式启用 `simulator` profile 时才会启动模拟器：

```bash
cp .env.service.example .env.service
# 替换所有 CHANGE_ME，并设置 PACS_WEB_ORIGINS/TLS 路径。
docker compose --env-file .env.service -f docker-compose.service.yml up -d --build
docker compose --env-file .env.service -f docker-compose.service.yml logs -f pacsd
```

进行 DCMTK 验收时显式启用模拟器：

```bash
docker compose --env-file .env.service -f docker-compose.service.yml --profile simulator up -d --build
```

Service-only 默认使用 HTTPS `:8443`、DIMSE `:11112`，AE Title 为 `AETHERIS_SERVICE`（可通过 `PACS_AE_TITLE` 覆盖）。PostgreSQL 不映射宿主机端口，只能从 Compose 内部网络访问。详见 [Viewer/Service 部署手册](doc/deployment/viewer-service-separation.md) 和 [Nginx 反向代理示例](deploy/nginx/aetheris-web.conf.example)。

### 开发运行

环境要求：Rust 1.97+、Node.js 20+、PostgreSQL 14+、`libarchive` 以及 Tauri 2 对应平台依赖。

启动服务端：

```bash
cp .env.example .env
# 在 .env 中配置 DATABASE_URL、PACS_JWT_SECRET 和存储路径。
cargo run -p pacsd
```

在另一个终端启动桌面应用：

```bash
cd apps/viewer
npm ci
npm run tauri:dev:remote
```

启动浏览器版 Viewer（与 Tauri 共用同一套界面和快捷键）：

```bash
cd apps/viewer
npm ci
npm run dev -- --host 0.0.0.0
```

浏览器登录页必须填写实际 PACS Service HTTPS 地址，或由 `AETHERIS_SERVICE_URL` 在构建时预置；不会再把 Vite/静态页面地址误当成 Service。服务端使用 Bearer JWT，并通过 `PACS_WEB_ORIGINS` 限制跨域来源；生产环境建议通过反向代理将 Viewer 静态文件与 PACS API 放在可信 HTTPS 域名下。浏览器支持工作队列、远程序列 2D 阅片、基础三正交 MPR/MIP/MinIP、WebGL2 体渲染、标注、ROI 统计、报告、质控、管理、快捷键同步和 PNG 截图；本地打开支持未压缩 DICOM 临时阅片。斜切 MPR 编辑、AI 本地插件、原生文件保存对话框等依赖桌面能力的功能仍使用 Tauri 版。

正式分发的 Remote Viewer 与 Service 独立构建：

```bash
# Linux Docker Service（不包含前端）
cp .env.service.example .env.service
docker compose --env-file .env.service -f docker-compose.service.yml up -d --build

# Tauri Remote Viewer（不包含 pacsd/PostgreSQL/local-stack）
cd apps/viewer
AETHERIS_SERVICE_URL=https://pacs.example.com:8443 npm run tauri:build:remote
```

完整的网络、TLS、Web 反向代理、备份恢复与验收说明见 [`doc/deployment/viewer-service-separation.md`](doc/deployment/viewer-service-separation.md)。

构建独立部署的 Web Viewer 静态包：

```bash
cd apps/viewer
npm ci
AETHERIS_SERVICE_URL=https://pacs.example.com:8443 npm run build:remote
```

将 `dist/` 部署到独立 Web 服务器；推荐使用同域反向代理，配置示例见 `deploy/nginx/aetheris-web.conf.example`。

仅在需要内置本地完整栈时构建 Local Edition：

```bash
cd apps/viewer
npm ci
npm run tauri:build:local
```

Windows 一体化安装器可通过手动触发的 [Build Windows Installer](.github/workflows/build-windows.yml) 工作流构建，也可在准备好的 Windows 主机上运行 `packaging/windows/build.ps1`。

Windows Remote Viewer（不包含本地 Service）通过手动触发的 [Build Windows Remote Viewer](.github/workflows/build-windows-remote.yml) 工作流构建；工作流可选填预置的 `AETHERIS Service` HTTPS 地址，产出 `AETHERIS-Viewer-Remote-<版本>-x64.exe` Actions Artifact。

## 工程验证

仓库 CI 执行格式检查、Lint、单元与集成测试、PostgreSQL 数据库测试、Viewer 测试/构建和 DCMTK 互操作流量。执行 `tools/dcmtk-v1-acceptance.sh` 可在隔离测试库中保存每项测试的日志和退出码；视觉验收脚本遇到页面错误会失败。Remote 前端和资源检查可分别运行 `npm run build:remote` 与 `npm run check:remote-artifact`；Windows 安装包完整性仍需平台工作流验证，macOS 安装包需在 macOS 构建机验证。

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

cd apps/viewer
npm ci
npm run build
npm run build:remote
npm test
npm run check:remote-artifact
```

## 文档

- [v0.5.0 发布说明](doc/releases/v0.5.0.md)
- [v1.0.0 发布说明](doc/releases/v1.0.0.md)
- [v1.0 稳定版门禁](doc/releases/v1.0-stability-release-readiness.md)
- [v1.0 备份、恢复与回退](doc/operations/v1.0-backup-recovery.md)
- [Remote Viewer 与 Service 部署](doc/deployment/viewer-service-separation.md)
- [临床与管理 API 参考](doc/api-reference.md)
- [系统介绍与工程设计](doc/remote-pacs-system-introduction.md)
- [已实现功能总结](doc/system-function-summary.md)
- [DCMTK 测试平台集成](doc/dcmtk-test-platform-integration.md)
- 运行时 API 检测页面 `/api-checker`

## 使用边界

AETHERIS 面向医学影像研究、工程验证和受控机构部署。临床使用需要由部署机构完成系统验证、安全配置、操作规程和法规审查。请按照适用的医疗数据制度保护账号、TLS 密钥、数据库、DICOM 存储、导出文件和界面截图。

## License

[MIT](LICENSE)
