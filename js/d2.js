/* RelaGrid <-> D2 (https://d2lang.com) converter.
 *
 * toD2(model)  : モデル -> D2テキスト。ゾーンは入れ子の図形、ノートは破線でつないだ図形になる。
 *                マス目の位置・アイコン等は「# rg:」コメントに残すので、relagrid -> D2 -> relagrid で元に戻る。
 * parseD2(text): D2テキスト -> モデル。D2の基本記法（図形・接続・入れ子・shape・style）だけを読み、
 *                位置が分からないものは階層レイアウトで自動配置する。対応外の記法は warnings に出す。
 */
(function (global) {
  'use strict';

  var RG = global.RelaGrid;
  var M = RG.model;

  var RESERVED = ['label', 'shape', 'style', 'icon', 'near', 'direction', 'width', 'height', 'link', 'tooltip',
    'class', 'classes', 'vars', 'layers', 'scenarios', 'steps', 'constraint', 'top', 'left', 'opacity',
    'source-arrowhead', 'target-arrowhead', 'grid-rows', 'grid-columns', 'grid-gap', 'vertical-gap',
    'horizontal-gap', 'explanation', 'fill', 'stroke', 'font-size', 'font-color', 'font', 'animated',
    'bold', 'italic', 'underline', 'text-transform', 'double-border', 'shadow', '3d', 'multiple', 'filled',
    'stroke-width', 'stroke-dash', 'border-radius'];

  var ICON_TO_SHAPE = { user: 'person', users: 'person', database: 'cylinder', disk: 'cylinder', cloud: 'cloud',
    queue: 'queue', file: 'document', folder: 'package' };
  var SHAPE_TO_ICON = { person: 'user', cylinder: 'database', cloud: 'cloud', queue: 'queue', document: 'file',
    page: 'file', 'package': 'folder', stored_data: 'disk' };

  var HUES = { red: 0, orange: 21, yellow: 40, green: 142, teal: 175, blue: 221, purple: 262, pink: 330 };
  var CSS_COLORS = { red: '#ff0000', green: '#008000', blue: '#0000ff', orange: '#ffa500', purple: '#800080',
    teal: '#008080', pink: '#ffc0cb', yellow: '#ffff00', gray: '#808080', grey: '#808080', black: '#000000',
    white: '#ffffff', navy: '#000080', crimson: '#dc143c', cyan: '#00ffff', magenta: '#ff00ff', brown: '#a52a2a',
    gold: '#ffd700', lightblue: '#add8e6', lightgreen: '#90ee90', lightgray: '#d3d3d3', skyblue: '#87ceeb' };

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  // ---------- colors ----------
  function hexToRgb(hex) {
    var h = String(hex).trim().replace(/^#/, '');
    if (h.length === 3) h = h.replace(/./g, '$&$&');
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function rgbToHex(c) {
    return '#' + c.map(function (v) { var s = Math.round(v).toString(16); return s.length < 2 ? '0' + s : s; }).join('');
  }

  function mix(a, b, t) {   // aをt、bを(1-t)の割合で混ぜる
    return [0, 1, 2].map(function (i) { return a[i] * t + b[i] * (1 - t); });
  }

  function rgbToHue(c) {
    var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (!d) return 0;
    var h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  }

  // D2の色指定（名前・#hex）をrelagridのパレット名に寄せる。灰色・白・黒は slate。
  function toPaletteName(value) {
    if (!value) return null;
    var v = String(value).trim().toLowerCase();
    if (RG.colorNames.indexOf(v) !== -1) return v;
    for (var t = 0; t < 2; t++) {   // パレットの線の色と完全に一致するなら、その名前（slate などの青灰色を含む）
      for (var ci = 0; ci < RG.colorNames.length; ci++) {
        if (RG.getColor(t ? 'dark' : 'light', RG.colorNames[ci]).stroke === v) return RG.colorNames[ci];
      }
    }
    var rgb = hexToRgb(has(CSS_COLORS, v) ? CSS_COLORS[v] : v);
    if (!rgb) return null;
    if (Math.max.apply(null, rgb) - Math.min.apply(null, rgb) < 12) return 'slate';
    var hue = rgbToHue(rgb), best = 'slate', bestDist = 1e9;
    Object.keys(HUES).forEach(function (name) {
      var d = Math.abs(hue - HUES[name]);
      d = Math.min(d, 360 - d);
      if (d < bestDist) { bestDist = d; best = name; }
    });
    return best;
  }

  // ---------- export: model -> D2 ----------
  function qstr(s) {
    return '"' + String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$')
      .replace(/\r?\n/g, '\\n') + '"';
  }

  function qkey(k) {
    return /^[A-Za-z][A-Za-z0-9_]*$/.test(k) && RESERVED.indexOf(k.toLowerCase()) === -1 ? k : qstr(k);
  }

  function rangeContains(a, b) {
    return a.c1 <= b.c1 && a.r1 <= b.r1 && a.c2 >= b.c2 && a.r2 >= b.r2;
  }

  function area(r) { return (r.c2 - r.c1 + 1) * (r.r2 - r.r1 + 1); }

  function toD2(model) {
    var theme = model.theme === 'dark' ? 'dark' : 'light';
    var base = RG.getThemeBase(theme);
    var bgRgb = hexToRgb(base.bg);
    var out = [];
    var meta0 = ['grid=' + model.grid.cols + 'x' + model.grid.rows];
    if (theme === 'dark') meta0.push('theme=dark');
    if (model.textScale && model.textScale !== 1) meta0.push('textscale=' + model.textScale);
    if (model.source) meta0.push('source=' + encodeURIComponent(model.source));
    out.push('# RelaGrid から書き出した D2。「# rg:」の行は、RelaGrid で読み戻すための位置情報なので消してもよい');
    out.push('# rg: ' + meta0.join(' '));
    out.push('direction: ' + (model.grid.cols > model.grid.rows ? 'right' : 'down'));
    if (theme === 'dark') {
      out.push('style.fill: ' + qstr(base.bg));
    }

    var used = {};   // 大文字小文字を区別しない（D2は区別しない）キーの重複防止
    function uniqueKey(want) {
      var k = want, n = 2;
      while (used[k.toLowerCase()]) k = want + '_' + n++;
      used[k.toLowerCase()] = true;
      return k;
    }
    var nodeKey = {};
    (model.nodes || []).forEach(function (n) { nodeKey[n.id] = uniqueKey(n.id); });
    var zones = (model.zones || []).map(function (z, i) {
      return { z: z, key: uniqueKey('zone' + (i + 1)), idx: i, children: [], nodes: [], parent: null };
    });

    // ゾーンの親子（範囲が完全に含まれる最小のゾーンが親）と、ノードの所属（セルを含む最小のゾーン）
    zones.forEach(function (b) {
      var best = null;
      zones.forEach(function (a) {
        if (a === b || !rangeContains(a.z.range, b.z.range)) return;
        if (area(a.z.range) === area(b.z.range) && a.idx > b.idx) return;
        if (!best || area(a.z.range) < area(best.z.range) || (area(a.z.range) === area(best.z.range) && a.idx > best.idx)) best = a;
      });
      b.parent = best;
      if (best) best.children.push(b);
    });
    var rootNodes = [], owner = {};
    (model.nodes || []).forEach(function (n) {
      var cell = { c1: n.col, r1: n.row, c2: n.col, r2: n.row }, best = null;
      zones.forEach(function (a) {
        if (!rangeContains(a.z.range, cell)) return;
        if (!best || area(a.z.range) < area(best.z.range) || (area(a.z.range) === area(best.z.range) && a.idx > best.idx)) best = a;
      });
      owner[n.id] = best;
      if (best) best.nodes.push(n); else rootNodes.push(n);
    });
    var rootZones = zones.filter(function (a) { return !a.parent; });

    function pathOf(id) {
      var parts = [], z = owner[id];
      while (z) { parts.unshift(z.key); z = z.parent; }
      parts.push(nodeKey[id]);
      return parts.map(qkey).join('.');
    }

    function strokeHex(name) { return RG.getColor(theme, name).stroke; }

    function emitNode(n, ind) {
      var meta = ['pos=' + M.formatGridRef(n.col, n.row), 'icon=' + n.icon];
      if (n.size !== 1) meta.push('size=' + n.size);
      out.push(ind + '# rg: ' + meta.join(' '));
      out.push(ind + qkey(nodeKey[n.id]) + ': ' + qstr(n.label) + ' {');
      if (ICON_TO_SHAPE[n.icon]) out.push(ind + '  shape: ' + ICON_TO_SHAPE[n.icon]);
      out.push(ind + '  style.stroke: ' + qstr(strokeHex(n.color)));
      out.push(ind + '  style.fill: ' + qstr(base.nodeFill));
      if (theme === 'dark') out.push(ind + '  style.font-color: ' + qstr(base.text));
      out.push(ind + '}');
    }

    function emitZone(zn, ind) {
      var c = RG.getColor(theme, zn.z.color);
      var fill = rgbToHex(mix(hexToRgb(c.stroke), bgRgb, 0.14));
      out.push(ind + '# rg: zone=' + M.formatRange(zn.z.range));
      out.push(ind + qkey(zn.key) + ': ' + (zn.z.label ? qstr(zn.z.label) : '""') + ' {');
      out.push(ind + '  style.stroke: ' + qstr(c.stroke));
      out.push(ind + '  style.fill: ' + qstr(fill));
      if (theme === 'dark') out.push(ind + '  style.font-color: ' + qstr(base.text));
      zn.children.forEach(function (ch) { emitZone(ch, ind + '  '); });
      zn.nodes.forEach(function (n) { emitNode(n, ind + '  '); });
      out.push(ind + '}');
    }

    if (model.title) {
      out.push('');
      out.push('title: ' + qstr(model.title) + ' {');
      out.push('  shape: text');
      out.push('  near: top-center');
      out.push('  style.font-size: 28');
      if (theme === 'dark') out.push('  style.font-color: ' + qstr(base.text));
      out.push('}');
    }
    if (model.source) {
      out.push('');
      out.push('source: ' + qstr(model.source) + ' {');
      out.push('  shape: text');
      out.push('  near: bottom-right');
      out.push('  style.font-size: 12');
      if (theme === 'dark') out.push('  style.font-color: ' + qstr(base.subtleText));
      out.push('}');
    }

    if (zones.length || (model.nodes && model.nodes.length)) out.push('');
    rootZones.forEach(function (zn) { emitZone(zn, ''); });
    rootNodes.forEach(function (n) { emitNode(n, ''); });

    var ids = {};
    (model.nodes || []).forEach(function (n) { ids[n.id] = true; });
    var edges = (model.edges || []).filter(function (e) { return ids[e.from] && ids[e.to]; });
    if (edges.length) {
      out.push('');
      edges.forEach(function (e) {
        var op = e.op === '<-' ? '<-' : e.op === '<->' ? '<->' : e.op === '--' ? '--' : '->';
        out.push(pathOf(e.from) + ' ' + op + ' ' + pathOf(e.to) + ': ' + qstr(e.label) + ' {');
        out.push('  style.stroke: ' + qstr(strokeHex(e.color)));
        if (e.style === 'dashed') out.push('  style.stroke-dash: 5');
        if (e.width && e.width !== 1) out.push('  style.stroke-width: ' + e.width);
        if (theme === 'dark') out.push('  style.font-color: ' + qstr(base.text));
        out.push('}');
      });
    }

    var notes = (model.notes || []).filter(function (n) { return ids[n.target]; });
    if (notes.length) {
      out.push('');
      notes.forEach(function (n, i) {
        var key = uniqueKey('note' + (i + 1));
        out.push('# rg: note=' + nodeKey[n.target] + ' pos=' + n.pos);
        out.push(qkey(key) + ': ' + qstr(n.text) + ' {');
        out.push('  shape: page');
        out.push('  style.stroke: ' + qstr(base.subtleText));
        out.push('  style.fill: ' + qstr(base.nodeFill));
        if (theme === 'dark') out.push('  style.font-color: ' + qstr(base.text));
        out.push('}');
        out.push(pathOf(n.target) + ' -- ' + qkey(key) + ' {');
        out.push('  style.stroke: ' + qstr(base.subtleText));
        out.push('  style.stroke-dash: 3');
        out.push('}');
      });
    }

    return out.join('\n') + '\n';
  }

  // ---------- import: D2 -> model ----------
  function Scanner(text) { this.s = text.replace(/\r\n?/g, '\n'); this.i = 0; }
  Scanner.prototype.peek = function (n) { return this.s.substr(this.i, n || 1); };
  Scanner.prototype.eof = function () { return this.i >= this.s.length; };
  Scanner.prototype.line = function () {
    var n = 1;
    for (var k = 0; k < this.i && k < this.s.length; k++) if (this.s[k] === '\n') n++;
    return n;
  };
  Scanner.prototype.skipInline = function () {
    while (this.i < this.s.length && (this.s[this.i] === ' ' || this.s[this.i] === '\t')) this.i++;
  };

  var OPS = ['<->', '->', '<-', '--'];
  function opAt(sc) {
    for (var k = 0; k < OPS.length; k++) if (sc.s.substr(sc.i, OPS[k].length) === OPS[k]) return OPS[k];
    return null;
  }

  function readQuoted(sc) {
    var q = sc.s[sc.i++], out = '';
    while (sc.i < sc.s.length && sc.s[sc.i] !== q) {
      var c = sc.s[sc.i++];
      if (c === '\\' && sc.i < sc.s.length) {
        var e = sc.s[sc.i++];
        out += e === 'n' ? '\n' : e === 't' ? '\t' : e;
      } else out += c;
    }
    if (sc.i >= sc.s.length) throw new Error('引用符が閉じていません');
    sc.i++;
    return out;
  }

  // 1つのキー要素（ドットで区切られた1区間）
  function readKeyPart(sc) {
    sc.skipInline();
    var c = sc.s[sc.i];
    if (c === '"' || c === "'") return { text: readQuoted(sc), quoted: true };
    var start = sc.i;
    while (sc.i < sc.s.length) {
      var ch = sc.s[sc.i];
      if ('\n;:{}.#|'.indexOf(ch) !== -1 || opAt(sc)) break;
      sc.i++;
    }
    var text = sc.s.slice(start, sc.i).trim();
    if (!text) throw new Error('キー名がありません');
    return { text: text, quoted: false };
  }

  function readKeyPath(sc) {
    var parts = [readKeyPart(sc)];
    sc.skipInline();
    while (sc.s[sc.i] === '.') { sc.i++; parts.push(readKeyPart(sc)); sc.skipInline(); }
    return parts;
  }

  function readValue(sc) {
    sc.skipInline();
    var c = sc.s[sc.i];
    if (c === '"' || c === "'") return readQuoted(sc);
    if (c === '|') {   // ブロック文字列 |md ... |
      var n = 0;
      while (sc.s[sc.i] === '|') { n++; sc.i++; }
      var close = new Array(n + 1).join('|'), end = sc.s.indexOf(close, sc.i);
      if (end === -1) throw new Error('ブロック文字列が閉じていません');
      var body = sc.s.slice(sc.i, end).replace(/^[A-Za-z0-9]*[ \t]*\n?/, '');
      sc.i = end + n;
      return body.trim();
    }
    if (c === '[') {   // 配列は対応外。読み飛ばす
      var close2 = sc.s.indexOf(']', sc.i);
      sc.i = close2 === -1 ? sc.s.length : close2 + 1;
      return undefined;
    }
    var start = sc.i;
    while (sc.i < sc.s.length && '\n;{}#'.indexOf(sc.s[sc.i]) === -1) sc.i++;
    var raw = sc.s.slice(start, sc.i).trim();
    return raw === '' ? undefined : raw;   // 「key: {」のように値が無いときは、ラベルを指定しなかった扱い
  }

  function parseMeta(text) {
    var meta = {};
    text.split(/\s+/).forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) meta[kv.slice(0, i)] = kv.slice(i + 1);
    });
    return meta;
  }

  // 構文木: { stmts: [{keys:[path,...], ops:[...], value, block, meta, line}] }
  function parseMap(sc, isRoot, errors) {
    var stmts = [], pendingMeta = null;
    while (true) {
      while (!sc.eof() && ' \t\n;'.indexOf(sc.s[sc.i]) !== -1) sc.i++;
      if (sc.eof()) {
        if (!isRoot) errors.push({ line: sc.line(), message: '「}」が足りません' });
        return stmts;
      }
      var c = sc.s[sc.i];
      if (c === '#') {
        var end = sc.s.indexOf('\n', sc.i);
        if (end === -1) end = sc.s.length;
        var m = /^#\s*rg:\s*(.*)$/.exec(sc.s.slice(sc.i, end));
        if (m) pendingMeta = parseMeta(m[1]);
        sc.i = end;
        continue;
      }
      if (c === '}') {
        sc.i++;
        if (isRoot) { errors.push({ line: sc.line(), message: '対応する「{」がない「}」があります' }); continue; }
        return stmts;
      }
      var line = sc.line();
      var st = { keys: [], ops: [], value: undefined, block: null, meta: pendingMeta, line: line, skipped: false };
      pendingMeta = null;
      if (c === '(' || c === '&' || c === '!' || sc.peek(3) === '...' || c === '@') {
        // 対応外の記法（接続の参照・スプレッド・フィルタ）。行末まで読み飛ばす
        var eol = sc.s.indexOf('\n', sc.i);
        st.skipped = true; st.raw = sc.s.slice(sc.i, eol === -1 ? sc.s.length : eol).trim();
        sc.i = eol === -1 ? sc.s.length : eol;
        stmts.push(st);
        continue;
      }
      st.keys.push(readKeyPath(sc));
      sc.skipInline();
      var op;
      while ((op = opAt(sc))) {
        sc.i += op.length;
        st.ops.push(op);
        st.keys.push(readKeyPath(sc));
        sc.skipInline();
      }
      if (sc.s[sc.i] === ':') { sc.i++; st.value = readValue(sc); sc.skipInline(); }
      if (sc.s[sc.i] === '{') { sc.i++; st.block = parseMap(sc, false, errors); }
      sc.skipInline();
      var nx = sc.s[sc.i];
      if (nx !== undefined && '\n;}#'.indexOf(nx) === -1) throw new Error('文の終わりに余分な文字があります: ' + sc.s.slice(sc.i, sc.i + 10).split('\n')[0]);
      stmts.push(st);
    }
  }

  function newNode(text, parent) {
    return { text: text, parent: parent, kids: [], map: {}, attrs: {}, meta: null };
  }

  function child(node, part) {
    var k = part.text.toLowerCase();
    if (!has(node.map, k)) { node.map[k] = newNode(part.text, node); node.kids.push(node.map[k]); }
    return node.map[k];
  }

  function walk(node, path) {
    var cur = node;
    path.forEach(function (p) {
      if (!p.quoted && p.text === '_') cur = cur.parent || cur;
      else cur = child(cur, p);
    });
    return cur;
  }

  function isKw(p) { return !p.quoted && RESERVED.indexOf(p.text.toLowerCase()) !== -1; }

  function buildTree(stmts, ctx, state) {
    // ctx: { node, styleMode }
    stmts.forEach(function (st) {
      if (st.skipped) { state.warn('対応していない記法を読み飛ばしました（' + st.line + '行目: ' + st.raw.slice(0, 30) + '）'); return; }
      if (st.keys.length > 1) { applyEdges(st, ctx.node, state); return; }
      var path = st.keys[0], last = path[path.length - 1], lname = last.text.toLowerCase();
      var target = ctx.node, attr = null;

      if (ctx.styleMode) {   // style: { fill: red } の中
        attr = 'style.' + lname; target = path.length > 1 ? walk(ctx.node, path.slice(0, -1)) : ctx.node;
      } else if (path.length >= 2 && !path[path.length - 2].quoted && path[path.length - 2].text.toLowerCase() === 'style') {
        attr = 'style.' + lname; target = path.length > 2 ? walk(ctx.node, path.slice(0, -2)) : ctx.node;
      } else if (isKw(last)) {
        attr = lname; target = path.length > 1 ? walk(ctx.node, path.slice(0, -1)) : ctx.node;
      }

      if (attr) {
        if (attr === 'style' && st.block) { buildTree(st.block, { node: target, styleMode: true }, state); return; }
        if (attr === 'vars' || attr === 'classes' || attr === 'layers' || attr === 'scenarios' || attr === 'steps' || attr === 'class') {
          state.warn('「' + attr + '」は対応していないので無視しました（' + st.line + '行目）');
          return;
        }
        if (attr === 'icon' || attr === 'link' || attr === 'tooltip') return;
        if (st.value !== undefined) target.attrs[attr] = st.value;
        else target.attrs[attr] = true;
        return;
      }

      var node = walk(ctx.node, path);
      if (st.meta) node.meta = st.meta;
      if (st.value !== undefined) node.attrs.label = st.value;
      if (st.block) buildTree(st.block, { node: node, styleMode: false }, state);
    });
  }

  function applyEdges(st, container, state) {
    var edgeAttrs = {};
    if (st.value !== undefined) edgeAttrs.label = st.value;
    (function collect(stmts, styleMode) {
      (stmts || []).forEach(function (b) {
        if (b.skipped || b.keys.length !== 1) return;
        var p = b.keys[0], name = p[p.length - 1].text.toLowerCase(), first = p[0].text.toLowerCase();
        if (styleMode) edgeAttrs['style.' + name] = b.value;
        else if (first === 'style' && p.length === 1 && b.block) collect(b.block, true);
        else if (first === 'style' && p.length === 2) edgeAttrs['style.' + name] = b.value;
        else if (name === 'label') edgeAttrs.label = b.value;
        else if (name === 'source-arrowhead' || name === 'target-arrowhead') edgeAttrs[name] = true;
      });
    })(st.block, false);
    var nodes = st.keys.map(function (path) { return walk(container, path); });
    for (var i = 0; i < st.ops.length; i++) {
      state.edges.push({ from: nodes[i], to: nodes[i + 1], op: st.ops[i], attrs: edgeAttrs, line: st.line });
    }
  }

  // ----- 自動配置: 階層（レイヤー）レイアウト。入れ子は1つのまとまりとして扱い、重ならないようにする -----
  // items: [{ id, w, h }]、links: [[fromId, toId]] -> 各itemの { x, y } と全体の { w, h }
  function layoutItems(items, links, horizontal) {
    var byId = {};
    items.forEach(function (it, i) { it.order = i; byId[it.id] = it; it.layer = 0; });
    var adj = {}, color = {};
    items.forEach(function (it) { adj[it.id] = []; });
    links.forEach(function (l) { if (byId[l[0]] && byId[l[1]] && l[0] !== l[1]) adj[l[0]].push(l[1]); });
    var fwd = [];   // 閉路の戻り辺を除いた辺
    function dfs(id) {
      color[id] = 1;
      adj[id].forEach(function (to) {
        if (color[to] === 1) return;
        fwd.push([id, to]);
        if (!color[to]) dfs(to);
      });
      color[id] = 2;
    }
    items.forEach(function (it) { if (!color[it.id]) dfs(it.id); });
    for (var pass = 0; pass < items.length; pass++) {   // 最長経路でレイヤーを決める
      var changed = false;
      fwd.forEach(function (l) {
        if (byId[l[1]].layer < byId[l[0]].layer + 1) { byId[l[1]].layer = byId[l[0]].layer + 1; changed = true; }
      });
      if (!changed) break;
    }
    var layers = [];
    items.forEach(function (it) { (layers[it.layer] = layers[it.layer] || []).push(it); });
    layers = layers.filter(Boolean);
    layers.forEach(function (L) { L.forEach(function (it, i) { it.pos = i; }); });
    for (var sweep = 0; sweep < 4; sweep++) {   // 隣のレイヤーの平均位置で並べ替える（交差を減らす）
      layers.forEach(function (L, li) {
        if (!li) return;
        L.forEach(function (it) {
          var ps = fwd.filter(function (l) { return l[1] === it.id; }).map(function (l) { return byId[l[0]].pos; });
          it.bary = ps.length ? ps.reduce(function (a, b) { return a + b; }, 0) / ps.length : it.pos;
        });
        L.sort(function (a, b) { return a.bary - b.bary || a.order - b.order; });
        L.forEach(function (it, i) { it.pos = i; });
      });
    }
    var thickness = [], crossTotal = [], total = { layer: 0, cross: 0 };
    layers.forEach(function (L, li) {
      var t = 0, c = 0;
      L.forEach(function (it) {
        t = Math.max(t, horizontal ? it.w : it.h);
        c += horizontal ? it.h : it.w;
      });
      thickness[li] = t; crossTotal[li] = c;
      total.cross = Math.max(total.cross, c);
    });
    var at = 0;
    layers.forEach(function (L, li) {
      var cross = Math.floor((total.cross - crossTotal[li]) / 2);
      L.forEach(function (it) {
        var a = at, b = cross;
        it.x = horizontal ? a : b;
        it.y = horizontal ? b : a;
        cross += horizontal ? it.h : it.w;
      });
      at += thickness[li];
    });
    total.layer = at;
    return { w: horizontal ? total.layer : total.cross, h: horizontal ? total.cross : total.layer };
  }

  function descendants(node, out) {
    node.kids.forEach(function (k) { if (k.kids.length) descendants(k, out); else out.push(k); });
    return out;
  }

  function parseD2(text) {
    var errors = [], warnings = [];
    var state = { edges: [], warn: function (m) { if (warnings.indexOf(m) === -1) warnings.push(m); } };
    var root = newNode('', null);
    try {
      var sc = new Scanner(text || '');
      var stmts = parseMap(sc, true, errors);
      buildTree(stmts, { node: root, styleMode: false }, state);
    } catch (e) {
      errors.push({ line: sc ? sc.line() : 1, message: e.message });
    }
    if (errors.length) return { model: M.createDefaultModel(), errors: errors, warnings: warnings };

    var model = M.createDefaultModel();
    var rootMeta = {};
    // 先頭の「# rg: grid=...」は最初の文に付く。ルートの文から探す
    (function findRootMeta(stmts) {
      (stmts || []).some(function (st) {
        if (st.meta && (st.meta.grid || st.meta.theme)) { rootMeta = st.meta; return true; }
        return false;
      });
    })(stmts);
    var bgFill = root.attrs['style.fill'];
    if (rootMeta.theme === 'dark') model.theme = 'dark';
    else if (!rootMeta.theme && bgFill) {
      var bg = hexToRgb(CSS_COLORS[String(bgFill).toLowerCase()] || bgFill);
      if (bg && (bg[0] * 299 + bg[1] * 587 + bg[2] * 114) / 1000 < 100) model.theme = 'dark';
    }
    if (rootMeta.textscale) model.textScale = Math.min(2.5, Math.max(0.6, parseFloat(rootMeta.textscale) || 1));
    if (root.attrs.direction && ['right', 'left', 'down', 'up'].indexOf(String(root.attrs.direction)) === -1) {
      state.warn('direction「' + root.attrs.direction + '」は対応していません');
    }
    var horizontal = root.attrs.direction === 'right' || root.attrs.direction === 'left';

    // 特別な図形: title / source / ノート
    var specials = {}, notesRaw = [];
    root.kids.slice().forEach(function (k) {
      var key = k.text.toLowerCase();
      if ((key === 'title' || key === 'source') && k.attrs.shape === 'text') {
        if (key === 'title') model.title = k.attrs.label !== undefined ? String(k.attrs.label) : k.text;
        else model.source = k.attrs.label !== undefined ? String(k.attrs.label) : k.text;
        specials[key] = true;
        root.kids.splice(root.kids.indexOf(k), 1);
        delete root.map[key];
      }
    });
    if (rootMeta.source && !model.source) { try { model.source = decodeURIComponent(rootMeta.source); } catch (e) { /* 無視 */ } }
    var noteNodes = [];
    (function findNotes(node) {
      node.kids.slice().forEach(function (k) {
        if (k.meta && k.meta.note) { noteNodes.push(k); node.kids.splice(node.kids.indexOf(k), 1); delete node.map[k.text.toLowerCase()]; }
        else findNotes(k);
      });
    })(root);

    // 対応外の図形（sql_table など）は、中身を読まずに1つのノードとして扱う
    (function flatten(node) {
      node.kids.forEach(function (k) {
        var sh = k.attrs.shape;
        if (sh === 'sql_table' || sh === 'sequence_diagram' || sh === 'class') {
          state.warn('shape「' + sh + '」は対応していないので、通常の図形として読みました（' + k.text + '）');
          k.kids = []; k.map = {};
        } else flatten(k);
      });
    })(root);

    function isZone(n) { return n.kids.length > 0 || !!(n.meta && n.meta.zone); }

    // 葉（ノード）と入れ子（ゾーン）を集める
    var leaves = [], zones = [];
    (function collect(node) {
      node.kids.forEach(function (k) {
        if (isZone(k)) { zones.push(k); collect(k); } else leaves.push(k);
      });
    })(root);

    // ID決定: 使えない文字は _ にし、重複・予約語は番号をつける
    var usedIds = {};
    function makeId(n) {
      var id = n.text.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[^A-Za-z_]/, '_$&') || 'n';
      if (!RG.isValidId(id)) id += '_';
      var base = id, i = 2;
      while (usedIds[id]) id = base + '_' + i++;
      usedIds[id] = true;
      return id;
    }
    leaves.forEach(function (n) { n.id = makeId(n); });

    // 位置: 全ノードに「# rg: pos=」があればそれを使う。なければ自動配置
    var allPos = leaves.length > 0 && leaves.every(function (n) { return n.meta && n.meta.pos && /^[A-Za-z]+\d+$/.test(n.meta.pos); });
    var cols = 1, rows = 1;
    if (allPos) {
      leaves.forEach(function (n) {
        var p = M.parseGridRef(n.meta.pos);
        n.col = p.col; n.row = p.row;
      });
      var gm = /^(\d+)x(\d+)$/.exec(rootMeta.grid || '');
      cols = gm ? parseInt(gm[1], 10) : 1; rows = gm ? parseInt(gm[2], 10) : 1;
      leaves.forEach(function (n) { cols = Math.max(cols, n.col); rows = Math.max(rows, n.row); });
    } else {
      // 親ごとにまとまりを作り、内側から順に大きさを決める
      var linkItems = function (container) {
        // containerの直下の子（葉またはゾーン）を単位に、辺を直下の子どうしの辺に引き上げる
        function topOf(n) {
          var cur = n;
          while (cur && cur.parent !== container) cur = cur.parent;
          return cur;
        }
        var links = [];
        state.edges.forEach(function (e) {
          var a = topOf(e.from), b = topOf(e.to);
          if (a && b && a !== b) links.push([a, b]);
        });
        return links;
      };
      var uid = 0;
      var layoutContainer = function (container) {
        var kids = container.kids.filter(function (k) { return !(k.meta && k.meta.note); });
        var items = kids.map(function (k) {
          k.uid = 'u' + (uid++);
          if (isZone(k)) {
            var inner = layoutContainer(k);
            k.inner = inner;
            return { id: k.uid, w: Math.max(1, inner.w), h: Math.max(1, inner.h), node: k };
          }
          return { id: k.uid, w: 1, h: 1, node: k };
        });
        var links = linkItems(container).map(function (l) { return [l[0].uid, l[1].uid]; });
        var size = layoutItems(items, links, horizontal);
        items.forEach(function (it) { it.node.lx = it.x; it.node.ly = it.y; it.node.lw = it.w; it.node.lh = it.h; });
        return { w: size.w, h: size.h };
      };
      var total = layoutContainer(root);
      var place = function (node, ox, oy) {
        node.kids.forEach(function (k) {
          if (k.meta && k.meta.note) return;
          var x = ox + k.lx, y = oy + k.ly;
          if (isZone(k)) { k.box = { c1: x + 1, r1: y + 1, c2: x + k.lw, r2: y + k.lh }; place(k, x, y); }
          else { k.col = x + 1; k.row = y + 1; }
        });
      };
      place(root, 0, 0);
      cols = Math.max(1, total.w); rows = Math.max(1, total.h);
    }
    if (cols > RG.GRID_LIMITS.cols || rows > RG.GRID_LIMITS.rows) {
      return { model: M.createDefaultModel(), warnings: warnings, errors: [{ line: 0, message: '図が大きすぎます（' + cols + '列×' + rows + '行。上限は' + RG.GRID_LIMITS.cols + '列×' + RG.GRID_LIMITS.rows + '行）' }] };
    }
    model.grid = { cols: cols, rows: rows };

    function nodeColor(n, fallback) {
      return toPaletteName(n.attrs['style.stroke']) || toPaletteName(n.attrs['style.fill']) || fallback;
    }
    function labelOf(n) { return n.attrs.label !== undefined ? String(n.attrs.label) : n.text; }

    leaves.forEach(function (n) {
      var icon = n.meta && n.meta.icon && has(RG.icons, n.meta.icon) ? n.meta.icon
        : (has(SHAPE_TO_ICON, n.attrs.shape) ? SHAPE_TO_ICON[n.attrs.shape] : 'box');
      var size = n.meta && n.meta.size ? Math.min(2, Math.max(0.6, parseFloat(n.meta.size) || 1)) : 1;
      model.nodes.push({ id: n.id, col: n.col, row: n.row, icon: icon, size: size, color: nodeColor(n, 'slate'), label: labelOf(n) });
    });

    zones.forEach(function (z) {
      var range;
      if (z.meta && z.meta.zone && allPos) {
        try { range = M.parseRange(z.meta.zone); } catch (e) { range = null; }
      }
      if (!range) {
        var ds = descendants(z, []), c1 = 99, r1 = 99, c2 = 0, r2 = 0;
        if (!ds.length && z.box) { c1 = z.box.c1; r1 = z.box.r1; c2 = z.box.c2; r2 = z.box.r2; }
        ds.forEach(function (d) { c1 = Math.min(c1, d.col); r1 = Math.min(r1, d.row); c2 = Math.max(c2, d.col); r2 = Math.max(r2, d.row); });
        if (!c2) return;
        range = { c1: c1, r1: r1, c2: c2, r2: r2 };
      }
      model.zones.push({ id: 'zone' + (model.zones.length + 1), range: range, label: z.attrs.label !== undefined ? String(z.attrs.label) : z.text, color: nodeColor(z, 'slate') });
    });

    var leafByKey = {};
    leaves.forEach(function (n) { leafByKey[n.text.toLowerCase()] = n; });
    noteNodes.forEach(function (nn) {
      var target = leafByKey[String(nn.meta.note).toLowerCase()];
      if (!target) { state.warn('ノートの対象「' + nn.meta.note + '」が見つかりません'); return; }
      var pos = ['top', 'bottom', 'left', 'right'].indexOf(nn.meta.pos) !== -1 ? nn.meta.pos : 'right';
      model.notes.push({ id: 'note' + (model.notes.length + 1), target: target.id, text: labelOf(nn), pos: pos });
    });

    var isNote = function (n) { return noteNodes.indexOf(n) !== -1; };
    state.edges.forEach(function (e) {
      if (isNote(e.from) || isNote(e.to)) return;   // ノートをつなぐ破線は、ノートとして復元済み
      if (e.from.kids.length || e.to.kids.length || !e.from.id || !e.to.id) {
        state.warn('入れ子の図形（ゾーン）につながる接続は対応していないので、読み飛ばしました（' + e.line + '行目）');
        return;
      }
      var op = e.op;
      var sa = e.attrs['source-arrowhead'], ta = e.attrs['target-arrowhead'];
      if (op === '--' && (sa || ta)) op = sa && ta ? '<->' : sa ? '<-' : '->';
      var dash = parseFloat(e.attrs['style.stroke-dash']);
      var width = parseFloat(e.attrs['style.stroke-width']);
      model.edges.push({
        id: 'edge' + (model.edges.length + 1), from: e.from.id, to: e.to.id, op: op,
        label: e.attrs.label !== undefined ? String(e.attrs.label) : '',
        style: dash > 0 ? 'dashed' : 'solid',
        width: width > 0 ? Math.min(4, Math.max(1, width)) : 1,
        color: toPaletteName(e.attrs['style.stroke']) || 'slate'
      });
    });

    // 検証は DSL を通す（ID・範囲など、既存のパーサの検査をそのまま使う）
    var dsl = RG.serializeModel(model);
    var parsed = RG.parseDSL(dsl);
    parsed.errors.forEach(function (er) { errors.push(er); });
    parsed.warnings.forEach(function (w) { state.warn(w); });
    return { model: parsed.model, text: dsl, errors: errors, warnings: warnings };
  }

  RG.toD2 = toD2;
  RG.parseD2 = parseD2;
})(window);
