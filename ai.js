// ==================== AI 偏差分析助手（前端面板 + 可替换调用层） ====================
// 当前模式：mode = 'mock'（本地规则分析，数据不离开浏览器）。
// 预留：mode = 'proxy'（自有后端代理，密钥存服务端）／ mode = 'ark'（直连火山方舟，仅内部临时用）。
// 接入云端模型前，以下配置保持留空；摘要只在真正发起网络请求时才会外发。
const AI_CONFIG = {
  mode: 'mock',
  // 后端代理地址（B 路线：前端 → 你的代理 → 方舟）。密钥不在前端。
  proxyUrl: '',
  // 火山方舟直连（A 路线，谨慎：Key 会出现在前端）。
  arkUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
  arkModel: '',
  arkApiKey: '',
  // 发给模型的角色设定
  systemPrompt: '你是三坐标测量（CMM）质量分析助手。基于用户提供的测点名义/实测/公差/偏差、偏差矢量方向与参考模型型面法向/切向分解结果回答，'
    + '指出超差点、偏差集中方向（含法向胀缩、切向滑移）与矢量同向性，结合基准坐标系、装夹定位、热变形、加工余量、测量补偿、回弹等方面分析可能原因，'
    + '并给出可落地的改进建议。不要编造数据，数据不足时明确说明。'
};

let aiHistory = []; // 对话历史（仅当前页面会话内存，刷新即清空）

// ---------- 参考模型表面采样（结合型面几何；模型不变时缓存） ----------
let aiModelCache = { model: null, data: null };

function getModelSurface() {
  if (typeof THREE === 'undefined') return null;          // 无渲染环境（本地测试等）
  if (typeof loadedModel === 'undefined' || !loadedModel) {
    return { loaded: false, samples: [], meshes: 0, tris: 0, name: '', bbox: null };
  }
  if (aiModelCache.model === loadedModel && aiModelCache.data) return aiModelCache.data;

  loadedModel.updateMatrixWorld(true);
  const samples = [];
  let meshes = 0, tris = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  loadedModel.traverse(o => {
    if (!o.isMesh) return;
    meshes++;
    const pos = o.geometry && o.geometry.attributes.position;
    if (!pos) return;
    tris += Math.floor(pos.count / 3);
    const nrm = o.geometry.attributes.normal;
    const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    const step = Math.max(1, Math.floor(pos.count / 3000)); // 采样到约 3000 点，保证查找速度
    for (let i = 0; i < pos.count; i += step) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      let n = null;
      if (nrm) n = new THREE.Vector3().fromBufferAttribute(nrm, i).applyMatrix3(nm).normalize();
      samples.push({ pos: v, normal: n });
      minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
      minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
    }
  });

  const bbox = samples.length ? { minX, minY, minZ, maxX, maxY, maxZ } : null;
  const data = {
    loaded: true,
    samples,
    meshes,
    tris,
    name: (typeof modelName !== 'undefined' ? modelName : ''),
    bbox
  };
  aiModelCache = { model: loadedModel, data };
  return data;
}

function nearestSample(p, samples) {
  let best = null, bd = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dx = s.pos.x - p.nx, dy = s.pos.y - p.ny, dz = s.pos.z - p.nz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

// ---------- 测点摘要：统计 + 矢量方向 + 模型型面分解 ----------
function buildAnalysisContext() {
  const pts = (typeof getFilteredPoints === 'function') ? getFilteredPoints() : dataPoints.slice();
  const out = pts.filter(p => p.outX || p.outY || p.outZ);

  const stats = {
    total: pts.length,
    outCount: out.length,
    rate: pts.length ? (out.length / pts.length * 100).toFixed(1) : '0',
    maxName: '', maxValue: 0, maxAxis: '', maxTol: 0,
    axisOut: { x: 0, y: 0, z: 0 },
    axisAvg: { x: 0, y: 0, z: 0 },
    axisPos: { x: 0, y: 0, z: 0 },
    axisNeg: { x: 0, y: 0, z: 0 }
  };

  let sx = 0, sy = 0, sz = 0;
  pts.forEach(p => {
    sx += p.dx; sy += p.dy; sz += p.dz;
    if (p.dx > 0) stats.axisPos.x++; else if (p.dx < 0) stats.axisNeg.x++;
    if (p.dy > 0) stats.axisPos.y++; else if (p.dy < 0) stats.axisNeg.y++;
    if (p.dz > 0) stats.axisPos.z++; else if (p.dz < 0) stats.axisNeg.z++;
  });
  if (pts.length) {
    stats.axisAvg.x = (sx / pts.length).toFixed(3);
    stats.axisAvg.y = (sy / pts.length).toFixed(3);
    stats.axisAvg.z = (sz / pts.length).toFixed(3);
  }

  const rows = out.map(p => {
    const devs = [
      { axis: 'X', v: p.dx, tol: p.tx, out: p.outX },
      { axis: 'Y', v: p.dy, tol: p.ty, out: p.outY },
      { axis: 'Z', v: p.dz, tol: p.tz, out: p.outZ }
    ].filter(d => d.out);
    const maxDev = devs.reduce((a, b) => (Math.abs(b.v) > Math.abs(a.v) ? b : a), devs[0]);
    devs.forEach(d => { stats.axisOut[d.axis.toLowerCase()]++; });
    return { p, devs, maxDev };
  });

  rows.sort((a, b) => Math.abs(b.maxDev.v) - Math.abs(a.maxDev.v));
  if (rows.length) {
    const m = rows[0];
    stats.maxName = m.p.name;
    stats.maxValue = Math.abs(m.maxDev.v).toFixed(3);
    stats.maxAxis = m.maxDev.axis;
    stats.maxTol = m.maxDev.tol;
  }

  // ===== 按 X / Y / Z 轴分别汇总超差 =====
  const axisSummary = {
    X: { count: 0, sum: 0, avg: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxTol: 0, points: [] },
    Y: { count: 0, sum: 0, avg: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxTol: 0, points: [] },
    Z: { count: 0, sum: 0, avg: 0, pos: 0, neg: 0, maxName: '', maxValue: 0, maxTol: 0, points: [] }
  };
  rows.forEach(r => {
    r.devs.forEach(d => {
      const a = axisSummary[d.axis];
      a.count++;
      a.sum += d.v;
      if (d.v > 0) a.pos++; else if (d.v < 0) a.neg++;
      a.points.push(`${r.p.name}(${d.v >= 0 ? '+' : ''}${d.v.toFixed(3)})`);
      if (Math.abs(d.v) > Math.abs(a.maxValue)) {
        a.maxName = r.p.name; a.maxValue = d.v; a.maxTol = d.tol;
      }
    });
  });
  ['X', 'Y', 'Z'].forEach(k => {
    const a = axisSummary[k];
    a.avg = a.count ? a.sum / a.count : 0;
  });

  // ===== 矢量空间方向分析（不依赖模型） =====
  const surf = getModelSurface();
  const model = {
    loaded: !!(surf && surf.loaded),
    name: surf ? surf.name : '',
    meshes: surf ? surf.meshes : 0,
    tris: surf ? surf.tris : 0,
    bbox: surf ? surf.bbox : null
  };

  const center = (typeof dataCenter !== 'undefined') ? dataCenter : { x: 0, y: 0, z: 0 };
  const vec = {
    n: out.length,
    avgLen: 0,
    meanDir: { x: 0, y: 0, z: 0 },
    mainAxis: '-',
    mainSign: '',
    coherence: 0,
    radialOut: 0,
    radialIn: 0
  };
  // 模型型面法向/切向分解
  const norm = {
    available: false,
    avgNormal: 0,
    outward: 0, inward: 0, neutral: 0,
    normalDominant: 0, tangentDominant: 0,
    details: []
  };

  let lenSum = 0, sxv = 0, syv = 0, szv = 0;
  let sumU = { x: 0, y: 0, z: 0 };

  out.forEach(p => {
    const dx = p.dx, dy = p.dy, dz = p.dz;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    lenSum += len;
    sxv += dx; syv += dy; szv += dz;
    if (len > 1e-6) {
      sumU.x += dx / len; sumU.y += dy / len; sumU.z += dz / len;
    }
    // 相对数据中心的径向分量（无模型时判断向外胀/向内缩的近似依据）
    const rx = p.nx - center.x, ry = p.ny - center.y, rz = p.nz - center.z;
    const rlen = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (rlen > 1e-6) {
      const dot = (dx * rx + dy * ry + dz * rz) / rlen;
      if (dot > 0.02) vec.radialOut++; else if (dot < -0.02) vec.radialIn++;
    }
    // 模型型面法向分解
    if (model.loaded && surf.samples.length) {
      const near = nearestSample(p, surf.samples);
      if (near && near.normal) {
        const n = near.normal;
        const dn = dx * n.x + dy * n.y + dz * n.z;
        const dt = Math.sqrt(Math.max(0, len * len - dn * dn));
        norm.avgNormal += dn;
        if (dn > 0.02) norm.outward++; else if (dn < -0.02) norm.inward++; else norm.neutral++;
        if (Math.abs(dn) >= dt) norm.normalDominant++; else norm.tangentDominant++;
        norm.details.push({ name: p.name, dn, dt, len, outward: dn > 0 });
      }
    }
  });

  if (out.length) {
    vec.avgLen = lenSum / out.length;
    vec.meanDir = { x: sxv / out.length, y: syv / out.length, z: szv / out.length };
    vec.coherence = Math.sqrt(sumU.x * sumU.x + sumU.y * sumU.y + sumU.z * sumU.z) / out.length;
    const ax = [
      ['X', Math.abs(vec.meanDir.x), Math.sign(vec.meanDir.x)],
      ['Y', Math.abs(vec.meanDir.y), Math.sign(vec.meanDir.y)],
      ['Z', Math.abs(vec.meanDir.z), Math.sign(vec.meanDir.z)]
    ].sort((a, b) => b[1] - a[1]);
    vec.mainAxis = ax[0][0];
    vec.mainSign = ax[0][2] > 0 ? '正方向' : (ax[0][2] < 0 ? '负方向' : '');
  }
  if (norm.details.length) {
    norm.available = true;
    norm.avgNormal /= norm.details.length;
  }

  const listText = rows.slice(0, 20).map(r => {
    const parts = r.devs.map(d => `${d.axis}${d.v >= 0 ? '+' : ''}${d.v.toFixed(3)}(±${d.tol})`);
    return `- ${r.p.name}：${parts.join('，')}`;
  }).join('\n');

  const f3 = v => Number(v).toFixed(3);
  const modelText = model.loaded
    ? `参考模型：已载入「${model.name || '未命名'}」（${model.meshes} 个网格 / 约 ${model.tris.toLocaleString()} 三角面）。` +
      (model.bbox ? `模型范围 X ${f3(model.bbox.minX)}~${f3(model.bbox.maxX)}，Y ${f3(model.bbox.minY)}~${f3(model.bbox.maxY)}，Z ${f3(model.bbox.minZ)}~${f3(model.bbox.maxZ)}。` : '')
    : '参考模型：未载入 GLB 模型（法向/切向分解按坐标径向近似）。';

  const vecText =
    `超差矢量平均模长：${f3(vec.avgLen)} mm；平均偏差矢量：X ${f3(vec.meanDir.x)}，Y ${f3(vec.meanDir.y)}，Z ${f3(vec.meanDir.z)}；` +
    `主朝向：${vec.mainAxis} 轴${vec.mainSign ? ' ' + vec.mainSign : ''}；矢量同向度：${f3(vec.coherence)}（1=完全同向，0=方向散乱）。`;

  const normText = norm.available
    ? `型面分解（基于模型表面法线）：平均法向偏差 ${f3(norm.avgNormal)} mm（+沿外法向/向外，-向内）；` +
      `向外 ${norm.outward} 点，向内 ${norm.inward} 点，中性 ${norm.neutral} 点；法向主导 ${norm.normalDominant} 点，切向滑移主导 ${norm.tangentDominant} 点。`
    : '型面分解：模型未提供表面法线，仅做轴向与径向近似。';

  const axisText = ['X', 'Y', 'Z'].map(k => {
    const a = axisSummary[k];
    if (!a.count) return `${k} 轴：无超差`;
    const bias = Math.abs(a.avg) >= 0.05 ? (a.avg > 0 ? '偏正' : '偏负') : '接近0';
    const rep = a.points.slice(0, 8).join('、');
    return `${k} 轴：超差 ${a.count} 个，平均偏差 ${a.avg >= 0 ? '+' : ''}${a.avg.toFixed(3)}（${bias}，正 ${a.pos}/负 ${a.neg}），最大 ${a.maxName}（${a.maxValue >= 0 ? '+' : ''}${a.maxValue.toFixed(3)}，±${a.maxTol}）；代表点：${rep}${a.points.length > 8 ? ' 等' + a.points.length + ' 点' : ''}`;
  }).join('\n');

  const summary =
    `测点总数：${stats.total}；超差点：${stats.outCount}；不合格率：${stats.rate}%。\n` +
    `超差轴次数：X ${stats.axisOut.x}，Y ${stats.axisOut.y}，Z ${stats.axisOut.z}。\n` +
    `各轴平均偏差（带符号）：X ${stats.axisAvg.x}，Y ${stats.axisAvg.y}，Z ${stats.axisAvg.z}。\n` +
    `最大偏差：${stats.maxName || '-'}（${stats.maxAxis} 轴，${stats.maxValue} mm，公差 ±${stats.maxTol}）。\n` +
    `分轴异常汇总：\n${axisText}\n` +
    modelText + '\n' + vecText + '\n' + normText + '\n' +
    `超差清单（最多列出前 20 条）：\n${listText || '无超差点'}`;

  return { stats, rows, vec, norm, model, axisSummary, summary };
}

// ---------- 本地规则分析（mock）：结合矢量方向与模型型面给出结构化判断 ----------
function mockReply(text, ctx) {
  const s = ctx.stats, v = ctx.vec, nrm = ctx.norm, mdl = ctx.model, ax = ctx.axisSummary;
  const q = (text || '').toLowerCase();
  const wantCause = /原因|为什么|怎么回事|超差|偏差大|分析/.test(q);
  const wantDir = /方向|集中|分布|哪边|偏在哪|趋势|矢量|朝向|法向|切向|滑移|胀|缩|模型/.test(q);
  const wantAdvice = /建议|改进|措施|怎么办|对策|怎么调|改善/.test(q);
  const wantAxis = /x轴|y轴|z轴|分别|分轴|按轴|各轴|轴超差/.test(q);
  const wantOverview = !wantCause && !wantDir && !wantAdvice && !wantAxis;

  const lines = [];

  // 概况
  if (wantOverview || wantDir || wantAxis) {
    lines.push(`【总体概况】当前共 ${s.total} 个测点，超差 ${s.outCount} 个，不合格率 ${s.rate}%。` +
      (s.maxName ? ` 偏差最大的是 ${s.maxName}（${s.maxAxis} 轴 ${s.maxValue} mm，公差 ±${s.maxTol}），建议优先复测确认。` : ' 目前没有超差点。'));
  }

  // 按 X / Y / Z 分轴总结
  if (wantOverview || wantDir || wantAxis) {
    const axisLines = ['X', 'Y', 'Z'].map(k => {
      const a = ax[k];
      if (!a.count) return `· ${k} 轴：无超差`;
      const bias = Math.abs(a.avg) >= 0.05 ? (a.avg > 0 ? '偏正' : '偏负') : '接近 0';
      const rep = a.points.slice(0, 6).join('、');
      return `· ${k} 轴：超差 ${a.count} 个，平均偏差 ${a.avg >= 0 ? '+' : ''}${a.avg.toFixed(3)} mm（${bias}，正 ${a.pos}/负 ${a.neg}）；` +
        `最大 ${a.maxName}（${a.maxValue >= 0 ? '+' : ''}${a.maxValue.toFixed(3)} mm，±${a.maxTol}）；代表点：${rep}${a.points.length > 6 ? ` 等 ${a.points.length} 点` : ''}`;
    });
    lines.push('【分轴异常总结】\n' + axisLines.join('\n'));
  }

  // 矢量方向（空间朝向 + 同向性）
  if ((wantOverview || wantDir) && v.n > 0) {
    lines.push(`【矢量方向】超差矢量平均模长 ${v.avgLen.toFixed(3)} mm，平均朝向 ${v.mainAxis} 轴${v.mainSign ? ' ' + v.mainSign : ''}` +
      `（平均偏差 X ${v.meanDir.x.toFixed(3)}，Y ${v.meanDir.y.toFixed(3)}，Z ${v.meanDir.z.toFixed(3)}）。`);
    if (v.coherence >= 0.6) {
      lines.push(`矢量同向度 ${v.coherence.toFixed(2)}，整体高度同向 → 更像系统性偏置（基准/对齐/装夹/热变形），而非个别点随机跳动。`);
    } else if (v.coherence >= 0.3) {
      lines.push(`矢量同向度 ${v.coherence.toFixed(2)}，存在部分同向趋势，同时夹杂局部波动，建议结合型面位置分区看。`);
    } else {
      lines.push(`矢量同向度 ${v.coherence.toFixed(2)}，方向较散乱 → 更像局部或随机波动，需逐点结合型面位置排查。`);
    }
    if (v.radialOut || v.radialIn) lines.push(`相对工件中心：向外 ${v.radialOut} 点、向内 ${v.radialIn} 点。`);
  } else if (wantDir) {
    lines.push('【矢量方向】当前筛选范围内没有超差点。');
  }

  // 结合参考模型的型面法向/切向分解
  if (wantOverview || wantDir || wantCause) {
    if (nrm.available) {
      lines.push(`【结合模型型面】依据载入的参考模型表面法线分解：平均法向偏差 ${nrm.avgNormal.toFixed(3)} mm，` +
        `向外（材料超出型面）${nrm.outward} 点、向内（刺入/欠切）${nrm.inward} 点、中性 ${nrm.neutral} 点；` +
        `法向胀缩主导 ${nrm.normalDominant} 点，切向滑移主导 ${nrm.tangentDominant} 点。`);
      if (nrm.normalDominant >= nrm.tangentDominant) {
        lines.push('型面偏差以法向胀缩为主：重点复核型面余量、夹紧外鼓、回弹与加工让刀。');
      } else {
        lines.push('型面偏差以切向滑移为主：重点复核定位面是否滑动、坐标系对齐与孔位/型面错位。');
      }
      if (nrm.outward > nrm.inward) lines.push('整体偏向外胀（材料偏多/尺寸偏大），关注余量偏大、胀形或压紧变形。');
      else if (nrm.inward > nrm.outward) lines.push('整体偏向内缩（材料不足/尺寸偏小），关注欠切、材料回弹或磨损让刀。');
    } else if (mdl.loaded) {
      lines.push('【结合模型】已载入参考模型，但模型表面缺少法线信息，法向/切向分解未生效；建议从 CAD 导出带法线的 GLB（标准导出默认含法线）。');
    } else {
      lines.push('【结合模型】当前未载入参考 GLB 模型，以上方向判断是按坐标径向近似；载入型面模型后，可进一步区分每个点是法向胀缩还是切向滑移。');
    }
  }

  // 可能原因
  if (wantOverview || wantCause) {
    const causes = [];
    if (v.coherence >= 0.6) {
      causes.push('系统性偏置：多点点同向，优先复核基准建立、对齐与坐标变换是否正确。');
      causes.push('装夹与定位：压紧力过大或定位面不洁，可能造成整体外鼓或滑移变形。');
    } else if (v.n === 1) {
      causes.push('单点超差先区分随机波动还是系统偏置：复测同一位置，看偏差是否复现。');
    } else {
      causes.push('局部/随机波动：按偏差集中的型面分区排查对应工序与装夹点。');
    }
    if (nrm.available) {
      if (nrm.normalDominant >= nrm.tangentDominant) {
        causes.push('法向胀缩：对应型面的加工余量、刀具让刀、回弹、夹紧变形或测量接触方向需复核。');
      } else {
        causes.push('切向滑移：定位面滑动、基准对齐偏差、孔位/型面在切向上的错位需复核。');
      }
    }
    causes.push('热变形：工件未等温或环境温度波动，可能造成尺寸漂移，建议等温后复测。');
    causes.push('测量补偿：复核测头校准、测头半径/长度补偿与测点策略，排除测量程序带来的偏差。');
    causes.push('加工因素：对应工序的余量、刀具磨损或进给残留，也会反映为固定方向的超差。');
    lines.push('【可能原因（按排查优先级）】\n' + causes.map(c => '· ' + c).join('\n'));
  }

  // 改进建议
  if (wantOverview || wantAdvice) {
    const advices = [
      '先对最大偏差点复测 2～3 次，确认是稳定超差还是随机跳动。',
      '复核基准坐标系与对齐，必要时重新找正/寻边后再评定。',
      '检查定位面与装夹状态，避免压紧变形；确认工件等温后再测量。'
    ];
    if (nrm.available) {
      if (nrm.normalDominant >= nrm.tangentDominant) {
        advices.push('法向为主的区域：核对该型面余量与刀具让刀/回弹，调整加工补偿或夹紧力。');
      } else {
        advices.push('切向为主的区域：检查定位面防滑、基准对齐与孔位/型面切向定位。');
      }
    } else {
      advices.push('按超差集中的轴/方向分组排查：该方向对应的定位基准、加工面或补偿项优先检查。');
    }
    advices.push('若同一方向批量重复出现，结合加工工序与刀具磨损做工艺调整。');
    lines.push('【改进建议】\n' + advices.map(a => '· ' + a).join('\n'));
  }

  lines.push('（注：以上为本地规则分析，结合当前视口测点、矢量方向与已载入模型；仅供参考，接入云端模型后可结合更多工艺背景给出更深入判断。）');
  return lines.join('\n\n');
}

// ---------- 调用层：按配置切换 mock / proxy / ark ----------
async function callAI(userText) {
  const ctx = buildAnalysisContext();

  if (AI_CONFIG.mode === 'mock') {
    await new Promise(r => setTimeout(r, 350)); // 模拟网络延迟，便于观察交互
    return mockReply(userText, ctx);
  }

  if (AI_CONFIG.mode === 'proxy') {
    if (!AI_CONFIG.proxyUrl) throw new Error('尚未配置后端代理地址（proxyUrl）');
    const resp = await fetch(AI_CONFIG.proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system: AI_CONFIG.systemPrompt, history: aiHistory, context: ctx.summary, question: userText })
    });
    if (!resp.ok) throw new Error('代理请求失败：HTTP ' + resp.status);
    const data = await resp.json();
    return data.reply || (data.choices && data.choices[0].message.content) || '（代理未返回内容）';
  }

  if (AI_CONFIG.mode === 'ark') {
    if (!AI_CONFIG.arkApiKey || !AI_CONFIG.arkModel) throw new Error('尚未配置方舟 API Key 或模型名（arkApiKey / arkModel）');
    const messages = [
      { role: 'system', content: AI_CONFIG.systemPrompt + '\n\n测点数据：\n' + ctx.summary },
      ...aiHistory,
      { role: 'user', content: userText }
    ];
    const resp = await fetch(AI_CONFIG.arkUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + AI_CONFIG.arkApiKey },
      body: JSON.stringify({ model: AI_CONFIG.arkModel, messages, temperature: 0.3 })
    });
    if (!resp.ok) throw new Error('方舟请求失败：HTTP ' + resp.status);
    const data = await resp.json();
    return data.choices[0].message.content;
  }

  throw new Error('未知 AI 模式：' + AI_CONFIG.mode);
}

// ---------- 对话面板 UI ----------
const aiMessages = document.getElementById('aiMessages');
const aiInput = document.getElementById('aiInput');
const aiSendBtn = document.getElementById('aiSendBtn');
const aiStatus = document.getElementById('aiStatus');

function aiAddBubble(role, text) {
  const wrap = document.createElement('div');
  wrap.className = 'flex ' + (role === 'user' ? 'justify-end' : 'justify-start');
  const bubble = document.createElement('div');
  bubble.className = 'max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words ' +
    (role === 'user' ? 'bg-blue-500 text-white' : 'bg-slate-100 text-slate-700');
  bubble.textContent = text;
  wrap.appendChild(bubble);
  aiMessages.appendChild(wrap);
  aiMessages.scrollTop = aiMessages.scrollHeight;
}

async function aiSend(text) {
  const question = (text != null ? text : aiInput.value).trim();
  if (!question) return;
  aiInput.value = '';
  aiAddBubble('user', question);
  aiHistory.push({ role: 'user', content: question });

  const loading = document.createElement('div');
  loading.className = 'flex justify-start';
  loading.innerHTML = '<div class="max-w-[85%] rounded-xl px-3 py-2 text-xs text-slate-400 bg-slate-100">分析中…</div>';
  aiMessages.appendChild(loading);
  aiMessages.scrollTop = aiMessages.scrollHeight;

  try {
    const reply = await callAI(question);
    loading.remove();
    aiAddBubble('assistant', reply);
    aiHistory.push({ role: 'assistant', content: reply });
    if (aiStatus) aiStatus.textContent = AI_CONFIG.mode === 'mock' ? '本地规则分析（数据不出浏览器）' : '已接云端模型';
  } catch (err) {
    loading.remove();
    const msg = '调用失败：' + err.message;
    aiAddBubble('assistant', msg);
    if (aiStatus) aiStatus.textContent = '调用未配置：' + err.message;
  }
}

if (aiSendBtn) aiSendBtn.addEventListener('click', () => aiSend());
if (aiInput) aiInput.addEventListener('keydown', e => { if (e.key === 'Enter') aiSend(); });

// 快捷问题
document.querySelectorAll('[data-ai-quick]').forEach(btn => {
  btn.addEventListener('click', () => aiSend(btn.getAttribute('data-ai-quick')));
});

// 初始欢迎语
if (aiMessages) {
  aiAddBubble('assistant', '你好，我可以结合当前视口的测点偏差、矢量方向和已载入的参考模型帮你分析：超差概况、矢量朝向与同向性、型面法向胀缩/切向滑移、可能原因和改进建议。直接提问，或点下方快捷问题。');
}
