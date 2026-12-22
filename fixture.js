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

  // ==================== 整体研判：结合定位点、收敛度、同向度、类别聚类下结论 ====================
  const verdict = [];
  if (!datum.length) {
    verdict.push('未勾选定位点：以下为原始偏差分布，无法判断基准偏置；勾选基准/定位销/压紧点后可评估整体对齐。');
  } else {
    // 基准可靠性：定位点自身残余是否偏大
    if (weak.length) {
      verdict.push(`基准可靠性：定位点 ${weak.map(w => w.name).join('、')} 对齐后残余仍 >0.5，基准本身松动、磨损或测量不稳，先复核这些定位点，不宜直接当作整体平移基准。`);
    } else {
      verdict.push('基准可靠性：所勾选定位点对齐后残余都较小，基准点本身基本稳定。');
    }
    // 偏差是否来自夹具整体平移（收敛度）
    if (convergence <= 0) {
      verdict.push(`偏差形态：按定位点平移对齐后最大残余 ${afterMax.toFixed(3)} 未下降（收敛 ${(convergence * 100).toFixed(1)}%），说明超差不是夹具整体平移造成的，重点查工件本体、型面回弹与局部压紧，而不是整体挪基准。`);
    } else if (convergence <= 0.3) {
      verdict.push(`偏差形态：平移对齐仅收敛 ${(convergence * 100).toFixed(1)}%，基准平移只能解释一小部分，本体/型面问题与基准偏置并存。`);
    } else {
      verdict.push(`偏差形态：平移对齐收敛 ${(convergence * 100).toFixed(1)}%，主要偏差可由基准整体偏置解释，优先校正定位销/挡块/支撑。`);
    }
    // 矢量方向：整体同向滑移还是局部分散（同向度）
    if (coherence >= 0.6) {
      verdict.push(`矢量方向：同向度 ${coherence.toFixed(2)}，各点偏差方向较一致，偏向整体同向滑移/平移。`);
    } else if (coherence >= 0.3) {
      verdict.push(`矢量方向：同向度 ${coherence.toFixed(2)}，部分点同向，兼有局部独立偏差。`);
    } else {
      verdict.push(`矢量方向：同向度 ${coherence.toFixed(2)}，偏差方向分散，多为局部型面超差或多点独立问题，不是整体一处偏移。`);
    }
    // 整体偏置方向
    const shift = [['X', t.x], ['Y', t.y], ['Z', t.z]].filter(([, v]) => Math.abs(v) > 0.1);
    if (shift.length) {
      verdict.push(`整体偏置：定位点组相对名义整体 ${shift.map(([k, v]) => `${k} ${v >= 0 ? '正' : '负'}偏 ${Math.abs(v).toFixed(3)}`).join('、')}。`);
    } else {
      verdict.push('整体偏置：定位点各向偏置都在 0.1 以内，基准位置基本到位。');
    }
    // 处置优先级
    if (weak.length || convergence <= 0) {
      verdict.push('处置优先级：先复核松动/超差的定位点与夹具状态，复测同一批件确认稳定性；再按分轴倾向排查对应型面与压紧。');
    } else {
      verdict.push('处置优先级：先校正有整体偏置的定位方向，复测后残余仍偏大的点再按局部型面处理。');
    }
  }

  // 超差集中在哪一类型面/孔位
  const kindMap = {};
  pts.forEach(p => {
    if (p.outX || p.outY || p.outZ) {
      const k = groupKind(p.name);
      kindMap[k] = (kindMap[k] || 0) + 1;
    }
  });
  const kindTop = Object.entries(kindMap).sort((a, b) => b[1] - a[1]).slice(0, 2);
  if (kindTop.length) {
    verdict.push(`超差集中：${kindTop.map(([k, n]) => `${k} ${n} 点`).join('、')}，可在模型上对照这一类型面/孔位重点查看。`);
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
