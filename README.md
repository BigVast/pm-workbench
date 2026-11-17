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
└── assets/                 # 图标与静态资源
```

---

## 本地运行

纯静态，起个静态服务器就行：

```bash
python3 -m http.server 8080
# 打开 http://localhost:8080
```

> 不要直接双击 `index.html` 用 `file://` 打开，跨域策略会拦住云端请求。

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

## License

Private project, no license granted. 内部使用。
