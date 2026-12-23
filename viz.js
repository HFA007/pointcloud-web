// ==================== 分析与渲染 ====================
let dataPoints = [];

// ==================== 刚体调整仿真（独立功能，不依赖上方夹具勾选） ====================
// 模型：把定位点补偿量反推为工件的一组刚体运动——整体平移 + 绕主定位基准轴的小角度旋转，
// 其余测点按几何杠杆（Rodrigues）联动更新残余偏差，而非逐点孤立扣减。
//   平移补偿 T：各约束方向的定位点补偿量平均（同方向多点平均分配，沿用夹具分析口径）。
//   旋转：主定位两点连线为基准轴；副/其余副定位在约束方向的偏移，按到轴的力臂反推转角 θ。
// 不含回弹/弹性变形；未勾选有效定位点时退化为原始偏差。
const simState = { active: false };
let plainMode = false; // 全屏纯净模式：隐藏 3D 内全部文字标签（测点名/偏差数字）
const simAdj = {}; // name -> {x,y,z} 定位点补偿量(mm)
const simTransform = {
  t: { x: 0, y: 0, z: 0 },      // 平移补偿向量
  axis: { x: 1, y: 0, z: 0 },   // 旋转轴单位向量
  center: { x: 0, y: 0, z: 0 }, // 旋转中心（主定位质心）
  theta: 0,                     // 绕轴转角 rad
  enabled: false,               // 是否启用旋转联动
  arms: []                      // 副定位力臂记录 {name, axis, L, theta}
};

// ---------- 向量工具 ----------
const vSub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const vCross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const vDot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const vLen = a => Math.hypot(a.x, a.y, a.z);
const vNorm = a => { const l = vLen(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const AXIS_VEC = { X: { x: 1, y: 0, z: 0 }, Y: { x: 0, y: 1, z: 0 }, Z: { x: 0, y: 0, z: 1 } };

// 绕单位轴 u 旋转 θ（Rodrigues），返回位置向量 r 的旋转位移 ΔR = R·r − r
function rotateDelta(r, u, theta) {
  const c = Math.cos(theta), s = Math.sin(theta), ur = vDot(r, u);
  const cr = vCross(u, r);
  const R = {
    x: r.x * c + cr.x * s + u.x * ur * (1 - c),
    y: r.y * c + cr.y * s + u.y * ur * (1 - c),
    z: r.z * c + cr.z * s + u.z * ur * (1 - c)
  };
  return vSub(R, r);
}

// 取当前定位点及其定义（来自共享 datumMap），附名义坐标
function datumEntries() {
  if (typeof datumMap === 'undefined') return [];
  return Object.keys(datumMap).map(name => {
    const pt = dataPoints.find(p => p.name === name);
    return pt ? { name, pt, role: datumMap[name].role, axes: datumMap[name].axes.slice() } : null;
  }).filter(Boolean);
}

// 由定位点补偿量求解刚体变换：平移 T + 绕轴转角 θ，结果写入 simTransform
function solveRigidTransform() {
  simTransform.t = { x: 0, y: 0, z: 0 };
  simTransform.axis = { x: 1, y: 0, z: 0 };
  simTransform.center = { x: 0, y: 0, z: 0 };
  simTransform.theta = 0;
  simTransform.enabled = false;
  simTransform.arms = [];

  const entries = datumEntries();
  if (!entries.length) return;

  // 1) 整体平移：各方向定位点补偿量平均
  ['X', 'Y', 'Z'].forEach(ax => {
    const k = ax.toLowerCase();
    const g = entries.filter(e => e.axes.includes(ax));
    if (g.length) simTransform.t[k] = g.reduce((s, e) => s + ((simAdj[e.name] || {})[k] || 0), 0) / g.length;
  });

  // 2) 旋转：主定位两点定轴；副/其余副按偏移反推转角
  const prim = entries.filter(e => e.role === 'primary');
  if (prim.length >= 2) {
    const p1 = prim[0].pt, p2 = prim[1].pt;
    simTransform.center = { x: (p1.nx + p2.nx) / 2, y: (p1.ny + p2.ny) / 2, z: (p1.nz + p2.nz) / 2 };
    simTransform.axis = vNorm(vSub({ x: p2.nx, y: p2.ny, z: p2.nz }, { x: p1.nx, y: p1.ny, z: p1.nz }));

    const others = entries.filter(e => e.role !== 'primary');
    const thetas = [];
    others.forEach(e => {
      const S = e.pt;
      const r = { x: S.nx - simTransform.center.x, y: S.ny - simTransform.center.y, z: S.nz - simTransform.center.z };
      const rpar = vDot(r, simTransform.axis);
      const rperp = vSub(r, { x: simTransform.axis.x * rpar, y: simTransform.axis.y * rpar, z: simTransform.axis.z * rpar });
      const L = vLen(rperp);
      if (L < 1e-6) return;
      const cross = vCross(simTransform.axis, rperp); // 单位转角在垂直面内的方向（带长度）
      e.axes.forEach(ax => {
        const aVec = AXIS_VEC[ax];
        const coef = vDot(cross, aVec); // 单位转角在约束方向上的系数（mm/rad）
        if (Math.abs(coef) < 1e-6) return;
        const d = (simAdj[e.name] || {})[ax.toLowerCase()] || 0;
        const th = d / coef;
        simTransform.arms.push({ name: e.name, axis: ax, L, coef, theta: th });
        thetas.push(th);
      });
    });
    if (thetas.length) {
      simTransform.theta = thetas.reduce((a, b) => a + b, 0) / thetas.length;
      simTransform.enabled = true;
    }
  }
}

// 取某点在当前仿真状态下的残余偏差；非仿真态即原始偏差。
function effectiveResidual(p) {
  if (!simState.active) return { x: p.dx, y: p.dy, z: p.dz };
  const tr = simTransform;
  let dx = p.dx - tr.t.x, dy = p.dy - tr.t.y, dz = p.dz - tr.t.z;
  if (tr.enabled) {
    const r = { x: p.nx - tr.center.x, y: p.ny - tr.center.y, z: p.nz - tr.center.z };
    const dR = rotateDelta(r, tr.axis, tr.theta);
    dx -= dR.x; dy -= dR.y; dz -= dR.z;
  }
  return { x: dx, y: dy, z: dz };
}

// 仿真态下按残余判定各轴是否超差
function effectiveOut(p, r) {
  return {
    X: Math.abs(r.x) > p.tx,
    Y: Math.abs(r.y) > p.ty,
    Z: Math.abs(r.z) > p.tz
  };
}

// 判断是否为曲面点（P 系列，如 P 1、P12）；其余归为特征元素
function isSurfacePoint(name) {
  return /^P\s*\d+/.test(String(name).trim());
}

// 判断特征类型
function classifyPoint(name) {
  if (name.includes('基准')) return 'benchmark';
  if (/^\d+H\d/.test(name) || /H\d$/.test(name)) return 'h';
  if (name.includes('圆')) return 'circle';
  if (name.includes('矩形')) return 'rect';
  if (name.includes('槽')) return 'slot';
  if (/^\d+$/.test(name.trim())) return 'number';
  return 'other';
}

// 根据当前筛选条件返回子集
function getFilteredPoints() {
  const kw = (document.getElementById('filterKeyword').value || '').trim().toLowerCase();
  const type = document.getElementById('filterType').value;
  const status = document.getElementById('filterStatus').value;
  return dataPoints.filter(p => {
    if (kw && !p.name.toLowerCase().includes(kw)) return false;
    if (type === 'surface') { if (!isSurfacePoint(p.name)) return false; }
    else if (type === 'feature') { if (isSurfacePoint(p.name)) return false; }
    else if (type !== 'all') { if (classifyPoint(p.name) !== type) return false; }
    const isOut = p.outX || p.outY || p.outZ;
    if (status === 'out' && !isOut) return false;
    if (status === 'ok' && isOut) return false;
    return true;
  });
}

function analyze() {
  const usePerPoint = document.getElementById('usePerPointTol').checked;
  const globalTolX = parseFloat(document.getElementById('tolX').value) || 0.7;
  const globalTolY = parseFloat(document.getElementById('tolY').value) || 0.7;
  const globalTolZ = parseFloat(document.getElementById('tolZ').value) || 0.7;
  
  document.getElementById('globalTolPanel').style.opacity = usePerPoint ? '0.5' : '1';
  document.getElementById('globalTolPanel').style.pointerEvents = usePerPoint ? 'none' : 'auto';
  
  // 重新分析时按名称保留单点自定义外观配置（颜色/大小/可见性）
  const prevCustom = {};
  dataPoints.forEach(p => { if (p.custom) prevCustom[p.name] = p.custom; });
  dataPoints = currentPoints.map(p => {
    const dx = p.mx - p.nx, dy = p.my - p.ny, dz = p.mz - p.nz;
    const tx = usePerPoint ? p.tx : globalTolX;
    const ty = usePerPoint ? p.ty : globalTolY;
    const tz = usePerPoint ? p.tz : globalTolZ;
    return {
      ...p, custom: prevCustom[p.name], dx, dy, dz, tx, ty, tz,
      outX: Math.abs(dx) > tx,
      outY: Math.abs(dy) > ty,
      outZ: Math.abs(dz) > tz
    };
  });
  
  // 计算数据中心与范围
  let minX=Infinity, maxX=-Infinity, minY=Infinity, maxY=-Infinity, minZ=Infinity, maxZ=-Infinity;
  dataPoints.forEach(p => {
    minX=Math.min(minX,p.nx); maxX=Math.max(maxX,p.nx);
    minY=Math.min(minY,p.ny); maxY=Math.max(maxY,p.ny);
    minZ=Math.min(minZ,p.nz); maxZ=Math.max(maxZ,p.nz);
  });
  dataCenter.set((minX+maxX)/2, (minY+maxY)/2, (minZ+maxZ)/2);
  const span = Math.max(maxX-minX, maxY-minY, maxZ-minZ);
  spherical.radius = span * 1.7;
  panOffset.set(0,0,0);
  
  initAxesAndGrid(dataCenter, span);
  updateCamera();
  simState.active = false;
  for (const k of Object.keys(simAdj)) delete simAdj[k];
  render();
  updateStats();
  renderSimDatumInputs();
  renderSimResultList();
  if (window.__refreshDatum) window.__refreshDatum();
}

// 按文字颜色亮度自动选背景底色：浅色字配深底，深色字配白底，保证文字与背景始终不同色
function labelBgFor(hex) {
  const c = new THREE.Color(hex);
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  return lum >= 0.6 ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.95)';
}

function render() {
  clearViz();
  const filteredPoints = getFilteredPoints();
  document.getElementById('filterCount').textContent = `显示 ${filteredPoints.length} / ${dataPoints.length} 个`;
  const scale = parseFloat(document.getElementById('vectorScale').value);
  document.getElementById('scaleVal').textContent = scale;
  const showX = document.getElementById('showX').checked;
  const showY = document.getElementById('showY').checked;
  const showZ = document.getElementById('showZ').checked;
  const showNominal = document.getElementById('showNominal').checked;
  const showLabels = document.getElementById('showLabels').checked;
  const showDevLabels = document.getElementById('showDevLabels').checked;
  const axesVisible = document.getElementById('showAxes').checked;
  const nameFont = parseInt(document.getElementById('nameFontSize').value, 10) || 48;
  const devFont = parseInt(document.getElementById('devFontSize').value, 10) || 24;
  const baseDot = parseFloat(document.getElementById('dotSize').value) || 4;
  const showAllNames = document.getElementById('showAllNames').checked;
  document.getElementById('nameFontVal').textContent = nameFont;
  document.getElementById('devFontVal').textContent = devFont;
  document.getElementById('dotSizeVal').textContent = baseDot;
  if (gridHelper) gridHelper.visible = axesVisible;
  if (axesGroup) axesGroup.visible = axesVisible;

  filteredPoints.forEach(pt => {
    const nVec = new THREE.Vector3(pt.nx, pt.ny, pt.nz);
    const r = effectiveResidual(pt);
    const eo = effectiveOut(pt, r);
    const isOut = simState.active ? (eo.X || eo.Y || eo.Z) : (pt.outX || pt.outY || pt.outZ);
    const custom = pt.custom || {};
    const vecScale = parseFloat(document.getElementById('vectorScale').value);
    const datum = isDatum(pt.name);

    if (showNominal) {
      let dotColor;
      if (custom.dotColor != null) dotColor = custom.dotColor;
      else if (datum) dotColor = 0xf59e0b;
      else dotColor = isOut ? 0x475569 : 0x94a3b8;
      const dotR = custom.dotSize ?? (datum ? baseDot * 1.5 : (isOut ? baseDot : baseDot * 0.62));
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(dotR, 12, 10),
        new THREE.MeshPhongMaterial({ color: dotColor, shininess: 60 })
      );
      dot.position.copy(nVec);
      dot.userData.pointName = pt.name;
      vizGroup.add(dot);
    }

    // 收集所有超差矢量末端点，找到最远的位置放名称（正好在箭头末端，不额外偏移）
    const ends = [];
    if (isOut) {
      if (showX && eo.X) {
        const end = new THREE.Vector3(pt.nx + r.x * vecScale, pt.ny, pt.nz);
        ends.push(end);
        vizGroup.add(createArrow(nVec, end, 0xef4444));
        if (showDevLabels) {
          const lab = makeTextSprite(r.x.toFixed(2), '#dc2626', 'rgba(254,226,226,0.95)', devFont);
          lab.position.copy(end).add(new THREE.Vector3(0, 8, 0));
          vizGroup.add(lab);
        }
      }
      if (showY && eo.Y) {
        const end = new THREE.Vector3(pt.nx, pt.ny + r.y * vecScale, pt.nz);
        ends.push(end);
        vizGroup.add(createArrow(nVec, end, 0x22c55e));
        if (showDevLabels) {
          const lab = makeTextSprite(r.y.toFixed(2), '#16a34a', 'rgba(220,252,231,0.95)', devFont);
          lab.position.copy(end).add(new THREE.Vector3(0, 8, 0));
          vizGroup.add(lab);
        }
      }
      if (showZ && eo.Z) {
        const end = new THREE.Vector3(pt.nx, pt.ny, pt.nz + r.z * vecScale);
        ends.push(end);
        vizGroup.add(createArrow(nVec, end, 0x3b82f6));
        if (showDevLabels) {
          const lab = makeTextSprite(r.z.toFixed(2), '#2563eb', 'rgba(219,234,254,0.95)', devFont);
          lab.position.copy(end).add(new THREE.Vector3(0, 8, 0));
          vizGroup.add(lab);
        }
      }
    }

    // 特征名称放在理论点附近，向上偏移避免遮挡点位；超差常显，合格点需开启“显示全部点名称”
    if (showLabels && custom.labelVisible !== false && (isOut || showAllNames)) {
      const labColor = custom.labelColor || '#0f172a';
      const labSize = custom.labelSize || nameFont;
      const nameLab = makeTextSprite(pt.name, labColor, labelBgFor(labColor), labSize);
      nameLab.position.copy(nVec).add(new THREE.Vector3(0, 15, 0));
      nameLab.userData.pointName = pt.name;
      vizGroup.add(nameLab);
    }
  });

  // 全屏纯净模式：隐藏全部 3D 文字标签（测点名、偏差数字），模型与箭头保留
  if (plainMode) vizGroup.traverse(o => { if (o.isSprite) o.visible = false; });
}

// 全屏纯净模式开关：由 index.html 全屏按钮调用
window.__setPlainLabels = on => {
  plainMode = !!on;
  if (typeof vizGroup !== 'undefined') vizGroup.traverse(o => { if (o.isSprite) o.visible = !plainMode; });
};

function updateStats() {
  const filtered = getFilteredPoints();
  let outPoints = 0, outAxes = 0, maxDev = 0, maxName = "";
  const outList = [];
  filtered.forEach(p => {
    let axesOut = 0;
    let maxDA = 0;
    if (p.outX) { outAxes++; axesOut++; if (Math.abs(p.dx) > maxDA) maxDA = Math.abs(p.dx); }
    if (p.outY) { outAxes++; axesOut++; if (Math.abs(p.dy) > maxDA) maxDA = Math.abs(p.dy); }
    if (p.outZ) { outAxes++; axesOut++; if (Math.abs(p.dz) > maxDA) maxDA = Math.abs(p.dz); }
    if (axesOut > 0) {
      outPoints++;
      outList.push({...p, maxDev: maxDA, axesOut});
      if (maxDA > maxDev) { maxDev = maxDA; maxName = p.name; }
    }
  });

  const rate = filtered.length > 0 ? (outPoints / filtered.length * 100).toFixed(1) : '0';
  const totalLabel = filtered.length < dataPoints.length ? `${filtered.length} / ${dataPoints.length}` : filtered.length;
  document.getElementById('statsContent').innerHTML = `
    <div class="stat-card rounded-lg p-2 bg-slate-50 text-center">
      <div class="text-[11px] text-slate-500">总测点数</div>
      <div class="text-lg font-bold text-slate-800">${totalLabel}</div>
    </div>
    <div class="stat-card rounded-lg p-2 bg-rose-50 text-center">
      <div class="text-[11px] text-rose-600">超差点数</div>
      <div class="text-lg font-bold text-rose-600">${outPoints}</div>
    </div>
    <div class="stat-card rounded-lg p-2 bg-amber-50 text-center">
      <div class="text-[11px] text-amber-600">不合格率</div>
      <div class="text-lg font-bold text-amber-600">${rate}%</div>
    </div>
    <div class="stat-card rounded-lg p-2 bg-purple-50 text-center">
      <div class="text-[11px] text-purple-600">最大偏差</div>
      <div class="text-sm font-bold text-purple-600 mt-0.5">${maxName || '-'}</div>
      <div class="text-xs text-purple-500">${maxDev ? maxDev.toFixed(2) + 'mm' : '-'}</div>
    </div>
  `;

  outList.sort((a,b) => b.maxDev - a.maxDev);
  const listEl = document.getElementById('outOfTolList');
  listEl.innerHTML = outList.map(p => `
    <div class="rounded-lg bg-white border border-slate-100 p-2 hover:border-slate-200 transition">
      <div class="flex items-center justify-between mb-1">
        <span class="font-medium text-slate-700">${p.name}</span>
        <span class="text-[10px] px-1.5 py-0.5 rounded ${p.maxDev>1.5?'bg-rose-100 text-rose-700':'bg-amber-50 text-amber-700'}">
          最大${p.maxDev.toFixed(2)}
        </span>
      </div>
      <div class="flex gap-2 text-[11px] font-mono">
        ${p.outX ? `<span class="text-red-600">X:${p.dx>=0?'+':''}${p.dx.toFixed(2)}</span>` : ''}
        ${p.outY ? `<span class="text-green-600">Y:${p.dy>=0?'+':''}${p.dy.toFixed(2)}</span>` : ''}
        ${p.outZ ? `<span class="text-blue-600">Z:${p.dz>=0?'+':''}${p.dz.toFixed(2)}</span>` : ''}
        <span class="text-slate-400 ml-auto">±${p.tx === p.ty && p.ty === p.tz ? p.tx : '混合'}</span>
      </div>
    </div>
  `).join('');
}


// ==================== 模型导入处理 ====================
const modelZone = document.getElementById('modelZone');
const modelInput = document.getElementById('modelInput');
const modelInfo = document.getElementById('modelInfo');
const modelControls = document.getElementById('modelControls');

modelZone.addEventListener('click', () => modelInput.click());
modelZone.addEventListener('dragover', e => { e.preventDefault(); modelZone.classList.add('dragover'); });
modelZone.addEventListener('dragleave', () => modelZone.classList.remove('dragover'));
modelZone.addEventListener('drop', e => {
  e.preventDefault();
  modelZone.classList.remove('dragover');
  if (e.dataTransfer.files.length > 0) loadModelFile(e.dataTransfer.files[0]);
});
modelInput.addEventListener('change', e => {
  if (e.target.files.length > 0) loadModelFile(e.target.files[0]);
  modelInput.value = '';
});

function showModelInfo(text, type) {
  modelInfo.textContent = text;
  modelInfo.className = 'mt-2 text-xs ' + (type === 'error' ? 'text-red-600' : 'text-green-600');
  modelInfo.classList.remove('hidden');
}

function loadModelFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext !== 'glb') {
    showModelInfo('仅支持 .glb 格式模型文件', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    try {
      clearModel();
      // GLB 二进制单文件，GLTFLoader 异步回调
      new THREE.GLTFLoader().parse(e.target.result, '', gltf => {
        finishModel(gltf.scene || gltf.scenes[0], file.name);
      }, err => {
        console.error(err);
        showModelInfo('模型解析失败：' + err.message, 'error');
      });
    } catch (err) {
      console.error(err);
      showModelInfo('模型解析失败：' + err.message, 'error');
    }
  };
  reader.readAsArrayBuffer(file);
}

function finishModel(root, name) {
  if (!root) { showModelInfo('模型中未找到可显示的网格', 'error'); return; }
  let meshCount = 0, triCount = 0;
  root.traverse(o => {
    if (o.isMesh) {
      meshCount++;
      if (o.geometry && o.geometry.attributes.position) {
        triCount += Math.floor(o.geometry.attributes.position.count / 3);
      }
    }
  });
  const opacity = parseFloat(document.getElementById('modelOpacity').value) / 100;
  applyModelMaterial(root, opacity);
  modelGroup.add(root);
  loadedModel = root;
  modelName = name;

  modelControls.classList.remove('hidden');
  document.getElementById('showModel').checked = true;
  showModelInfo(`✓ 已载入 ${name}（${meshCount} 个网格 / 约 ${triCount.toLocaleString()} 三角面）`, 'ok');
}

document.getElementById('showModel').addEventListener('change', e => {
  modelGroup.visible = e.target.checked;
});
document.getElementById('modelOpacity').addEventListener('input', e => {
  document.getElementById('modelOpacityVal').textContent = e.target.value + '%';
  setModelOpacity(parseFloat(e.target.value) / 100);
});
document.getElementById('removeModel').addEventListener('click', () => {
  clearModel();
  modelControls.classList.add('hidden');
  modelInfo.classList.add('hidden');
  modelInput.value = '';
});


// ==================== 文件上传处理 ====================
const uploadZone = document.getElementById('uploadZone');
const fileInput = document.getElementById('fileInput');
const importMsg = document.getElementById('importMsg');
const statusText = document.getElementById('statusText');
const dataStatusBadge = document.getElementById('dataStatusBadge');

uploadZone.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('dragover', e => {
  e.preventDefault();
  uploadZone.classList.add('dragover');
});
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('dragover');
  if (e.dataTransfer.files.length > 0) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', e => {
  if (e.target.files.length > 0) handleFile(e.target.files[0]);
});

function showMsg(text, type) {
  importMsg.textContent = text;
  importMsg.className = 'mt-2 text-xs ' + (type === 'error' ? 'text-red-600' : 'text-green-600');
  importMsg.classList.remove('hidden');
}

function handleFile(file) {
  if (!file.name.match(/\.(xls|xlsx)$/i)) {
    showMsg('请上传 .xls 或 .xlsx 格式的Excel文件', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = new Uint8Array(e.target.result);
      const wb = XLSX.read(data, { type: 'array' });
      const points = parseExcelData(wb);
      if (points.length < 1) {
        showMsg('未能识别到有效测点数据，请检查Excel格式', 'error');
        return;
      }
      if (window.__clearDatum) window.__clearDatum();
      currentPoints = points;
      analyze();
      statusText.textContent = `已导入 ${points.length} 个测点（来自 ${file.name}）`;
      dataStatusBadge.textContent = '已导入用户数据';
      dataStatusBadge.className = 'px-2 py-1 rounded bg-blue-100 text-blue-700';
      showMsg(`✓ 成功解析 ${points.length} 个测点，自动完成偏差分析`, 'success');
    } catch (err) {
      console.error(err);
      showMsg('文件解析失败：' + err.message, 'error');
    }
  };
  reader.readAsArrayBuffer(file);
}


// ==================== 事件绑定 ====================
document.getElementById('reAnalyzeBtn').addEventListener('click', analyze);
document.getElementById('usePerPointTol').addEventListener('change', analyze);
['showX','showY','showZ','showNominal','showAxes','showLabels','showDevLabels','vectorScale','nameFontSize','devFontSize','dotSize','showAllNames'].forEach(id => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('change', render);
  el.addEventListener('input', render);
});

// ==================== 点位调整仿真（独立于夹具分析，刚体联动） ====================
// ---------- 仿真：定位点补偿输入（方向芯片可切换，与夹具面板共享 datumMap） ----------
function roleChipOnClass(role) {
  if (role === 'primary') return 'bg-amber-100 text-amber-700 border-amber-300';
  if (role === 'secondary') return 'bg-emerald-100 text-emerald-700 border-emerald-300';
  return 'bg-slate-100 text-slate-600 border-slate-300';
}

// 仿真行内定位点方向芯片：当前约束方向高亮，点选即切换（主定位多选、副/余单选）
function simAxisChips(name) {
  if (typeof isDatum !== 'function' || !isDatum(name)) return '';
  const role = typeof getDatumRole === 'function' ? getDatumRole(name) : null;
  const axes = typeof getDatumAxes === 'function' ? getDatumAxes(name) : [];
  return ['X', 'Y', 'Z'].map(a => {
    const on = axes.includes(a);
    const cls = on ? roleChipOnClass(role) : 'bg-white text-slate-400 border-slate-200';
    return `<button type="button" class="sim-axis-chip ml-0.5 inline-flex items-center justify-center w-4 h-4 rounded border text-[9px] font-medium ${cls}" data-name="${escapeHtml(name)}" data-axis="${a}" title="切换 ${a} 向约束">${a}</button>`;
  }).join('');
}

// 定位点补偿输入表：仅列出已勾选定位点，按其约束方向显示补偿量输入框
function renderSimDatumInputs() {
  const box = document.getElementById('simDatumList');
  if (!box) return;
  box.innerHTML = '';
  const entries = datumEntries();
  if (!entries.length) {
    box.innerHTML = '<div class="text-slate-400 text-xs px-2">尚未勾选定位点；在上方「定位点与夹具分析」勾选后，在此填写补偿量。</div>';
    return;
  }
  entries.forEach(e => {
    const p = e.pt;
    const a = simAdj[p.name] || { x: 0, y: 0, z: 0 };
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-slate-50';
    const inputs = e.axes.map(ax => {
      const k = ax.toLowerCase();
      return `<input data-axis="${k}" type="number" step="0.05" value="${a[k]}"
        class="w-12 px-1 py-1 rounded border border-slate-200 text-xs text-center outline-none focus:border-blue-400"
        aria-label="${escapeHtml(p.name)} ${ax}补偿量">`;
    }).join('');
    row.innerHTML = `
      <span class="flex-1 flex items-center gap-1 text-xs text-slate-700" title="${escapeHtml(p.name)}">
        <span class="truncate">${escapeHtml(p.name)}</span>
        <span class="flex items-center">${simAxisChips(p.name)}</span>
      </span>
      <span class="flex gap-1">${inputs || '<span class="text-[10px] text-slate-400">未选方向</span>'}</span>`;
    row.querySelectorAll('input').forEach(inp => {
      inp.addEventListener('input', () => {
        const axis = inp.dataset.axis;
        const val = parseFloat(inp.value) || 0;
        if (!simAdj[p.name]) simAdj[p.name] = { x: 0, y: 0, z: 0 };
        simAdj[p.name][axis] = val;
        if (simState.active) runSimulation();
      });
    });
    row.querySelectorAll('.sim-axis-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (typeof window.__toggleDatumAxis === 'function') window.__toggleDatumAxis(chip.dataset.name, chip.dataset.axis);
        renderSimDatumInputs();
        if (simState.active) runSimulation();
      });
    });
    box.appendChild(row);
  });
}

// 联动结果只读表：全部测点（受仅超差/关键字筛选），显示前/后模长与调整后三轴
function renderSimResultList() {
  const box = document.getElementById('simResultList');
  if (!box) return;
  const onlyOut = document.getElementById('simOnlyOut') ? document.getElementById('simOnlyOut').checked : false;
  const kwEl = document.getElementById('simKeyword');
  const kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
  box.innerHTML = '';
  const list = dataPoints.filter(p => {
    if (onlyOut && !(p.outX || p.outY || p.outZ)) return false;
    if (kw && !p.name.toLowerCase().includes(kw)) return false;
    return true;
  });
  if (!list.length) { box.innerHTML = '<div class="text-slate-400 text-xs px-2">无匹配测点</div>'; return; }
  list.forEach(p => {
    const r = effectiveResidual(p);
    const rawLen = Math.hypot(p.dx, p.dy, p.dz);
    const afterLen = Math.hypot(r.x, r.y, r.z);
    const rawOut = p.outX || p.outY || p.outZ;
    const willOut = Math.abs(r.x) > p.tx || Math.abs(r.y) > p.ty || Math.abs(r.z) > p.tz;
    const state = rawOut && !willOut ? 'cured' : (willOut ? 'still' : 'ok');
    const stateTxt = state === 'cured' ? '转合格' : state === 'still' ? '仍超差' : '合格';
    const stateCls = state === 'cured' ? 'bg-emerald-50 text-emerald-700' : state === 'still' ? 'bg-rose-50 text-rose-700' : 'bg-slate-50 text-slate-500';
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-slate-50 text-[11px]';
    row.innerHTML = `
      <span class="flex-1 truncate text-slate-700" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
      <span class="font-mono text-slate-500">${rawLen.toFixed(2)}→<span class="text-slate-800">${afterLen.toFixed(2)}</span></span>
      <span class="font-mono text-slate-600 w-[120px] text-right">X${r.x >= 0 ? '+' : ''}${r.x.toFixed(2)} Y${r.y >= 0 ? '+' : ''}${r.y.toFixed(2)} Z${r.z >= 0 ? '+' : ''}${r.z.toFixed(2)}</span>
      <span class="px-1.5 py-0.5 rounded ${stateCls}">${stateTxt}</span>`;
    box.appendChild(row);
  });
}

function runSimulation() {
  if (!dataPoints.length) return;
  simState.active = true;
  solveRigidTransform();

  let beforeOut = 0, afterOut = 0, beforeMax = 0, afterMax = 0;
  const cured = [], still = [];
  dataPoints.forEach(p => {
    const r = effectiveResidual(p);
    const rawOut = p.outX || p.outY || p.outZ;
    const willOut = Math.abs(r.x) > p.tx || Math.abs(r.y) > p.ty || Math.abs(r.z) > p.tz;
    const rawLen = Math.hypot(p.dx, p.dy, p.dz);
    const afterLen = Math.hypot(r.x, r.y, r.z);
    if (rawOut) beforeOut++;
    if (willOut) afterOut++;
    beforeMax = Math.max(beforeMax, rawLen);
    afterMax = Math.max(afterMax, afterLen);
    if (rawOut && !willOut) cured.push(p.name);
    if (willOut) still.push({ name: p.name, len: afterLen });
  });
  still.sort((a, b) => b.len - a.len);

  const filled = Object.keys(simAdj).filter(n => {
    const v = simAdj[n];
    return Math.abs(v.x) > 1e-9 || Math.abs(v.y) > 1e-9 || Math.abs(v.z) > 1e-9;
  }).length;

  const tr = simTransform;
  const res = document.getElementById('simResult');
  if (res) {
    const lines = [];
    lines.push(`已填写 ${filled} 个定位点补偿量（mm）；其余测点按刚体平移 / 绕轴旋转联动估算，不含回弹变形。`);
    lines.push(`整体平移：X ${tr.t.x.toFixed(3)} / Y ${tr.t.y.toFixed(3)} / Z ${tr.t.z.toFixed(3)} mm`);
    if (tr.enabled) {
      const deg = tr.theta * 180 / Math.PI;
      const armTxt = tr.arms.map(a => `${a.name}(${a.axis},力臂 ${a.L.toFixed(0)})`).join('、');
      lines.push(`绕基准轴转角：${deg.toFixed(3)}°；轴 (${tr.axis.x.toFixed(2)}, ${tr.axis.y.toFixed(2)}, ${tr.axis.z.toFixed(2)})；副定位：${armTxt}`);
    } else {
      lines.push('旋转联动未启用：主定位不足 2 点或缺少有效副定位，当前仅按整体平移估算。');
    }
    lines.push(`超差点：调整前 ${beforeOut} → 调整后 ${afterOut}；最大模长 ${beforeMax.toFixed(3)} → ${afterMax.toFixed(3)}`);
    if (cured.length) lines.push(`转为合格（${cured.length}）：${cured.join('、')}`);
    if (still.length) lines.push(`仍超差（${still.length}）：${still.slice(0, 12).map(s => `${s.name} ${s.len.toFixed(3)}`).join('、')}${still.length > 12 ? ' 等' : ''}`);
    res.textContent = lines.join('\n');
  }
  renderSimDatumInputs();
  renderSimResultList();
  render();
}

function resetSimulation() {
  simState.active = false;
  for (const k of Object.keys(simAdj)) delete simAdj[k];
  solveRigidTransform();
  const res = document.getElementById('simResult');
  if (res) res.textContent = '';
  renderSimDatumInputs();
  renderSimResultList();
  render();
}

const simulateBtn = document.getElementById('simulateBtn');
const resetSimBtn = document.getElementById('resetSimBtn');
if (simulateBtn) simulateBtn.addEventListener('click', runSimulation);
if (resetSimBtn) resetSimBtn.addEventListener('click', resetSimulation);
const simOnlyOut = document.getElementById('simOnlyOut');
if (simOnlyOut) simOnlyOut.addEventListener('change', renderSimResultList);
const simKeyword = document.getElementById('simKeyword');
if (simKeyword) simKeyword.addEventListener('input', renderSimResultList);

// 筛选条件变化 → 重新渲染并刷新统计/清单
function applyFilter() {
  render();
  updateStats();
}
document.getElementById('filterKeyword').addEventListener('input', applyFilter);
document.getElementById('filterType').addEventListener('change', applyFilter);
document.getElementById('filterStatus').addEventListener('change', applyFilter);
document.getElementById('filterReset').addEventListener('click', () => {
  document.getElementById('filterKeyword').value = '';
  document.getElementById('filterType').value = 'all';
  document.getElementById('filterStatus').value = 'all';
  applyFilter();
});

// 夹具面板改方向/层级/勾选时，同步刷新仿真输入表（3D 高亮由 render() 处理）
window.__onDatumChanged = renderSimDatumInputs;

// 页面加载完成后自动分析
window.addEventListener('load', () => {
  analyze();
});
