/* RelaGrid regression tests: parser / serializer / model helpers.
 * Usage: node tests/run.js   (no dependencies; exits non-zero on failure) */
'use strict';
var path = require('path');
var assert = require('assert');

global.window = global;
global.RelaGrid = {};
['icons', 'colors', 'model', 'parser', 'serializer', 'd2', 'samples'].forEach(function (f) {
  require(path.join(__dirname, '..', 'js', f + '.js'));
});
var RG = global.RelaGrid;
var BS = String.fromCharCode(92);   // 1文字のバックスラッシュ

var failed = 0;
function test(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
function errors(dsl) { return RG.parseDSL(dsl).errors.length; }
function warnings(dsl) { return RG.parseDSL(dsl).warnings; }

RG.samples.forEach(function (s) {
  test('sample "' + s.name + '": no errors/warnings, round-trips', function () {
    var r = RG.parseDSL(s.text);
    assert.strictEqual(r.errors.length, 0);
    assert.strictEqual(r.warnings.length, 0);
    var r2 = RG.parseDSL(RG.serializeModel(r.model));
    assert.strictEqual(r2.errors.length, 0);
    assert.deepStrictEqual(r2.model.nodes, r.model.nodes);
    assert.deepStrictEqual(r2.model.zones.map(function (z) { return z.range; }), r.model.zones.map(function (z) { return z.range; }));
    assert.deepStrictEqual(r2.model.notes.map(function (n) { return n.text; }), r.model.notes.map(function (n) { return n.text; }));
  });
});

test('backslash / quote / # in strings survive a round trip', function () {
  var m = RG.model.createDefaultModel();
  m.title = 'x' + BS + ' "q" # y';
  m.nodes.push({ id: 'a', col: 1, row: 1, icon: 'box', size: 1, color: 'slate', label: 'C:' + BS });
  m.notes.push({ id: 'n', target: 'a', text: 'l1' + BS + 'nl2', pos: 'right' });
  var r = RG.parseDSL(RG.serializeModel(m));
  assert.strictEqual(r.errors.length, 0);
  assert.strictEqual(r.model.title, m.title);
  assert.strictEqual(r.model.nodes[0].label, 'C:' + BS);
  assert.strictEqual(r.model.notes[0].text, 'l1' + BS + 'nl2');
});

test('grid size limits', function () {
  assert.strictEqual(errors('grid 5000x5000'), 1);
  assert.strictEqual(errors('grid 0x3'), 1);
  assert.strictEqual(errors('grid 27x1'), 1);
  assert.strictEqual(errors('grid 26x30'), 0);
});

test('node id validation', function () {
  assert.strictEqual(errors('node a A1' + '\n' + 'node a B1'), 1);   // duplicate
  assert.strictEqual(errors('node grid A1'), 1);                    // reserved word
  assert.strictEqual(errors('node 1a A1'), 1);                      // leading digit
  assert.ok(RG.isValidId('n1') && RG.isValidId('_x-y'));
  assert.ok(!RG.isValidId('a b') && !RG.isValidId('x=1') && !RG.isValidId('->') && !RG.isValidId('node'));
});

test('warnings: shared cell, outside grid, unknown refs/values, self edge', function () {
  assert.strictEqual(warnings('node a A1\nnode b A1').length, 1);
  assert.strictEqual(warnings('grid 2x2\nnode a C1').length, 1);
  assert.strictEqual(warnings('node a A1\na -> zz').length, 1);
  assert.strictEqual(warnings('node a A1\na -> a').length, 1);
  var w = warnings('theme x\nnode a A1 icon=constructor color=zzz\nnode b B1\na -> b style=wavy color=a(b\nnote a "t" pos=up');
  assert.strictEqual(w.length, 6);
});

test('color / icon lookups ignore prototype properties', function () {
  assert.strictEqual(RG.normalizeColorName('constructor'), 'slate');
  assert.strictEqual(RG.normalizeColorName('a(b'), 'slate');
  assert.strictEqual(RG.normalizeColorName('blue'), 'blue');
  assert.strictEqual(RG.getColor('light', 'constructor'), RG.getColor('light', 'slate'));
});

test('nextElementId picks the first unused id', function () {
  var items = [{ id: 'edge1' }, { id: 'edge3' }];
  assert.strictEqual(RG.model.nextElementId(items, 'edge'), 'edge2');
  assert.strictEqual(RG.model.nextElementId([], 'note'), 'note1');
});

function byId(a, b) { return a.id < b.id ? -1 : 1; }
function edgeKeys(m) {
  return m.edges.map(function (e) { return [e.from, e.to, e.op, e.label, e.style, e.width, e.color].join('|'); });
}

RG.samples.forEach(function (s) {
  test('D2 round trip: "' + s.name + '"', function () {
    var m = RG.parseDSL(s.text).model;
    var r = RG.parseD2(RG.toD2(m));
    assert.strictEqual(r.errors.length, 0);
    assert.strictEqual(r.warnings.length, 0);
    assert.deepStrictEqual(r.model.nodes.slice().sort(byId), m.nodes.slice().sort(byId));
    assert.deepStrictEqual(edgeKeys(r.model), edgeKeys(m));
    assert.deepStrictEqual(r.model.zones, m.zones);
    assert.deepStrictEqual(r.model.notes, m.notes);
    assert.deepStrictEqual([r.model.grid, r.model.theme, r.model.title, r.model.source], [m.grid, m.theme, m.title, m.source]);
  });
});

test('D2 export: special characters, dark theme, id collisions', function () {
  var m = RG.parseDSL('theme dark\ngrid 3x1\nnode label A1 "a"\nnode A2x B1 "x"\nnode a2x C1 "y"\nlabel -> A2x\nA2x -> a2x').model;
  m.nodes[0].label = 'a$b "q" ' + BS + ' l1' + BS + 'nl2';
  var d2 = RG.toD2(m);
  assert.ok(d2.indexOf('"label":') !== -1, 'reserved word is quoted');
  assert.ok(d2.indexOf('a2x_2') !== -1, 'case-insensitive duplicates are renamed');
  var r = RG.parseD2(d2);
  assert.strictEqual(r.errors.length, 0);
  assert.strictEqual(r.model.theme, 'dark');
  assert.strictEqual(r.model.nodes[0].id, 'label');
  assert.strictEqual(r.model.nodes[0].label, m.nodes[0].label);
  assert.strictEqual(r.model.edges.length, 2);
});

test('D2 import: hand-written D2 (containers, shapes, chains, auto layout)', function () {
  var r = RG.parseD2([
    'direction: right', 'user: 利用者 { shape: person }',
    '社内: {', '  web: Web', '  api: API { style.stroke: red }', '  db: DB { shape: cylinder }', '  web -> api: call', '  api -> db', '}',
    'user -> 社内.web -> 社内.api: HTTPS',
    'cache: Cache; cache -- 社内.api { style: { stroke-dash: 3; stroke-width: 2 } }'
  ].join('\n'));
  assert.strictEqual(r.errors.length, 0);
  assert.strictEqual(r.warnings.length, 0);
  var m = r.model, n = {};
  m.nodes.forEach(function (x) { n[x.id] = x; });
  assert.strictEqual(m.nodes.length, 5);
  assert.strictEqual(n.user.icon, 'user');
  assert.strictEqual(n.db.icon, 'database');
  assert.strictEqual(n.api.color, 'red');
  assert.strictEqual(m.zones.length, 1);
  assert.strictEqual(m.zones[0].label, '社内');
  var z = m.zones[0].range;
  ['web', 'api', 'db'].forEach(function (id) {
    assert.ok(n[id].col >= z.c1 && n[id].col <= z.c2 && n[id].row >= z.r1 && n[id].row <= z.r2, id + ' inside zone');
  });
  assert.ok(n.user.col < n.web.col && n.web.col < n.api.col, 'direction right: layers run left to right');
  assert.strictEqual(m.edges.length, 5);
  var dashed = m.edges.filter(function (e) { return e.style === 'dashed'; })[0];
  assert.strictEqual(dashed.op, '--');
  assert.strictEqual(dashed.width, 2);
  assert.strictEqual(RG.parseDSL(RG.serializeModel(m)).warnings.length, 0, 'no shared cells / out of grid');
});

test('D2 import: unsupported syntax warns, broken syntax errors, oversized diagram errors', function () {
  var w = RG.parseD2('a -> b\n(a -> b)[0].style.stroke: red\nt: { shape: sql_table; id: int }');
  assert.strictEqual(w.errors.length, 0);
  assert.strictEqual(w.warnings.length, 2);
  assert.strictEqual(w.model.nodes.length, 3);
  assert.ok(RG.parseD2('a -> {\nb: "x').errors.length > 0);
  assert.ok(RG.parseD2('a: {').errors.length > 0);
  var wide = ''; for (var i = 0; i < 30; i++) wide += 'n' + i + '\n';
  assert.strictEqual(RG.parseD2('direction: right\n' + wide).errors.length, 0);   // 30個は縦に積めるので収まる
  var chain = ''; for (var j = 0; j < 40; j++) chain += 'c' + j + ' -> c' + (j + 1) + '\n';
  assert.strictEqual(RG.parseD2(chain).errors.length, 1);                             // 41段は行数オーバー
  assert.strictEqual(RG.parseD2('').errors.length, 0);
});

test('D2 colors map to the nearest palette name', function () {
  var m = RG.parseD2('a: A { style.stroke: "#2563eb" }\nb: B { style.fill: "#fde68a" }\nc: C { style.stroke: "#888" }\nd: D { style.fill: green }').model;
  assert.deepStrictEqual(m.nodes.map(function (n) { return n.color; }), ['blue', 'yellow', 'slate', 'green']);
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); }
console.log('\nall tests passed');
