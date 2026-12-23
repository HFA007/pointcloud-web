// ==================== 分析与渲染 ====================
let dataPoints = [];

// ==================== 点位调整仿真状态（独立功能，不依赖上方夹具勾选） ====================
// 逐点填写 X/Y/Z 修正量（simAdj[name] = {x,y,z}），重算该点残余偏差：
// r' = d − a；仅做点对点扣减估算，不做整体平移、旋转对齐，也不模拟工件回弹/变形。
const simState = { active: false };
const simAdj = {};

// 取某点在当前仿真状态下的残余偏差；非仿真态即原始偏差。
function effectiveResidual(p) {
  const a = simState.active ? (simAdj[p.name] || { x: 0, y: 0, z: 0 }) : { x: 0, y: 0, z: 0 };
  return {
    x: p.dx - a.x,
    y: p.dy - a.y,
    z: p.dz - a.z
  };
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
  renderSimPointList();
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
}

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

// ==================== 点位调整仿真（逐点填写，独立于夹具分析） ====================
// 定位点在仿真表中以方向芯片标注层级与方向，可直接点选切换；修正量三轴仍可填，不锁定方向。
// 方向/层级定义与夹具面板共享同一份 datumMap，改动双向同步。
function datumTag(name) {
  if (typeof isDatum !== 'function' || !isDatum(name)) return '';
  const role = typeof getDatumRole === 'function' ? getDatumRole(name) : null;
  const axes = typeof getDatumAxes === 'function' ? getDatumAxes(name).join('') : '';
  const map = {
    primary: ['主', 'bg-amber-100 text-amber-700'],
    secondary: ['副', 'bg-emerald-100 text-emerald-700'],
    tertiary: ['余', 'bg-slate-100 text-slate-600']
  };
  const t = map[role] || ['定', 'bg-slate-100 text-slate-600'];
  return `<span class="ml-1 inline-flex items-center px-1.5 py-0.5 rounded ${t[1]} text-[10px] font-medium">${t[0]}·${axes}</span>`;
}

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

// 渲染逐点修正量表：每行一个测点 + 独立的 X/Y/Z 修正量输入
function renderSimPointList() {
  const box = document.getElementById('simPointList');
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
  if (!list.length) {
    box.innerHTML = '<div class="text-slate-400 text-xs px-2">无匹配测点</div>';
    return;
  }

  list.forEach(p => {
    const a = simAdj[p.name] || { x: 0, y: 0, z: 0 };
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-slate-50';
    row.innerHTML = `
      <span class="flex-1 flex items-center gap-1 text-xs text-slate-700" title="${escapeHtml(p.name)}"><span class="truncate">${escapeHtml(p.name)}</span><span class="flex items-center">${simAxisChips(p.name)}</span></span>
      <input data-axis="x" type="number" step="0.05" value="${a.x}" class="w-12 px-1 py-1 rounded border border-slate-200 text-xs text-center outline-none focus:border-blue-400" aria-label="${escapeHtml(p.name)} X修正量">
      <input data-axis="y" type="number" step="0.05" value="${a.y}" class="w-12 px-1 py-1 rounded border border-slate-200 text-xs text-center outline-none focus:border-blue-400" aria-label="${escapeHtml(p.name)} Y修正量">
      <input data-axis="z" type="number" step="0.05" value="${a.z}" class="w-12 px-1 py-1 rounded border border-slate-200 text-xs text-center outline-none focus:border-blue-400" aria-label="${escapeHtml(p.name)} Z修正量">`;
    row.querySelectorAll('input').forEach(inp => {
      inp.addEventListener('input', () => {
        const axis = inp.dataset.axis;
        const val = parseFloat(inp.value) || 0;
        if (!simAdj[p.name]) simAdj[p.name] = { x: 0, y: 0, z: 0 };
        simAdj[p.name][axis] = val;
        if (simState.active) { render(); runSimulation(); }
      });
    });
    row.querySelectorAll('.sim-axis-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (typeof window.__toggleDatumAxis === 'function') {
          window.__toggleDatumAxis(chip.dataset.name, chip.dataset.axis);
        }
        renderSimPointList();
        render();
      });
    });
    box.appendChild(row);
  });
}

function runSimulation() {
  if (!dataPoints.length) return;
  simState.active = true;

  let beforeOut = 0, afterOut = 0, beforeMax = 0, afterMax = 0;
  const cured = [], still = [];
  dataPoints.forEach(p => {
    const a = simAdj[p.name] || { x: 0, y: 0, z: 0 };
    const r = { x: p.dx - a.x, y: p.dy - a.y, z: p.dz - a.z };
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

  const res = document.getElementById('simResult');
  if (!res) return;
  const lines = [];
  lines.push(`已填写 ${filled} 个点的修正量（mm，逐点扣减残余；不做整体平移、旋转对齐与回弹变形模拟）。`);
  lines.push(`超差点：调整前 ${beforeOut} → 调整后 ${afterOut}`);
  lines.push(`最大偏差模长：调整前 ${beforeMax.toFixed(3)} → 调整后 ${afterMax.toFixed(3)}`);
  if (cured.length) lines.push(`转为合格（${cured.length}）：${cured.join('、')}`);
  if (still.length) lines.push(`仍超差（${still.length}，按模长）：${still.slice(0, 12).map(s => `${s.name} ${s.len.toFixed(3)}`).join('、')}${still.length > 12 ? ' 等' : ''}`);
  res.textContent = lines.join('\n');
  render();
}

function resetSimulation() {
  simState.active = false;
  for (const k of Object.keys(simAdj)) delete simAdj[k];
  const res = document.getElementById('simResult');
  if (res) res.textContent = '';
  renderSimPointList();
  render();
}

const simulateBtn = document.getElementById('simulateBtn');
const resetSimBtn = document.getElementById('resetSimBtn');
if (simulateBtn) simulateBtn.addEventListener('click', runSimulation);
if (resetSimBtn) resetSimBtn.addEventListener('click', resetSimulation);
const simOnlyOut = document.getElementById('simOnlyOut');
if (simOnlyOut) simOnlyOut.addEventListener('change', renderSimPointList);
const simKeyword = document.getElementById('simKeyword');
if (simKeyword) simKeyword.addEventListener('input', renderSimPointList);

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

// 夹具面板改方向/层级/勾选时，同步刷新仿真表的定位芯片（3D 高亮由 render() 处理）
window.__onDatumChanged = renderSimPointList;

// 页面加载完成后自动分析
window.addEventListener('load', () => {
  analyze();
});
