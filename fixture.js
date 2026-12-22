// ==================== 定位点与夹具对齐分析（纯前端，无后端） ====================
// 定位点（基准/定位销/压紧点）在页面手动勾选；基于定位点质心做整体平移对齐，
// 计算对齐前最大偏差、对齐后残余、收敛度、矢量同向度，并按 X/Y/Z 分轴统计，
// 最后给出规则性调整方向建议。不含宿主握手、不回写模型上下文。

const datumNames = new Set();

function isDatum(name) {
  return datumNames.has(name);
}

const datumList = document.getElementById('datumList');
const analyzeFixtureBtn = document.getElementById('analyzeFixtureBtn');
const clearDatumBtn = document.getElementById('clearDatumBtn');
const fixtureResult = document.getElementById('fixtureResult');

// 渲染定位点勾选列表（基于全集 dataPoints，不受筛选条件影响）
function renderDatumList() {
  if (!datumList) return;
  datumList.innerHTML = '';
  if (!dataPoints.length) {
    datumList.innerHTML = '<div class="text-slate-400">暂无可选测点，请先导入 Excel</div>';
    return;
  }
  dataPoints.forEach(pt => {
    const checked = datumNames.has(pt.name);
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer hover:bg-slate-50' + (checked ? ' bg-amber-50/60' : '');
    const dev = `${pt.dx >= 0 ? '+' : ''}${pt.dx.toFixed(2)} / ${pt.dy >= 0 ? '+' : ''}${pt.dy.toFixed(2)} / ${pt.dz >= 0 ? '+' : ''}${pt.dz.toFixed(2)}`;
    row.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} class="w-4 h-4 accent-amber-500" aria-label="定位点 ${escapeHtml(pt.name)}">
      <label class="flex-1 text-slate-700 truncate">${escapeHtml(pt.name)}</label>
      <span class="font-mono text-[11px] text-slate-500">${dev}</span>`;
    const box = row.querySelector('input');
    row.addEventListener('click', (e) => {
      // 点在勾选框上时浏览器已切换状态，不再二次翻转；点在文字/行上才手动切换
      if (e.target !== box) box.checked = !box.checked;
      toggleDatum(pt.name, box.checked);
    });
    datumList.appendChild(row);
  });
}

function toggleDatum(name, on) {
  if (on) datumNames.add(name); else datumNames.delete(name);
  renderDatumList();
  render(); // 刷新 3D 高亮
}

if (clearDatumBtn) {
  clearDatumBtn.addEventListener('click', () => {
    datumNames.clear();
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

// ==================== 基准对齐与偏差分析 ====================
function analyzeFixture() {
  const pts = dataPoints;
  if (!pts.length) return { text: '暂无测点，请先导入 Excel。', structured: null, advice: [] };

  const datum = pts.filter(p => datumNames.has(p.name));

  // 定位点质心偏移：实测质心 - 名义质心（基准整体偏置）
  const t = { x: 0, y: 0, z: 0 };
  if (datum.length) {
    datum.forEach(p => { t.x += p.mx - p.nx; t.y += p.my - p.ny; t.z += p.mz - p.nz; });
    t.x /= datum.length; t.y /= datum.length; t.z /= datum.length;
  }

  // 逐点：原始偏差 d；平移对齐后残余 r = d - t
  const residual = pts.map(p => {
    const dx = p.mx - p.nx, dy = p.my - p.ny, dz = p.mz - p.nz;
    const rx = dx - t.x, ry = dy - t.y, rz = dz - t.z;
    return { name: p.name, dx, dy, dz, rx, ry, rz,
      before: Math.hypot(dx, dy, dz), after: Math.hypot(rx, ry, rz) };
  });

  // 分轴统计（原始偏差口径，超差判定沿用各轴公差）
  const axis = {
    X: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0 },
    Y: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0 },
    Z: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0 }
  };
  pts.forEach(p => {
    [['X', p.dx, p.outX], ['Y', p.dy, p.outY], ['Z', p.dz, p.outZ]].forEach(([k, v, o]) => {
      if (!o) return;
      const a = axis[k];
      a.count++; a.sum += v;
      if (v > 0) a.pos++; else if (v < 0) a.neg++;
      if (Math.abs(v) > a.maxAbs) { a.maxName = p.name; a.maxValue = v; a.maxAbs = Math.abs(v); }
    });
  });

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

  const datumResidual = datum.map(p => {
    const rx = (p.mx - p.nx) - t.x, ry = (p.my - p.ny) - t.y, rz = (p.mz - p.nz) - t.z;
    return { name: p.name, dx: p.mx - p.nx, dy: p.my - p.ny, dz: p.mz - p.nz, after: Math.hypot(rx, ry, rz) };
  });
  const weak = datumResidual.filter(d => d.after > 0.5);

  const outCount = pts.filter(p => p.outX || p.outY || p.outZ).length;
  const rate = pts.length ? Number((outCount / pts.length * 100).toFixed(1)) : 0;

  // 超差点富信息：偏差模长、超差轴、是否跨轴
  const outPts = pts.filter(p => p.outX || p.outY || p.outZ).map(p => {
    const len = Math.hypot(p.dx, p.dy, p.dz);
    const axes = [];
    if (p.outX) axes.push('X');
    if (p.outY) axes.push('Y');
    if (p.outZ) axes.push('Z');
    return { name: p.name, len, axes, n: axes.length, dx: p.dx, dy: p.dy, dz: p.dz };
  });
  const byLen = [...outPts].sort((a, b) => b.len - a.len);
  const topPts = byLen.slice(0, 3);
  const multiAxis = byLen.filter(p => p.n >= 2);
  const singleAxis = byLen.filter(p => p.n === 1);

  // 分轴方向倾向：胀出 / 收缩 / 分散
  const axisLean = ['X', 'Y', 'Z'].map(k => {
    const a = axis[k];
    if (!a.count) return { k, lean: 'none', count: 0 };
    let lean = 'none';
    if (a.pos >= a.count * 0.7) lean = 'pos';
    else if (a.neg >= a.count * 0.7) lean = 'neg';
    return { k, lean, count: a.count, pos: a.pos, neg: a.neg };
  });

  // 风险等级：按不合格率与最大偏差模长分档
  let risk = '低';
  if (rate >= 60 || beforeMax >= 2.5) risk = '高';
  else if (rate >= 30 || beforeMax >= 1.5) risk = '中';

  // 规则建议
  const advice = [];
  if (!datum.length) {
    advice.push('尚未勾选定位点，当前仅为原始偏差统计；勾选基准/定位销/压紧点后可做基准对齐。');
  } else {
    const axisShift = [['X', t.x], ['Y', t.y], ['Z', t.z]].filter(([, v]) => Math.abs(v) > 0.1);
    if (axisShift.length) {
      axisShift.forEach(([k, v]) => advice.push(`定位点 ${k} 向整体${v >= 0 ? '正' : '负'}偏 ${Math.abs(v).toFixed(3)}：优先检查 ${k} 向定位销/挡块/支撑是否松动、磨损或偏置。`));
    } else {
      advice.push('定位点各向偏置都很小，基准基本到位；超差点更可能来自工件本体或型面，而非夹具整体平移。');
    }
    if (convergence > 0.3) advice.push(`对齐后最大残余由 ${beforeMax.toFixed(3)} 收敛到 ${afterMax.toFixed(3)}，同向度 ${coherence.toFixed(2)}，多数偏差来自基准偏置而非本体超差。`);
    if (weak.length) advice.push(`定位点 ${weak.map(w => w.name).join('、')} 对齐后残余仍偏大（>0.5），需复核该基准是否松动或测量状态是否稳定。`);
  }
  ['X', 'Y', 'Z'].forEach(k => {
    const a = axis[k];
    if (a.count && a.pos >= a.count * 0.7) advice.push(`${k} 向超差集中在正偏（${a.pos}/${a.count}），偏向胀出/滑移方向，复查对应型面与压紧。`);
    else if (a.count && a.neg >= a.count * 0.7) advice.push(`${k} 向超差集中在负偏（${a.neg}/${a.count}），偏向收缩/滑移方向，复查对应定位与支撑。`);
  });

  // ==================== 整体研判：风险等级 + 主结论 + 极值/局部跑位/方向组合 ====================
  const verdict = [];
  // 1. 风险等级与严重度
  const riskText = risk === '高' ? '问题面广且局部偏差大，需优先处理'
    : risk === '中' ? '存在明显局部超差，需针对性排查' : '整体偏差可控，关注个别点';
  verdict.push(`风险等级：${risk}｜超差 ${outCount}/${pts.length}（${rate}%），最大偏差 ${beforeMax.toFixed(3)}。${riskText}。`);

  if (!datum.length) {
    verdict.push('未勾选定位点：以下为原始偏差分布，无法判断基准偏置；勾选基准/定位销/压紧点后可评估整体对齐。');
  } else {
    // 2. 主结论：偏差形态 + 方向组合
    let form;
    if (convergence <= 0) form = '对齐不收敛，整体平移解释不了超差，重点在工件本体、型面回弹与局部压紧';
    else if (convergence <= 0.3) form = '基准平移只能解释一小部分，本体/型面问题与基准偏置并存';
    else form = '主要偏差来自基准整体偏置，优先校正定位销/挡块/支撑';
    const leanParts = axisLean.filter(a => a.lean !== 'none').map(a => `${a.k} ${a.lean === 'pos' ? '胀出' : '收缩'}`);
    const leanStr = leanParts.length ? `；方向上 ${leanParts.join('、')}` : '';
    verdict.push(`主结论：${weak.length ? '定位点自身残余偏大、基准装夹不稳，' : ''}${form}${leanStr}。`);

    // 3. 基准可靠性点名
    if (weak.length) {
      verdict.push(`基准不可靠：定位点 ${weak.map(w => w.name).join('、')} 对齐后残余仍 >0.5，先复核这些定位销/挡块/支撑是否松动、磨损或测量不稳；基准修稳前，这批数据的对齐结论仅供参考。`);
    } else {
      verdict.push('基准可靠性：所勾选定位点对齐后残余都较小，基准点本身基本稳定。');
    }

    // 4. 极值点名：模长最大的前三个测点
    if (topPts.length) {
      verdict.push(`最严重测点：${topPts.map(p => `${p.name}（模长 ${p.len.toFixed(3)}，超差轴 ${p.axes.join('/')}）`).join('、')}，优先复查这些位置。`);
    }

    // 5. 局部整体跑位：两轴及以上同时超差
    if (multiAxis.length) {
      const names = multiAxis.slice(0, 5).map(p => p.name);
      verdict.push(`局部整体跑位：${multiAxis.length} 个测点在两个及以上轴向同时超差（${names.join('、')}${multiAxis.length > 5 ? ' 等' : ''}），属局部孔位/特征整体偏移，跨轴越多、模长越大的位置越先处理。`);
    }
    if (singleAxis.length && multiAxis.length) {
      verdict.push(`其余 ${singleAxis.length} 个超差点为单轴偏差，多为对应型面的局部胀出或收缩，按分轴倾向复查。`);
    }
  }

  // 6. 超差集中在哪一类型面/孔位
  const kindMap = {};
  outPts.forEach(p => {
    const k = groupKind(p.name);
    kindMap[k] = (kindMap[k] || 0) + 1;
  });
  const kindTop = Object.entries(kindMap).sort((a, b) => b[1] - a[1]).slice(0, 2);
  if (kindTop.length) {
    verdict.push(`超差集中：${kindTop.map(([k, n]) => `${k} ${n} 点`).join('、')}，可在模型上对照这一类型面/孔位重点查看。`);
  }

  // 7. 处置顺序
  if (datum.length) {
    if (weak.length || convergence <= 0) {
      verdict.push('处置顺序：先把松动/超差的定位点与夹具状态修稳、复测同一批件确认稳定性，再按方向组合与极值点排查型面、压紧与定位。');
    } else {
      verdict.push('处置顺序：先校正有整体偏置的定位方向，复测后残余仍偏大的点再按局部型面处理。');
    }
  }

  const lines = [];
  lines.push(`测点总数 ${pts.length}；超差点 ${outCount}；不合格率 ${rate}%。`);
  if (datum.length) lines.push(`定位点 ${datum.length} 个，基准偏置 X ${t.x.toFixed(3)}，Y ${t.y.toFixed(3)}，Z ${t.z.toFixed(3)}。`);
  lines.push(`对齐前最大偏差 ${beforeMax.toFixed(3)}，对齐后最大残余 ${afterMax.toFixed(3)}，收敛度 ${(convergence * 100).toFixed(1)}%，矢量同向度 ${coherence.toFixed(2)}。`);
  ['X', 'Y', 'Z'].forEach(k => {
    const a = axis[k];
    if (a.count) lines.push(`${k} 轴：超差 ${a.count}，平均 ${(a.sum / a.count).toFixed(3)}（正 ${a.pos}/负 ${a.neg}），最大 ${a.maxName}（${a.maxValue >= 0 ? '+' : ''}${a.maxValue.toFixed(3)}）。`);
  });

  const structured = {
    total: pts.length, outCount, rate,
    datum: { count: datum.length, meanOffset: t, points: datumResidual },
    residual: { beforeMax, afterMax, convergence, points: residual },
    vector: { avgLen: meanLen, meanDir: dMean, coherence },
    axisSummary: axis,
    verdict,
    advice,
    text: lines.join('\n')
  };
  return { text: lines.join('\n'), structured, advice, verdict };
}

// 渲染结果区：统计行 + 规则建议
function renderFixtureResult(result) {
  if (!fixtureResult) return;
  const parts = [];
  if (result.verdict && result.verdict.length) parts.push('【整体研判】\n' + result.verdict.map(a => '· ' + a).join('\n'));
  if (result.text) parts.push(result.text);
  if (result.advice && result.advice.length) parts.push('【建议】\n' + result.advice.map(a => '· ' + a).join('\n'));
  fixtureResult.textContent = parts.join('\n\n') || '暂无结果。';
}

if (analyzeFixtureBtn) {
  analyzeFixtureBtn.addEventListener('click', () => {
    const result = analyzeFixture();
    renderFixtureResult(result);
  });
}

// 供 analyze() 完成后刷新勾选列表
window.__refreshDatum = renderDatumList;
