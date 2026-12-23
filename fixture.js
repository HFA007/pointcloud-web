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
  const badge = document.getElementById('datumCountBadge');
  if (badge) badge.textContent = `已选 ${datumNames.size} 点`;
  renderSimDatumStatus();
}

// 仿真面板内回显当前已选定位点，并提供跳转到上方定位点列表的入口
function renderSimDatumStatus() {
  const box = document.getElementById('simDatumStatus');
  if (!box) return;
  const names = [...datumNames];
  if (!names.length) {
    box.innerHTML = `<span class="text-slate-500">当前未选定位点</span><a href="javascript:void(0)" id="goDatum" class="text-emerald-600 font-medium hover:underline whitespace-nowrap">到上方定位点面板勾选 →</a>`;
  } else {
    const label = escapeHtml(names.slice(0, 6).join('、')) + (names.length > 6 ? ` 等 ${names.length} 个` : '');
    box.innerHTML = `<span class="text-slate-700 truncate">基准点 <span class="font-semibold text-amber-600">${names.length}</span> 个：${label}</span><a href="javascript:void(0)" id="goDatum" class="text-emerald-600 font-medium hover:underline whitespace-nowrap">查看 / 修改</a>`;
  }
  const go = box.querySelector('#goDatum');
  if (go) go.addEventListener('click', () => {
    const list = document.getElementById('datumList');
    const sec = list ? list.closest('section') : null;
    (sec || list)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

  // 分轴统计（原始偏差口径，超差判定沿用各轴公差）；list 存该轴全部超差点，按 |偏差| 降序
  const axis = {
    X: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0, list: [] },
    Y: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0, list: [] },
    Z: { count: 0, sum: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxAbs: 0, list: [] }
  };
  pts.forEach(p => {
    [['X', p.dx, p.outX], ['Y', p.dy, p.outY], ['Z', p.dz, p.outZ]].forEach(([k, v, o]) => {
      if (!o) return;
      const a = axis[k];
      a.count++; a.sum += v;
      if (v > 0) a.pos++; else if (v < 0) a.neg++;
      if (Math.abs(v) > a.maxAbs) { a.maxName = p.name; a.maxValue = v; a.maxAbs = Math.abs(v); }
      a.list.push({ name: p.name, value: v });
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

  const datumResidual = datum.map(p => {
    const rx = (p.mx - p.nx) - t.x, ry = (p.my - p.ny) - t.y, rz = (p.mz - p.nz) - t.z;
    return { name: p.name, dx: p.mx - p.nx, dy: p.my - p.ny, dz: p.mz - p.nz, after: Math.hypot(rx, ry, rz) };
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

  // ==================== 分轴规律研判 + 全局规律 + 超差点清单 ====================
  // 单轴规律：同向正偏 / 同向负偏 / 正负混杂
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

  // 全局规律：综合分轴倾向、矢量同向度、收敛度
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
    globalVerdict.push('未勾选定位点：以下为原始偏差分布，无法判断基准偏置；勾选基准/定位销/压紧点后可评估整体对齐。');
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
    axisNarratives, globalVerdict, listLines,
    verdict, advice,
    text: lines.join('\n')
  };
  return { text: lines.join('\n'), structured, advice, verdict, axisNarratives, globalVerdict, listLines };
}

// 渲染结果区：分轴规律 → 全局研判 → 基础统计 → 超差点清单 → 建议
function renderFixtureResult(result) {
  if (!fixtureResult) return;
  const parts = [];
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

// 供 analyze() 完成后刷新勾选列表
window.__refreshDatum = renderDatumList;
