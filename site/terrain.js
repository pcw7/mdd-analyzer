/*
 * 하락의 지형 렌더러 — 의존성 없는 canvas 2D 직교 투영(화가 알고리즘).
 *
 * 격자(MDD.terrainGrid)의 셀 중심을 꼭짓점으로 하는 사각 메시를 평면 위로 솟게 그린다(깊은 하락 = 높은 봉우리).
 * 브라우저에서는 window.Terrain, Node 테스트에서는 require('./terrain.js')로 쓴다.
 * 좌표: x 는 열(왼→오른쪽), z 는 뒤쪽이 +(마지막 연도가 앞), y 는 높이(위가 +).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Terrain = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RAD = Math.PI / 180;
  const STEPS = 32, SHADES = 12;
  const SHADE_MIN = 0.55;
  const YAW_MAX = 60, PITCH_MIN = 20, PITCH_MAX = 70;
  const DEFAULT_VIEW = { yaw: -35, pitch: 50 };
  // 화면 기준 고정 조명: 왼쪽 위 앞에서 오는 빛(x 오른쪽 +, y 위 +, z 뒤 +)
  const LIGHT = (() => { const l = [-0.5, 0.8, -0.45], n = Math.hypot(...l); return l.map((v) => v / n); })();
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  const easeOutCubic = (u) => 1 - Math.pow(1 - clamp(u, 0, 1), 3);

  // 능선 기하(순수): heights = fillHeights 결과(|v|), 행마다 { y0(바닥선), xs, ys(곡선) } 를 뒤(옛 연도, 위)→앞(아래) 순서로.
  // L = { left, right, top, height(그릴 영역 높이), min(|최저|), ds(깊이 스케일 0~1) }.
  // 행 간격 gap = 영역 높이 / (행 수 + 2.5) 이고 최소 10px, 곡선은 행 간격의 2.5배까지 솟는다.
  function ridgeRows(heights, rows, cols, L) {
    const gap = Math.max(10, L.height / (rows + 2.5)), hmax = 2.5 * gap;
    const ds = L.ds === undefined ? 1 : L.ds, min = L.min > 0 ? L.min : 1;
    const dx = cols > 1 ? (L.right - L.left) / (cols - 1) : 0;
    const out = [];
    for (let r = 0; r < rows; r++) {
      const y0 = L.top + hmax + r * gap, xs = new Array(cols), ys = new Array(cols);
      for (let c = 0; c < cols; c++) {
        xs[c] = L.left + c * dx;
        ys[c] = y0 - clamp(heights[r * cols + c] / min, 0, 1) * hmax * ds;
      }
      out.push({ y0, xs, ys });
    }
    return { rows: out, gap, hmax };
  }

  // 두 시점 사이 보간(t 0~1). 결과는 clampView 로 제한. 더블클릭 리셋 애니메이션에 쓴다.
  function lerpView(a, b, t) {
    const u = clamp(Number.isFinite(t) ? t : 1, 0, 1);
    return clampView({ yaw: a.yaw + (b.yaw - a.yaw) * u, pitch: a.pitch + (b.pitch - a.pitch) * u });
  }

  function clampView(v) {
    const yaw = Number.isFinite(v && v.yaw) ? v.yaw : DEFAULT_VIEW.yaw;
    const pitch = Number.isFinite(v && v.pitch) ? v.pitch : DEFAULT_VIEW.pitch;
    return { yaw: clamp(yaw, -YAW_MAX, YAW_MAX), pitch: clamp(pitch, PITCH_MIN, PITCH_MAX) };
  }

  // 점 [x, y, z] 를 투영한다. 반환 { x, y, depth }: x 오른쪽 +, y 아래 +(화면), depth 클수록 멀다.
  function project(p, view) {
    const a = view.yaw * RAD, b = view.pitch * RAD;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    const x = p[0], y = p[1], z = p[2];
    const xr = x * ca + z * sa;
    const zr = -x * sa + z * ca;
    return { x: xr, y: -zr * sb - y * cb, depth: zr * cb - y * sb };
  }

  // 꼭짓점 격자 rows x cols 의 사각형(rows-1 x cols-1)을 먼 것부터 가까운 것 순으로 돌려준다.
  // 사각형 번호 q = qy * (cols-1) + qc (qy 가 클수록 최근 연도). 마지막 연도가 화면 앞.
  function drawOrder(rows, cols, view) {
    const qr = rows - 1, qc = cols - 1;
    if (qr < 1 || qc < 1) return [];
    const a = view.yaw * RAD, ca = Math.cos(a), sa = Math.sin(a);
    const n = qr * qc;
    const depth = new Float64Array(n);
    const idx = new Array(n);
    for (let y = 0; y < qr; y++) {
      const z = (rows - 1) / 2 - (y + 0.5);
      for (let c = 0; c < qc; c++) {
        const i = y * qc + c;
        depth[i] = -(c + 0.5 - (cols - 1) / 2) * sa + z * ca;
        idx[i] = i;
      }
    }
    idx.sort((p, q) => depth[q] - depth[p] || p - q);
    return idx;
  }

  // 셀 높이 |v| (null 은 같은 행 양옆의 가장 가까운 값의 평균, 한쪽뿐이면 그 값, 없으면 0).
  function fillHeights(grid) {
    const rows = grid ? grid.cells.length : 0, cols = grid ? grid.cols : 0;
    const out = new Float32Array(rows * cols);
    for (let r = 0; r < rows; r++) {
      const row = grid.cells[r];
      for (let c = 0; c < cols; c++) {
        if (row[c]) { out[r * cols + c] = Math.abs(row[c].v); continue; }
        let l = c - 1, rr = c + 1;
        while (l >= 0 && !row[l]) l--;
        while (rr < cols && !row[rr]) rr++;
        const hl = l >= 0 ? Math.abs(row[l].v) : null, hr = rr < cols ? Math.abs(row[rr].v) : null;
        out[r * cols + c] = hl !== null && hr !== null ? (hl + hr) / 2 : hl !== null ? hl : hr !== null ? hr : 0;
      }
    }
    return out;
  }

  // 면 음영 0.55~1.0. dhdx·dhdz 는 월드 단위 기울기(+x, +z 방향으로 높아지면 +). yaw 만큼 돌려 화면 기준 조명과 맞춘다.
  function shadeAt(dhdx, dhdz, yaw) {
    const inv = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
    const nx = -dhdx * inv, ny = inv, nz = -dhdz * inv;
    const a = (yaw || 0) * RAD, ca = Math.cos(a), sa = Math.sin(a);
    const rx = nx * ca + nz * sa, rz = -nx * sa + nz * ca;
    const lam = Math.max(0, rx * LIGHT[0] + ny * LIGHT[1] + rz * LIGHT[2]);
    return SHADE_MIN + (1 - SHADE_MIN) * lam;
  }

  function parseColor(s) {
    if (Array.isArray(s)) return s;
    s = String(s || '').trim();
    let m = /^#([0-9a-f]{3})$/i.exec(s);
    if (m) return [...m[1]].map((h) => parseInt(h + h, 16));
    m = /^#([0-9a-f]{6})/i.exec(s);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
    if (m) return [+m[1], +m[2], +m[3]];
    return [128, 128, 128];
  }
  const rgb = (c) => 'rgb(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ')';

  // 하락률 v(0 이하)를 top0(0%) → top1(min 이하) 사이로 보간한 색 문자열.
  function colorAt(v, min, top0, top1) {
    const t = min < 0 ? clamp(v / min, 0, 1) : 0;
    const a = parseColor(top0), b = parseColor(top1);
    return rgb([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }

  function pointInQuad(px, py, q) {
    let pos = 0, neg = 0;
    for (let k = 0; k < 4; k++) {
      const x1 = q[k * 2], y1 = q[k * 2 + 1], x2 = q[((k + 1) & 3) * 2], y2 = q[((k + 1) & 3) * 2 + 1];
      const c = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
      if (c > 0) pos++; else if (c < 0) neg++;
    }
    return pos === 0 || neg === 0;
  }

  const DEFAULT_COLORS = { hover: '#ffffff', bg: '#15171c', top0: '#2dd4bf', top1: '#6ea3ff', side: '#3a4050', grid: '#a3a8b3', text: '#a3a8b3', font: '11px sans-serif' };
  const MARGIN = { l: 52, r: 18, t: 14, b: 36 };

  function create(canvas, opts) {
    const o = opts || {};
    const ctx = canvas.getContext('2d');
    let grid = null, base = null, hover = null, mode = 'mesh', rg = null, rowMin = null, view = clampView(o.view), ds = 1;
    let colors = Object.assign({}, DEFAULT_COLORS, o.colors);
    let W = 0, H = 0, dpr = 1;
    let order = null, pal = null, lay = null;
    let polys = null; // 마지막 렌더의 사각형 화면 좌표(사각형당 8개 수)
    let vxy = null;   // 마지막 렌더의 꼭짓점 화면 좌표(꼭짓점당 2개 수)

    function buildPalette() {
      const a = parseColor(colors.top0), b = parseColor(colors.top1), s = parseColor(colors.side);
      pal = { mesh: [], wallBright: rgb(s), wallDim: rgb(s.map((v) => v * 0.75)) };
      for (let i = 0; i < STEPS; i++) {
        const t = i / (STEPS - 1);
        const c = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * t);
        for (let j = 0; j < SHADES; j++) {
          const f = SHADE_MIN + (1 - SHADE_MIN) * (j / (SHADES - 1));
          pal.mesh.push(rgb(c.map((v) => v * f)));
        }
      }
    }
    buildPalette();

    function measure() {
      W = canvas.clientWidth || (canvas.getBoundingClientRect && canvas.getBoundingClientRect().width) || canvas.width || 300;
      H = canvas.clientHeight || (canvas.getBoundingClientRect && canvas.getBoundingClientRect().height) || canvas.height || 200;
      const dv = typeof devicePixelRatio === 'number' ? devicePixelRatio : (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      dpr = Math.min(dv, 2);
      const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;
      lay = null;
    }
    measure();

    const dims = () => {
      const rows = grid ? grid.cells.length : 0, cols = grid ? grid.cols : 0;
      return { rows, cols, hh: 0.3 * Math.max(cols, rows) };
    };

    // 높이 H 를 포함한 투영 경계로 스케일·중심을 구한다(깊이 스케일 1 기준이라 애니메이션 중에도 안 흔들림).
    function layout() {
      if (lay) return lay;
      const { rows, cols, hh } = dims();
      const a = view.yaw * RAD, b = view.pitch * RAD;
      const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let r = 0; r < rows; r++) {
        const z = (rows - 1) / 2 - r;
        for (let c = 0; c < cols; c++) {
          const x = c - (cols - 1) / 2, xr = x * ca + z * sa, zr = -x * sa + z * ca;
          const sy0 = -zr * sb, sy1 = sy0 - base[r * cols + c] * hh * cb;
          if (xr < x0) x0 = xr; if (xr > x1) x1 = xr;
          if (sy0 < y0) y0 = sy0; if (sy0 > y1) y1 = sy0;
          if (sy1 < y0) y0 = sy1; if (sy1 > y1) y1 = sy1;
        }
      }
      const aw = Math.max(W - MARGIN.l - MARGIN.r, 10), ah = Math.max(H - MARGIN.t - MARGIN.b, 10);
      const k = Math.min(aw / Math.max(x1 - x0, 1e-6), ah / Math.max(y1 - y0, 1e-6));
      lay = { k, ox: MARGIN.l + aw / 2 - ((x0 + x1) / 2) * k, oy: MARGIN.t + ah / 2 - ((y0 + y1) / 2) * k, ca, sa, cb, sb, hh };
      return lay;
    }

    // 행(연도)별 최저 하락 셀 열 번호
    function rowMins() {
      if (rowMin) return rowMin;
      rowMin = grid.cells.map((row) => {
        let bc = -1, bv = 0;
        row.forEach((c, i) => { if (c && c.v < bv) { bv = c.v; bc = i; } });
        return bc;
      });
      return rowMin;
    }

    function ridgeColor(yi) {
      const bc = rowMins()[yi];
      const v = bc >= 0 ? grid.cells[yi][bc].v : 0;
      return parseColor(colorAt(v, grid.min, colors.top0, colors.top1));
    }

    function renderRidge() {
      const { rows, cols } = dims();
      const L = { left: MARGIN.l, right: W - MARGIN.r, top: MARGIN.t, height: Math.max(H - MARGIN.t - MARGIN.b, 10), min: grid.min < 0 ? -grid.min : 1, ds };
      rg = ridgeRows(base, rows, cols, L);
      const rgb3 = (c, a) => 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + a + ')';
      ctx.lineJoin = 'round';
      for (let r = 0; r < rows; r++) {
        const { xs, ys, y0 } = rg.rows[r], col = ridgeColor(r), hot = hover && hover.yi === r;
        ctx.beginPath(); ctx.moveTo(xs[0], y0);
        for (let c = 0; c < cols; c++) ctx.lineTo(xs[c], ys[c]);
        ctx.lineTo(xs[cols - 1], y0); ctx.closePath();
        ctx.fillStyle = colors.bg; ctx.fill();            // 뒤 해가 비치지 않게 먼저 칠한다
        ctx.fillStyle = rgb3(col, hot ? 0.2 : 0.1); ctx.fill();
        ctx.beginPath(); ctx.moveTo(xs[0], ys[0]);
        for (let c = 1; c < cols; c++) ctx.lineTo(xs[c], ys[c]);
        ctx.lineWidth = hot ? 2 : 1.5; ctx.strokeStyle = rgb3(col, hot ? 1 : 0.85); ctx.stroke();
      }
      ctx.font = colors.font; ctx.lineWidth = 4; ctx.strokeStyle = colors.bg; ctx.fillStyle = colors.text;
      const text = (str, x, y) => { ctx.strokeText(str, x, y); ctx.fillText(str, x, y); };
      let step = Math.max(1, Math.ceil(14 / rg.gap));
      if (step > 1) step = step <= 2 ? 2 : step <= 5 ? 5 : 10;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (let r = 0; r < rows; r++) {
        if (step > 1 && grid.years[r] % step !== 0 && r !== rows - 1) continue;
        text(String(grid.years[r]), MARGIN.l - 8, rg.rows[r].y0);
      }
      const q = cols === 12 ? [0, 3, 6, 9] : [0, 13, 26, 39], last = rg.rows[rows - 1];
      ctx.textAlign = 'center';
      for (let m = 0; m < 4; m++) text([1, 4, 7, 10][m] + '월', last.xs[q[m]], last.y0 + 14);
    }

    function hitRidge(px, py) {
      if (!grid || !rg) return null;
      const { rows, cols } = dims();
      for (let r = rows - 1; r >= 0; r--) { // 앞 해부터: 곡선과 바닥선 사이면 그 해
        const { xs, ys, y0 } = rg.rows[r];
        if (px < xs[0] || px > xs[cols - 1]) continue;
        const f = cols > 1 ? (px - xs[0]) / (xs[cols - 1] - xs[0]) * (cols - 1) : 0;
        const c0 = Math.min(cols - 2, Math.max(0, Math.floor(f))), t = f - c0;
        const yc = ys[c0] + (ys[c0 + 1] - ys[c0]) * t;
        if (py >= yc - 3 && py <= y0 + 2) {
          const ci = rowMins()[r];
          return ci >= 0 ? { yi: r, ci, cell: grid.cells[r][ci] } : null;
        }
      }
      return null;
    }

    function render() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (!grid || !base || grid.cells.length < 2 || grid.cols < 2) return;
      if (mode === 'ridge') { renderRidge(); return; }
      const { rows, cols } = dims();
      const L = layout();
      const { k, ox, oy, ca, sa, cb, sb, hh } = L;
      if (!order) order = drawOrder(rows, cols, view);
      const nv = rows * cols;
      if (!vxy || vxy.length !== nv * 2) vxy = new Float32Array(nv * 2);
      const hs = new Float64Array(nv), bx = new Float64Array(nv), by = new Float64Array(nv);
      const hk = hh * ds * cb * k;
      for (let r = 0; r < rows; r++) {
        const z = (rows - 1) / 2 - r;
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c, x = c - (cols - 1) / 2, zr = -x * sa + z * ca;
          hs[i] = base[i] * hh * ds;
          bx[i] = ox + (x * ca + z * sa) * k;
          by[i] = oy - zr * sb * k;
          vxy[i * 2] = bx[i]; vxy[i * 2 + 1] = by[i] - base[i] * hk;
        }
      }
      ctx.lineJoin = 'round';
      ctx.lineWidth = 0.6;
      const X = [0, 0, 0, 0], Y = [0, 0, 0, 0];
      const fill = (style) => {
        ctx.beginPath(); ctx.moveTo(X[0], Y[0]);
        for (let q = 1; q < 4; q++) ctx.lineTo(X[q], Y[q]);
        ctx.closePath(); ctx.fillStyle = style; ctx.fill(); ctx.strokeStyle = style; ctx.stroke();
      };
      // 바닥(높이 0)까지 내려오는 벽: 보이는 가장자리만, 메시보다 먼저
      const edges = [ // [시작 꼭짓점, 증가폭, 개수, dx, dz]
        [(rows - 1) * cols, 1, cols - 1, 0, -1], [0, 1, cols - 1, 0, 1],
        [0, cols, rows - 1, -1, 0], [cols - 1, cols, rows - 1, 1, 0],
      ];
      for (const [s0, inc, n, dx, dz] of edges) {
        if (!(-dx * sa + dz * ca < -1e-6)) continue;
        const style = dx * ca + dz * sa < 0 || dx === 0 ? pal.wallBright : pal.wallDim;
        for (let q = 0; q < n; q++) {
          const a = s0 + q * inc, b = a + inc;
          X[0] = bx[a]; Y[0] = by[a] - hs[a] * cb * k; X[1] = bx[b]; Y[1] = by[b] - hs[b] * cb * k;
          X[2] = bx[b]; Y[2] = by[b]; X[3] = bx[a]; Y[3] = by[a];
          fill(style);
        }
      }
      // 메시: 사각형마다 네 꼭짓점 평균 깊이로 색, 면 법선으로 음영
      const qc = cols - 1, min = grid.min < 0 ? -grid.min : 0;
      if (!polys || polys.length !== order.length * 8) polys = new Float32Array(order.length * 8);
      for (let n = 0; n < order.length; n++) {
        const q = order[n], qy = (q / qc) | 0, c = q - qy * qc;
        const v00 = qy * cols + c, v01 = v00 + 1, v10 = v00 + cols, v11 = v10 + 1;
        const avg = (base[v00] + base[v01] + base[v10] + base[v11]) / 4;
        const pi = min > 0 ? Math.round(clamp(avg / min, 0, 1) * (STEPS - 1)) : 0;
        const dhdx = (hs[v01] + hs[v11] - hs[v00] - hs[v10]) / 2;
        const dhdz = -(hs[v10] + hs[v11] - hs[v00] - hs[v01]) / 2; // 행이 커질수록 z 는 작아짐
        const si = Math.round((shadeAt(dhdx, dhdz, view.yaw) - SHADE_MIN) / (1 - SHADE_MIN) * (SHADES - 1));
        const vs = [v00, v01, v11, v10];
        for (let t = 0; t < 4; t++) { X[t] = vxy[vs[t] * 2]; Y[t] = vxy[vs[t] * 2 + 1]; }
        fill(pal.mesh[pi * SHADES + si]);
        const o8 = q * 8;
        for (let t = 0; t < 4; t++) { polys[o8 + t * 2] = X[t]; polys[o8 + t * 2 + 1] = Y[t]; }
      }
      drawHover(rows, cols);
      drawLabels(rows, cols, bx, by);
    }

    // 호버한 셀의 발자국(이웃 꼭짓점과의 중점으로 만든 사각형)을 밝은 1px 테두리로 한 번 더 그린다.
    function drawHover(rows, cols) {
      if (!hover || hover.yi < 0 || hover.yi >= rows || hover.ci < 0 || hover.ci >= cols) return;
      const at = (r, c) => { const i = clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1); return [vxy[i * 2], vxy[i * 2 + 1]]; };
      const me = at(hover.yi, hover.ci);
      const mid = (r, c) => { const n = at(r, c); return [(me[0] + n[0]) / 2, (me[1] + n[1]) / 2]; };
      const up = mid(hover.yi - 1, hover.ci), dn = mid(hover.yi + 1, hover.ci);
      const lf = mid(hover.yi, hover.ci - 1), rt = mid(hover.yi, hover.ci + 1);
      // 마름모 대신 두 축의 중점을 이은 평행사변형: (lf+up-me) 등
      const pts = [[lf[0] + up[0] - me[0], lf[1] + up[1] - me[1]], [rt[0] + up[0] - me[0], rt[1] + up[1] - me[1]],
        [rt[0] + dn[0] - me[0], rt[1] + dn[1] - me[1]], [lf[0] + dn[0] - me[0], lf[1] + dn[1] - me[1]]];
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let q = 1; q < 4; q++) ctx.lineTo(pts[q][0], pts[q][1]);
      ctx.closePath(); ctx.lineWidth = 1; ctx.strokeStyle = colors.hover; ctx.stroke();
    }

    function drawLabels(rows, cols, bx, by) {
      ctx.font = colors.font; ctx.lineJoin = 'round'; ctx.lineWidth = 4;
      ctx.strokeStyle = colors.bg; ctx.fillStyle = colors.text;
      const text = (s, x, y) => { ctx.strokeText(s, x, y); ctx.fillText(s, x, y); };
      // 연도: 왼쪽 가장자리 꼭짓점 왼쪽 10px(바닥 높이), 화면 간격 16px 이상이 되게 자동 간격
      const years = grid.years;
      const gap = Math.hypot(bx[cols] - bx[0], by[cols] - by[0]) || 1;
      let step = Math.max(1, Math.ceil(18 / gap));
      if (step > 1) step = step <= 2 ? 2 : step <= 5 ? 5 : 10;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (let r = 0; r < rows; r++) {
        if (step > 1 && years[r] % step !== 0) continue;
        text(String(years[r]), bx[r * cols] - 14, by[r * cols]);
      }
      // 분기: 앞 가장자리 꼭짓점 아래 14px
      const q = cols === 12 ? [0, 3, 6, 9] : [0, 13, 26, 39];
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let m = 0; m < 4; m++) {
        const i = (rows - 1) * cols + q[m];
        text([1, 4, 7, 10][m] + '월', bx[i], by[i] + 14);
      }
    }

    function hitTest(px, py) {
      if (mode === 'ridge') return hitRidge(px, py);
      if (!grid || !polys || !order || !vxy) return null;
      const { cols } = dims(), qc = cols - 1;
      for (let n = order.length - 1; n >= 0; n--) {
        const q = order[n], o8 = q * 8;
        if (!pointInQuad(px, py, polys.subarray(o8, o8 + 8))) continue;
        const qy = (q / qc) | 0, c = q - qy * qc;
        let best = -1, bd = Infinity; // 사각형의 네 꼭짓점(셀 중심) 중 가장 가까운 셀
        for (const [dy, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
          const i = (qy + dy) * cols + c + dc;
          const d = (vxy[i * 2] - px) ** 2 + (vxy[i * 2 + 1] - py) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
        const yi = (best / cols) | 0, ci = best - yi * cols;
        const cell = grid.cells[yi][ci];
        return cell ? { yi, ci, cell } : null;
      }
      return null;
    }

    function cellPoint(yi, ci) {
      if (mode === 'ridge') {
        const r = rg && rg.rows[yi];
        return r ? { x: r.xs[ci], y: r.ys[ci] } : null;
      }
      if (!vxy || !grid) return null;
      const i = yi * grid.cols + ci;
      return i * 2 + 1 < vxy.length ? { x: vxy[i * 2], y: vxy[i * 2 + 1] } : null;
    }

    return {
      setData(g) { hover = null; rowMin = null; rg = null; grid = g; base = g && g.cells && g.cells.length ? fillHeights(g) : null; order = null; polys = null; vxy = null; lay = null; },
      setView(v) { view = clampView(Object.assign({}, view, v)); order = null; lay = null; },
      getView() { return Object.assign({}, view); },
      setMode(m) { mode = m === 'ridge' ? 'ridge' : 'mesh'; hover = null; },
      getMode() { return mode; },
      hitRidge,
      setHover(h) { hover = h && Number.isInteger(h.yi) && Number.isInteger(h.ci) ? { yi: h.yi, ci: h.ci } : null; },
      setDepthScale(s) { ds = clamp(Number.isFinite(s) ? s : 1, 0, 1); },
      setColors(c) { colors = Object.assign({}, colors, c); buildPalette(); },
      render, resize() { measure(); },
      hitTest, cellPoint,
      destroy() { grid = null; base = null; order = null; polys = null; vxy = null; lay = null; },
    };
  }

  return { create, ridgeRows, easeOutCubic, lerpView, project, drawOrder, colorAt, shadeAt, fillHeights, clampView, DEFAULT_VIEW };
});
