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
  systemPrompt: '你是三坐标测量（CMM）质量分析助手。基于用户提供的测点名义/实测/公差/偏差数据回答，'
    + '指出超差点、偏差方向与集中趋势，结合基准坐标系、装夹定位、热变形、加工余量、测量补偿等方面分析可能原因，'
    + '并给出可落地的改进建议。不要编造数据，数据不足时明确说明。'
};

let aiHistory = []; // 对话历史（仅当前页面会话内存，刷新即清空）

// ---------- 测点摘要：从当前筛选结果生成结构化统计与超差清单 ----------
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

  const listText = rows.slice(0, 20).map(r => {
    const parts = r.devs.map(d => `${d.axis}${d.v >= 0 ? '+' : ''}${d.v.toFixed(3)}(±${d.tol})`);
    return `- ${r.p.name}：${parts.join('，')}`;
  }).join('\n');

  const summary =
    `测点总数：${stats.total}；超差点：${stats.outCount}；不合格率：${stats.rate}%。\n` +
    `超差轴次数：X ${stats.axisOut.x}，Y ${stats.axisOut.y}，Z ${stats.axisOut.z}。\n` +
    `各轴平均偏差（带符号）：X ${stats.axisAvg.x}，Y ${stats.axisAvg.y}，Z ${stats.axisAvg.z}。\n` +
    `最大偏差：${stats.maxName || '-'}（${stats.maxAxis} 轴，${stats.maxValue} mm，公差 ±${stats.maxTol}）。\n` +
    `超差清单（最多列出前 20 条）：\n${listText || '无超差点'}`;

  return { stats, rows, summary };
}

// ---------- 本地规则分析（mock）：基于真实摘要给出结构化判断 ----------
function mockReply(text, ctx) {
  const s = ctx.stats;
  const q = (text || '').toLowerCase();
  const wantCause = /原因|为什么|怎么回事|超差|偏差大|分析/.test(q);
  const wantDir = /方向|集中|分布|哪边|偏在哪|趋势/.test(q);
  const wantAdvice = /建议|改进|措施|怎么办|对策|怎么调|改善/.test(q);
  const wantOverview = !wantCause && !wantDir && !wantAdvice;

  const lines = [];

  // 概况
  if (wantOverview || wantDir) {
    lines.push(`【总体概况】当前共 ${s.total} 个测点，超差 ${s.outCount} 个，不合格率 ${s.rate}%。` +
      (s.maxName ? ` 偏差最大的是 ${s.maxName}（${s.maxAxis} 轴 ${s.maxValue} mm，公差 ±${s.maxTol}），建议优先复测确认。` : ' 目前没有超差点。'));
  }

  // 方向分布
  if (wantOverview || wantDir) {
    const order = [['X', s.axisOut.x], ['Y', s.axisOut.y], ['Z', s.axisOut.z]]
      .sort((a, b) => b[1] - a[1]);
    const main = order[0];
    if (main[1] > 0) {
      lines.push(`【偏差方向】超差主要集中在 ${main[0]} 轴（${main[1]} 次）；其次 ${order[1][0]} ${order[1][1]} 次、${order[2][0]} ${order[2][1]} 次。`);
      const avg = s.axisAvg;
      const bias = [];
      if (Math.abs(avg.x) >= 0.05) bias.push(`X 整体${avg.x > 0 ? '偏正' : '偏负'}（均值 ${avg.x}）`);
      if (Math.abs(avg.y) >= 0.05) bias.push(`Y 整体${avg.y > 0 ? '偏正' : '偏负'}（均值 ${avg.y}）`);
      if (Math.abs(avg.z) >= 0.05) bias.push(`Z 整体${avg.z > 0 ? '偏正' : '偏负'}（均值 ${avg.z}）`);
      if (bias.length) lines.push(`从平均偏差看，${bias.join('、')}，存在一定系统性偏置，而不只是个别点波动。`);
      else lines.push(`各轴平均偏差接近 0，超差更像局部或随机波动。`);
    } else {
      lines.push('【偏差方向】当前筛选范围内没有超差点。');
    }
  }

  // 可能原因
  if (wantOverview || wantCause) {
    const causes = [];
    if (s.outCount >= 3) {
      causes.push('基准坐标系/找正对齐：多个点、多方向同时偏，优先复核基准建立、对齐与坐标变换是否正确。');
      causes.push('装夹与定位面：局部一组点同向偏，检查定位面清洁、压紧力是否过大造成夹紧变形。');
    } else if (s.outCount === 1) {
      causes.push('单点超差先区分随机波动还是系统偏置：复测同一位置，看偏差是否复现。');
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
      '检查定位面与装夹状态，避免压紧变形；确认工件等温后再测量。',
      '按超差集中的轴分组排查：该方向对应的定位基准、加工面或补偿项优先检查。',
      '若同一方向批量重复出现，结合加工工序与刀具磨损做工艺调整。'
    ];
    lines.push('【改进建议】\n' + advices.map(a => '· ' + a).join('\n'));
  }

  lines.push('（注：以上为本地规则分析，仅供参考；接入云端模型后可结合更多工艺背景给出更深入判断。）');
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

function aiEscape(s) {
  return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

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
  aiAddBubble('assistant', '你好，我可以基于当前视口中的测点偏差数据帮你分析：超差概况、偏差集中方向、可能原因和改进建议。直接提问，或点下方快捷问题。');
}
