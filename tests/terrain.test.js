// 실행: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Terrain = require(path.join(__dirname, '..', 'site', 'terrain.js'));

function fakeCanvas(w, h) {
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  return { clientWidth: w, clientHeight: h, width: 0, height: 0, getContext: () => ctx };
}
function makeGrid(rows, cols) {
  const cells = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) row.push({ v: -0.5 * ((r + c) / (rows + cols)), d: r * 1000 + c });
    cells.push(row);
  }
  return { step: 'week', years: Array.from({ length: rows }, (_, i) => 2000 + i), cols, cells, min: -0.5, minCell: null };
}

test('투영: yaw 0 에서 좌우 대칭, 아래로 파이면 화면 아래로', () => {
  const v = { yaw: 0, pitch: 50 };
  const a = Terrain.project([-5, 0, 3], v), b = Terrain.project([5, 0, 3], v);
  assert.ok(Math.abs(a.x + b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9 && Math.abs(a.depth - b.depth) < 1e-9);
  assert.ok(Terrain.project([0, -3, 0], v).y > Terrain.project([0, 0, 0], v).y);
  assert.ok(Terrain.project([0, 0, 5], v).y < Terrain.project([0, 0, 0], v).y, '뒤쪽이 화면 위');
});

test('그리기 순서: 마지막 연도가 가장 앞, yaw 부호에 따라 먼 모서리가 바뀜', () => {
  const rows = 6, cols = 8, qc = cols - 1;
  const o0 = Terrain.drawOrder(rows, cols, { yaw: 0, pitch: 50 });
  assert.equal(o0.length, (rows - 1) * qc);
  assert.equal(Math.floor(o0[0] / qc), 0, '첫 연도가 맨 뒤');
  assert.equal(Math.floor(o0[o0.length - 1] / qc), rows - 2, '마지막 연도가 맨 앞');
  const neg = Terrain.drawOrder(rows, cols, { yaw: -35, pitch: 50 });
  const pos = Terrain.drawOrder(rows, cols, { yaw: 35, pitch: 50 });
  assert.equal(neg[0] % qc, qc - 1);
  assert.equal(pos[0] % qc, 0);
  assert.equal(new Set(neg).size, (rows - 1) * qc);
});

test('음영: 빛 쪽이면 1.0, 반대쪽이면 0.55, 평지는 그 사이', () => {
  assert.ok(Math.abs(Terrain.shadeAt(0.625, 0.5625, 0) - 1) < 1e-9);
  assert.equal(Terrain.shadeAt(-5, -5, 0), 0.55);
  const flat = Terrain.shadeAt(0, 0, 0);
  assert.ok(flat > 0.55 && flat < 1);
});

test('높이: |v| 로 솟고 null 은 양옆 평균·한쪽뿐이면 그 값·없으면 0', () => {
  const c = (v) => ({ v, d: 0 });
  const g = { cols: 5, cells: [[c(-0.2), null, c(-0.4), null, null], [null, null, null, null, null]] };
  const h = Terrain.fillHeights(g);
  assert.ok(Math.abs(h[0] - 0.2) < 1e-6 && Math.abs(h[1] - 0.3) < 1e-6 && Math.abs(h[2] - 0.4) < 1e-6);
  assert.ok(Math.abs(h[3] - 0.4) < 1e-6 && Math.abs(h[4] - 0.4) < 1e-6);
  assert.equal(h[5], 0);
});

test('색 램프: 양끝과 min 이하 고정', () => {
  assert.equal(Terrain.colorAt(0, -0.5, '#2dd4bf', '#6ea3ff'), 'rgb(45,212,191)');
  assert.equal(Terrain.colorAt(-0.5, -0.5, '#2dd4bf', '#6ea3ff'), 'rgb(110,163,255)');
  assert.equal(Terrain.colorAt(-0.9, -0.5, '#2dd4bf', '#6ea3ff'), 'rgb(110,163,255)');
  assert.equal(Terrain.colorAt(-0.25, -0.5, '#000000', '#646464'), 'rgb(50,50,50)');
});

test('hitTest: 렌더 뒤 셀 꼭짓점 위치를 그 셀로 맞히고 바깥은 null', () => {
  const t = Terrain.create(fakeCanvas(600, 400));
  const g = makeGrid(9, 11);
  t.setData(g); t.setView({ yaw: 0, pitch: 50 }); t.render();
  const p = t.cellPoint(4, 5);
  const hit = t.hitTest(p.x, p.y);
  assert.ok(hit && hit.cell && hit.yi === 4 && hit.ci === 5, JSON.stringify(hit && { yi: hit.yi, ci: hit.ci }));
  assert.equal(t.hitTest(2, 2), null);
});

test('setView 는 범위로 clamp 되고 기본은 -35/50', () => {
  const t = Terrain.create(fakeCanvas(300, 200));
  assert.deepEqual(t.getView(), { yaw: -35, pitch: 50 });
  t.setView({ yaw: 99, pitch: 5 });
  assert.deepEqual(t.getView(), { yaw: 60, pitch: 20 });
});

test('호버: setHover 가 render 에 테두리 stroke 한 번만 더하고 해제하면 원래대로', () => {
  const calls = { fill: 0, stroke: 0, styles: [] };
  const ctx = new Proxy({}, {
    get: (t, k) => (k === 'fill' ? () => { calls.fill++; } : k === 'stroke' ? () => { calls.stroke++; calls.styles.push(t.strokeStyle); } : k in t ? t[k] : () => {}),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const cv = { clientWidth: 400, clientHeight: 300, width: 0, height: 0, getContext: () => ctx };
  const t = Terrain.create(cv, { colors: { hover: '#abcdef' } });
  t.setData(makeGrid(5, 6));
  t.render();
  const base = { ...calls, styles: [] };
  const baseStroke = base.stroke;
  calls.fill = calls.stroke = 0; calls.styles = [];
  t.setHover({ yi: 2, ci: 3 });
  t.render();
  assert.equal(calls.fill, base.fill, '폴리곤 수는 그대로');
  assert.equal(calls.stroke, baseStroke + 1, '테두리 stroke 한 번 추가');
  assert.ok(calls.styles.includes('#abcdef'));
  calls.fill = calls.stroke = 0;
  t.setHover(null);
  t.render();
  assert.equal(calls.stroke, baseStroke);
  t.setHover({ yi: 99, ci: 0 }); calls.stroke = 0; t.render();
  assert.equal(calls.stroke, baseStroke, '범위 밖 호버는 무시');
});

test('뷰 보간: 양끝·중간·제한', () => {
  const a = { yaw: 40, pitch: 30 }, b = Terrain.DEFAULT_VIEW;
  assert.deepEqual(Terrain.lerpView(a, b, 0), a);
  assert.deepEqual(Terrain.lerpView(a, b, 1), b);
  const m = Terrain.lerpView(a, b, 0.5);
  assert.ok(Math.abs(m.yaw - 2.5) < 1e-9 && Math.abs(m.pitch - 40) < 1e-9);
  assert.deepEqual(Terrain.lerpView({ yaw: 100, pitch: 5 }, { yaw: 100, pitch: 5 }, 0.3), { yaw: 60, pitch: 20 });
});

test('easeOutCubic: 양끝 0·1, 중간은 선형보다 앞서고 범위 밖은 clamp', () => {
  assert.equal(Terrain.easeOutCubic(0), 0);
  assert.equal(Terrain.easeOutCubic(1), 1);
  assert.ok(Terrain.easeOutCubic(0.5) > 0.5);
  assert.equal(Terrain.easeOutCubic(2), 1);
});

test('능선 기하: 행 순서(옛 해가 위)·높이 비례·간격 최소 10px·행 간격 2.5배 상한', () => {
  const rows = 4, cols = 5, h = new Float32Array(rows * cols);
  h[1 * cols + 2] = 0.5; h[3 * cols + 4] = 1;
  const g = Terrain.ridgeRows(h, rows, cols, { left: 10, right: 110, top: 0, height: 200, min: 1, ds: 1 });
  assert.equal(g.rows.length, rows);
  assert.ok(g.rows[0].y0 < g.rows[1].y0 && g.rows[2].y0 < g.rows[3].y0, '앞 해일수록 아래');
  assert.ok(Math.abs(g.rows[1].y0 - g.rows[0].y0 - g.gap) < 1e-9);
  assert.equal(g.rows[0].xs[0], 10); assert.equal(g.rows[0].xs[cols - 1], 110);
  assert.ok(Math.abs(g.rows[3].y0 - g.rows[3].ys[4] - 2.5 * g.gap) < 1e-9, '최저 깊이는 행 간격의 2.5배');
  assert.ok(Math.abs((g.rows[1].y0 - g.rows[1].ys[2]) - 1.25 * g.gap) < 1e-9, '절반 깊이는 절반 높이');
  const flat = Terrain.ridgeRows(h, rows, cols, { left: 0, right: 10, top: 0, height: 20, min: 1, ds: 0 });
  assert.equal(flat.gap, 10, '최소 간격 10px');
  assert.equal(flat.rows[3].ys[4], flat.rows[3].y0, '깊이 스케일 0 이면 평평');
});

test('능선 모드: render 가 연도마다 면을 채우고 hitTest 는 앞 해를 고름', () => {
  let fills = 0;
  const ctx = new Proxy({}, { get: (t, k) => (k === 'fill' ? () => { fills++; } : k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  const cv = { clientWidth: 400, clientHeight: 300, width: 0, height: 0, getContext: () => ctx };
  const t = Terrain.create(cv, {});
  t.setData(makeGrid(5, 6)); t.setMode('ridge'); t.render();
  assert.equal(fills, 10, '해마다 bg + 틴트 두 번');
  const pt = t.cellPoint(4, 5);
  const hit = t.hitTest(pt.x, pt.y + 1);
  assert.ok(hit && hit.yi === 4);
  assert.equal(t.hitTest(2, 2), null);
});
