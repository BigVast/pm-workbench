(function () {
  'use strict';

  /* ============================================================
   * 常量
   * ============================================================ */
  // 仅用于保存设备本地的界面偏好（提醒开关、提前天数），不再存业务数据
  var SETTINGS_KEY = 'req_tracker_settings_v1';
  var LEGACY_KEY = 'req_tracker_v1'; // 旧版本 localStorage 业务数据，用于一次性迁移
  var NOTIFY_INTERVAL_MS = 30 * 60 * 1000;

  // 登录态：SDK 把会话写在 localStorage 的 workbuddy-cloud.session.<publishableKey>
  var SESSION_KEY_PREFIX = 'workbuddy-cloud.session.';
  var LAST_LOGIN_KEY = 'req_tracker_last_login_v1';
  var REFRESH_AHEAD_MS = 10 * 60 * 1000;   // 剩余不足 10 分钟就提前续期
  var KEEPALIVE_TICK_MS = 60 * 1000;

  var STATUS = [
    { key: 'todo',        label: '未开始',   tone: 'default' },
    { key: 'design',      label: '方案中',   tone: 'cyan' },
    { key: 'design_done', label: '方案已完成', tone: 'blue' },
    { key: 'backlog',     label: '待排期',   tone: 'gold' },
    { key: 'dev',         label: '开发中',   tone: 'purple' },
    { key: 'live',        label: '已上线',   tone: 'green' },
    { key: 'delayed',     label: '暂时delay', tone: 'red' }
  ];

  var PRIORITY = [
    { key: 'P0', label: 'P0 紧急', tone: 'red' },
    { key: 'P1', label: 'P1 高',   tone: 'orange' },
    { key: 'P2', label: 'P2 中',   tone: 'blue' },
    { key: 'P3', label: 'P3 低',   tone: 'default' }
  ];

  // 项目类型：本期固定 5 个单选项；NULL（未分类）只留给历史数据，新建必选
  var PROJECT = [
    { key: 'waitlist',    label: '酒店候补', tone: 'gold' },
    { key: 'main',        label: '主流程',   tone: 'blue' },
    { key: 'penetration', label: '酒店渗透', tone: 'purple' },
    { key: 'homestay',    label: '民宿非房', tone: 'cyan' },
    { key: 'other',       label: '其他',     tone: 'default' }
  ];

  var NEXT_STATUS = {
    todo: 'design',
    design: 'design_done',
    design_done: 'backlog',
    backlog: 'dev',
    dev: 'live',
    live: 'dev',
    delayed: 'backlog'
  };
  var DONE_KEYS = ['live'];
  var CLOSED_KEYS = ['live', 'delayed'];

  var STATUS_MAP = {};
  STATUS.forEach(function (s) { STATUS_MAP[s.key] = s; });
  var PRIORITY_MAP = {};
  PRIORITY.forEach(function (p) { PRIORITY_MAP[p.key] = p; });
  var PROJECT_MAP = {};
  PROJECT.forEach(function (p) { PROJECT_MAP[p.key] = p; });

  function projectOf(req) {
    return (req && req.project && PROJECT_MAP[req.project]) ? PROJECT_MAP[req.project] : null;
  }

  function projectLabel(key) {
    var p = PROJECT_MAP[key];
    return p ? p.label : '未分类';
  }

  // 兼容三种写法：英文 key、中文标签（旧备份/手工改库）、空值
  function resolveProjectKey(v) {
    if (!v) return null;
    if (PROJECT_MAP[v]) return v;
    for (var i = 0; i < PROJECT.length; i++) {
      if (PROJECT[i].label === v) return PROJECT[i].key;
    }
    return null;
  }

  /* ============================================================
   * 工具函数
   * ============================================================ */
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function fmtDate(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function todayStr() { return fmtDate(new Date()); }

  function addDays(base, n) {
    var d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    d.setDate(d.getDate() + n);
    return d;
  }

  function parseDate(str) {
    if (!str) return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  // 返回整数天数：负数=已逾期，0=今天到期
  function daysUntil(dateStr) {
    var target = parseDate(dateStr);
    if (!target) return null;
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target.getTime() - today.getTime()) / 86400000);
  }

  // 本周一 0:00 起算
  function thisWeekRange() {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var dow = (today.getDay() + 6) % 7;
    return { start: addDays(today, -dow), end: addDays(today, 6 - dow) };
  }

  function isDone(req) { return DONE_KEYS.indexOf(req.status) !== -1; }
  function isClosed(req) { return CLOSED_KEYS.indexOf(req.status) !== -1; }

  // 紧急度：overdue / today / soon / later / none
  function urgency(req) {
    if (isDone(req) || req.status === 'delayed') return 'none';
    var d = daysUntil(req.dueDate);
    if (d === null) return 'none';
    if (d < 0) return 'overdue';
    if (d === 0) return 'today';
    if (d <= (state.settings.leadDays || 3)) return 'soon';
    return 'later';
  }

  function dueText(req) {
    var d = daysUntil(req.dueDate);
    if (d === null) return { text: '未设截止日期', cls: '' };
    var base = req.dueDate.slice(5).replace('-', '/');
    if (isDone(req)) return { text: base + ' 截止', cls: '' };
    if (d < 0) return { text: base + ' 截止 · 已逾期 ' + Math.abs(d) + ' 天', cls: 'due-overdue' };
    if (d === 0) return { text: base + ' 截止 · 今天到期', cls: 'due-today' };
    if (d === 1) return { text: base + ' 截止 · 明天到期', cls: 'due-soon' };
    return { text: base + ' 截止 · 还剩 ' + d + ' 天', cls: d <= (state.settings.leadDays || 3) ? 'due-soon' : '' };
  }

  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.hidden = true; }, 2600);
  }

  // 把云服务错误翻译成人话；不打印原始行、令牌或账号
  function friendlyError(e) {
    if (!e) return '未知错误';
    if (isAuthError(e) || e.code === '42501') return '登录已过期，请重新登录';
    if (e.code === '42P01') return '数据表不存在，请联系应用管理员';
    if (e.code === '23505') return '数据重复';
    if (e.kind === 'network' || e.kind === 'backend-unavailable') return '网络不稳定，请稍后重试';
    return e.message || '服务异常，请稍后重试';
  }

  // 统一包一层异步异常处理，避免任何一次云端调用静默失败
  function guard(fn) {
    return function () {
      var args = arguments;
      Promise.resolve()
        .then(function () { return fn.apply(null, args); })
        .catch(function (e) {
          console.error('[需求跟进台] 操作失败', e && e.message ? e.message : e);
          toast('操作失败：' + friendlyError(e));
        });
    };
  }

  // RPC 返回标量时，不同版本可能给 true / [true] / { is_owner: true }，统一判断
  function rpcBool(data, key) {
    if (data === true) return true;
    if (Array.isArray(data) && data.length) {
      var v = data[0];
      if (v === true) return true;
      if (v && typeof v === 'object') return v[key] === true;
    }
    if (data && typeof data === 'object') return data[key] === true;
    return false;
  }

  /* ============================================================
   * 云服务客户端
   * ============================================================ */
  var cloud = null;
  var currentUser = null;

  function initCloud() {
    var cfg = window.WB_CLOUD_CONFIG;
    if (!cfg || !cfg.endpoint || !cfg.publishableKey) {
      throw new Error('缺少云服务配置');
    }
    if (!window.WorkBuddyCloud || typeof window.WorkBuddyCloud.createWorkBuddyCloud !== 'function') {
      throw new Error('云服务组件加载失败，请检查网络后刷新页面');
    }
    cloud = window.WorkBuddyCloud.createWorkBuddyCloud({
      endpoint: cfg.endpoint,
      oauthRelayBaseUrl: cfg.oauthRelayBaseUrl,
      publishableKey: cfg.publishableKey
    });
    // 供 SQL 模块复用同一个客户端实例（共享登录态，不重复初始化）
    window.__wbCloud = cloud;
  }

  /* ============================================================
   * 登录态：持久化、续期、失效判定
   * ------------------------------------------------------------
   * SDK 会自动用 refresh handle 换取新的 access token，但它只在
   * 「下一次发请求」时才续期：页面挂久了、手机切后台再回来、
   * 或者续期那一刻网络恰好抖动，都会让用户被挡回登录页。
   * 这里补三件事：
   *   1) 主动续期（页面可见时定时 + 回到前台/联网时）
   *   2) 启动时静默重试，网络错误不等于登录失效
   *   3) 数据请求遇到 401 先续期再重放一次
   * ============================================================ */
  function storedSession() {
    try {
      var key = SESSION_KEY_PREFIX + (window.WB_CLOUD_CONFIG && window.WB_CLOUD_CONFIG.publishableKey);
      var raw = localStorage.getItem(key);
      if (!raw) return null;
      var s = JSON.parse(raw);
      return (s && typeof s.accessToken === 'string' && s.accessToken) ? s : null;
    } catch (e) {
      return null;
    }
  }

  // 判断「凭证真的被拒」还是「只是一次没连上」
  function isRejectedAuth(e) {
    if (!e) return false;
    if (e.kind === 'unauthenticated' || e.kind === 'invalid_grant') return true;
    if (e.status === 401 || e.status === 403) return true;
    return /invalid_grant|invalid_token|refresh token|expired/i.test(String(e.message || ''));
  }

  function isAuthError(e) {
    if (!e) return false;
    if (isRejectedAuth(e)) return true;
    if (e.code === '42501' || e.code === 'PGRST301' || e.code === 'PGRST302') return true;
    return /jwt|token is expired|unauthorized|未登录/i.test(String(e.message || ''));
  }

  async function safeGetSession() {
    try {
      return await cloud.auth.getSession();
    } catch (e) {
      return { data: null, error: e };
    }
  }

  // 剩余有效期不足 aheadMs 时主动换新；aheadMs <= 0 表示强制换新
  var lastKeepAliveAt = 0;
  async function keepSessionFresh(aheadMs) {
    var s = storedSession();
    if (!s || !s.refreshToken) return false;
    var force = !(aheadMs > 0);
    if (!force) {
      if (typeof s.expiresAt === 'number' && s.expiresAt - Date.now() > aheadMs) return true;
      // 失败后别每分钟重试，避免弱网下反复打服务端
      if (Date.now() - lastKeepAliveAt < 3 * 60 * 1000) return true;
    }
    lastKeepAliveAt = Date.now();
    try {
      var res = await cloud.auth.refreshSession();
      if (res && res.error) return false;
      if (res && res.data && res.data.user) currentUser = res.data.user;
      return !!(res && res.data);
    } catch (e) {
      return false;
    }
  }

  // 数据请求的兜底：401/42501 时续期一次再重放
  async function dbRun(run) {
    var res = await run();
    if (res && res.error && isAuthError(res.error)) {
      var ok = await keepSessionFresh(0);
      if (ok) res = await run();
    }
    return res;
  }

  function storageWorks() {
    try {
      var k = '__rt_probe__';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ============================================================
   * 状态
   * ============================================================ */
  var state = {
    requirements: [],
    tasks: [],
    view: 'req',
    settings: { notifyEnabled: false, leadDays: 3, lastNotifiedDate: null }
  };
  var ui = { tab: 'active', search: '', status: 'all', priority: 'all', project: 'all', taskProject: 'all', sort: 'due', taskTab: 'open', loading: false, ready: false, loopsStarted: false, keepAliveStarted: false };

  function loadSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) state.settings = Object.assign(state.settings, JSON.parse(raw));
    } catch (e) { /* 忽略损坏的本地偏好 */ }
    if (state.settings.view === 'task' || state.settings.view === 'req' || state.settings.view === 'sql') state.view = state.settings.view;
    // 记住上次选的项目筛选，刷新后不用重新点
    if (typeof state.settings.project === 'string' && state.settings.project) ui.project = state.settings.project;
    if (typeof state.settings.taskProject === 'string' && state.settings.taskProject) ui.taskProject = state.settings.taskProject;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    } catch (e) { /* 隐私模式下写不进去也不影响主流程 */ }
  }

  loadSettings();

  /* ============================================================
   * 数据层：云端 PostgreSQL
   * ============================================================ */
  function mapRow(row) {
    return {
      id: String(row.id),
      title: row.title,
      requester: row.requester || '',
      owner: row.assignee || '',
      priority: row.priority,
      status: row.status,
      project: resolveProjectKey(row.project) || '',
      dueDate: row.due_date || '',
      progress: Number(row.progress) || 0,
      note: row.note || '',
      docUrl: row.doc_url || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      ownerName: row.owner_name || ''
    };
  }

  async function fetchRequirements() {
    var res = await dbRun(function () {
      return cloud.database.from('requirements').select('*').order('created_at', { ascending: true });
    });
    if (res.error) throw res.error;
    return (res.data || []).map(mapRow);
  }

  // 读取后刷新整份列表。数据量小（两人几十条），全量重取最简单也最不容易出错
  async function refresh() {
    try {
      state.requirements = await fetchRequirements();
      render();
    } catch (e) {
      toast('同步云端数据失败：' + friendlyError(e));
    }
  }

  function toRow(item) {
    return {
      title: String(item.title),
      requester: item.requester || '',
      assignee: item.owner || item.assignee || '',
      priority: PRIORITY_MAP[item.priority] ? item.priority : 'P2',
      status: STATUS_MAP[item.status] ? item.status : 'todo',
      project: resolveProjectKey(item.project),
      due_date: item.dueDate || null,
      progress: Math.max(0, Math.min(100, Number(item.progress) || 0)),
      tags: [], // 标签已下线，保留列仅为兼容旧数据
      note: item.note || '',
      doc_url: item.docUrl || item.doc_url || '',
      owner_name: (currentUser && currentUser.name) ? currentUser.name : null
    };
  }

  async function insertRows(items) {
    if (!items.length) return 0;
    var rows = items.map(toRow);
    var res = await dbRun(function () {
      return cloud.database.from('requirements').insert(rows).select();
    });
    if (res.error) throw res.error;
    return rows.length;
  }

  async function upsert(data, id) {
    var now = new Date().toISOString();
    if (id) {
      var patch = {
        title: data.title,
        requester: data.requester || '',
        assignee: data.owner || '',
        priority: data.priority,
        status: data.status,
        project: resolveProjectKey(data.project),
        due_date: data.dueDate || null,
        progress: data.progress,
        tags: [], // 标签已下线，保存时清空历史残留
        note: data.note || '',
        doc_url: data.docUrl || '',
        updated_at: now,
        completed_at: data.status === 'live' ? now : null
      };
      var res = await dbRun(function () {
        return cloud.database.from('requirements').update(patch).eq('id', Number(id)).select();
      });
      if (res.error) throw res.error;
      // 空数组说明被 RLS 挡下或这条已被删除，不能当成保存成功
      if (!res.data || !res.data.length) {
        toast('没有保存成功：这条需求可能已被另一台设备删除');
        return;
      }
    } else {
      var res2 = await dbRun(function () {
        return cloud.database.from('requirements').insert(toRow(data)).select();
      });
      if (res2.error) throw res2.error;
    }
    await refresh();
  }

  async function setStatus(id, status) {
    var now = new Date().toISOString();
    var patch = { status: status, updated_at: now, completed_at: status === 'live' ? now : null };
    if (status === 'live') patch.progress = 100;

    var res = await dbRun(function () {
      return cloud.database.from('requirements').update(patch).eq('id', Number(id)).select();
    });
    if (res.error) throw res.error;
    var row = res.data && res.data[0];
    if (!row) {
      toast('更新失败：这条需求可能已被另一台设备删除');
      return;
    }
    if (status !== 'live' && Number(row.progress) >= 100) {
      await dbRun(function () {
        return cloud.database.from('requirements').update({ progress: 90, updated_at: now }).eq('id', Number(id));
      });
    }
    await refresh();
    toast('已更新为「' + (STATUS_MAP[status] ? STATUS_MAP[status].label : status) + '」');
  }

  function advance(id) {
    var req = find(id);
    if (!req) return Promise.resolve();
    var next = NEXT_STATUS[req.status] || 'dev';
    return setStatus(id, next);
  }

  async function removeReq(id) {
    var req = find(id);
    if (!req) return;
    if (!confirm('确定删除「' + req.title + '」？删除后无法恢复，另一台设备上也会同步消失。\n\n它下面的执行任务不会被删除，但会解除关联。')) return;
    var res = await dbRun(function () {
      return cloud.database.from('requirements').delete().eq('id', Number(id)).select();
    });
    if (res.error) throw res.error;
    await refreshAll();
    toast('已删除');
  }

  /* ============================================================
   * 数据层：任务（轻量待办，无文档、无进度）
   * ============================================================ */
  function mapTask(row) {
    return {
      id: String(row.id),
      title: row.title,
      requirementId: row.requirement_id == null ? '' : String(row.requirement_id),
      project: resolveProjectKey(row.project) || '',
      dueDate: row.due_date || '',
      important: !!row.important,
      status: row.status === 'done' ? 'done' : 'todo',
      note: row.note || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      ownerName: row.owner_name || ''
    };
  }

  async function fetchTasks() {
    var res = await dbRun(function () {
      return cloud.database.from('tasks').select('*').order('created_at', { ascending: true });
    });
    if (res.error) throw res.error;
    return (res.data || []).map(mapTask);
  }

  function toTaskRow(item) {
    return {
      title: String(item.title),
      requirement_id: item.requirementId ? Number(item.requirementId) : null,
      project: resolveProjectKey(item.project),
      due_date: item.dueDate || null,
      important: !!item.important,
      status: item.status === 'done' ? 'done' : 'todo',
      note: item.note || '',
      owner_name: (currentUser && currentUser.name) ? currentUser.name : null
    };
  }

  async function insertTask(item) {
    var res = await dbRun(function () {
      return cloud.database.from('tasks').insert(toTaskRow(item)).select();
    });
    if (res.error) throw res.error;
    return (res.data && res.data[0]) ? mapTask(res.data[0]) : null;
  }

  async function updateTask(data, id) {
    var now = new Date().toISOString();
    var res = await dbRun(function () {
      return cloud.database.from('tasks').update({
        title: data.title,
        requirement_id: data.requirementId ? Number(data.requirementId) : null,
        project: resolveProjectKey(data.project),
        due_date: data.dueDate || null,
        important: !!data.important,
        status: data.status === 'done' ? 'done' : 'todo',
        note: data.note || '',
        updated_at: now
      }).eq('id', Number(id)).select();
    });
    if (res.error) throw res.error;
    if (!res.data || !res.data.length) {
      toast('没有保存成功：这条任务可能已被另一台设备删除');
      return false;
    }
    return true;
  }

  async function toggleTask(id, done) {
    var now = new Date().toISOString();
    var res = await dbRun(function () {
      return cloud.database.from('tasks').update({
        status: done ? 'done' : 'todo',
        completed_at: done ? now : null,
        updated_at: now
      }).eq('id', Number(id)).select();
    });
    if (res.error) throw res.error;
    if (!res.data || !res.data.length) {
      toast('更新失败：这条任务可能已被另一台设备删除');
      return;
    }
    await refreshTasks();
  }

  async function removeTask(id) {
    var task = findTask(id);
    if (!task) return;
    if (!confirm('删除任务「' + task.title + '」？')) return;
    var res = await dbRun(function () {
      return cloud.database.from('tasks').delete().eq('id', Number(id)).select();
    });
    if (res.error) throw res.error;
    await refreshTasks();
    toast('已删除');
  }

  async function refreshTasks() {
    try {
      state.tasks = await fetchTasks();
    } catch (e) {
      toast('同步任务失败：' + friendlyError(e));
    }
    render();
  }

  async function refreshAll() {
    await Promise.all([refresh(), refreshTasks()]);
  }

  /* ============================================================
   * 派生数据
   * ============================================================ */
  // 当前项目筛选下的需求集合。'all' = 不筛；'none' = 未分类（历史数据）
  function scopedReqs() {
    if (!ui.project || ui.project === 'all') return state.requirements;
    if (ui.project === 'none') {
      return state.requirements.filter(function (r) { return !projectOf(r); });
    }
    return state.requirements.filter(function (r) { return r.project === ui.project; });
  }

  // 所有派生统计都支持传入基准集合，避免提醒推送被项目筛选影响
  function activeReqs(base) {
    return (base || state.requirements).filter(function (r) { return !isClosed(r); });
  }

  function overdueReqs(base) {
    return activeReqs(base).filter(function (r) { return urgency(r) === 'overdue'; });
  }

  function todayReqs(base) {
    return activeReqs(base).filter(function (r) { return urgency(r) === 'today'; });
  }

  function soonReqs(base) {
    var lead = state.settings.leadDays || 3;
    return activeReqs(base).filter(function (r) {
      var d = daysUntil(r.dueDate);
      return d !== null && d > 0 && d <= lead;
    });
  }

  function weekReqs(base) {
    var range = thisWeekRange();
    var s = fmtDate(range.start), e = fmtDate(range.end);
    return activeReqs(base).filter(function (r) {
      return r.dueDate && r.dueDate >= s && r.dueDate <= e;
    });
  }

  function find(id) {
    for (var i = 0; i < state.requirements.length; i++) {
      if (state.requirements[i].id === id) return state.requirements[i];
    }
    return null;
  }

  /* ============================================================
   * 任务：派生数据
   * ============================================================ */
  function findTask(id) {
    for (var i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].id === id) return state.tasks[i];
    }
    return null;
  }

  function isTaskDone(t) { return t.status === 'done'; }

  // 当前任务项目筛选下的集合。'all' = 不筛；'none' = 未分类
  function scopedTasks() {
    if (!ui.taskProject || ui.taskProject === 'all') return state.tasks;
    if (ui.taskProject === 'none') {
      return state.tasks.filter(function (t) { return !projectOf(t); });
    }
    return state.tasks.filter(function (t) { return t.project === ui.taskProject; });
  }

  function openTasks(base) { return (base || state.tasks).filter(function (t) { return !isTaskDone(t); }); }

  function overdueTasks(base) {
    return openTasks(base).filter(function (t) {
      var d = daysUntil(t.dueDate);
      return d !== null && d < 0;
    });
  }

  function todayTasks(base) {
    return openTasks(base).filter(function (t) { return daysUntil(t.dueDate) === 0; });
  }

  function doneTasks(base) {
    return (base || state.tasks).filter(isTaskDone).sort(function (a, b) {
      return (b.completedAt || '').localeCompare(a.completedAt || '');
    });
  }

  function tasksOfReq(reqId) {
    return state.tasks.filter(function (t) { return t.requirementId === String(reqId); });
  }

  function taskDueText(t) {
    var d = daysUntil(t.dueDate);
    if (isTaskDone(t)) return { text: t.dueDate ? t.dueDate.slice(5).replace('-', '/') : '', cls: '' };
    if (d === null) return { text: '', cls: '' };
    if (d < 0) return { text: '逾期 ' + Math.abs(d) + ' 天', cls: 'due-overdue' };
    if (d === 0) return { text: '今天到期', cls: 'due-today' };
    if (d === 1) return { text: '明天到期', cls: 'due-soon' };
    if (d > 1 && d <= 7) return { text: '还有 ' + d + ' 天', cls: 'due-soon' };
    return { text: t.dueDate.slice(5).replace('-', '/') + ' 到期', cls: '' };
  }

  function taskBucket(t) {
    var d = daysUntil(t.dueDate);
    if (d === null) return 'none';
    if (d < 0) return 'overdue';
    if (d === 0) return 'today';
    if (d === 1) return 'tomorrow';
    if (d <= 7) return 'week';
    return 'later';
  }

  function visibleTasks() {
    var base = scopedTasks();
    var list;
    if (ui.taskTab === 'done') {
      list = doneTasks(base);
    } else if (ui.taskTab === 'all') {
      list = base.slice();
    } else if (ui.taskTab === 'today') {
      list = openTasks(base).filter(function (t) {
        var d = daysUntil(t.dueDate);
        return d !== null && d <= 0;
      });
    } else {
      list = openTasks(base);
    }

    var prio = { overdue: 0, today: 1, tomorrow: 2, week: 3, later: 4, none: 5 };
    list.sort(function (a, b) {
      if (ui.taskTab === 'done') return (b.completedAt || '').localeCompare(a.completedAt || '');
      var ba = prio[taskBucket(a)], bb = prio[taskBucket(b)];
      if (ba !== bb) return ba - bb;
      if (a.important !== b.important) return a.important ? -1 : 1;
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });
    return list;
  }

  function visibleReqs() {
    var base = scopedReqs();
    var list = base.slice();

    if (ui.tab === 'active') list = list.filter(function (r) { return !isClosed(r); });
    else if (ui.tab === 'overdue') list = list.filter(function (r) { return urgency(r) === 'overdue'; });
    else if (ui.tab === 'week') {
      var ids = {};
      weekReqs(base).forEach(function (r) { ids[r.id] = 1; });
      list = list.filter(function (r) { return ids[r.id]; });
    } else if (ui.tab === 'live') list = list.filter(function (r) { return r.status === 'live'; });

    if (ui.status !== 'all') list = list.filter(function (r) { return r.status === ui.status; });
    if (ui.priority !== 'all') list = list.filter(function (r) { return r.priority === ui.priority; });

    var kw = ui.search.trim().toLowerCase();
    if (kw) {
      list = list.filter(function (r) {
        var hay = [r.title, r.requester, r.owner, r.note, projectLabel(r.project)].join(' ').toLowerCase();
        return hay.indexOf(kw) !== -1;
      });
    }

    var rank = { overdue: 0, today: 1, soon: 2, later: 3, none: 4 };
    var prioRank = { P0: 0, P1: 1, P2: 2, P3: 3 };

    list.sort(function (a, b) {
      if (ui.sort === 'updated') return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
      if (ui.sort === 'priority') {
        var pd = (prioRank[a.priority] == null ? 9 : prioRank[a.priority]) - (prioRank[b.priority] == null ? 9 : prioRank[b.priority]);
        if (pd !== 0) return pd;
        return (a.dueDate || '9999').localeCompare(b.dueDate || '9999');
      }
      var ua = rank[urgency(a)], ub = rank[urgency(b)];
      if (ua !== ub) return ua - ub;
      var d = (a.dueDate || '9999').localeCompare(b.dueDate || '9999');
      if (d !== 0) return d;
      return (prioRank[a.priority] == null ? 9 : prioRank[a.priority]) - (prioRank[b.priority] == null ? 9 : prioRank[b.priority]);
    });

    return list;
  }

  /* ============================================================
   * 渲染
   * ============================================================ */
  function render() {
    var isTask = state.view === 'task';
    var isSql = state.view === 'sql';
    document.getElementById('viewReq').hidden = isTask || isSql;
    document.getElementById('viewTask').hidden = !isTask;
    var viewSql = document.getElementById('viewSql');
    if (viewSql) viewSql.hidden = !isSql;
    document.getElementById('btnNew').textContent = isTask ? '新建任务' : '新建需求';
    // SQL 视图有自己的「新建 SQL」，复用顶栏按钮会误导
    document.getElementById('btnNew').style.display = isSql ? 'none' : '';
    renderViewSwitch();
    renderNotifyButton();

    if (isSql) {
      if (window.SqlModule) window.SqlModule.mount();
      return;
    }

    if (isTask) {
      renderTaskProjectBar();
      renderTaskSummary();
      renderTaskTabs();
      renderTaskList();
    } else {
      renderAlert();
      renderProjectBar();
      renderStats();
      renderTabs();
      renderList();
    }
  }

  function renderViewSwitch() {
    Array.prototype.forEach.call(document.querySelectorAll('.view-switch button'), function (btn) {
      var on = btn.getAttribute('data-view') === state.view;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function renderAlert() {
    var bar = document.getElementById('alertBar');
    var base = scopedReqs();
    var o = overdueReqs(base).length;
    var t = todayReqs(base).length;
    var s = soonReqs(base).length;

    if (!o && !t && !s) { bar.hidden = true; return; }

    bar.hidden = false;
    var level = o ? 'level-overdue' : 'level-soon';
    bar.className = 'alert-bar ' + level;

    var parts = [];
    if (o) parts.push('<b>' + o + '</b> 条已逾期');
    if (t) parts.push('<b>' + t + '</b> 条今天到期');
    if (s) parts.push('<b>' + s + '</b> 条 ' + (state.settings.leadDays || 3) + ' 天内到期');

    var title = o ? '有需求已经逾期' : '有需求即将到期';
    var desc = parts.join('，') + '。';

    bar.innerHTML =
      '<span class="alert-icon" aria-hidden="true"></span>' +
      '<div class="alert-body">' +
        '<div class="alert-title">' + title + '</div>' +
        '<div class="alert-desc">' + desc + '</div>' +
      '</div>' +
      '<button class="btn ghost small" type="button" id="alertGo">查看逾期</button>';

    document.getElementById('alertGo').addEventListener('click', function () {
      ui.tab = o ? 'overdue' : 'week';
      render();
      document.getElementById('list').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // 项目筛选条：全部项目 + 5 个项目 + （有未分类时才出现）未分类
  // 需求与任务共用同一套渲染，保证两边选项和交互完全一致
  function projectChipsHtml(list, current) {
    var counts = { all: list.length, none: 0 };
    PROJECT.forEach(function (p) { counts[p.key] = 0; });
    list.forEach(function (item) {
      if (projectOf(item)) counts[projectOf(item).key] += 1;
      else counts.none += 1;
    });

    var chips = [{ key: 'all', label: '全部项目', tone: 'all', n: counts.all }];
    PROJECT.forEach(function (p) {
      chips.push({ key: p.key, label: p.label, tone: p.tone, n: counts[p.key] });
    });
    if (counts.none) chips.push({ key: 'none', label: '未分类', tone: 'muted', n: counts.none });

    var cur = current || 'all';
    return '<span class="project-label">项目</span>' + chips.map(function (c) {
      var on = cur === c.key;
      return '<button class="pchip' + (c.tone === 'all' ? ' all' : '') + (on ? ' active' : '') + (c.n ? '' : ' zero') + '" data-project="' + c.key + '" type="button" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        (c.tone === 'all' ? '' : '<i class="dot ' + c.tone + '" aria-hidden="true"></i>') +
        '<span class="pchip-label">' + escapeHtml(c.label) + '</span>' +
        '<span class="pchip-count">' + c.n + '</span>' +
      '</button>';
    }).join('');
  }

  function bindProjectChips(el, onPick) {
    Array.prototype.forEach.call(el.querySelectorAll('.pchip'), function (btn) {
      btn.addEventListener('click', function () { onPick(btn.getAttribute('data-project')); });
    });
  }

  function renderProjectBar() {
    var bar = document.getElementById('projectBar');
    if (!bar) return;
    bar.innerHTML = projectChipsHtml(state.requirements, ui.project);
    bindProjectChips(bar, setProject);
  }

  function setProject(key) {
    ui.project = key || 'all';
    state.settings.project = ui.project;
    saveSettings();
    render();
  }

  function renderTaskProjectBar() {
    var bar = document.getElementById('taskProjectBar');
    if (!bar) return;
    bar.innerHTML = projectChipsHtml(state.tasks, ui.taskProject);
    bindProjectChips(bar, setTaskProject);
  }

  function setTaskProject(key) {
    ui.taskProject = key || 'all';
    state.settings.taskProject = ui.taskProject;
    // 筛选切到某个具体项目时，快速录入区跟着切，连着记几条都属于同一个项目；
    // 切回「全部项目」时不动录入区，避免把你正选着的项目悄悄重置成未分类
    if (ui.taskProject !== 'all' && ui.taskProject !== 'none') {
      var sel = document.getElementById('quickProject');
      if (sel) {
        sel.value = ui.taskProject;
        state.settings.quickProject = ui.taskProject;
      }
    }
    saveSettings();
    render();
  }

  function renderStats() {
    var base = scopedReqs();
    var cards = [
      { key: 'active', label: '跟进中', value: activeReqs(base).length, cls: 'accent', sub: '未上线、未 delay' },
      { key: 'overdue', label: '已逾期', value: overdueReqs(base).length, cls: 'danger', sub: '需要立刻处理' },
      { key: 'week', label: '本周到期', value: weekReqs(base).length, cls: 'warn', sub: '周一至周日' }
    ];

    document.getElementById('stats').innerHTML = cards.map(function (c) {
      return '<div class="stat' + (ui.tab === c.key ? ' active' : '') + '" data-tab="' + c.key + '" role="button" tabindex="0">' +
        '<div class="stat-label">' + c.label + '</div>' +
        '<div class="stat-value ' + c.cls + '">' + c.value + '</div>' +
        '<div class="stat-sub">' + c.sub + '</div>' +
      '</div>';
    }).join('');

    Array.prototype.forEach.call(document.querySelectorAll('.stat'), function (el) {
      el.addEventListener('click', function () {
        ui.tab = el.getAttribute('data-tab');
        render();
      });
    });
  }

  function renderTabs() {
    var base = scopedReqs();
    var counts = {
      active: activeReqs(base).length,
      overdue: overdueReqs(base).length,
      week: weekReqs(base).length,
      live: base.filter(function (r) { return r.status === 'live'; }).length,
      all: base.length
    };
    var tabs = [
      { key: 'active', label: '跟进中' },
      { key: 'overdue', label: '已逾期' },
      { key: 'week', label: '本周到期' },
      { key: 'live', label: '已上线' },
      { key: 'all', label: '全部' }
    ];
    document.getElementById('tabs').innerHTML = tabs.map(function (t) {
      return '<button class="tab' + (ui.tab === t.key ? ' active' : '') + '" data-tab="' + t.key + '" type="button">' +
        t.label + '<span class="count">' + counts[t.key] + '</span></button>';
    }).join('');

    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (el) {
      el.addEventListener('click', function () {
        ui.tab = el.getAttribute('data-tab');
        render();
      });
    });
  }

  function ringSvg(req) {
    var p = Math.max(0, Math.min(100, Number(req.progress) || 0));
    var r = 15, c = 2 * Math.PI * r;
    var off = (c * (100 - p) / 100).toFixed(2);
    var u = urgency(req);
    var stroke = 'var(--accent)';
    if (u === 'overdue') stroke = 'var(--danger)';
    else if (u === 'today') stroke = 'var(--warn)';
    return '<svg class="ring" viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">' +
      '<circle class="ring-bg" cx="20" cy="20" r="' + r + '"></circle>' +
      '<circle class="ring-fg" cx="20" cy="20" r="' + r + '" transform="rotate(-90 20 20)" stroke="' + stroke + '" stroke-dasharray="' + c.toFixed(2) + '" stroke-dashoffset="' + off + '"></circle>' +
      '<text class="ring-text" x="20" y="20">' + p + '%' + '</text>' +
    '</svg>';
  }

  function cardHtml(req) {
    var u = urgency(req);
    var st = STATUS_MAP[req.status] || { label: req.status, tone: 'neutral' };
    var pr = PRIORITY_MAP[req.priority] || { label: req.priority || '未定级', tone: 'muted' };
    var due = dueText(req);

    var cls = 'card';
    if (u === 'overdue') cls += ' overdue';
    else if (u === 'today') cls += ' today';
    else if (u === 'soon') cls += ' soon';
    else if (req.status === 'live') cls += ' done';
    else if (req.status === 'delayed') cls += ' closed';

    var metaItems = [];
    if (req.requester) metaItems.push('<span class="m">提出方 ' + escapeHtml(req.requester) + '</span>');
    if (req.owner) metaItems.push('<span class="m">负责人 ' + escapeHtml(req.owner) + '</span>');
    if (req.ownerName) metaItems.push('<span class="m">录入 ' + escapeHtml(req.ownerName) + '</span>');
    metaItems.push('<span class="' + due.cls + '">' + escapeHtml(due.text) + '</span>');

    var proj = projectOf(req);
    var projTag = '<span class="badge proj-tag ' + (proj ? proj.tone : 'muted') + '">' +
      escapeHtml(proj ? proj.label : '未分类') + '</span>';

    var metaRow = '<div class="card-meta-row">' +
      projTag +
      metaItems.join('<i class="sep">·</i>') +
    '</div>';

    var note = req.note
      ? '<div class="card-note">' + escapeHtml(req.note) + '</div>'
      : '';

    return '<article class="' + cls + '" data-id="' + escapeHtml(req.id) + '">' +
      '<div class="card-body">' +
        '<div class="card-title-row">' +
          '<h3 class="card-title">' + escapeHtml(req.title) + '</h3>' +
        '</div>' +
        metaRow + note +
      '</div>' +
      '<div class="card-side">' +
        '<span class="badge ' + pr.tone + '">' + escapeHtml(pr.label) + '</span>' +
        '<span class="badge ' + st.tone + '">' + escapeHtml(st.label) + '</span>' +
        ringSvg(req) +
        '<button class="btn ghost small" data-act="edit" type="button">编辑</button>' +
      '</div>' +
    '</article>';
  }

  function renderList() {
    var list = visibleReqs();
    var root = document.getElementById('list');

    if (ui.loading) {
      root.innerHTML = '<div class="empty">' +
        '<h2>正在同步云端数据…</h2>' +
        '<p>第一次加载需要几秒钟。</p>' +
      '</div>';
      return;
    }

    if (!list.length) {
      if (!state.requirements.length) {
        root.innerHTML = '<div class="empty">' +
          '<h2>还没有需求</h2>' +
          '<p>把你正在跟进和执行的需求录进来，到期会自动提醒你。</p>' +
          '<div class="row">' +
            '<button class="btn primary" data-act="new" type="button">新建第一条需求</button>' +
            '<button class="btn ghost" data-act="demo" type="button">载入示例数据看看效果</button>' +
          '</div>' +
        '</div>';
      } else {
        root.innerHTML = '<div class="empty">' +
          '<h2>当前筛选下没有需求</h2>' +
          '<p>换个筛选条件，或清空搜索关键词。</p>' +
          '<div class="row"><button class="btn ghost" data-act="reset" type="button">重置筛选</button></div>' +
        '</div>';
      }
      return;
    }

    // 分组：逾期 / 今天 / 即将到期 / 其他
    var groups = [
      { key: 'overdue', title: '已逾期', items: [] },
      { key: 'today', title: '今天到期', items: [] },
      { key: 'soon', title: '即将到期', items: [] },
      { key: 'rest', title: '其他', items: [] }
    ];
    var idx = { overdue: 0, today: 1, soon: 2, none: 3, later: 3 };
    list.forEach(function (r) {
      groups[idx[urgency(r)]].items.push(r);
    });

    var html = groups.filter(function (g) { return g.items.length; }).map(function (g) {
      var t = (ui.sort === 'due' && g.key !== 'rest') ? '<div class="group-title">' + g.title + ' · ' + g.items.length + '</div>' : '';
      return t + g.items.map(cardHtml).join('');
    }).join('');

    root.innerHTML = html;
  }

  /* ============================================================
   * 渲染：任务视图
   * ============================================================ */
  function fmtDoneStamp(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function renderTaskSummary() {
    var base = scopedTasks();
    var open = openTasks(base).length;
    var today = todayTasks(base).length;
    var over = overdueTasks(base).length;

    var week = thisWeekRange();
    var doneWeek = doneTasks(base).filter(function (t) {
      return t.completedAt && t.completedAt.slice(0, 10) >= fmtDate(week.start);
    }).length;

    var parts = ['<b>' + open + '</b> 条待办'];
    if (today) parts.push('今天到期 <b>' + today + '</b>');
    if (over) parts.push('逾期 <b class="danger">' + over + '</b>');
    if (doneWeek) parts.push('本周勾掉 <b>' + doneWeek + '</b>');

    document.getElementById('taskSummary').innerHTML = parts.join('<i class="sep" style="color:var(--border-strong);font-style:normal;margin:0 8px">·</i>');
  }

  function renderTaskTabs() {
    var base = scopedTasks();
    var tabs = [
      { key: 'open', label: '待办', count: openTasks(base).length },
      { key: 'today', label: '今天', count: openTasks(base).filter(function (t) { var d = daysUntil(t.dueDate); return d !== null && d <= 0; }).length },
      { key: 'done', label: '已完成', count: doneTasks(base).length },
      { key: 'all', label: '全部', count: base.length }
    ];

    document.getElementById('taskTabs').innerHTML = tabs.map(function (t) {
      return '<button class="tab' + (ui.taskTab === t.key ? ' active' : '') + '" data-ttab="' + t.key + '" type="button">' +
        t.label + '<span class="count">' + t.count + '</span></button>';
    }).join('');

    Array.prototype.forEach.call(document.querySelectorAll('#taskTabs .tab'), function (el) {
      el.addEventListener('click', function () {
        ui.taskTab = el.getAttribute('data-ttab');
        render();
      });
    });
  }

  function taskRowHtml(t) {
    var done = isTaskDone(t);
    var due = taskDueText(t);
    var b = taskBucket(t);

    var cls = 'task-row';
    if (done) cls += ' done';
    else if (b === 'overdue') cls += ' overdue';
    else if (b === 'today') cls += ' today';

    var meta = [];
    if (due.text) meta.push('<span class="' + due.cls + '">' + escapeHtml(due.text) + '</span>');
    var req = t.requirementId ? find(t.requirementId) : null;
    if (req) meta.push('<span class="task-req" title="关联需求：' + escapeHtml(req.title) + '">' + escapeHtml(req.title) + '</span>');
    if (done && t.completedAt) meta.push('<span>' + fmtDoneStamp(t.completedAt) + ' 完成</span>');
    if (t.ownerName) meta.push('<span>' + escapeHtml(t.ownerName) + ' 录入</span>');

    var proj = projectOf(t);
    var projTag = proj
      ? '<span class="badge proj-tag ' + proj.tone + '" title="项目">' + escapeHtml(proj.label) + '</span>'
      : '';

    return '<div class="' + cls + '" data-id="' + escapeHtml(t.id) + '">' +
      '<button class="tick" data-act="toggle" type="button" role="checkbox" aria-checked="' + (done ? 'true' : 'false') + '" aria-label="标记完成" title="' + (done ? '标记为未完成' : '标记为完成') + '"></button>' +
      '<div class="task-main" data-act="edit" role="button" tabindex="0" title="点击编辑">' +
        '<div class="task-title">' + escapeHtml(t.title) + (t.important ? '<span class="flag" title="重要">★</span>' : '') + '</div>' +
        ((projTag || meta.length) ? '<div class="task-meta">' + projTag + meta.join('<i class="sep">·</i>') + '</div>' : '') +
        (t.note ? '<div class="card-note">' + escapeHtml(t.note) + '</div>' : '') +
      '</div>' +
      '<div class="task-side"><button class="btn ghost small" data-act="edit" type="button">编辑</button></div>' +
    '</div>';
  }

  function renderTaskList() {
    var root = document.getElementById('taskList');
    var list = visibleTasks();

    if (ui.loading) {
      root.innerHTML = '<div class="empty"><h2>正在同步任务…</h2><p>第一次加载需要几秒钟。</p></div>';
      return;
    }

    if (!state.tasks.length) {
      root.innerHTML = '<div class="empty">' +
        '<h2>还没有任务</h2>' +
        '<p>上面输入框里敲一句话，回车就存下来。任务不需要文档、不需要进度，勾掉就结束。</p>' +
        '<div class="row"><button class="btn primary" data-act="focus" type="button">开始记第一条</button></div>' +
      '</div>';
      return;
    }

    if (!list.length) {
      var scoped = ui.taskProject && ui.taskProject !== 'all';
      root.innerHTML = '<div class="empty">' +
        '<h2>' + (scoped ? '这个项目下没有任务' : (ui.taskTab === 'done' ? '还没有完成的任务' : '这个筛选下没有任务')) + '</h2>' +
        '<p>' + (scoped ? '换个项目，或点「全部项目」看所有任务。' : (ui.taskTab === 'today' ? '今天没有到期任务，去「待办」看看后面的安排。' : '换个筛选条件看看。')) + '</p>' +
        '<div class="row"><button class="btn ghost" data-act="focus" type="button">记一条新任务</button></div>' +
      '</div>';
      return;
    }

    var order = [
      { key: 'overdue', title: '已逾期' },
      { key: 'today', title: '今天' },
      { key: 'tomorrow', title: '明天' },
      { key: 'week', title: '本周内' },
      { key: 'later', title: '以后' },
      { key: 'none', title: '没定日期' }
    ];

    if (ui.taskTab === 'done' || ui.taskTab === 'all') {
      root.innerHTML = list.map(taskRowHtml).join('');
      return;
    }

    root.innerHTML = order.map(function (g) {
      var items = list.filter(function (t) { return taskBucket(t) === g.key; });
      if (!items.length) return '';
      return '<div class="group-title">' + g.title + ' · ' + items.length + '</div>' + items.map(taskRowHtml).join('');
    }).join('');
  }

  function renderNotifyButton() {
    var btn = document.getElementById('btnNotify');
    var granted = (typeof Notification !== 'undefined') && Notification.permission === 'granted';
    var on = state.settings.notifyEnabled && granted;

    if (on) {
      btn.textContent = '到期提醒已开启';
      btn.classList.add('on');
      btn.title = '点击可关闭提醒';
    } else {
      btn.textContent = '开启到期提醒';
      btn.classList.remove('on');
      btn.title = '';
    }
  }

  function renderUserChip() {
    var chip = document.getElementById('userChip');
    if (!currentUser) { chip.hidden = true; return; }
    chip.hidden = false;

    var uid = String(currentUser.id || currentUser.uid || '');
    var kind = '';
    var account = '';

    try {
      var last = JSON.parse(localStorage.getItem(LAST_LOGIN_KEY) || 'null');
      // 本地记录必须和真实会话的 uid 对得上才可信，
      // 否则会把「上次登录的账号」显示在当前身份上，造成误判
      if (last && last.account && last.uid && String(last.uid) === uid) {
        kind = last.kind || '';
        account = last.account;
      }
    } catch (e) { /* 忽略 */ }

    // 本地记录不可信时，回到会话里真实的身份信息
    if (!account) {
      var phone = String(currentUser.phone || '');
      var email = String(currentUser.email || '');
      var m = email.match(/^(1\d{10})@/);
      if (/^1\d{10}$/.test(phone)) { kind = 'phone'; account = phone; }
      else if (m) { kind = 'phone'; account = m[1]; }
      else if (email) { account = email; }
    }

    // 手机号打码，避免在同事面前整串暴露
    if (kind === 'phone' && /^1\d{10}$/.test(account)) {
      account = account.slice(0, 3) + '****' + account.slice(7);
    }

    chip.textContent = account || '已登录';
    chip.title = kind === 'phone'
      ? '当前登录：手机号账号'
      : '当前登录：分配的账号';
  }

  /* ============================================================
   * 登录 / 鉴权
   * ============================================================ */
  function sessionUser(res) {
    var s = res && res.data;
    if (!s) return null;
    if (s.user) return s.user;
    // 兼容直接返回会话对象的形态
    if (s.access_token || s.refresh_token) return s;
    return null;
  }

  function showGate(message) {
    document.getElementById('gate').hidden = false;
    document.getElementById('app').hidden = true;
    pendingOtp = null;

    // 回到上次用的那种登录方式，少一次切换
    var lastKind = '';
    try {
      var l = JSON.parse(localStorage.getItem(LAST_LOGIN_KEY) || 'null');
      if (l && l.kind) lastKind = l.kind;
    } catch (e) { /* 忽略 */ }
    showGatePane(lastKind === 'account' ? 'account' : 'phone');

    var pwd = document.getElementById('loginPassword');
    if (pwd) pwd.value = '';
    var code = document.getElementById('loginPhoneCode');
    if (code) code.value = '';
    if (message) {
      if (lastKind === 'account') setLoginError(message);
      else setPhoneError(message);
    }
  }

  function setErrText(id, msg) {
    var el = document.getElementById(id);
    if (!el) return;
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = msg;
  }

  function setLoginError(msg) { setErrText('loginError', msg); }
  function setPhoneError(msg) { setErrText('phoneError', msg); }

  // 账号被管理员停用后，浏览器里残留的旧会话也不该继续用
  async function ensureAccountActive() {
    var uid = currentUser && (currentUser.id || currentUser.uid);
    if (!uid) return true;
    try {
      var res = await cloud.database.from('app_accounts').select('active').eq('uid', String(uid));
      if (res && res.error) return true;      // 读不到就放行，避免把自己锁在外面
      var rows = (res && res.data) || [];
      if (!rows.length) return true;          // 手机号本人账号不登记在这张表里
      if (rows[0].active === false) {
        await signOut();
        var msg = '该账号已停用，请联系管理员';
        if (!document.getElementById('paneAccount').hidden) setLoginError(msg);
        else setPhoneError(msg);
        return false;
      }
    } catch (e) { /* 网络异常时放行 */ }
    return true;
  }

  async function enterApp() {
    clearTimeout(restoreTimer);
    restoreTimer = null;
    restoreAttempts = 0;

    if (!(await ensureAccountActive())) return;

    document.getElementById('gate').hidden = true;
    document.getElementById('app').hidden = false;
    ui.ready = true;
    // 先告诉 SQL 模块当前是谁：账号变了它会自行清空并重新拉取，避免看到上一个账号的数据
    if (window.SqlModule && window.SqlModule.setUser) {
      window.SqlModule.setUser(String(currentUser.id || currentUser.uid || ''));
    }
    renderUserChip();
    setLoginError('');
    startSessionKeepAlive();

    ui.loading = true;
    render();
    try {
      var loaded = await Promise.all([
        fetchRequirements().catch(function (e) { toast('读取需求失败：' + friendlyError(e)); return []; }),
        fetchTasks().catch(function (e) { toast('读取任务失败：' + friendlyError(e)); return []; })
      ]);
      state.requirements = loaded[0];
      state.tasks = loaded[1];
    } catch (e) {
      state.requirements = [];
      state.tasks = [];
      toast('读取云端数据失败：' + friendlyError(e));
    }
    ui.loading = false;
    render();

    maybeMigrateLocal();

    // 只挂一次定时器：重复进入应用（续期/多标签页）不能叠加轮询
    if (ui.loopsStarted) return;
    ui.loopsStarted = true;
    setTimeout(function () { checkAndNotify(false); }, 1200);
    setInterval(function () { checkAndNotify(false); }, NOTIFY_INTERVAL_MS);
  }

  // 把旧版本存在浏览器里的需求一次性搬上云
  async function maybeMigrateLocal() {
    var raw = null;
    try { raw = localStorage.getItem(LEGACY_KEY); } catch (e) { return; }
    if (!raw) return;

    var local = [];
    try {
      var parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.requirements)) {
        local = parsed.requirements.filter(function (r) { return r && r.title; });
      }
    } catch (e) { return; }
    if (!local.length) return;

    if (!confirm('检测到本机浏览器里有 ' + local.length + ' 条历史需求，是否导入到云端共享看板？\n\n「确定」= 导入\n「取消」= 暂不导入')) return;

    try {
      var n = await insertRows(local);
      await refresh();
      toast('已导入 ' + n + ' 条历史需求到云端');
    } catch (e) {
      toast('导入失败：' + friendlyError(e));
    }
  }

  /* ============================================================
   * 登录方式一：手机号 + 验证码
   * ------------------------------------------------------------
   * 这是本人使用的入口，也是最初的数据归属账号，逻辑保持原样。
   * ============================================================ */
  var pendingOtp = null;

  function phoneValue() {
    return (document.getElementById('loginPhone').value || '').trim();
  }

  function phoneErrText(e) {
    var m = String((e && e.message) || '');
    var low = m.toLowerCase();
    if (/invalid.*(code|token)|verification.*(fail|invalid)|expired/.test(low)) return '验证码不对或已过期，请重新获取';
    if (/too many|rate.?limit|frequent/.test(low)) return '发送太频繁，请稍后再试';
    if (/network|fetch|offline|failed to fetch/.test(low)) return '网络连接失败，请检查网络后重试';
    return m || '操作失败，请重试';
  }

  async function sendPhoneCode() {
    var phone = phoneValue();
    if (!/^1\d{10}$/.test(phone)) { setPhoneError('请输入正确的 11 位手机号'); return; }

    setPhoneError('');
    var btn = document.getElementById('btnPhoneCode');
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      var res = await cloud.auth.sendOtp({ phone: phone });
      if (res.error) { setPhoneError(phoneErrText(res.error)); return; }
      pendingOtp = {
        phone: phone,
        verificationId: res.data.verificationId,
        isExistingUser: !!res.data.isExistingUser
      };
      toast('验证码已发送，请查收');
      startCodeCountdown('btnPhoneCode');
    } catch (e) {
      setPhoneError(phoneErrText(e));
    } finally {
      if (!pendingOtp) { btn.disabled = false; btn.textContent = '获取验证码'; }
    }
  }

  async function submitPhoneLogin() {
    var phone = phoneValue();
    var token = (document.getElementById('loginPhoneCode').value || '').trim();

    if (!/^1\d{10}$/.test(phone)) { setPhoneError('请输入正确的 11 位手机号'); return; }
    if (!pendingOtp || pendingOtp.phone !== phone) { setPhoneError('请先获取验证码'); return; }
    if (!token) { setPhoneError('请输入验证码'); return; }

    setPhoneError('');
    var btn = document.getElementById('btnPhoneLogin');
    btn.disabled = true;
    btn.textContent = '登录中…';
    try {
      var res = await cloud.auth.verifyOtp({
        phone: phone,
        verificationId: pendingOtp.verificationId,
        token: token,
        isExistingUser: pendingOtp.isExistingUser
      });
      if (res.error) { setPhoneError(phoneErrText(res.error)); return; }

      var user = sessionUser(res);
      if (!user) { setPhoneError('登录状态异常，请重试'); return; }

      pendingOtp = null;
      currentUser = user;
      rememberLogin('phone', phone);
      setPhoneError('');
      await enterApp();

      if (!storageWorks()) {
        toast('当前浏览器无法保存登录状态，可能开了无痕模式，换个浏览器可长期免登录');
      }
    } catch (e) {
      setPhoneError(phoneErrText(e));
    } finally {
      btn.disabled = false;
      btn.textContent = '登录 / 注册';
    }
  }

  /* ============================================================
   * 登录方式二：管理员分配的账号 + 密码
   * ------------------------------------------------------------
   * 账号是管理员分配的短名（如 zhangsan），对外不暴露邮箱。
   * 登录时先用 resolve_login 把短名换成底层邮箱，再走密码登录。
   * 不开放任何自助注册入口——没有账号就只能找管理员开。
   * ============================================================ */
  function loginAccountValue() {
    return document.getElementById('loginAccount').value.trim();
  }
  function loginPasswordValue() {
    return document.getElementById('loginPassword').value;
  }

  // 短名 → 底层邮箱；查不到返回空串
  async function resolveEmail(account) {
    if (!account) return '';
    if (!cloud.database || typeof cloud.database.rpc !== 'function') return '';
    try {
      var res = await cloud.database.rpc('resolve_login', { p_username: account });
      if (res.error) return '';
      var d = res.data;
      if (typeof d === 'string') return d.trim();
      if (Array.isArray(d)) {
        var first = d[0];
        if (typeof first === 'string') return first.trim();
        if (first && typeof first === 'object') {
          // PostgREST 偶尔把标量包成 { resolve_login: '...' }
          var v = first.resolve_login || first.email || '';
          return String(v).trim();
        }
      }
      return '';
    } catch (e) {
      return '';
    }
  }

  // 服务端错误 → 人话
  function loginErrorText(e) {
    var m = String((e && e.message) || '');
    var low = m.toLowerCase();
    if (/incorrect|invalid.*(credential|password|login|grant)|wrong password|unauthorized/.test(low)) {
      return '账号或密码不正确';
    }
    if (/not\s*found|no such user|user.*not.*exist/.test(low)) return '账号不存在或已停用';
    if (/too many|rate.?limit|frequent/.test(low)) return '尝试次数过多，请稍后再试';
    if (/network|fetch|offline|failed to fetch/.test(low)) return '网络连接失败，请检查网络后重试';
    return m || '登录失败，请重试';
  }

  async function submitLogin() {
    var account = loginAccountValue();
    var password = loginPasswordValue();

    if (!account) { setLoginError('请输入账号'); return; }
    if (!password) { setLoginError('请输入密码'); return; }

    setLoginError('');
    setLoginBusy(true);
    try {
      var email = await resolveEmail(account);
      if (!email) {
        setLoginError('账号不存在或已停用，请联系管理员');
        return;
      }

      var res = await cloud.auth.signInWithPassword({ email: email, password: password });
      if (res.error) { setLoginError(loginErrorText(res.error)); return; }

      var user = sessionUser(res);
      if (!user) { setLoginError('登录状态异常，请重试'); return; }

      currentUser = user;
      rememberLogin('account', account);
      setLoginError('');
      await enterApp();

      if (!storageWorks()) {
        toast('当前浏览器无法保存登录状态，可能开了无痕模式，换个浏览器可长期免登录');
      }
    } catch (e) {
      setLoginError(loginErrorText(e));
    } finally {
      setLoginBusy(false);
    }
  }

  function setLoginBusy(on) {
    var btn = document.getElementById('btnLogin');
    if (!btn) return;
    btn.disabled = !!on;
    btn.textContent = on ? '登录中…' : '登录';
  }

  /* ---------- 忘记密码：邮箱收码 → 重设密码 ---------- */
  var resetHandle = null;   // resetPasswordForEmail 返回的 { updateUser }

  async function sendResetCode() {
    var account = document.getElementById('forgotAccount').value.trim();
    if (!account) { setForgotError('请先填写账号'); return; }

    setForgotError('');
    var email = await resolveEmail(account);
    if (!email) { setForgotError('账号不存在或已停用，请联系管理员'); return; }

    var res = await cloud.auth.resetPasswordForEmail(email);
    if (res.error) { setForgotError(loginErrorText(res.error)); return; }

    resetHandle = res.data;
    toast('验证码已发送到该账号绑定的邮箱');
    startCodeCountdown('btnForgotCode');
  }

  async function submitReset() {
    if (!resetHandle || typeof resetHandle.updateUser !== 'function') {
      setForgotError('请先获取验证码'); return;
    }
    var code = document.getElementById('forgotCode').value.trim();
    var password = document.getElementById('forgotPassword').value;
    if (!code) { setForgotError('请输入验证码'); return; }
    if (!password || password.length < 8) { setForgotError('新密码至少 8 位'); return; }

    setForgotError('');
    var btn = document.getElementById('btnForgotSubmit');
    btn.disabled = true;
    btn.textContent = '处理中…';
    try {
      var res = await resetHandle.updateUser({ nonce: code, password: password });
      if (res.error) { setForgotError(loginErrorText(res.error)); return; }

      var user = sessionUser(res);
      if (!user) {
        // 密码已重设但没拿到会话：回账号密码页手动登一次
        showGatePane('account');
        document.getElementById('loginAccount').value = document.getElementById('forgotAccount').value.trim();
        setLoginError('密码已重设，请用新密码登录');
        return;
      }

      currentUser = user;
      rememberLogin('account', document.getElementById('forgotAccount').value.trim());
      resetHandle = null;
      await enterApp();
    } catch (e) {
      setForgotError(loginErrorText(e));
    } finally {
      btn.disabled = false;
      btn.textContent = '重设密码并登录';
    }
  }

  function setForgotError(msg) {
    var el = document.getElementById('forgotError');
    if (!el) return;
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = msg;
  }

  function showGatePane(which) {
    var phone = document.getElementById('panePhone');
    var account = document.getElementById('paneAccount');
    var forgot = document.getElementById('paneForgot');
    if (!phone || !account || !forgot) return;

    phone.hidden = which !== 'phone';
    account.hidden = which !== 'account';
    forgot.hidden = which !== 'forgot';

    setPhoneError('');
    setLoginError('');
    setForgotError('');

    // 「忘记密码」属于账号密码通道，Tab 高亮仍停在账号密码上
    var activeTab = which === 'forgot' ? 'account' : which;
    Array.prototype.forEach.call(document.querySelectorAll('.gate-tab'), function (t) {
      var on = t.getAttribute('data-gate-tab') === activeTab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    if (which === 'forgot') {
      var f = document.getElementById('forgotAccount');
      if (f && !f.value) f.value = loginAccountValue();
      setTimeout(function () { if (f) f.focus(); }, 30);
    }
  }

  var codeTimers = {};

  function startCodeCountdown(btnId) {
    var btn = document.getElementById(btnId);
    if (!btn) return;
    var left = 60;
    btn.disabled = true;
    btn.textContent = left + ' 秒后重发';
    clearInterval(codeTimers[btnId]);
    codeTimers[btnId] = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        clearInterval(codeTimers[btnId]);
        btn.disabled = false;
        btn.textContent = '获取验证码';
      } else {
        btn.textContent = left + ' 秒后重发';
      }
    }, 1000);
  }

  async function signOut() {
    ui.signingOut = true;
    try {
      await cloud.auth.signOut();
    } catch (e) { /* 退出失败也要回到登录态 */ }
    currentUser = null;
    state.requirements = [];
    state.tasks = [];
    // 退出后立刻清掉 SQL 模块里的数据，防止下一个账号看到上一个人的内容
    if (window.SqlModule && window.SqlModule.setUser) window.SqlModule.setUser('');
    ui.loading = false;
    ui.loopsStarted = false;
    clearTimeout(restoreTimer);
    restoreTimer = null;
    showGate('');
    toast('已退出登录');
    setTimeout(function () { ui.signingOut = false; }, 0);
  }

  // 入口：只做常规会话恢复。账号密码体系没有第三方授权回调
  async function restoreAuth() {
    // 历史链接里可能残留 OAuth 回调参数，清掉再继续，避免卡在鉴权页
    var url = new URL(location.href);
    if (url.searchParams.has('code') || url.searchParams.has('provider')) {
      ['code', 'state', 'provider', 'error'].forEach(function (k) { url.searchParams.delete(k); });
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    await bootstrapSession();
  }

  async function bootstrapSession() {
    // 没有任何本地会话：干净地出登录页，不必再问一次服务端
    if (!storedSession()) {
      showGate('');
      return;
    }

    // 有本地会话：先尝试静默恢复。网络错误不弹登录页，后台重试
    showGate('正在恢复上次的登录状态…');
    var res = await safeGetSession();
    var user = sessionUser(res);

    if (user) {
      currentUser = user;
      await enterApp();
      return;
    }

    if (res && res.error && isRejectedAuth(res.error)) {
      showGate('登录已过期，请重新登录。');
      return;
    }

    // 凭证被服务端拒绝但 SDK 未清理，或一次没连上
    if (!storedSession()) {
      showGate('登录已过期，请重新登录。');
      return;
    }
    scheduleRestoreRetry();
  }

  /* ---------- 静默恢复：网络抖动不打断登录态 ---------- */
  var restoreTimer = null;
  var restoreAttempts = 0;

  function scheduleRestoreRetry() {
    clearTimeout(restoreTimer);
    if (restoreAttempts >= 6) {
      showGate('网络不稳定，登录状态已保留。连上网络后刷新页面即可继续。');
      // 网络一恢复就自己接着试，不用用户手动刷新
      window.addEventListener('online', function () {
        restoreAttempts = 0;
        scheduleRestoreRetry();
      }, { once: true });
      return;
    }
    var delay = Math.min(1500 * Math.pow(1.7, restoreAttempts), 20000);
    restoreAttempts += 1;

    restoreTimer = setTimeout(async function () {
      if (!storedSession()) {
        showGate('登录已过期，请重新登录。');
        return;
      }
      var res = await safeGetSession();
      var user = sessionUser(res);
      if (user) {
        currentUser = user;
        await enterApp();
        return;
      }
      if (res && res.error && isRejectedAuth(res.error)) {
        showGate('登录已过期，请重新登录。');
        return;
      }
      scheduleRestoreRetry();
    }, delay);
  }

  /* ---------- 保活：趁着还能续期就把 token 换掉 ---------- */
  function startSessionKeepAlive() {
    if (ui.keepAliveStarted) return;
    ui.keepAliveStarted = true;

    // 每分钟看一眼：页面在前台才续期，避免后台标签无意义请求
    setInterval(function () {
      if (document.hidden) return;
      keepSessionFresh(REFRESH_AHEAD_MS);
    }, KEEPALIVE_TICK_MS);

    // 从后台切回来、重新联网：这两种场景最容易错过续期窗口
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) keepSessionFresh(30 * 60 * 1000);
    });
    window.addEventListener('focus', function () {
      keepSessionFresh(30 * 60 * 1000);
    });
    window.addEventListener('online', function () {
      keepSessionFresh(6 * 60 * 60 * 1000);
    });

    // 多标签页：另一个标签续期后，本页沿用同一份 localStorage 会话，
    // 顺手同步一下用户信息即可
    window.addEventListener('storage', function (e) {
      var key = SESSION_KEY_PREFIX + (window.WB_CLOUD_CONFIG && window.WB_CLOUD_CONFIG.publishableKey);
      if (e.key !== key) return;
      if (!e.newValue) {
        // 另一个标签明确退出登录
        if (!document.hidden) {
          currentUser = null;
          showGate('');
        }
        return;
      }
      if (!currentUser) {
        var s = storedSession();
        if (s && s.user) {
          currentUser = s.user;
          enterApp();
        }
      }
    });
  }

  /* ---------- 记住上次用的账号，减少重复输入 ---------- */
  function rememberLogin(kind, identifier) {
    try {
      var uid = currentUser ? String(currentUser.id || currentUser.uid || '') : '';
      localStorage.setItem(LAST_LOGIN_KEY, JSON.stringify({ kind: kind, account: identifier, uid: uid, at: Date.now() }));
    } catch (e) { /* 隐私模式下忽略 */ }
  }

  function restoreLastLogin() {
    var last = null;
    try { last = JSON.parse(localStorage.getItem(LAST_LOGIN_KEY) || 'null'); } catch (e) { return; }
    if (!last || !last.account) return;

    if (last.kind === 'phone') {
      var p = document.getElementById('loginPhone');
      if (p && !p.value) p.value = last.account;
      var c = document.getElementById('loginPhoneCode');
      if (c) setTimeout(function () { c.focus(); }, 60);
      return;
    }

    var input = document.getElementById('loginAccount');
    if (input && !input.value) input.value = last.account;
    showGatePane('account');
    var pwd = document.getElementById('loginPassword');
    if (pwd) setTimeout(function () { pwd.focus(); }, 60);
  }

  var EYE_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  function bindPwdEye(btnId, inputId) {
    var btn = document.getElementById(btnId);
    var input = document.getElementById(inputId);
    if (!btn || !input) return;
    btn.innerHTML = EYE_OPEN;
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.innerHTML = show ? EYE_OFF : EYE_OPEN;
      input.focus();
    });
  }

  function bindGate() {
    bindPwdEye('btnPwdEye', 'loginPassword');
    bindPwdEye('btnForgotEye', 'forgotPassword');

    // 顶部两个登录入口
    Array.prototype.forEach.call(document.querySelectorAll('.gate-tab'), function (tab) {
      tab.addEventListener('click', function () {
        showGatePane(tab.getAttribute('data-gate-tab'));
      });
    });

    // 手机号 + 验证码
    document.getElementById('btnPhoneCode').addEventListener('click', guard(sendPhoneCode));
    document.getElementById('btnPhoneLogin').addEventListener('click', guard(submitPhoneLogin));

    // 账号 + 密码
    document.getElementById('btnLogin').addEventListener('click', guard(submitLogin));
    document.getElementById('btnForgot').addEventListener('click', function () { showGatePane('forgot'); });
    document.getElementById('btnForgotBack').addEventListener('click', function () { showGatePane('account'); });
    document.getElementById('btnForgotCode').addEventListener('click', guard(sendResetCode));
    document.getElementById('btnForgotSubmit').addEventListener('click', guard(submitReset));

    // 回车快捷提交
    ['loginPhone', 'loginPhoneCode'].forEach(function (id) {
      document.getElementById(id).addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        document.getElementById('btnPhoneLogin').click();
      });
    });
    ['loginAccount', 'loginPassword'].forEach(function (id) {
      document.getElementById(id).addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        document.getElementById('btnLogin').click();
      });
    });
    ['forgotAccount', 'forgotCode', 'forgotPassword'].forEach(function (id) {
      document.getElementById(id).addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        document.getElementById('btnForgotSubmit').click();
      });
    });

    // 切换输入时清掉上一次的报错
    document.getElementById('loginPhone').addEventListener('input', function () { setPhoneError(''); });
    document.getElementById('loginAccount').addEventListener('input', function () { setLoginError(''); });
  }

  /* ============================================================
   * 业务操作
   * ============================================================ */
  function openForm(req) {
    var isEdit = !!req;
    // 新建时，如果当前正按某个项目筛选，默认就选那个项目，少点一次
    var presetProject = (ui.project && ui.project !== 'all' && ui.project !== 'none') ? ui.project : '';
    var r = req || {
      title: '', requester: '', owner: '', priority: 'P2',
      status: 'todo', project: presetProject, dueDate: fmtDate(addDays(new Date(), 7)),
      progress: 0, note: '', docUrl: ''
    };

    var statusOptions = STATUS.map(function (s) {
      return '<option value="' + s.key + '"' + (r.status === s.key ? ' selected' : '') + '>' + s.label + '</option>';
    }).join('');

    var priorityOptions = PRIORITY.map(function (p) {
      return '<option value="' + p.key + '"' + (r.priority === p.key ? ' selected' : '') + '>' + p.label + '</option>';
    }).join('');

    var projectRadios = PROJECT.map(function (p) {
      return '<label class="radio-item">' +
        '<input type="radio" name="fProject" value="' + p.key + '"' + (r.project === p.key ? ' checked' : '') + '>' +
        '<span class="radio-mark" aria-hidden="true"></span>' +
        '<span class="radio-text">' + p.label + '</span>' +
      '</label>';
    }).join('');

    var progress = Math.max(0, Math.min(100, Number(r.progress) || 0));
    var nextKey = NEXT_STATUS[r.status] || 'dev';
    var nextLabel = r.status === 'live'
      ? '重新打开'
      : (r.status === 'delayed' ? '恢复跟进（待排期）' : '推进到「' + (STATUS_MAP[nextKey] ? STATUS_MAP[nextKey].label : nextKey) + '」');

    openModal({
      title: isEdit ? '编辑需求' : '新建需求',
      body:
        '<div class="field">' +
          '<label for="fTitle">需求名称 <span style="color:var(--danger)">*</span></label>' +
          '<input id="fTitle" class="input" type="text" maxlength="120" placeholder="例如：酒店详情页支持房型比价" value="' + escapeHtml(r.title) + '">' +
        '</div>' +
        '<div class="field">' +
          '<label>项目类型 <span style="color:var(--danger)">*</span></label>' +
          '<div class="radio-group" id="fProject">' + projectRadios + '</div>' +
          '<div class="hint" id="fProjectHint">用于首页按项目筛选，只能选一个。</div>' +
        '</div>' +
        '<div class="grid-2">' +
          '<div class="field"><label for="fRequester">提出方</label>' +
            '<input id="fRequester" class="input" type="text" maxlength="60" placeholder="业务方 / 部门" value="' + escapeHtml(r.requester) + '"></div>' +
          '<div class="field"><label for="fOwner">负责人</label>' +
            '<input id="fOwner" class="input" type="text" maxlength="60" placeholder="谁在跟进" value="' + escapeHtml(r.owner) + '"></div>' +
        '</div>' +
        '<div class="grid-3">' +
          '<div class="field"><label for="fPriority">优先级</label><select id="fPriority" class="input">' + priorityOptions + '</select></div>' +
          '<div class="field"><label for="fStatus">当前状态</label><select id="fStatus" class="input">' + statusOptions + '</select></div>' +
          '<div class="field"><label for="fDue">截止日期</label><input id="fDue" class="input" type="date" value="' + escapeHtml(r.dueDate || '') + '"></div>' +
        '</div>' +
        '<div class="field">' +
          '<label for="fDoc">需求文档链接</label>' +
          '<input id="fDoc" class="input" type="url" placeholder="https://docs.qq.com/…（PRD / 需求文档地址）" value="' + escapeHtml(r.docUrl || '') + '">' +
        '</div>' +
        '<div class="field">' +
          '<label for="fProgress">完成进度 <span id="fProgressText" style="color:var(--accent);font-weight:600">' + progress + '%</span></label>' +
          '<input id="fProgress" type="range" min="0" max="100" step="5" value="' + progress + '">' +
        '</div>' +
        '<div class="field">' +
          '<label for="fNote">备注</label>' +
          '<textarea id="fNote" class="input" maxlength="600" placeholder="背景、依赖、风险、下一步动作">' + escapeHtml(r.note) + '</textarea>' +
        '</div>' +
        (isEdit ? linkedTasksHtml(r.id) : ''),
      footer:
        (isEdit
          ? '<button class="btn danger" id="btnDelete" type="button">删除</button>' +
            '<button class="btn ghost" id="btnAdvance" type="button">' + escapeHtml(nextLabel) + '</button>' +
            (r.status === 'delayed' ? '' : '<button class="btn ghost" id="btnPause" type="button">暂时delay</button>') +
            '<span class="spacer"></span>' +
            '<button class="btn ghost" data-close type="button">取消</button>' +
            '<button class="btn primary" id="btnSave" type="button">保存</button>'
          : '<span class="spacer"></span>' +
            '<button class="btn ghost" data-close type="button">取消</button>' +
            '<button class="btn primary" id="btnSave" type="button">创建</button>'
        ),
      onMount: function (overlay) {
        var titleEl = overlay.querySelector('#fTitle');
        var progressEl = overlay.querySelector('#fProgress');
        var progressText = overlay.querySelector('#fProgressText');

        progressEl.addEventListener('input', function () {
          progressText.textContent = progressEl.value + '%';
        });
        titleEl.focus();

        var projGroup = overlay.querySelector('#fProject');
        Array.prototype.forEach.call(projGroup.querySelectorAll('input'), function (inp) {
          inp.addEventListener('change', function () { projGroup.classList.remove('err'); });
        });

        if (isEdit) {
          bindLinkedTasks(overlay, r.id);
          overlay.querySelector('#btnDelete').addEventListener('click', guard(function () {
            return removeReq(r.id).then(function () { closeModal(); });
          }));
          overlay.querySelector('#btnAdvance').addEventListener('click', guard(function () {
            return advance(r.id).then(function () { closeModal(); });
          }));
          var pauseBtn = overlay.querySelector('#btnPause');
          if (pauseBtn) pauseBtn.addEventListener('click', guard(function () {
            return setStatus(r.id, 'delayed').then(function () { closeModal(); });
          }));
        }

        overlay.querySelector('#btnSave').addEventListener('click', guard(function () {
          var title = titleEl.value.trim();
          if (!title) { toast('需求名称不能为空'); titleEl.focus(); return Promise.resolve(); }

          var projectEl = overlay.querySelector('input[name="fProject"]:checked');
          if (!projectEl) {
            var group = overlay.querySelector('#fProject');
            group.classList.add('err');
            group.scrollIntoView({ behavior: 'smooth', block: 'center' });
            toast('选一下项目类型，首页要按它筛选');
            return Promise.resolve();
          }

          return upsert({
            title: title,
            project: projectEl.value,
            requester: overlay.querySelector('#fRequester').value.trim(),
            owner: overlay.querySelector('#fOwner').value.trim(),
            priority: overlay.querySelector('#fPriority').value,
            status: overlay.querySelector('#fStatus').value,
            dueDate: overlay.querySelector('#fDue').value || '',
            progress: Number(progressEl.value) || 0,
            note: overlay.querySelector('#fNote').value.trim(),
            docUrl: overlay.querySelector('#fDoc').value.trim()
          }, isEdit ? r.id : null).then(function () {
            closeModal();
            toast(isEdit ? '已保存' : '已创建');
            // 保存后如果当前项目筛选看不到它，自动切到它的项目，否则看起来像没保存成功
            if (ui.project !== 'all' && ui.project !== projectEl.value) {
              ui.project = projectEl.value;
              state.settings.project = ui.project;
              saveSettings();
              render();
            }
          });
        }));

        overlay.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) overlay.querySelector('#btnSave').click();
        });
      }
    });
  }

  /* ============================================================
   * 任务：快速录入 + 编辑弹窗
   * ============================================================ */
  async function quickAddTask() {
    var input = document.getElementById('quickTask');
    var title = input.value.trim();
    if (!title) { input.focus(); toast('先写一句任务，再添加'); return; }

    var dueEl = document.getElementById('quickDue');
    var impEl = document.getElementById('quickImp');
    var projEl = document.getElementById('quickProject');
    var due = dueEl.value || '';
    var important = impEl.getAttribute('aria-pressed') === 'true';
    var project = projEl ? projEl.value : '';

    input.value = '';
    impEl.setAttribute('aria-pressed', 'false');
    impEl.classList.remove('on');
    // 截止日期和项目都保留，方便连续录入同一天、同一项目的任务

    try {
      var created = await insertTask({ title: title, dueDate: due, important: important, project: project, status: 'todo' });
      await refreshTasks();
      // 当前筛选看不到这条时（手选了别的项目），自动跟到它的项目，避免以为没记上
      if (created && ui.taskProject !== 'all') {
        var want = created.project || 'none';
        if (ui.taskProject !== want) {
          ui.taskProject = want;
          state.settings.taskProject = want;
          saveSettings();
          render();
        }
      }
      input.focus();
    } catch (e) {
      input.value = title;
      toast('添加失败：' + friendlyError(e));
    }
  }

  function reqOptionsHtml(selected) {
    var opts = state.requirements.slice().sort(function (a, b) {
      return (b.dueDate || '9999').localeCompare(a.dueDate || '9999');
    });
    return '<option value="">不关联需求</option>' + opts.map(function (r) {
      return '<option value="' + escapeHtml(r.id) + '"' + (String(selected) === r.id ? ' selected' : '') + '>' +
        escapeHtml(r.title) + '</option>';
    }).join('');
  }

  function openTaskForm(task) {
    var isEdit = !!task;
    // 新建时跟随当前任务筛选（或上次录入用的项目），连着记不用重复选
    var presetProject = (ui.taskProject && ui.taskProject !== 'all' && ui.taskProject !== 'none')
      ? ui.taskProject
      : (resolveProjectKey(state.settings.quickProject) || '');
    var t = task || {
      title: '', dueDate: '', important: false, status: 'todo', note: '', requirementId: '', project: presetProject
    };

    var projectRadios = PROJECT.map(function (p) {
      return '<label class="radio-item">' +
        '<input type="radio" name="tProject" value="' + p.key + '"' + (t.project === p.key ? ' checked' : '') + '>' +
        '<span class="radio-mark" aria-hidden="true"></span>' +
        '<span class="radio-text">' + p.label + '</span>' +
      '</label>';
    }).join('');

    openModal({
      title: isEdit ? '编辑任务' : '新建任务',
      body:
        '<div class="field">' +
          '<label for="tTitle">任务内容 <span style="color:var(--danger)">*</span></label>' +
          '<input id="tTitle" class="input" type="text" maxlength="120" placeholder="一句话说清要做什么" value="' + escapeHtml(t.title) + '">' +
        '</div>' +
        '<div class="field">' +
          '<label>项目类型</label>' +
          '<div class="radio-group" id="tProjectRadios">' + projectRadios + '</div>' +
          '<div class="hint">不选就是「未分类」，任务不强制归类。</div>' +
        '</div>' +
        '<div class="grid-2">' +
          '<div class="field"><label for="tDue">截止日期</label>' +
            '<input id="tDue" class="input" type="date" value="' + escapeHtml(t.dueDate || '') + '">' +
            '<div class="hint">不填也行，会归到「没定日期」。</div></div>' +
          '<div class="field"><label for="tImp">重要程度</label>' +
            '<button id="tImp" class="switch" type="button" role="switch" aria-checked="' + (t.important ? 'true' : 'false') + '" aria-label="标记为重要"></button>' +
            '<div class="hint">打开后标题旁显示 ★，排在前面。</div></div>' +
        '</div>' +
        '<div class="field"><label for="tReq">关联需求</label>' +
          '<select id="tReq" class="input">' + reqOptionsHtml(t.requirementId) + '</select>' +
          '<div class="hint">可选。关联后能在需求里直接看到这条任务。</div></div>' +
        '<div class="field"><label for="tNote">备注</label>' +
          '<textarea id="tNote" class="input" maxlength="400" placeholder="可选：背景、依赖、找谁确认">' + escapeHtml(t.note) + '</textarea></div>',
      footer:
        (isEdit
          ? '<button class="btn danger" id="btnTaskDelete" type="button">删除</button>' +
            '<button class="btn ghost" id="btnTaskToggle" type="button">' + (isTaskDone(t) ? '标记未完成' : '标记完成') + '</button>' +
            '<span class="spacer"></span>' +
            '<button class="btn ghost" data-close type="button">取消</button>' +
            '<button class="btn primary" id="btnTaskSave" type="button">保存</button>'
          : '<span class="spacer"></span>' +
            '<button class="btn ghost" data-close type="button">取消</button>' +
            '<button class="btn primary" id="btnTaskSave" type="button">创建</button>'),
      onMount: function (overlay) {
        var titleEl = overlay.querySelector('#tTitle');
        var impEl = overlay.querySelector('#tImp');
        titleEl.focus();

        impEl.addEventListener('click', function () {
          var on = impEl.getAttribute('aria-checked') === 'true';
          impEl.setAttribute('aria-checked', on ? 'false' : 'true');
        });

        if (isEdit) {
          overlay.querySelector('#btnTaskDelete').addEventListener('click', guard(function () {
            return removeTask(t.id).then(function () { closeModal(); });
          }));
          overlay.querySelector('#btnTaskToggle').addEventListener('click', guard(function () {
            return toggleTask(t.id, !isTaskDone(t)).then(function () { closeModal(); });
          }));
        }

        // 选了关联需求、但还没选项目时，自动带上需求的项目
        var reqSel = overlay.querySelector('#tReq');
        reqSel.addEventListener('change', function () {
          var r = reqSel.value ? find(reqSel.value) : null;
          if (!r || !r.project) return;
          if (overlay.querySelector('input[name="tProject"]:checked')) return;
          var hit = overlay.querySelector('input[name="tProject"][value="' + r.project + '"]');
          if (hit) hit.checked = true;
        });

        overlay.querySelector('#btnTaskSave').addEventListener('click', guard(function () {
          var title = titleEl.value.trim();
          if (!title) { toast('任务内容不能为空'); titleEl.focus(); return Promise.resolve(); }
          var payload = {
            title: title,
            dueDate: overlay.querySelector('#tDue').value || '',
            important: impEl.getAttribute('aria-checked') === 'true',
            requirementId: overlay.querySelector('#tReq').value || '',
            project: (overlay.querySelector('input[name="tProject"]:checked') || {}).value || '',
            note: overlay.querySelector('#tNote').value.trim(),
            status: t.status || 'todo'
          };
          var p = isEdit ? updateTask(payload, t.id) : insertTask(payload);
          return p.then(function () {
            closeModal();
            toast(isEdit ? '已保存' : '已创建');
            return refreshTasks();
          });
        }));

        titleEl.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); overlay.querySelector('#btnTaskSave').click(); }
        });
      }
    });
  }

  /* ============================================================
   * 需求弹窗里的「执行任务」区块
   * ============================================================ */
  function linkedTasksHtml(reqId) {
    var items = tasksOfReq(reqId);
    var openCount = items.filter(function (t) { return !isTaskDone(t); }).length;

    var rows = items.length
      ? items.map(function (t) {
          var due = taskDueText(t);
          return '<div class="li' + (isTaskDone(t) ? ' done' : '') + '" data-tid="' + escapeHtml(t.id) + '">' +
            '<button class="tick" data-tact="toggle" type="button" role="checkbox" aria-checked="' + (isTaskDone(t) ? 'true' : 'false') + '" aria-label="标记完成"></button>' +
            '<span class="lt">' + escapeHtml(t.title) + '</span>' +
            (due.text ? '<span class="ld">' + escapeHtml(due.text) + '</span>' : '') +
            '<button class="modal-close" data-tact="del" type="button" aria-label="删除任务">&times;</button>' +
          '</div>';
        }).join('')
      : '<div class="linked-empty">还没有执行任务。把这条需求要动手的步骤记在下面，勾掉即完成。</div>';

    return '<div class="field" id="linkedWrap">' +
      '<label>执行任务' +
        (items.length ? ' <span style="color:var(--text-3);font-weight:400">' + openCount + ' 项未完成 / 共 ' + items.length + ' 项</span>' : '') +
      '</label>' +
      '<div class="linked">' + rows + '</div>' +
      '<div class="inline-add">' +
        '<input id="fTaskAdd" class="input" type="text" maxlength="120" placeholder="加一条执行任务，回车即存">' +
        '<button class="btn ghost" data-tact="add" type="button">添加</button>' +
      '</div>' +
    '</div>';
  }

  function refreshLinkedBlock(overlay, reqId) {
    var wrap = overlay.querySelector('#linkedWrap');
    if (!wrap) return;
    var holder = document.createElement('div');
    holder.innerHTML = linkedTasksHtml(reqId);
    wrap.parentNode.replaceChild(holder.firstChild, wrap);
  }

  async function addLinkedTask(overlay, reqId) {
    var input = overlay.querySelector('#fTaskAdd');
    if (!input) return;
    var title = input.value.trim();
    if (!title) { input.focus(); return; }
    input.value = '';
    try {
      // 需求下直接建的任务，项目跟着需求走，不用再选一次
      var parent = find(reqId);
      await insertTask({
        title: title, requirementId: reqId, dueDate: '', important: false, status: 'todo',
        project: parent ? parent.project : ''
      });
      await refreshTasks();
      refreshLinkedBlock(overlay, reqId);
      var again = overlay.querySelector('#fTaskAdd');
      if (again) again.focus();
      toast('已加入这条需求的执行任务');
    } catch (e) {
      toast('添加失败：' + friendlyError(e));
    }
  }

  function bindLinkedTasks(overlay, reqId) {
    overlay.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-tact]');
      if (!btn) return;
      var act = btn.getAttribute('data-tact');

      if (act === 'add') {
        guard(function () { return addLinkedTask(overlay, reqId); })();
        return;
      }
      var row = btn.closest('.li');
      if (!row) return;
      var tid = row.getAttribute('data-tid');

      if (act === 'toggle') {
        guard(function () {
          var t = findTask(tid);
          if (!t) return Promise.resolve();
          return toggleTask(tid, !isTaskDone(t)).then(function () { refreshLinkedBlock(overlay, reqId); });
        })();
      } else if (act === 'del') {
        guard(function () {
          return removeTask(tid).then(function () { refreshLinkedBlock(overlay, reqId); });
        })();
      }
    });

    overlay.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (!e.target || e.target.id !== 'fTaskAdd') return;
      e.preventDefault();
      guard(function () { return addLinkedTask(overlay, reqId); })();
    });
  }

  /* ============================================================
   * 弹窗：设置
   * ============================================================ */
  function openSettings() {
    var granted = (typeof Notification !== 'undefined') && Notification.permission === 'granted';
    var notifyOn = state.settings.notifyEnabled && granted;

    openModal({
      title: '提醒与数据设置',
      body:
        '<p class="section-label">提醒</p>' +
        '<div class="switch-row">' +
          '<div><div class="sw-label">浏览器到期提醒</div>' +
            '<div class="sw-desc">' +
              (granted ? '页面打开时，每天首次进入会推送一条到期汇总通知。'
                       : '需要先授权浏览器通知权限，授权后才能在到期时收到提醒。') +
            '</div></div>' +
          '<button class="switch" id="swNotify" type="button" role="switch" aria-checked="' + (notifyOn ? 'true' : 'false') + '"></button>' +
        '</div>' +
        '<div class="field" style="margin-top:14px">' +
          '<label for="fLead">提前多少天开始提醒</label>' +
          '<select id="fLead" class="input">' +
            [1, 2, 3, 5, 7].map(function (n) {
              return '<option value="' + n + '"' + ((state.settings.leadDays || 3) === n ? ' selected' : '') + '>提前 ' + n + ' 天</option>';
            }).join('') +
          '</select>' +
          '<div class="hint">影响需求的顶部提醒横幅与「即将到期」分组；任务只提醒今天和已逾期。</div>' +
        '</div>' +
        '<p class="hint" style="color:var(--text-3)">注意：纯前端页面无法在浏览器关闭后提醒。保持页面开着，或把工具固定在标签页。</p>' +
        '<div class="divider"></div>' +
        '<p class="section-label">数据</p>' +
        '<div class="grid-2">' +
          '<button class="btn ghost" id="btnExportJson" type="button">导出全部数据（JSON）</button>' +
          '<button class="btn ghost" id="btnExportCsv" type="button">导出需求表（CSV）</button>' +
          '<button class="btn ghost" id="btnExportTaskCsv" type="button">导出任务表（CSV）</button>' +
          '<button class="btn ghost" id="btnImport" type="button">从 JSON 导入到云端</button>' +
        '</div>' +
        '<input id="fileImport" type="file" accept="application/json,.json" hidden>' +
        '<div id="adminBlock" hidden>' +
          '<div class="divider"></div>' +
          '<p class="section-label">账号与权限</p>' +
          '<p class="hint" style="color:var(--text-3);margin:0 0 10px">你是这套系统的管理员：可以给同事开号、停用账号、清空某个账号名下的全部数据。</p>' +
          '<button class="btn ghost" id="btnOpenAdmin" type="button">进入账号管理</button>' +
        '</div>',
      footer: '<div class="right" style="margin-left:auto"><button class="btn ghost" data-close type="button">关闭</button></div>',
      onMount: function (overlay) {
        overlay.querySelector('#swNotify').addEventListener('click', function () {
          toggleNotify(overlay);
        });

        overlay.querySelector('#fLead').addEventListener('change', function (e) {
          state.settings.leadDays = Number(e.target.value) || 3;
          saveSettings();
          render();
          toast('提醒窗口已设为提前 ' + state.settings.leadDays + ' 天');
        });

        overlay.querySelector('#btnExportJson').addEventListener('click', exportJson);
        overlay.querySelector('#btnExportCsv').addEventListener('click', exportCsv);
        overlay.querySelector('#btnExportTaskCsv').addEventListener('click', exportTaskCsv);

        var fileInput = overlay.querySelector('#fileImport');
        overlay.querySelector('#btnImport').addEventListener('click', function () { fileInput.click(); });
        fileInput.addEventListener('change', guard(function () {
          var f = fileInput.files[0];
          fileInput.value = '';
          return importJson(f);
        }));

        // 只有管理员看得到账号管理入口；真正的权限校验在服务端函数里
        overlay.querySelector('#btnOpenAdmin').addEventListener('click', function () {
          location.href = 'admin.html';
        });
        if (cloud && cloud.database && typeof cloud.database.rpc === 'function') {
          cloud.database.rpc('is_owner', {}).then(function (r) {
            if (r && !r.error && rpcBool(r.data, 'is_owner')) {
              overlay.querySelector('#adminBlock').hidden = false;
            }
          }).catch(function () { /* 非管理员静默忽略 */ });
        }
      }
    });
  }

  async function toggleNotify(overlay) {
    var sw = overlay.querySelector('#swNotify');
    var granted = (typeof Notification !== 'undefined') && Notification.permission === 'granted';

    if (state.settings.notifyEnabled && granted) {
      state.settings.notifyEnabled = false;
      sw.setAttribute('aria-checked', 'false');
      saveSettings();
      renderNotifyButton();
      toast('已关闭浏览器提醒');
      return;
    }

    if (typeof Notification === 'undefined') {
      toast('当前浏览器不支持通知功能');
      return;
    }

    var perm = Notification.permission;
    if (perm !== 'granted') perm = await Notification.requestPermission();

    if (perm !== 'granted') {
      toast('未获得通知权限，可在浏览器地址栏的权限设置里重新允许');
      return;
    }

    state.settings.notifyEnabled = true;
    sw.setAttribute('aria-checked', 'true');
    saveSettings();
    renderNotifyButton();
    toast('到期提醒已开启');
    checkAndNotify(true);
  }

  /* ============================================================
   * 到期提醒推送
   * ============================================================ */
  function checkAndNotify(force) {
    if (!state.settings.notifyEnabled) return;
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;

    var today = todayStr();
    if (!force && state.settings.lastNotifiedDate === today) return;

    var overdue = overdueReqs();
    var dueToday = todayReqs();
    var soon = soonReqs();
    var tOver = overdueTasks();
    var tToday = todayTasks();

    if (!overdue.length && !dueToday.length && !soon.length && !tOver.length && !tToday.length) return;

    var lines = [];
    if (overdue.length) lines.push(overdue.length + ' 条需求已逾期：' + overdue.slice(0, 3).map(function (r) { return r.title; }).join('、') + (overdue.length > 3 ? ' 等' : ''));
    if (dueToday.length) lines.push(dueToday.length + ' 条需求今天到期：' + dueToday.slice(0, 3).map(function (r) { return r.title; }).join('、'));
    if (soon.length) lines.push(soon.length + ' 条需求 ' + (state.settings.leadDays || 3) + ' 天内到期');
    if (tOver.length) lines.push(tOver.length + ' 条任务已逾期：' + tOver.slice(0, 3).map(function (t) { return t.title; }).join('、') + (tOver.length > 3 ? ' 等' : ''));
    if (tToday.length) lines.push(tToday.length + ' 条任务今天要做：' + tToday.slice(0, 3).map(function (t) { return t.title; }).join('、'));

    try {
      new Notification('跟进提醒', {
        body: lines.join('\n'),
        tag: 'req-tracker-digest',
        requireInteraction: false
      });
      state.settings.lastNotifiedDate = today;
      saveSettings();
    } catch (e) {
      // 通知构造失败（例如被系统策略拦截）时静默降级，不影响页面使用
    }
  }

  /* ============================================================
   * 数据导入导出
   * ============================================================ */
  function download(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function toCsv(head, rows) {
    return [head].concat(rows).map(function (cols) {
      return cols.map(function (c) {
        var s = String(c == null ? '' : c);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
  }

  function exportJson() {
    download('跟进台备份_' + todayStr() + '.json',
      JSON.stringify({
        version: 3,
        exportedAt: new Date().toISOString(),
        requirements: state.requirements,
        tasks: state.tasks
      }, null, 2),
      'application/json');
    toast('已导出 JSON 备份（含需求与任务）');
  }

  function exportCsv() {
    var head = ['需求名称', '项目类型', '提出方', '负责人', '优先级', '状态', '截止日期', '剩余天数', '进度', '文档链接', '备注', '创建时间', '上线时间'];
    var rows = state.requirements.map(function (r) {
      var d = daysUntil(r.dueDate);
      return [
        r.title, projectLabel(r.project), r.requester, r.owner,
        (PRIORITY_MAP[r.priority] || {}).label || r.priority,
        (STATUS_MAP[r.status] || {}).label || r.status,
        r.dueDate || '',
        d === null ? '' : d,
        (Number(r.progress) || 0) + '%',
        r.docUrl || '',
        (r.note || '').replace(/\r?\n/g, ' '),
        (r.createdAt || '').slice(0, 10),
        (r.completedAt || '').slice(0, 10)
      ];
    });

    download('需求表_' + todayStr() + '.csv', '\ufeff' + toCsv(head, rows), 'text/csv;charset=utf-8');
    toast('已导出需求 CSV');
  }

  function exportTaskCsv() {
    var head = ['任务内容', '项目类型', '状态', '截止日期', '剩余天数', '重要', '关联需求', '备注', '创建时间', '完成时间'];
    var rows = state.tasks.map(function (t) {
      var d = daysUntil(t.dueDate);
      var req = t.requirementId ? find(t.requirementId) : null;
      return [
        t.title,
        projectLabel(t.project),
        isTaskDone(t) ? '已完成' : '待办',
        t.dueDate || '',
        d === null ? '' : d,
        t.important ? '是' : '',
        req ? req.title : '',
        (t.note || '').replace(/\r?\n/g, ' '),
        (t.createdAt || '').slice(0, 10),
        (t.completedAt || '').slice(0, 16).replace('T', ' ')
      ];
    });

    download('任务表_' + todayStr() + '.csv', '\ufeff' + toCsv(head, rows), 'text/csv;charset=utf-8');
    toast('已导出任务 CSV');
  }

  async function importJson(file) {
    if (!file) return;
    var text = await new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(new Error('文件读取失败')); };
      reader.readAsText(file);
    });

    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      toast('文件格式不对，需要是本工具导出的 JSON 备份');
      return;
    }
    var incoming = Array.isArray(data) ? data : data.requirements;
    var incomingTasks = (!Array.isArray(data) && Array.isArray(data.tasks)) ? data.tasks : [];

    var items = (Array.isArray(incoming) ? incoming : []).filter(function (r) { return r && r.title; });
    var taskItems = incomingTasks.filter(function (t) { return t && t.title; });

    if (!items.length && !taskItems.length) { toast('备份文件里没有可导入的数据'); return; }

    if (!confirm('将导入 ' + items.length + ' 条需求、' + taskItems.length + ' 条任务到云端（只新增，不覆盖已有数据）。确定继续？')) return;

    try {
      var n = await insertRows(items);
      var m = 0;
      for (var i = 0; i < taskItems.length; i++) {
        var t = taskItems[i];
        await insertTask({
          title: t.title,
          dueDate: t.dueDate || '',
          important: !!t.important,
          status: t.status === 'done' ? 'done' : 'todo',
          note: t.note || '',
          requirementId: '' // 旧备份里的需求 id 无法对应，导入时解除关联
        });
        m++;
      }
      await refreshAll();
      closeModal();
      toast('已导入 ' + n + ' 条需求、' + m + ' 条任务');
    } catch (e) {
      toast('导入失败：' + friendlyError(e));
    }
  }

  /* ============================================================
   * 弹窗基础设施
   * ============================================================ */
  function openModal(opts) {
    closeModal();
    var overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true">' +
        '<div class="modal-head">' +
          '<h2>' + escapeHtml(opts.title) + '</h2>' +
          '<button class="modal-close" data-close type="button" aria-label="关闭">' +
            '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2.5 2.5l11 11M13.5 2.5l-11 11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="modal-body">' + opts.body + '</div>' +
        '<div class="modal-foot">' + (opts.footer || '') + '</div>' +
      '</div>';

    document.getElementById('modalRoot').appendChild(overlay);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeModal();
      if (e.target.closest('[data-close]')) closeModal();
    });

    if (opts.onMount) opts.onMount(overlay);
  }

  function closeModal() {
    document.getElementById('modalRoot').innerHTML = '';
  }

  /* ============================================================
   * 示例数据
   * ============================================================ */
  function demoItems() {
    var base = new Date();
    return [
      { title: '酒店详情页支持房型比价', project: 'main', requester: '酒店业务部', owner: '我', priority: 'P0', status: 'dev', dueOffset: -2, progress: 60, note: '依赖价格中台接口，本周需确认兜底策略。', docUrl: '' },
      { title: '列表页无房曝光候补入口', project: 'waitlist', requester: '客服中心', owner: '我', priority: 'P1', status: 'dev', dueOffset: 0, progress: 80, note: '开发中，等待提测回归。', docUrl: '' },
      { title: '会员权益页改版需求评审', project: 'penetration', requester: '会员运营', owner: '我', priority: 'P2', status: 'todo', dueOffset: 3, progress: 10, note: '', docUrl: '' },
      { title: '民宿房源图片规范调整', project: 'homestay', requester: '民宿业务部', owner: '我', priority: 'P1', status: 'backlog', dueOffset: 6, progress: 0, note: '待排期，与技术负责人对齐工时。', docUrl: '' },
      { title: 'APP 首页搜索框改版', project: 'main', requester: '市场部', owner: '我', priority: 'P2', status: 'live', dueOffset: -10, progress: 100, note: '已上线，进入观察期。', docUrl: '' }
    ].map(function (d) {
      return Object.assign({}, d, { dueDate: fmtDate(addDays(base, d.dueOffset)) });
    });
  }

  async function seedDemo() {
    try {
      var n = await insertRows(demoItems());
      await refresh();
      toast('已载入 ' + n + ' 条示例数据到云端，可随时删除');
    } catch (e) {
      toast('载入示例数据失败：' + friendlyError(e));
    }
  }

  function setView(v) {
    if (v !== 'task' && v !== 'req' && v !== 'sql') return;
    if (state.view === v) return;
    state.view = v;
    state.settings.view = v;
    saveSettings();
    render();
    if (v === 'task') {
      var q = document.getElementById('quickTask');
      if (q && window.innerWidth > 760) q.focus();
    }
  }

  /* ============================================================
   * 事件绑定与启动
   * ============================================================ */
  function bindEvents() {
    document.getElementById('btnNew').addEventListener('click', function () {
      if (state.view === 'task') openTaskForm(null); else openForm(null);
    });
    document.getElementById('btnSettings').addEventListener('click', openSettings);
    document.getElementById('btnSignOut').addEventListener('click', guard(function () { return signOut(); }));

    document.getElementById('btnNotify').addEventListener('click', function () {
      openSettings();
    });

    /* ---- 视图切换 ---- */
    Array.prototype.forEach.call(document.querySelectorAll('.view-switch button'), function (btn) {
      btn.addEventListener('click', function () { setView(btn.getAttribute('data-view')); });
    });

    /* ---- 任务快速录入 ---- */
    var quickProjSel = document.getElementById('quickProject');
    quickProjSel.innerHTML = '<option value="">未分类</option>' + PROJECT.map(function (p) {
      return '<option value="' + p.key + '">' + p.label + '</option>';
    }).join('');
    quickProjSel.value = resolveProjectKey(state.settings.quickProject) || '';
    quickProjSel.addEventListener('change', function (e) {
      state.settings.quickProject = e.target.value;
      saveSettings();
    });

    document.getElementById('quickAdd').addEventListener('click', guard(quickAddTask));
    document.getElementById('quickTask').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); guard(quickAddTask)(); }
    });
    document.getElementById('quickImp').addEventListener('click', function (e) {
      var btn = e.currentTarget;
      var on = btn.getAttribute('aria-pressed') === 'true';
      btn.setAttribute('aria-pressed', on ? 'false' : 'true');
      btn.classList.toggle('on', !on);
    });

    /* ---- 任务列表 ---- */
    var taskListEl = document.getElementById('taskList');
    taskListEl.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-act');

      if (act === 'focus') { document.getElementById('quickTask').focus(); return; }

      var row = btn.closest('.task-row');
      if (!row) return;
      var id = row.getAttribute('data-id');

      if (act === 'toggle') {
        guard(function () {
          var t = findTask(id);
          if (!t) return Promise.resolve();
          return toggleTask(id, !isTaskDone(t));
        })();
      } else if (act === 'edit') {
        openTaskForm(findTask(id));
      }
    });
    taskListEl.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var main = e.target.closest('.task-main');
      if (!main) return;
      e.preventDefault();
      var row = main.closest('.task-row');
      if (row) openTaskForm(findTask(row.getAttribute('data-id')));
    });

    document.getElementById('search').addEventListener('input', function (e) {
      ui.search = e.target.value;
      renderList();
    });

    var statusSel = document.getElementById('filterStatus');
    statusSel.innerHTML = '<option value="all">全部状态</option>' + STATUS.map(function (s) {
      return '<option value="' + s.key + '">' + s.label + '</option>';
    }).join('');
    statusSel.addEventListener('change', function (e) { ui.status = e.target.value; renderList(); });

    var prioSel = document.getElementById('filterPriority');
    prioSel.innerHTML = '<option value="all">全部优先级</option>' + PRIORITY.map(function (p) {
      return '<option value="' + p.key + '">' + p.label + '</option>';
    }).join('');
    prioSel.addEventListener('change', function (e) { ui.priority = e.target.value; renderList(); });

    document.getElementById('sortBy').addEventListener('change', function (e) {
      ui.sort = e.target.value;
      renderList();
    });

    document.getElementById('list').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-act');

      if (act === 'new') { openForm(null); return; }
      if (act === 'demo') { seedDemo(); return; }
      if (act === 'reset') {
        ui = { tab: 'active', search: '', status: 'all', priority: 'all', project: 'all', taskProject: ui.taskProject, sort: 'due', taskTab: ui.taskTab, loading: false, ready: ui.ready, loopsStarted: ui.loopsStarted, keepAliveStarted: ui.keepAliveStarted };
        document.getElementById('search').value = '';
        document.getElementById('filterStatus').value = 'all';
        document.getElementById('filterPriority').value = 'all';
        document.getElementById('sortBy').value = 'due';
        render();
        return;
      }

      var card = btn.closest('.card');
      if (!card) return;
      var id = card.getAttribute('data-id');
      if (act === 'edit') openForm(find(id));
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeModal();
      if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !/input|textarea|select/i.test(document.activeElement.tagName)) {
        e.preventDefault();
        if (state.view === 'task') document.getElementById('quickTask').focus();
        else openForm(null);
      }
    });

    if (cloud.auth && typeof cloud.auth.onAuthStateChange === 'function') {
      cloud.auth.onAuthStateChange(function (event, session) {
        if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
          if (session && session.user) {
            currentUser = session.user;
            if (document.getElementById('app').hidden) {
              // 后台恢复/另一标签页完成登录：直接进应用，别再让用户点一次
              enterApp();
            } else {
              renderUserChip();
            }
          }
          return;
        }

        if (event === 'SIGNED_OUT') {
          currentUser = null;
          state.requirements = [];
          state.tasks = [];
          if (ui.signingOut) return;
          // SDK 只在凭证被服务端拒绝或主动退出时发这个事件，值得提示一次
          showGate('登录已过期，请重新登录。');
        }
      });
    }
  }

  function init() {
    try {
      initCloud();
    } catch (e) {
      showGate(e.message || '云服务初始化失败，请刷新重试');
      return;
    }
    bindGate();
    restoreLastLogin();
    bindEvents();
    restoreAuth();
  }

  init();
})();
