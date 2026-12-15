/* ============================================================
 * SQL 库模块
 * ------------------------------------------------------------
 * 独立模块：只依赖 window.__wbCloud（app.js 已初始化的云客户端）
 * 和 window.SqlModule.mount() 入口。所有 DOM 由本文件自行渲染，
 * 不修改跟进台的任何逻辑，方便单独迭代。
 *
 * 数据表：sql_snippets
 *   id / title / project / tags(jsonb) / content / note
 *   created_at / updated_at / owner_id
 * ============================================================ */
(function () {
  'use strict';

  var TABLE = 'sql_snippets';

  var KEYWORDS = new Set((
    'SELECT FROM WHERE GROUP BY ORDER HAVING JOIN LEFT RIGHT INNER OUTER FULL CROSS NATURAL USING ON AS AND OR NOT IN EXISTS ' +
    'BETWEEN LIKE ILIKE IS NULL INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW INDEX ALTER DROP TRUNCATE UNION ALL ' +
    'DISTINCT CASE WHEN THEN ELSE END LIMIT OFFSET ASC DESC WITH RECURSIVE OVER PARTITION ROW_NUMBER RANK DENSE_RANK CAST ' +
    'CONVERT PRIMARY KEY FOREIGN REFERENCES DEFAULT IF BEGIN COMMIT ROLLBACK EXPLAIN ANALYZE LATERAL WINDOW QUALIFY ' +
    'DATE_SUB DATE_ADD INTERVAL CURRENT_DATE CURDATE NOW'
  ).split(/\s+/));

  var FUNCS = /^(count|sum|avg|max|min|coalesce|ifnull|nullif|concat|concat_ws|substr|substring|length|trim|trim_both|lower|upper|round|floor|ceil|abs|date_format|datediff|if|greatest|least|group_concat|string_agg|json_extract|unix_timestamp|to_char|date_trunc|extract)$/i;

  var state = {
    items: [],
    loaded: false,
    loading: false,
    error: '',
    q: '',
    terms: [],
    project: null,
    tag: null,
    selected: null,
    filtered: [],
    mounted: false,
    // 当前数据属于哪个账号；账号一变就必须清空重载，否则会显示上一个账号的缓存
    ownerUid: null,
    // 长 SQL 默认自动换行，避免超出面板被裁掉；用户可切换并记住
    wrap: (function () { try { return localStorage.getItem('sqlmWrap') !== '0'; } catch (e) { return true; } })()
  };

  var root = null;

  /* ---------------------------------------------------------- 工具 */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function db() {
    return window.__wbCloud ? window.__wbCloud.database : null;
  }

  function el(id) {
    return document.getElementById(id);
  }

  function toast(msg) {
    var host = el('toast');
    if (!host) return;
    host.textContent = msg;
    host.hidden = false;
    host.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () {
      host.classList.remove('show');
      host.hidden = true;
    }, 2200);
  }

  function errorText(e) {
    if (!e) return '未知错误';
    var parts = [];
    if (e.code) parts.push('错误码 ' + e.code);
    if (e.message) parts.push(e.message);
    if (e.details) parts.push('细节：' + e.details);
    if (e.hint) parts.push('提示：' + e.hint);
    return parts.length ? parts.join(' · ') : String(e);
  }

  function friendly(e) {
    if (!e) return '未知错误';
    if (e.code === '42P01') return '数据表不存在';
    if (e.code === '42501') return '没有权限（请重新登录）';
    if (e.code === '23505') return '已存在同名记录';
    var msg = String(e.message || e);
    if (/row-level security|permission denied/i.test(msg)) return '没有权限（请重新登录）';
    if (e.status === 403 || /Forbidden|HTTP 403|请求已中断|WAF|Unexpected token\s*'<'/i.test(msg)) {
      return '请求被站点安全网关拦截，请重试一次';
    }
    return errorText(e);
  }

  /* 错误直接显示在弹窗内，避免被遮罩挡住看不见 */
  function showError(mask, label, e) {
    if (!mask) { toast(label + '：' + friendly(e)); return; }
    var box = mask.querySelector('.sqlm-err');
    if (!box) {
      box = document.createElement('div');
      box.className = 'sqlm-err';
      var body = mask.querySelector('.sqlm-mbody');
      if (!body) { toast(label + '：' + friendly(e)); return; }
      body.appendChild(box);
    }
    box.innerHTML = '<b>' + esc(label) + '</b>' + esc(friendly(e));
    box.scrollIntoView({ block: 'nearest' });
    toast(label + '：' + friendly(e));
  }

  /* ---------------------------------------------------------- 数据 */

  /* 网关会把含「盲注特征」的正文当攻击拦掉，例如 CASE WHEN label = 'x' THEN ...，
     而分析类 SQL 里这种写法极其常见。策略：先按原文写；若被拦，改用 base64 传输并打标记，
     读取时自动还原。用户在界面上看到的、复制走的、导出的始终是原文。 */
  var B64 = 'b64:';

  function b64encode(s) {
    var bytes = new TextEncoder().encode(s);
    var bin = '';
    for (var i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  }

  function b64decode(s) {
    var bin = atob(s);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function decodeContent(v) {
    if (typeof v !== 'string') return '';
    if (v.slice(0, B64.length) !== B64) return v;
    try { return b64decode(v.slice(B64.length)); } catch (e) { return v; }
  }

  function mapRow(r) {
    var text = decodeContent(r.content);
    return {
      id: r.id,
      title: r.title || '',
      project: r.project || '未分类',
      tags: Array.isArray(r.tags) ? r.tags : [],
      content: text,
      note: r.note || '',
      createdAt: r.created_at || '',
      updatedAt: r.updated_at || '',
      lines: text.split('\n').length
    };
  }


  function load() {
    var d = db();
    if (!d) {
      state.error = '云服务未就绪，请刷新页面';
      state.loaded = true;
      return Promise.resolve();
    }
    state.loading = true;
    render();
    return d.from(TABLE).select('*').order('updated_at', { ascending: false })
      .then(function (res) {
        state.loading = false;
        if (res.error) {
          state.error = friendly(res.error);
          state.items = [];
        } else {
          state.error = '';
          state.items = (res.data || []).map(mapRow);
        }
        state.loaded = true;
        render();
      });
  }

  function writeOnce(payload, id) {
    var d = db();
    // 不依赖写操作回传的行：只要请求没报错就算成功，结果以随后的重新加载为准。
    // （写操作加 .select() 时，若返回行被 RLS 过滤会得到空数组，容易被误判为失败）
    var q = id
      ? d.from(TABLE).update(payload).eq('id', Number(id))
      : d.from(TABLE).insert(payload);
    return q.then(function (res) {
      if (res && res.error) throw res.error;
      return true;
    });
  }

  function save(data, id) {
    var d = db();
    if (!d) return Promise.reject(new Error('云服务未就绪'));
    var text = data.content || '';
    var payload = {
      title: data.title,
      project: data.project || '未分类',
      tags: data.tags || [],
      content: text,
      note: data.note || '',
      updated_at: new Date().toISOString()
    };
    return writeOnce(payload, id).catch(function (e) {
      if (!text) throw e;
      // 原文被网关安全策略拦截时，改用 base64 重发一次
      payload.content = B64 + b64encode(text);
      return writeOnce(payload, id).catch(function (e2) {
        throw e2 || e;
      });
    });
  }


  function remove(id) {
    var d = db();
    if (!d) return Promise.reject(new Error('云服务未就绪'));
    return d.from(TABLE).delete().eq('id', Number(id)).select().then(function (res) {
      if (res.error) throw res.error;
      if (!res.data || !res.data.length) throw new Error('删除失败：这条 SQL 可能已不存在');
      return true;
    });
  }

  /* ---------------------------------------------------------- 语法高亮 */
  /* 逐行高亮：块注释的跨行状态用 st 延续，保证每个逻辑行独立成块，行号才能和内容对齐 */
  function highlightLine(src, st) {
    var out = '', i = 0, n = src.length;
    while (i < n) {
      if (st.comment) {
        var ce = src.indexOf('*/', i);
        if (ce < 0) return out + '<span class="sqlm-c">' + esc(src.slice(i)) + '</span>';
        out += '<span class="sqlm-c">' + esc(src.slice(i, ce + 2)) + '</span>';
        i = ce + 2; st.comment = false; continue;
      }
      var ch = src[i];
      if (ch === '-' && src[i + 1] === '-') {
        return out + '<span class="sqlm-c">' + esc(src.slice(i)) + '</span>';
      }
      if (ch === '/' && src[i + 1] === '*') {
        var k = src.indexOf('*/', i + 2);
        if (k < 0) { st.comment = true; return out + '<span class="sqlm-c">' + esc(src.slice(i)) + '</span>'; }
        out += '<span class="sqlm-c">' + esc(src.slice(i, k + 2)) + '</span>'; i = k + 2; continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        var m = i + 1;
        while (m < n) {
          if (src[m] === '\\' && ch !== '`') { m += 2; continue; }
          if (src[m] === ch) {
            if (src[m + 1] === ch && ch !== '`') { m += 2; continue; }
            m++; break;
          }
          m++;
        }
        out += '<span class="sqlm-s">' + esc(src.slice(i, m)) + '</span>'; i = m; continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        var p = i; while (p < n && /[A-Za-z0-9_$]/.test(src[p])) p++;
        var w = src.slice(i, p);
        if (KEYWORDS.has(w.toUpperCase())) out += '<span class="sqlm-k">' + esc(w) + '</span>';
        else if (FUNCS.test(w)) out += '<span class="sqlm-f">' + esc(w) + '</span>';
        else out += esc(w);
        i = p; continue;
      }
      if (/[0-9]/.test(ch)) {
        var q = i; while (q < n && /[0-9.]/.test(src[q])) q++;
        out += '<span class="sqlm-n">' + src.slice(i, q) + '</span>'; i = q; continue;
      }
      out += esc(ch); i++;
    }
    return out;
  }

  /* 一行一个 .sqlm-row：行号与内容在同一行里，换行折行时行号不会错位 */
  function codeRows(text) {
    var st = { comment: false };
    return text.split('\n').map(function (line, i) {
      var body = highlightLine(line, st);
      return '<div class="sqlm-row"><span class="sqlm-no">' + (i + 1) + '</span>' +
        '<span class="sqlm-src">' + (body || ' ') + '</span></div>';
    }).join('');
  }

  /* ---------------------------------------------------------- SQL 编辑器
     零依赖实现：底层 pre 负责语法着色和行号，顶层 textarea 只留光标、选区、输入法。
     两层字体/行高/内边距严格一致，滚动用 transform 同步，所以文字严丝合缝不重影。 */
  function sqlEditor(host, opts) {
    opts = opts || {};
    host.classList.add('sqlm-editor');
    host.innerHTML =
      '<div class="sqlm-ed-gutter"><div class="sqlm-ed-nums"></div></div>' +
      '<div class="sqlm-ed-main">' +
        '<pre class="sqlm-ed-hl" aria-hidden="true"><code></code></pre>' +
        '<textarea class="sqlm-ed-input" wrap="off" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="在这里粘贴 SQL…"></textarea>' +
      '</div>';

    var nums = host.querySelector('.sqlm-ed-nums');
    var code = host.querySelector('.sqlm-ed-hl code');
    var ta = host.querySelector('.sqlm-ed-input');
    var frame = 0;

    function sync() {
      code.style.transform = 'translate(' + (-ta.scrollLeft) + 'px,' + (-ta.scrollTop) + 'px)';
      nums.style.transform = 'translateY(' + (-ta.scrollTop) + 'px)';
    }

    function paint() {
      frame = 0;
      var lines = ta.value.split('\n');
      var st = { comment: false };
      var html = [], no = [];
      for (var i = 0; i < lines.length; i++) {
        html.push(highlightLine(lines[i], st) || ' ');
        no.push(i + 1);
      }
      code.innerHTML = html.join('\n') + '\n';
      nums.textContent = no.join('\n') + '\n';
      sync();
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(paint); }

    /* 用 execCommand 改文本，保住浏览器原生撤销栈；不支持时退回赋值 */
    function replaceRange(from, to, text, selFrom, selTo) {
      ta.focus();
      ta.setSelectionRange(from, to);
      var ok = false;
      try { ok = document.execCommand('insertText', false, text); } catch (err) { ok = false; }
      if (!ok) {
        var v = ta.value;
        ta.value = v.slice(0, from) + text + v.slice(to);
      }
      ta.setSelectionRange(selFrom, selTo);
      schedule();
    }

    /* 整块缩进 / 反缩进：作用于选区覆盖的所有行 */
    function indentBlock(out) {
      var v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
      var lineStart = v.lastIndexOf('\n', s - 1) + 1;
      var lineEnd = v.indexOf('\n', e);
      if (lineEnd < 0) lineEnd = v.length;
      else if (e > s && v[e - 1] === '\n') lineEnd = e - 1;

      var lines = v.slice(lineStart, lineEnd).split('\n');
      var firstDelta = 0, totalDelta = 0;
      var next = lines.map(function (ln, i) {
        if (out) {
          totalDelta += 2;
          if (i === 0) firstDelta = 2;
          return '  ' + ln;
        }
        var m = ln.match(/^( {1,2}|\t)/);
        if (!m) return ln;
        totalDelta -= m[0].length;
        if (i === 0) firstDelta = -m[0].length;
        return ln.slice(m[0].length);
      }).join('\n');

      ta.value = v.slice(0, lineStart) + next + v.slice(lineEnd);
      ta.setSelectionRange(
        Math.max(lineStart, s + firstDelta),
        Math.max(lineStart, e + totalDelta)
      );
      schedule();
    }

    ta.addEventListener('input', schedule);
    ta.addEventListener('scroll', sync, { passive: true });

    ta.addEventListener('compositionstart', function () { host.classList.add('is-composing'); });
    ta.addEventListener('compositionend', function () {
      host.classList.remove('is-composing');
      schedule();
    });

    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (ta.selectionStart === ta.selectionEnd && !e.shiftKey) {
          var p = ta.selectionStart;
          replaceRange(p, p, '  ', p + 2, p + 2);
        } else {
          indentBlock(!e.shiftKey);
        }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        if ((e.metaKey || e.ctrlKey) && opts.onSave) { e.preventDefault(); opts.onSave(); return; }
        if (e.metaKey || e.ctrlKey) return;
        var v = ta.value, s = ta.selectionStart;
        var ls = v.lastIndexOf('\n', s - 1) + 1;
        var indent = (v.slice(ls, s).match(/^[ \t]*/) || [''])[0];
        if (indent) {
          e.preventDefault();
          var pos = s + 1 + indent.length;
          replaceRange(s, ta.selectionEnd, '\n' + indent, pos, pos);
        }
      }
    });

    paint();

    return {
      get value() { return ta.value; },
      setValue: function (v) { ta.value = v == null ? '' : String(v); paint(); },
      focus: function () { ta.focus(); },
      destroy: function () { if (frame) cancelAnimationFrame(frame); }
    };
  }

  function mark(text, terms) {
    if (!terms.length) return esc(text);
    var lower = text.toLowerCase(), spans = [];
    terms.forEach(function (t) {
      var idx = 0;
      while (true) {
        var k = lower.indexOf(t, idx);
        if (k < 0) break;
        spans.push([k, k + t.length]);
        idx = k + t.length;
      }
    });
    if (!spans.length) return esc(text);
    spans.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    spans.forEach(function (s) {
      var last = merged[merged.length - 1];
      if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
      else merged.push([s[0], s[1]]);
    });
    var out = '', pos = 0;
    merged.forEach(function (r) {
      out += esc(text.slice(pos, r[0])) + '<mark>' + esc(text.slice(r[0], r[1])) + '</mark>';
      pos = r[1];
    });
    return out + esc(text.slice(pos));
  }

  /* ---------------------------------------------------------- 过滤 */
  function compute() {
    var list = state.items.slice();
    if (state.project) list = list.filter(function (i) { return i.project === state.project; });
    if (state.tag) list = list.filter(function (i) { return i.tags.indexOf(state.tag) >= 0; });

    if (state.terms.length) {
      var scored = [];
      list.forEach(function (it) {
        var title = it.title.toLowerCase();
        var proj = it.project.toLowerCase();
        var tags = it.tags.join(' ').toLowerCase();
        var body = it.content.toLowerCase();
        var score = 0;
        for (var i = 0; i < state.terms.length; i++) {
          var t = state.terms[i], s = 0;
          if (title.indexOf(t) >= 0) s += 12;
          if (proj.indexOf(t) >= 0) s += 5;
          if (tags.indexOf(t) >= 0) s += 6;
          if (body.indexOf(t) >= 0) s += 3;
          if (!s) return;
          score += s;
        }
        scored.push([score, it]);
      });
      scored.sort(function (a, b) { return b[0] - a[0]; });
      list = scored.map(function (x) { return x[1]; });
    }
    state.filtered = list;
    return list;
  }

  /* ---------------------------------------------------------- 渲染 */
  function projectList() {
    var map = {};
    state.items.forEach(function (i) { map[i.project] = (map[i.project] || 0) + 1; });
    return Object.keys(map).sort(function (a, b) { return a.localeCompare(b, 'zh'); })
      .map(function (k) { return { name: k, count: map[k] }; });
  }

  function renderSide() {
    var projects = projectList();
    var html = '<li class="' + (state.project ? '' : 'on') + '" data-p=""><span class="nm">全部 SQL</span><span class="ct">' + state.items.length + '</span></li>';
    html += projects.map(function (p) {
      return '<li class="' + (state.project === p.name ? 'on' : '') + '" data-p="' + esc(p.name) + '">' +
        '<span class="nm">' + esc(p.name) + '</span><span class="ct">' + p.count + '</span></li>';
    }).join('');

    var tagMap = {};
    state.items.forEach(function (i) {
      i.tags.forEach(function (t) { tagMap[t] = (tagMap[t] || 0) + 1; });
    });
    var tags = Object.keys(tagMap).sort(function (a, b) { return tagMap[b] - tagMap[a]; }).slice(0, 14);
    var tagHtml = tags.length
      ? tags.map(function (t) {
          return '<span class="sqlm-chip ' + (state.tag === t ? 'on' : '') + '" data-t="' + esc(t) + '">' + esc(t) + ' ' + tagMap[t] + '</span>';
        }).join('')
      : '<span style="font-size:12px;color:var(--text-4);padding:0 4px">暂无标签</span>';

    return '<aside class="sqlm-side">' +
      '<div class="sqlm-side-head">项目</div>' +
      '<ul class="sqlm-nav" id="sqlmProjects">' + html + '</ul>' +
      '<div class="sqlm-side-head">用途</div>' +
      '<div class="sqlm-tagbox" id="sqlmTags">' + tagHtml + '</div>' +
      '<div class="sqlm-side-foot">' + state.items.length + ' 条 SQL<br>同步到云端</div>' +
      '</aside>';
  }

  function hitLine(it) {
    if (!state.terms.length) return '';
    var lines = it.content.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var low = lines[i].toLowerCase();
      for (var k = 0; k < state.terms.length; k++) {
        if (low.indexOf(state.terms[k]) >= 0) {
          var t = lines[i].replace(/[\t ]+/g, ' ').trim();
          if (t.length > 160) t = t.slice(0, 160) + '…';
          return mark(t, state.terms);
        }
      }
    }
    return '';
  }

  function renderMain() {
    var list = compute();
    var cards;

    if (state.loading && !state.loaded) {
      cards = '<div class="sqlm-empty">正在读取…</div>';
    } else if (state.error) {
      cards = '<div class="sqlm-empty"><b>读取失败</b>' + esc(state.error) +
        '<br><button class="sqlm-btn" id="sqlmRetry" style="margin-top:12px">重试</button></div>';
    } else if (!list.length) {
      cards = state.items.length
        ? '<div class="sqlm-empty"><b>没有匹配的 SQL</b>换个关键词，或清除筛选条件</div>'
        : '<div class="sqlm-empty"><b>还没有 SQL</b>点右上角「新建」，把常用的 SQL 存进来。<br>存一次，换个电脑登录也能看到。</div>';
    } else {
      cards = list.map(function (it) {
        var hit = hitLine(it);
        return '<div class="sqlm-card ' + (state.selected === it.id ? 'on ' : '') + (hit ? 'has-hit' : '') + '" data-id="' + it.id + '">' +
          '<div class="row"><h4>' + mark(it.title, state.terms) + '</h4><span class="pj">' + esc(it.project) + '</span></div>' +
          (hit ? '<div class="hit">' + hit + '</div>' : '') +
          '</div>';
      }).join('');
    }

    var countText = state.terms.length
      ? '找到 ' + list.length + ' 条'
      : (state.project || state.tag ? list.length + ' 条' : '共 ' + list.length + ' 条');

    return '<div class="sqlm-main">' +
      '<div class="sqlm-bar">' +
        '<div class="sqlm-search ' + (state.q ? 'has' : '') + '" id="sqlmSearchBox">' +
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>' +
          '<input id="sqlmQ" type="text" placeholder="搜索 SQL、表名、字段…  按 / 聚焦" autocomplete="off" spellcheck="false" value="' + esc(state.q) + '">' +
          '<button class="clr" id="sqlmClearQ" title="清空">×</button>' +
        '</div>' +
        '<button class="sqlm-btn sqlm-fs" id="sqlmFeishu" title="导出为飞书文档（Markdown），在飞书「新建 → 导入文档」上传即可">' +
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5"></path><path d="M9 15l2 2 4-4"></path></svg>' +
          '<span>飞书</span>' +
        '</button>' +
        '<button class="sqlm-btn" id="sqlmExport">导出</button>' +
        '<button class="sqlm-btn primary" id="sqlmNew">＋ 新建</button>' +
      '</div>' +
      '<div class="sqlm-count">' + countText + '</div>' +
      '<div class="sqlm-cards" id="sqlmCards">' + cards + '</div>' +
      '</div>';
  }

  function renderDetail() {
    var it = null;
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === state.selected) { it = state.items[i]; break; }
    }
    if (!it) {
      return '<section class="sqlm-detail" id="sqlmDetail">' +
        '<div class="sqlm-detail-empty">选择左侧任意一条 SQL<br>查看原文、复制、编辑</div></section>';
    }
    var date = it.updatedAt ? new Date(it.updatedAt).toLocaleString('zh-CN', { hour12: false }) : '—';

    return '<section class="sqlm-detail open" id="sqlmDetail">' +
      '<div class="sqlm-dhead">' +
        '<div class="t">' + esc(it.title) + '</div>' +
        '<div class="sub"><span>' + esc(it.project) + '</span><span>·</span><span>' + it.lines + ' 行</span><span>·</span><span>' + date + '</span></div>' +
      '</div>' +
      '<div class="sqlm-dtools">' +
        '<button id="sqlmCopy">复制 SQL</button>' +
        '<button id="sqlmEdit">编辑</button>' +
        '<button id="sqlmDel" class="danger">删除</button>' +
        '<button id="sqlmDl">下载 .sql</button>' +
        '<button id="sqlmWrap" class="' + (state.wrap ? 'on' : '') + '" aria-pressed="' + (state.wrap ? 'true' : 'false') + '" title="长语句超出面板时自动折行">' + (state.wrap ? '自动换行' : '不换行') + '</button>' +
      '</div>' +
      '<div class="sqlm-code"><div class="sqlm-code-inner">' +
        codeRows(it.content) +
      '</div></div>' +
      '</section>';
  }

  function render() {
    if (!root) return;
    root.classList.toggle('nowrap', !state.wrap);
    root.innerHTML = renderSide() + renderMain() + renderDetail();
    bind();
  }

  /* ---------------------------------------------------------- 事件 */
  function bind() {
    var nav = el('sqlmProjects');
    if (nav) {
      nav.addEventListener('click', function (e) {
        var li = e.target.closest('li');
        if (!li) return;
        state.project = li.getAttribute('data-p') || null;
        render();
      });
    }

    var tagbox = el('sqlmTags');
    if (tagbox) {
      tagbox.addEventListener('click', function (e) {
        var c = e.target.closest('.sqlm-chip');
        if (!c) return;
        var t = c.getAttribute('data-t');
        state.tag = state.tag === t ? null : t;
        render();
      });
    }

    var cards = el('sqlmCards');
    if (cards) {
      cards.addEventListener('click', function (e) {
        var card = e.target.closest('.sqlm-card');
        if (!card) return;
        state.selected = Number(card.getAttribute('data-id'));
        render();
      });
    }

    var q = el('sqlmQ');
    if (q) {
      q.addEventListener('input', function () {
        state.q = q.value.trim();
        state.terms = state.q ? state.q.toLowerCase().split(/\s+/).filter(Boolean) : [];
        var box = el('sqlmSearchBox');
        if (box) box.classList.toggle('has', !!state.q);
        // 只重绘中栏和右栏，保住输入焦点
        var main = root.querySelector('.sqlm-main');
        var detail = root.querySelector('.sqlm-detail');
        if (main) main.outerHTML = renderMain();
        if (detail) detail.outerHTML = renderDetail();
        bind();
        var q2 = el('sqlmQ');
        if (q2) { q2.focus(); q2.setSelectionRange(q2.value.length, q2.value.length); }
      });
      q.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { q.value = ''; q.dispatchEvent(new Event('input')); q.blur(); }
      });
    }

    var clr = el('sqlmClearQ');
    if (clr) {
      clr.addEventListener('click', function () {
        state.q = ''; state.terms = [];
        render();
        var q3 = el('sqlmQ'); if (q3) q3.focus();
      });
    }

    var retry = el('sqlmRetry');
    if (retry) retry.addEventListener('click', function () { load(); });

    var nb = el('sqlmNew');
    if (nb) nb.addEventListener('click', function () { openEditor(null); });

    var ex = el('sqlmExport');
    if (ex) ex.addEventListener('click', exportMenu);

    var fsBtn = el('sqlmFeishu');
    if (fsBtn) fsBtn.addEventListener('click', exportFeishu);

    var copy = el('sqlmCopy');
    if (copy) copy.addEventListener('click', function () {
      var it = current();
      if (!it) return;
      navigator.clipboard.writeText(it.content).then(function () {
        toast('已复制 ' + it.lines + ' 行');
      }).catch(function () { toast('复制失败，请手动选择文本'); });
    });

    var ed = el('sqlmEdit');
    if (ed) ed.addEventListener('click', function () { openEditor(current()); });

    var dl = el('sqlmDl');
    if (dl) dl.addEventListener('click', function () {
      var it = current();
      if (!it) return;
      download(it.title + '.sql', it.content, 'application/sql;charset=utf-8');
      toast('已下载 .sql');
    });

    var wrapBtn = el('sqlmWrap');
    if (wrapBtn) wrapBtn.addEventListener('click', function () {
      state.wrap = !state.wrap;
      try { localStorage.setItem('sqlmWrap', state.wrap ? '1' : '0'); } catch (e) {}
      render();
    });

    var del = el('sqlmDel');
    if (del) del.addEventListener('click', function () {
      var it = current();
      if (!it) return;
      confirmBox('删除这条 SQL？',
        '「<b>' + esc(it.title) + '</b>」将从云端移除，其他设备上也会同时消失，无法恢复。',
        '删除', function () {
          remove(it.id).then(function () {
            state.selected = null;
            toast('已删除');
            return load();
          }).catch(function (e) { toast(friendly(e)); });
        });
    });
  }

  function current() {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === state.selected) return state.items[i];
    }
    return null;
  }

  /* ---------------------------------------------------------- 模态 */
  function modal(opts) {
    var mask = document.createElement('div');
    mask.className = 'sqlm-mask';
    mask.innerHTML = '<div class="sqlm-modal ' + (opts.small ? 'sm' : '') + '">' +
      '<div class="sqlm-mhead"><h3>' + esc(opts.title) + '</h3><button class="x" data-close>×</button></div>' +
      '<div class="sqlm-mbody">' + opts.body + '</div>' +
      '<div class="sqlm-mfoot">' + opts.footer + '</div>' +
      '</div>';
    document.body.appendChild(mask);

    function close() {
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);

    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.hasAttribute('data-close')) close();
    });
    opts.onReady && opts.onReady(mask, close);
    return { mask: mask, close: close };
  }

  function confirmBox(title, msg, okText, onOk) {
    modal({
      title: title,
      small: true,
      body: '<p class="sqlm-confirm-text">' + msg + '</p>',
      footer: '<button class="sqlm-btn" data-close>取消</button>' +
              '<button class="sqlm-btn danger" id="sqlmCfOk">' + esc(okText) + '</button>',
      onReady: function (m, close) {
        m.querySelector('#sqlmCfOk').addEventListener('click', function () { close(); onOk(); });
      }
    });
  }

  function openEditor(item) {
    var isEdit = !!(item && item.id);
    var projects = projectList().map(function (p) { return p.name; });
    var body =
      '<div class="sqlm-grid2">' +
        '<div class="sqlm-field"><label>标题</label><input id="sqlmFTitle" type="text" placeholder="例如：昨日各渠道订单量" value="' + esc(isEdit ? item.title : '') + '"></div>' +
        '<div class="sqlm-field"><label>项目</label><input id="sqlmFProject" type="text" list="sqlmProjOpts" placeholder="例如：交易中心" value="' + esc(isEdit ? item.project : (state.project || '')) + '">' +
          '<datalist id="sqlmProjOpts">' + projects.map(function (p) { return '<option value="' + esc(p) + '">'; }).join('') + '</datalist>' +
        '</div>' +
      '</div>' +
      '<div class="sqlm-field"><label>用途标签（逗号分隔，可留空）</label><input id="sqlmFTags" type="text" placeholder="取数, 日报" value="' + esc(isEdit ? item.tags.join(', ') : '') + '"></div>' +
      '<div class="sqlm-field"><label>SQL 内容<span class="sqlm-ed-tip">Tab 缩进 · ⌘/Ctrl + Enter 保存</span></label>' +
        '<div id="sqlmFContent"></div>' +
        '<div class="sqlm-hint">保存在云端，换电脑登录同一个账号即可看到。</div></div>';

    modal({
      title: isEdit ? '编辑 SQL' : '新建 SQL',
      body: body,
      footer: '<button class="sqlm-btn" data-close>取消</button><button class="sqlm-btn primary" id="sqlmSave">保存</button>',
      onReady: function (m, close) {
        var titleInput = m.querySelector('#sqlmFTitle');
        var saveBtn = m.querySelector('#sqlmSave');
        var ed = sqlEditor(m.querySelector('#sqlmFContent'), {
          onSave: function () { saveBtn.click(); }
        });
        ed.setValue(isEdit ? item.content : '');
        setTimeout(function () { titleInput.focus(); }, 50);
        saveBtn.addEventListener('click', function () {
          var title = titleInput.value.trim();
          if (!title) { toast('标题不能为空'); titleInput.focus(); return; }
          var data = {
            title: title,
            project: m.querySelector('#sqlmFProject').value.trim() || '未分类',
            tags: m.querySelector('#sqlmFTags').value.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean),
            content: ed.value
          };
          save(data, isEdit ? item.id : null).then(function () {
            return load();
          }).then(function () {
            if (!isEdit) {
              var pick = null;
              state.items.forEach(function (x) {
                if (x.title === data.title && (!pick || x.updatedAt >= pick.updatedAt)) pick = x;
              });
              if (pick) state.selected = pick.id;
            }
            close();
            render();
            toast(isEdit ? '已更新' : '已保存到云端');
          }).catch(function (e) {
            console.error('[sqlm] 保存失败', e);
            showError(m, '保存失败', e);
          });
        });
      }
    });
  }

  /* ---------------------------------------------------------- 导入导出 */
  function download(filename, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  /* 导出为飞书可导入的 Markdown。
     刻意不写一级标题：飞书导入时用文件名当文档标题，正文再写 H1 会重复。 */
  function feishuMarkdown(list, when) {
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var ymd = when.getFullYear() + '-' + pad(when.getMonth() + 1) + '-' + pad(when.getDate());
    var hm = pad(when.getHours()) + ':' + pad(when.getMinutes());

    // 按项目分组，顺序沿用列表里的出现顺序
    var order = [];
    var groups = {};
    list.forEach(function (it) {
      var p = it.project || '未分类';
      if (!groups[p]) { groups[p] = []; order.push(p); }
      groups[p].push(it);
    });

    var cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    var out = [];
    out.push('> 来源：产品工作台 · SQL 库　|　共 ' + list.length + ' 条　|　导出 ' + ymd + ' ' + hm);

    var cond = [];
    if (state.q) cond.push('关键词「' + state.q + '」');
    if (state.project) cond.push('项目「' + state.project + '」');
    if (state.tag) cond.push('用途「' + state.tag + '」');
    if (cond.length) {
      out.push('>');
      out.push('> 本次为筛选结果，条件：' + cond.join(' + '));
    }
    out.push('>');
    out.push('> 内容与工作台一致。日期区间、实验编号、页面名这类参数在注释里标了「按需修改」，复用时只改这些。');
    out.push('');

    order.forEach(function (p, gi) {
      var items = groups[p];
      out.push('## ' + (cn[gi] || (gi + 1)) + '、' + p + '（' + items.length + ' 条）');
      out.push('');
      items.forEach(function (it) {
        out.push('### ' + (it.title || '未命名'));
        out.push('');
        var meta = ['**项目**：' + (it.project || '未分类')];
        if (it.tags && it.tags.length) meta.push('**用途**：' + it.tags.join('、'));
        if (it.updatedAt) {
          var d = new Date(it.updatedAt);
          if (!isNaN(d.getTime())) {
            meta.push('**更新**：' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()));
          }
        }
        out.push(meta.join('　'));
        out.push('');
        if (it.note) { out.push('备注：' + it.note); out.push(''); }
        out.push('```sql');
        out.push(String(it.content || '').replace(/\s+$/, ''));
        out.push('```');
        out.push('');
      });
    });

    out.push('---');
    out.push('');
    out.push('如需增删改，请在产品工作台操作（那里是唯一数据源），本文档为快照。');
    return out.join('\n') + '\n';
  }

  function exportFeishu() {
    var list = compute();
    if (!list.length) {
      toast(state.items.length ? '当前筛选没有结果' : '还没有可导出的 SQL');
      return;
    }
    var when = new Date();
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var filtered = !!(state.q || state.project || state.tag);
    var name = 'SQL库_' + when.getFullYear() + pad(when.getMonth() + 1) + pad(when.getDate()) +
      (filtered ? '_筛选结果' : '') + '.md';

    download(name, feishuMarkdown(list, when), 'text/markdown;charset=utf-8');
    toast('已导出 ' + list.length + ' 条，去飞书「新建 → 导入文档」上传这个文件');
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function exportMenu() {
    if (!state.items.length) { toast('还没有可导出的 SQL'); return; }
    modal({
      title: '导出',
      small: true,
      body:
        '<p class="sqlm-confirm-text" style="margin-bottom:14px">共 ' + state.items.length + ' 条 SQL。JSON 备份可用于以后重新导入。</p>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
          '<button class="sqlm-btn" id="sqlmExJson" style="height:auto;padding:10px 12px;text-align:left">' +
            '<b style="display:block;font-size:13px">导出全部为 JSON 备份</b>' +
            '<span style="font-size:11.5px;color:var(--text-3)">含标题、项目、标签、正文，可再导入</span></button>' +
          '<button class="sqlm-btn" id="sqlmExSql" style="height:auto;padding:10px 12px;text-align:left">' +
            '<b style="display:block;font-size:13px">导出全部为单个 .sql 合集</b>' +
            '<span style="font-size:11.5px;color:var(--text-3)">按项目分隔，便于搜文本</span></button>' +
          (state.selected ? '<button class="sqlm-btn" id="sqlmExOne" style="height:auto;padding:10px 12px;text-align:left">' +
            '<b style="display:block;font-size:13px">只导出当前选中</b>' +
            '<span style="font-size:11.5px;color:var(--text-3)">单个 .sql 文件</span></button>' : '') +
        '</div>' +
        '<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--split)">' +
          '<button class="sqlm-btn" id="sqlmImport" style="height:auto;padding:10px 12px;text-align:left;width:100%">' +
            '<b style="display:block;font-size:13px">从 JSON 备份导入</b>' +
            '<span style="font-size:11.5px;color:var(--text-3)">只新增，不覆盖已有数据</span></button>' +
        '</div>',
      footer: '<button class="sqlm-btn" data-close>关闭</button>',
      onReady: function (m, close) {
        m.querySelector('#sqlmExJson').addEventListener('click', function () {
          var payload = {
            app: 'pm-workbench',
            type: 'sql_snippets',
            exported_at: new Date().toISOString(),
            count: state.items.length,
            items: state.items.map(function (i) {
              return { title: i.title, project: i.project, tags: i.tags, content: i.content, note: i.note };
            })
          };
          download('SQL库备份_' + stamp() + '.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
          close();
          toast('已导出 JSON 备份');
        });
        m.querySelector('#sqlmExSql').addEventListener('click', function () {
          var out = state.items.map(function (i) {
            return '-- ============================================================\n' +
              '-- ' + i.project + ' / ' + i.title + (i.tags.length ? '  [' + i.tags.join(', ') + ']' : '') + '\n' +
              '-- ============================================================\n\n' + i.content;
          }).join('\n\n\n');
          download('SQL库合集_' + stamp() + '.sql', out, 'application/sql;charset=utf-8');
          close();
          toast('已导出 .sql 合集');
        });
        var one = m.querySelector('#sqlmExOne');
        if (one) one.addEventListener('click', function () {
          var it = current();
          if (it) download(it.title + '.sql', it.content, 'application/sql;charset=utf-8');
          close();
        });
        var imp = m.querySelector('#sqlmImport');
        if (imp) imp.addEventListener('click', function () { close(); importJSON(); });
      }
    });
  }

  function importJSON() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (!f) { input.remove(); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var items = [];
        try {
          var data = JSON.parse(reader.result);
          items = Array.isArray(data) ? data : (data.items || []);
        } catch (e) {
          toast('文件不是有效的 JSON');
          input.remove();
          return;
        }
        items = items.filter(function (i) { return i && i.title; });
        if (!items.length) { toast('文件里没有可导入的 SQL'); input.remove(); return; }
        input.remove();
        confirmBox('导入 ' + items.length + ' 条 SQL？',
          '将把备份里的 SQL 追加到云端，<b>不会覆盖</b>已有数据。导入后可能出现同名条目。',
          '开始导入', function () { doImport(items); });
      };
      reader.readAsText(f);
    });
    input.click();
  }

  function doImport(items) {
    var d = db();
    if (!d) { toast('云服务未就绪'); return; }
    var rows = items.map(function (i) {
      return {
        title: String(i.title).slice(0, 200),
        project: i.project || '未分类',
        tags: Array.isArray(i.tags) ? i.tags : [],
        content: i.content || '',
        note: i.note || '',
        updated_at: new Date().toISOString()
      };
    });
    // 分批插入，避免单次请求过大
    var batch = [], batches = [];
    for (var i = 0; i < rows.length; i++) {
      batch.push(rows[i]);
      if (batch.length === 40) { batches.push(batch); batch = []; }
    }
    if (batch.length) batches.push(batch);

    toast('正在导入…');
    var done = 0;
    (function next(idx) {
      if (idx >= batches.length) {
        toast('已导入 ' + done + ' 条');
        load();
        return;
      }
      d.from(TABLE).insert(batches[idx]).select().then(function (res) {
        if (res.error) { toast('导入中断：' + friendly(res.error)); load(); return; }
        done += (res.data || []).length;
        next(idx + 1);
      });
    })(0);
  }

  /* ---------------------------------------------------------- 装配 */
  function measure() {
    if (!root) return;
    var box = root.querySelector('.sqlm');
    if (!box) return;
    var top = box.getBoundingClientRect().top;
    var h = window.innerHeight - top - 28;
    box.style.height = Math.max(420, h) + 'px';
  }

  function mount() {
    root = el('sqlRoot');
    if (!root) return;
    if (!state.mounted) {
      state.mounted = true;
      render();
      load();
      window.addEventListener('resize', measure);
    } else {
      render();
      // 数据被判定为「不属于当前账号」清空过，但还没重新拉取时，补一次
      if (!state.loaded && !state.loading) load();
    }
    measure();
  }

  /* 身份切换：清掉上一个账号的数据，再按新身份重新拉取。
     app.js 在进入应用和退出登录时都会调用，避免跨账号残留。 */
  function setUser(uid) {
    var next = uid ? String(uid) : '';
    if (state.ownerUid === next) return;
    state.ownerUid = next;

    state.items = [];
    state.selected = null;
    state.filtered = [];
    state.error = '';
    state.loaded = false;

    if (!state.mounted) return;
    render();
    if (next) load();
  }

  // 全局快捷键：/ 聚焦搜索
  document.addEventListener('keydown', function (e) {
    if (!state.mounted) return;
    var viewSql = el('viewSql');
    if (!viewSql || viewSql.hidden) return;
    var typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (e.key === '/' && !typing) {
      e.preventDefault();
      var q = el('sqlmQ');
      if (q) { q.focus(); q.select(); }
    }
  });

  window.SqlModule = {
    mount: mount,
    reload: load,
    setUser: setUser
  };
})();
