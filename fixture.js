// ==================== 定位点与夹具对齐分析（纯前端，无后端） ====================
// 定位点分三层设置：
//   ① 主定位 primary：最多 2 个，方向可组合多选（如 XZ），至少 1 个方向；
//   ② 副定位 secondary：单一方向（如 Z），数量不限；
//   ③ 其余副定位 tertiary：单一方向（如 Y），同方向可多处。
// 基准偏置按方向分组平均：某方向偏置 = 约束该方向的定位点偏差取平均；未被任何定位约束的方向不补偿。
// 不含宿主握手、不回写模型上下文。

const MAX_PRIMARY = 2;
const ROLE_LABEL = { primary: '主定位', secondary: '副定位', tertiary: '其余副' };
const ROLE_ROLES = ['primary', 'secondary', 'tertiary'];

// datumMap: name -> { role: 'primary'|'secondary'|'tertiary', axes: ['X'|'Y'|'Z'] }
const datumMap = {};

function isDatum(name) {
  return Object.prototype.hasOwnProperty.call(datumMap, name);
}
function getDatumRole(name) {
  return datumMap[name] ? datumMap[name].role : null;
}
function getDatumAxes(name) {
  return datumMap[name] ? datumMap[name].axes.slice() : [];
}
function primaryCount() {
  return Object.values(datumMap).filter(d => d.role === 'primary').length;
}

const datumList = document.getElementById('datumList');
const analyzeFixtureBtn = document.getElementById('analyzeFixtureBtn');
const clearDatumBtn = document.getElementById('clearDatumBtn');
const fixtureResult = document.getElementById('fixtureResult');

// 取偏差绝对值最大的轴，作为新定位点的默认方向
function largestAxis(p) {
  const arr = [['X', Math.abs(p.dx || 0)], ['Y', Math.abs(p.dy || 0)], ['Z', Math.abs(p.dz || 0)]];
  arr.sort((a, b) => b[1] - a[1]);
  return arr[0][0];
}

function addDatum(name, pt) {
  if (!Object.prototype.hasOwnProperty.call(datumMap, name)) {
    datumMap[name] = { role: 'secondary', axes: [largestAxis(pt)] };
  }
}
function removeDatum(name) {
  delete datumMap[name];
}
function clearDatumAll() {
  Object.keys(datumMap).forEach(k => delete datumMap[k]);
}

// 通知其他模块（如仿真表）定位定义已变更，刷新徽标/芯片
function notifyDatumChanged() {
  if (typeof window.__onDatumChanged === 'function') window.__onDatumChanged();
}

// 切换某定位点约束的方向（供夹具面板与仿真表共用）：
// 主定位方向可多选（至少保留 1 个）；副定位/其余副为单选，切换即替换。
function toggleDatumAxis(name, axis) {
  const entry = datumMap[name];
  if (!entry) return;
  if (entry.role === 'primary') {
    if (entry.axes.includes(axis)) {
      if (entry.axes.length <= 1) return; // 主定位至少 1 个方向
      entry.axes = entry.axes.filter(x => x !== axis);
    } else {
      entry.axes.push(axis);
    }
  } else {
    entry.axes = [axis];
  }
  renderDatumList();
  notifyDatumChanged();
}

// 渲染定位点勾选列表（基于全集 dataPoints，不受筛选条件影响）
function renderDatumList() {
  if (!datumList) return;
  datumList.innerHTML = '';
  if (!dataPoints.length) {
    datumList.innerHTML = '<div class="text-slate-400">暂无可选测点，请先导入 Excel</div>';
    return;
  }

  dataPoints.forEach(pt => {
    const entry = datumMap[pt.name];
    const checked = !!entry;
    const row = document.createElement('div');
    row.className = 'rounded-lg px-2 py-1.5 hover:bg-slate-50' + (checked ? ' bg-amber-50/60' : '');

    const dev = `${pt.dx >= 0 ? '+' : ''}${pt.dx.toFixed(2)} / ${pt.dy >= 0 ? '+' : ''}${pt.dy.toFixed(2)} / ${pt.dz >= 0 ? '+' : ''}${pt.dz.toFixed(2)}`;

    // 第一行：勾选框 + 名称 + 偏差
    const head = document.createElement('div');
    head.className = 'flex items-center gap-2';
    head.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} class="w-4 h-4 accent-amber-500" aria-label="定位点 ${escapeHtml(pt.name)}">
      <label class="flex-1 text-slate-700 truncate">${escapeHtml(pt.name)}</label>
      <span class="font-mono text-[11px] text-slate-500">${dev}</span>`;

    const box = head.querySelector('input');

    // 第二行：层级选择 + 方向选择（未勾选时禁用）
    const ctrl = document.createElement('div');
    ctrl.className = 'flex items-center gap-2 mt-1 ml-6 flex-wrap';

    const roleSel = document.createElement('select');
    roleSel.className = 'px-1.5 py-1 rounded border border-slate-200 text-[11px] outline-none bg-white';
    roleSel.innerHTML = ROLE_ROLES.map(r => `<option value="${r}">${ROLE_LABEL[r]}</option>`).join('');
    roleSel.disabled = !checked;
    if (entry) roleSel.value = entry.role;

    const axisWrap = document.createElement('div');
    axisWrap.className = 'flex items-center gap-2 text-[11px] text-slate-600';

    function renderAxisControls() {
      if (!entry) { axisWrap.innerHTML = ''; return; }
      const multi = entry.role === 'primary';
      axisWrap.innerHTML = '';
      ['X', 'Y', 'Z'].forEach(a => {
        const lab = document.createElement('label');
        lab.className = 'flex items-center gap-1 cursor-pointer';
        const on = entry.axes.includes(a);
        if (multi) {
          lab.innerHTML = `<input type="checkbox" value="${a}" ${on ? 'checked' : ''} class="w-3.5 h-3.5 accent-amber-500"> ${a}`;
          const cb = lab.querySelector('input');
          cb.addEventListener('change', () => {
            if (cb.checked) {
              if (!entry.axes.includes(a)) entry.axes.push(a);
            } else {
              // 主定位至少保留 1 个方向
              if (entry.axes.length <= 1) { cb.checked = true; return; }
              entry.axes = entry.axes.filter(x => x !== a);
            }
            notifyDatumChanged();
          });
        } else {
          lab.innerHTML = `<input type="radio" name="axis-${pt.name}" value="${a}" ${on ? 'checked' : ''} class="w-3.5 h-3.5 accent-amber-500"> ${a}`;
          const rd = lab.querySelector('input');
          rd.addEventListener('change', () => { entry.axes = [a]; notifyDatumChanged(); });
        }
        axisWrap.appendChild(lab);
      });
    }
    renderAxisControls();

    roleSel.addEventListener('change', () => {
      const next = roleSel.value;
      if (next === 'primary') {
        // 主定位上限 2 个
        const isSelf = entry.role === 'primary';
        if (!isSelf && primaryCount() >= MAX_PRIMARY) {
          roleSel.value = entry.role;
          flashBadge(`主定位最多 ${MAX_PRIMARY} 个，请先减少主定位`);
          return;
        }
      }
      entry.role = next;
      // 非主定位收敛为单选
      if (next !== 'primary') {
        const keep = entry.axes[0] || largestAxis(pt);
        entry.axes = [keep];
      } else if (entry.axes.length === 0) {
        entry.axes = [largestAxis(pt)];
      }
      renderDatumList();
      render();
      notifyDatumChanged();
    });

    box.addEventListener('change', () => {
      if (box.checked) {
        addDatum(pt.name, pt);
      } else {
        removeDatum(pt.name);
      }
      renderDatumList();
      render();
      notifyDatumChanged();
    });

    ctrl.appendChild(roleSel);
    ctrl.appendChild(axisWrap);
    row.appendChild(head);
    row.appendChild(ctrl);
    datumList.appendChild(row);
  });

  const badge = document.getElementById('datumCountBadge');
  if (badge) badge.textContent = `主 ${primaryCount()}/${MAX_PRIMARY} · 副 ${Object.values(datumMap).filter(d => d.role !== 'primary').length} 点`;
}

function flashBadge(msg) {
  const badge = document.getElementById('datumCountBadge');
  if (!badge) return;
  const old = badge.textContent;
  badge.textContent = msg;
  badge.className = 'ml-auto text-[11px] font-normal text-rose-600 bg-rose-50 px-2 py-0.5 rounded-full';
  setTimeout(() => { badge.textContent = old; badge.className = 'ml-auto text-[11px] font-normal text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full'; }, 1800);
}

if (clearDatumBtn) {
  clearDatumBtn.addEventListener('click', () => {
    clearDatumAll();
    renderDatumList();
    render();
  });
}

// 按名称粗分特征类别，用于看超差集中在哪一类型面/孔位
function groupKind(name) {
  const n = String(name).trim();
  if (/^P\s*\d+/.test(n)) return '曲面点';
  if (n.includes('圆')) return '圆孔/圆特征';
  if (n.includes('矩形')) return '矩形/方孔';
  if (n.includes('槽')) return '槽特征';
  if (/H\d$/.test(n)) return 'H 形面';
  if (/^\d+$/.test(n)) return '数字编号点';
  if (/^[A-Za-z]+\d+$/.test(n)) return '字母编号点';
  return '其他';
}

// 校验定位约束合规性，返回分组与问题清单
function validateDatums(pts) {
  const issues = [];
  const entries = Object.entries(datumMap).map(([name, d]) => {
    const pt = pts.find(p => p.name === name);
    return { name, role: d.role, axes: d.axes.slice(), pt };
  }).filter(e => e.pt);

  const primaries = entries.filter(e => e.role === 'primary');
  const secondaries = entries.filter(e => e.role === 'secondary');
  const tertiaries = entries.filter(e => e.role === 'tertiary');

  if (primaries.length > MAX_PRIMARY) issues.push(`主定位 ${primaries.length} 个，超过上限 ${MAX_PRIMARY} 个`);
  primaries.forEach(e => { if (e.axes.length === 0) issues.push(`主定位 ${e.name} 未指定定位方向`); });
  [...secondaries, ...tertiaries].forEach(e => {
    if (e.axes.length !== 1) issues.push(`${ROLE_LABEL[e.role]} ${e.name} 方向应为单一方向`);
  });

  return { entries, primaries, secondaries, tertiaries, issues };
}

// ==================== 基准对齐与偏差分析 ====================
function analyzeFixture() {
  const pts = dataPoints;
  if (!pts.length) return { text: '暂无测点，请先导入 Excel。', structured: null, advice: [] };

  const v = validateDatums(pts);
  const datum = v.entries;

  // 基准偏置：按方向分组平均。某方向偏置 = 约束该方向的定位点偏差平均；未约束方向为 0。
  const t = { x: 0, y: 0, z: 0 };
  ['X', 'Y', 'Z'].forEach(k => {
    const key = k.toLowerCase();
    const g = datum.filter(e => e.axes.includes(k));
    if (g.length) t[key] = g.reduce((s, e) => s + e.pt['d' + key], 0) / g.length;
  });

  // 逐点：原始偏差 d；平移对齐后残余 r = d - t（仅补偿被约束方向）
  const residual = pts.map(p => {
    const dx = p.mx - p.nx, dy = p.my - p.ny, dz = p.mz - p.nz;
    const rx = dx - t.x, ry = dy - t.y, rz = dz - t.z;
    return { name: p.name, dx, dy, dz, rx, ry, rz,
      before: Math.hypot(dx, dy, dz), after: Math.hypot(rx, ry, rz) };
  });

  // 分轴统计（原始偏差口径，超差判定沿用各轴公差）；list 存该轴全部超差点，按 |偏差| 降序
  const axis = {
    X: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0, list: [] },
    Y: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0, list: [] },
    Z: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0, list: [] }
  };
  pts.forEach(p => {
    [['X', p.dx, p.outX], ['Y', p.dy, p.outY], ['Z', p.dz, p.outZ]].forEach(([k, v2, o]) => {
      if (!o) return;
      const a = axis[k];
      a.count++; a.sum += v2;
      if (v2 > 0) a.pos++; else if (v2 < 0) a.neg++;
      if (Math.abs(v2) > a.maxAbs) { a.maxName = p.name; a.maxValue = v2; a.maxAbs = Math.abs(v2); }
      a.list.push({ name: p.name, value: v2 });
    });
  });
  ['X', 'Y', 'Z'].forEach(k => axis[k].list.sort((a, b) => Math.abs(b.value) - Math.abs(a.value)));

  // 矢量同向度：各偏差矢量与平均方向的夹角余弦均值
  const dMean = pts.reduce((acc, p) => ({ x: acc.x + p.dx, y: acc.y + p.dy, z: acc.z + p.dz }), { x: 0, y: 0, z: 0 });
  const meanLen = Math.hypot(dMean.x, dMean.y, dMean.z);
  let coherence = 0;
  if (meanLen > 1e-9) {
    dMean.x /= meanLen; dMean.y /= meanLen; dMean.z /= meanLen;
    const cos = pts.map(p => {
      const len = Math.hypot(p.dx, p.dy, p.dz);
      return len > 1e-9 ? (p.dx * dMean.x + p.dy * dMean.y + p.dz * dMean.z) / len : 0;
    });
    coherence = cos.reduce((a, b) => a + b, 0) / cos.length;
  }

  const beforeMax = Math.max(...residual.map(r => r.before), 0);
  const afterMax = Math.max(...residual.map(r => r.after), 0);
  const convergence = beforeMax > 1e-9 ? 1 - afterMax / beforeMax : 0;

  const datumResidual = datum.map(e => {
    const rx = e.pt.dx - t.x, ry = e.pt.dy - t.y, rz = e.pt.dz - t.z;
    return { name: e.name, role: e.role, axes: e.axes, dx: e.pt.dx, dy: e.pt.dy, dz: e.pt.dz, after: Math.hypot(rx, ry, rz) };
  });
  const weak = datumResidual.filter(d => d.after > 0.5);

  const outCount = pts.filter(p => p.outX || p.outY || p.outZ).length;
  const rate = pts.length ? Number((outCount / pts.length * 100).toFixed(1)) : 0;

  // 超差点富信息：偏差模长、超差轴（供类别聚类等参考）
  const outPts = pts.filter(p => p.outX || p.outY || p.outZ).map(p => {
    const len = Math.hypot(p.dx, p.dy, p.dz);
    const axes = [];
    if (p.outX) axes.push('X');
    if (p.outY) axes.push('Y');
    if (p.outZ) axes.push('Z');
    return { name: p.name, len, axes, n: axes.length, dx: p.dx, dy: p.dy, dz: p.dz };
  });

  // 副/其余副按方向分组展示（同方向可多处）
  function groupByAxis(list) {
    return ['X', 'Y', 'Z'].map(a => ({ axis: a, pts: list.filter(e => e.axes.includes(a)).map(e => e.name) }))
      .filter(x => x.pts.length);
  }
  const secondaryGroups = groupByAxis(v.secondaries);
  const tertiaryGroups = groupByAxis(v.tertiaries);

  // 规则建议
  const advice = [];
  if (!datum.length) {
    advice.push('尚未勾选定位点，当前仅为原始偏差统计；勾选主/副定位后可做基准对齐。');
  } else {
    const axisShift = [['X', t.x], ['Y', t.y], ['Z', t.z]].filter(([, val]) => Math.abs(val) > 0.1);
    if (axisShift.length) {
      axisShift.forEach(([k, val]) => advice.push(`定位点 ${k} 向整体${val >= 0 ? '正' : '负'}偏 ${Math.abs(val).toFixed(3)}：优先检查 ${k} 向定位销/挡块/支撑是否松动、磨损或偏置。`));
    } else {
      advice.push('定位点各向偏置都很小，基准基本到位；超差点更可能来自工件本体或型面，而非夹具整体平移。');
    }
    if (convergence > 0.3) advice.push(`对齐后最大残余由 ${beforeMax.toFixed(3)} 收敛到 ${afterMax.toFixed(3)}，同向度 ${coherence.toFixed(2)}，多数偏差来自基准偏置而非本体超差。`);
    if (weak.length) advice.push(`定位点 ${weak.map(w => w.name).join('、')} 对齐后残余仍偏大（>0.5），需复核该基准是否松动或测量状态是否稳定。`);
    // 同方向多点：提示为平均分配
    [...secondaryGroups, ...tertiaryGroups].forEach(g => {
      if (g.pts.length > 1) advice.push(`${g.axis} 方向有 ${g.pts.length} 个定位点（${g.pts.join('、')}），该方向偏置已按这 ${g.pts.length} 点偏差平均分配。`);
    });
  }
  ['X', 'Y', 'Z'].forEach(k => {
    const a = axis[k];
    if (a.count && a.pos >= a.count * 0.7) advice.push(`${k} 向超差集中在正偏（${a.pos}/${a.count}），偏向胀出/滑移方向，复查对应型面与压紧。`);
    else if (a.count && a.neg >= a.count * 0.7) advice.push(`${k} 向超差集中在负偏（${a.neg}/${a.count}），偏向收缩/滑移方向，复查对应定位与支撑。`);
  });

  // ==================== 分轴规律研判 + 全局规律 + 超差点清单 ====================
  function axisLeanOf(a) {
    if (!a.count) return 'none';
    if (a.pos >= a.count * 0.7) return 'pos';
    if (a.neg >= a.count * 0.7) return 'neg';
    return 'mixed';
  }
  const axisNarratives = ['X', 'Y', 'Z'].map(k => {
    const a = axis[k];
    if (!a.count) return `${k} 向：无超差点。`;
    const avg = a.sum / a.count;
    const lean = axisLeanOf(a);
    const posAvg = a.pos ? (a.list.filter(x => x.value > 0).reduce((s, x) => s + x.value, 0) / a.pos) : 0;
    const negAvg = a.neg ? (a.list.filter(x => x.value < 0).reduce((s, x) => s + x.value, 0) / a.neg) : 0;
    const leanText = lean === 'pos' ? '同向正偏（有规律）'
      : lean === 'neg' ? '同向负偏（有规律）' : '正负混杂（方向分散，无统一规律）';
    let detail = '';
    if (a.pos) detail += `正偏 ${a.pos} 点、均值 +${posAvg.toFixed(3)}`;
    if (a.neg) detail += `${a.pos ? '，' : ''}负偏 ${a.neg} 点、均值 ${negAvg.toFixed(3)}`;
    return `${k} 向：超差 ${a.count} 点，平均 ${avg >= 0 ? '+' : ''}${avg.toFixed(3)}，${leanText}；${detail}。最偏 ${a.maxName}（${a.maxValue >= 0 ? '+' : ''}${a.maxValue.toFixed(3)}）。`;
  });

  const leanCount = ['X', 'Y', 'Z'].filter(k => axisLeanOf(axis[k]) !== 'mixed').length;
  let globalPattern;
  if (convergence > 0.3 && coherence >= 0.5) {
    globalPattern = '整体呈同向平移/滑移规律，偏差主要由基准整体偏置造成，优先校正定位方向。';
  } else if (leanCount === 3) {
    globalPattern = '三轴方向都比较集中，型面存在定向胀缩规律；结合对齐收敛情况，需判断是基准偏置还是本体回弹变形。';
  } else if (coherence >= 0.5) {
    globalPattern = '各点矢量方向较一致，整体存在同向偏移规律。';
  } else {
    globalPattern = '各点方向分散、正负混杂，以局部独立超差为主，没有统一的整体偏移规律。';
  }

  const globalVerdict = [];
  if (!datum.length) {
    globalVerdict.push('未勾选定位点：以下为原始偏差分布，无法判断基准偏置；勾选主/副定位后可评估整体对齐。');
  } else {
    if (weak.length) {
      globalVerdict.push(`基准状态：定位点 ${weak.map(w => w.name).join('、')} 对齐后残余仍 >0.5，基准本身可能松动、磨损或测量不稳，先复核；基准修稳前，对齐结论仅供参考。`);
    } else {
      globalVerdict.push('基准状态：所勾选定位点对齐后残余都较小，基准点本身基本稳定。');
    }
    globalVerdict.push(globalPattern);
    if (convergence <= 0) {
      globalVerdict.push(`对齐后残余未下降（收敛度 ${(convergence * 100).toFixed(1)}%），整体平移解释不了这批超差，重点在工件本体、型面回弹与局部压紧。`);
    }
  }

  // 定位约束分层清单
  const datumLines = [];
  datumLines.push(`主定位 ${v.primaries.length}/${MAX_PRIMARY}：` +
    (v.primaries.length ? v.primaries.map(e => `${e.name}（${e.axes.join('')}）`).join('、') : '未设置'));
  if (v.secondaries.length) {
    datumLines.push('副定位 ' + secondaryGroups.map(g => `${g.axis}：${g.pts.join('、')}`).join('；'));
  }
  if (v.tertiaries.length) {
    datumLines.push('其余副 ' + tertiaryGroups.map(g => `${g.axis}：${g.pts.join('、')}`).join('；'));
  }
  if (v.issues.length) datumLines.push('⚠ ' + v.issues.join('；'));

  // 末尾清单：按轴分组，组内 |偏差| 降序，列出全部超差点
  const listLines = ['X', 'Y', 'Z'].map(k => {
    const a = axis[k];
    if (!a.count) return '';
    return `${k} 轴超差（从大到小）：` + a.list.map(x => `${x.name} ${x.value >= 0 ? '+' : ''}${x.value.toFixed(3)}`).join('、');
  }).filter(Boolean);

  // 类别聚类（参考）
  const kindMap = {};
  outPts.forEach(p => { const k = groupKind(p.name); kindMap[k] = (kindMap[k] || 0) + 1; });
  const kindTop = Object.entries(kindMap).sort((a, b) => b[1] - a[1]).slice(0, 2);
  const kindLine = kindTop.length ? `超差集中：${kindTop.map(([k, n]) => `${k} ${n} 点`).join('、')}。` : '';

  const verdict = [...axisNarratives, ...globalVerdict];
  if (kindLine) verdict.push(kindLine);

  const lines = [];
  lines.push(`测点总数 ${pts.length}；超差点 ${outCount}；不合格率 ${rate}%。`);
  if (datum.length) lines.push(`定位点 ${datum.length} 个，基准偏置 X ${t.x.toFixed(3)}，Y ${t.y.toFixed(3)}，Z ${t.z.toFixed(3)}。`);
  lines.push(`对齐前最大偏差 ${beforeMax.toFixed(3)}，对齐后最大残余 ${afterMax.toFixed(3)}，收敛度 ${(convergence * 100).toFixed(1)}%，矢量同向度 ${coherence.toFixed(2)}。`);

  const structured = {
    total: pts.length, outCount, rate,
    datum: { count: datum.length, meanOffset: t, points: datumResidual },
    residual: { beforeMax, afterMax, convergence, points: residual },
    vector: { avgLen: meanLen, meanDir: dMean, coherence },
    axisSummary: axis,
    axisNarratives, globalVerdict, listLines, datumLines,
    verdict, advice,
    text: lines.join('\n')
  };
  return { text: lines.join('\n'), structured, advice, verdict, axisNarratives, globalVerdict, listLines, datumLines };
}

// 渲染结果区：定位约束 → 分轴规律 → 全局研判 → 基础统计 → 超差清单 → 建议
function renderFixtureResult(result) {
  if (!fixtureResult) return;
  const parts = [];
  if (result.datumLines && result.datumLines.length) {
    parts.push('【定位约束】\n' + result.datumLines.map(a => '· ' + a).join('\n'));
  }
  if (result.axisNarratives && result.axisNarratives.length) {
    parts.push('【分轴规律】\n' + result.axisNarratives.map(a => '· ' + a).join('\n'));
  }
  if (result.globalVerdict && result.globalVerdict.length) {
    parts.push('【全局研判】\n' + result.globalVerdict.map(a => '· ' + a).join('\n'));
  }
  if (result.text) parts.push(result.text);
  if (result.listLines && result.listLines.length) {
    parts.push('【超差点清单（按偏差从大到小）】\n' + result.listLines.join('\n'));
  }
  if (result.advice && result.advice.length) {
    parts.push('【建议】\n' + result.advice.map(a => '· ' + a).join('\n'));
  }
  fixtureResult.textContent = parts.join('\n\n') || '暂无结果。';
}

if (analyzeFixtureBtn) {
  analyzeFixtureBtn.addEventListener('click', () => {
    const result = analyzeFixture();
    renderFixtureResult(result);
  });
}

// 供 analyze() 完成后刷新勾选列表；供其他模块清空定位
window.__refreshDatum = renderDatumList;
window.__clearDatum = clearDatumAll;
window.__toggleDatumAxis = toggleDatumAxis;
