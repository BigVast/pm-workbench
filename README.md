# 产品工作台

一个给自己和同事用的轻量产品工作台：**需求池 / 任务清单 / SQL 库** 三合一，纯静态前端 + 云端数据库，打开网页就能用。

> 起因很实际：需求散在聊天记录里，SQL 存在本地 txt 里，换个电脑就找不到了。所以我把它做成了一个能云端同步的单页应用。

![功能总览](产品工作台-功能介绍.png)

---

## 功能

### 需求管理
- 需求卡片按项目分组，支持优先级（P0–P2）、状态流转、截止日期
- 每条需求可以挂 PRD 链接、备注、进度
- 到期提醒：进入应用时提示即将到期 / 已逾期事项

### 任务清单
- 一句话快速记录（输入框回车即存），带项目归属和截止日
- 支持「重要」标记、按项目筛选、一键勾掉
- 需求与任务分开：任务不产出文档、不算进度，记下来勾掉就结束

### SQL 库
- 三栏布局：项目 / 标签侧栏 → 列表 → 代码详情，宽屏自动铺满
- 全文搜索（表名、字段、注释都能命中），`/` 聚焦搜索框
- 详情面板支持复制、编辑、下载 `.sql`、自动换行开关
- **导出 Markdown**：按项目分组生成文档，可直接导入飞书 / Notion
- 语法高亮 + 行号，长语句横向滚动不折行
- **编辑弹窗内也是 SQL 编辑器**：边写边高亮，Tab 缩进、Enter 沿用缩进、⌘/Ctrl + Enter 保存

### 账号与数据隔离
- 两种登录方式：**手机号 + 验证码**、**账号 + 密码**
- 每个账号的数据**完全独立**，靠数据库行级安全策略（RLS）保证：
  业务表统一 `owner_id = auth.uid()` 过滤，前端拿不到别人的数据
- 账号由管理员分配，不开放注册
- `admin.html` 管理页：查看各账号数据量、停用/启用、清理停用账号的遗留数据

---

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | 原生 HTML / CSS / JavaScript（无框架、无构建步骤） |
| 后端 | WorkBuddy Cloud Service（托管云数据库 + 认证 + RLS） |
| 数据库 | PostgreSQL + Row Level Security |
| 部署 | 静态托管，单端口 HTTP 服务 |

**没有 npm install，没有 webpack。** 改完直接刷新页面就生效。

---

## 目录结构

```
.
├── index.html              # 主应用入口（含登录闸门）
├── app.js                  # 主逻辑：需求 / 任务 / 登录 / 渲染
├── styles.css              # 全局样式
├── modules/sql/
│   ├── sql.js              # SQL 库模块（列表 / 详情 / 搜索 / 导出）
│   └── sql.css             # SQL 模块样式（三栏布局 + 响应式）
├── admin.html              # 管理员页：账号与数据管理
├── cloud-config.js         # 云端连接配置（endpoint / publishableKey）
├── assets/                 # 图标与静态资源
├── packaging/              # macOS 打包（原生 Swift 启动器 + 构建脚本）
│   ├── main.swift          # 内嵌本地静态服务 + 自动打开浏览器
│   ├── Info.plist          # 应用信息
│   └── build_dmg.sh        # 一键构建 dmg
└── release/                # macOS 安装包产物
```

---

## 本地运行（别人拿到 GitHub 仓库后照这个做）

### 前置条件：先加协作者

仓库是 **private**，没被授权的人 clone 会直接报 403。需要仓库所有者在 GitHub 仓库页进入 **Settings → Collaborators**，把对方的 GitHub 账号加进去（或发邀请链接），对方接受后才能拉代码。

这一步必须你（所有者）来做，其他人自己搞不定。

```bash
# 1. 克隆仓库（需要你本机已配置 GitHub 账号）
git clone git@github.com:BigVast/pm-workbench.git
cd pm-workbench

# 2. 起一个静态服务器（不需要 npm install，无需构建）
python3 -m http.server 8080
# Windows 用户：如果 python3 不可用，用 py -m http.server 8080

# 3. 浏览器打开
# http://localhost:8080
```

打开后就是登录页，用管理员给你的**账号 + 密码**登录即可，进入的是你自己的空库（数据按账号隔离）。

**几个容易踩的点：**

- 不要直接双击 `index.html` 用 `file://` 打开，跨域策略会拦住云端请求
- 不需要 `sharecode`——那是线上静态托管链接的参数，本地运行用不到
- 云端连接信息已写在 `cloud-config.js` 里，clone 下来就能连，不用自己配数据库
- 弹窗里编辑 SQL 用 `⌘/Ctrl + Enter` 保存；SQL 库搜索框按 `/` 聚焦
- 换电脑后数据不会丢——数据都在云端，只要用同一个账号登录

> `setup.html`（管理员开号页）**不在仓库里**，普通用户不需要它。要开新账号找管理员。

### 这套部署连的是「同一个云端」

clone 到本地只是换了个访问入口，**底层仍然是同一个云端实例、同一套账号**。每个人用自己的账号登录，看到的是自己的空库（RLS 保证隔离），但数据库和你是同一个。

对「几个同事各用各的」这个场景，这样就够了：不用自建数据库、不用分配新的云资源。

如果要的是**完全独立的一套**（自己的数据库、自己分配账号），那需要把 `cloud-config.js` 换成指向自己云服务实例的配置，并在新库里重建三张业务表 + RLS 策略 + 管理员函数。这属于另起一套系统，不是给同事用的常规做法。

### 实测结论

从 GitHub clone 到全新目录、起本地静态服务、加载云 SDK、调用云端 RPC，全链路已实测通过（返回 `status:200`）。因此本地运行**不需要** `npm install`、不需要构建、不需要 `sharecode`、不需要自建数据库——配置都在仓库里，拉下来就能跑。

---

## macOS 安装包（dmg）

不想敲命令的人可以直接用安装包：

1. 从 **Releases** 页面下载 `PM-Workbench-1.0.0.dmg`：[v1.0.0 Release](https://github.com/BigVast/pm-workbench/releases/tag/v1.0.0)
   （也可以在本仓库 `release/` 目录下载 `产品工作台-1.0.0.dmg`，两者是同一个文件）
2. 双击挂载，把「产品工作台.app」拖进「应用程序」
3. 首次打开在「应用程序」里**右键点图标 → 打开**，弹窗里再点一次「打开」
   （安装包是 ad-hoc 签名、未做 Apple 公证，macOS 会拦一次，属正常现象）
4. 应用会自动在本地起服务并打开默认浏览器 → 用账号密码登录

**说明：**

- 双击后只在本机 `127.0.0.1` 起一个静态服务，不监外网、不装后台守护进程；关闭页面后在 Dock 图标上点一下可重新打开，`⌘Q` 退出
- 数据仍在云端，需要联网；账号与线上完全一致
- 安装包内置的是**打包时的代码快照**。仓库代码更新后需重新构建：`bash packaging/build_dmg.sh`（需要 Xcode 命令行工具）
- 安装包不含 `setup.html`（管理员开号页），普通用户用不到

---

## 云端配置

`cloud-config.js` 里是当前实例的连接信息：

```js
window.WB_CLOUD_CONFIG = {
  resourceId: '...',
  endpoint: '...',
  oauthRelayBaseUrl: '...',
  publishableKey: '...'   // 公开密钥，设计上可见于前端
};
```

`publishableKey` 按设计就是公开的（浏览器里人人可见），**数据安全不靠它，靠 RLS**。
如果要跑自己的实例，把这三个值换成你自己云服务的配置即可。

---

## 数据库设计要点

```
requirements   id, title, project, priority, status, due, note, owner_id, ...
tasks          id, title, project, priority, done, due, owner_id, ...
sql_snippets   id, title, project, tags, content, owner_id, ...
app_accounts   username(PK), email, display_name, role, active, uid, ...
```

安全策略：

- 三张业务表：`SELECT / INSERT / UPDATE / DELETE` 全部要求 `owner_id = auth.uid()`
- `app_accounts`：只能读自己那一行；写操作仅管理员（`is_owner()`）
- 登录解析走 `SECURITY DEFINER` 函数 `resolve_login(username)`，只返回账号是否存在与对应 uid，不泄露密码哈希
- 管理员操作函数 `admin_purge_account()` / `admin_set_active()` 内部再校验一次 `is_owner()`，防止前端绕过

---

## 已知限制

- 账号密码登录的密码存在云端认证服务里，不是自建用户表；改密码需走认证服务
- 导出飞书是「生成 Markdown → 手动导入」，不是 API 直推（直推需要服务端持 app_secret）
- 无离线模式，断网时只保留已加载的内容

---

## 更新记录

按时间倒序。**每次更新都在这里追加一条**，写清改了什么、为什么改。

### 2026-12-28

- **新增 macOS 安装包（dmg）**：`packaging/` 下用原生 Swift 写了启动器（内嵌只监听 127.0.0.1 的极简静态服务 + 自动打开浏览器，无 Electron、无 Python 运行时依赖），`build_dmg.sh` 一键构建通用二进制（arm64 + x86_64）、生成图标、ad-hoc 签名并输出 `release/产品工作台-1.0.0.dmg`（约 728 KB）。实测从挂载的 dmg 启动：首页与全部静态资源 HTTP 200、登录界面渲染正常、路径穿越返回 404、包内不含 `setup.html` / `.workbuddy` / `.genie`。未做 Apple 公证，他人首次打开需右键 → 打开。
- **发布首个 GitHub Release v1.0.0**：新增 `.github/workflows/release.yml`，推送 `v*` tag 自动创建 Release 并上传安装包（附件用 ASCII 名 `PM-Workbench-x.y.z.dmg`，规避 `gh` CLI 上传时丢弃中文文件名的问题）。Release 页：https://github.com/BigVast/pm-workbench/releases/tag/v1.0.0
- `.gitignore` 增加 `build/`（打包临时目录）。

### 2026-12-15

- **README 补充「别人如何部署到本机」完整步骤**：实测从 GitHub clone 到新目录、起本地静态服务、SDK 加载、云端 RPC 调用全链路可用（返回 `status:200`），确认本地运行不需要 `sharecode` 也不需要构建，把这份可照抄的步骤写进 README，解决「拿到仓库不知道怎么用」的问题。补充两个最易误解的点：private 仓库需所有者先在 Settings → Collaborators 加人；本地部署连的是同一个云端实例而非独立系统（要独立需换 `cloud-config.js` 并重建表与策略）。
- **GitHub 仓库同步**：提交 `914a106`，把 11-26 的 SQL 编辑器改动推到 `BigVast/pm-workbench` 的 `main`（3 文件，+249 / -7）。本地、线上、GitHub 三处代码一致。
- **运行状态巡检**：线上入口、7 个静态资源、SDK CDN 全部 HTTP 200；用 SDK 发只读 RPC 确认云端数据库与认证服务可达（`@dev` 版 SDK 未失效）。结论：项目运行正常。
- **修复开号页分享地址**：`setup.html` 开号成功后给出的登录地址原本是裸域名、缺 `sharecode`，同事打开会被网关挡成「链接不完整」403。改为保留当前 URL 的完整查询参数，并新增「一键复制登录信息」按钮，账号 / 密码 / 完整链接一次复制。

### 2026-11-26

- **SQL 编辑弹窗换成真正的 SQL 编辑器**：底层高亮层 + 透明 textarea 叠加，边输入边着色（关键字蓝粗、字符串橙、注释灰斜、函数紫、数字蓝），左侧独立行号列，滚动同步。零第三方依赖，复用详情面板已有的 `highlightLine()`，所以两处配色完全一致。
- 编辑器操作：`Tab` 插入 / 整块缩进 2 空格，`Shift+Tab` 反缩进，`Enter` 沿用上一行缩进，`⌘/Ctrl + Enter` 直接保存。优先用 `execCommand` 写入以保留原生撤销栈。
- 修复叠加方案的通病：中文输入法组合输入时文字透明看不见。组合期间临时隐藏高亮层、显示 textarea 原文，打完再切回。
- 线上版本号升至 `v=20261126a` 并发布，浏览器不再需要手动强刷。

### 2026-11-17

- 项目推到 GitHub private 仓库 `BigVast/pm-workbench`，首次提交 `f9e9657`。
- 新增 `.gitignore`：排除 `setup.html`（含明文管理员口令）、`.workbuddy/`、`.genie`、系统文件。新增 `README.md`。

### 2026-11-02 – 11-11（补录）

- 大屏宽度适配：放宽 `--page-max`，SQL 库三栏改为列表/详情占大头，解决大屏两侧留白过多。
- 登录体系定稿：**手机号 + 验证码**与**账号 + 密码**双通道，去掉邮箱登录。各账号数据靠 `owner_id = auth.uid()` 的 RLS 完全隔离；管理员页可停用账号、查看数据量、清理停用账号遗留数据。
- 修复两个登录/数据问题：新建账号提示「账号不存在或已停用」（`cloud.db` 写成 `cloud.database`，请求根本没发出）；切换账号后看到旧账号数据（SQL 模块未随 uid 重置缓存）。
- SQL 库新增「飞书」导出按钮：按项目分组生成 Markdown，在飞书「新建 → 导入文档」上传即可。

### 2026-10-31（补录）

- 从本地 SQL 片段工具转为全云端工作台，需求池 / 任务清单 / SQL 库三大模块上线，纯静态前端接 WorkBuddy Cloud Service。

---

## License

Private project, no license granted. 内部使用。
