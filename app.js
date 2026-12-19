import { applyAutoResetsToState, buildPlanSummary } from './shared-core.js';

const IS_CLOUD_PAGE = location.hostname.endsWith('github.io') || location.protocol === 'https:';
let appData = null;
let rawCloudState = null;
let clockOffset = 0;
let hasRenderedCards = false;
let lastCardsSig = '';
let lastFetchAt = 0;
const expandedPools = new Set();

const $ = (id) => document.getElementById(id);

/* ---------- Icons ---------- */
const STROKE = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const FILL = 'viewBox="0 0 24 24" fill="currentColor"';
const ICON_PATHS = {
  refresh: [STROKE, '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'],
  phone: [STROKE, '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18h2"/>'],
  user: [STROKE, '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'],
  sliders: [STROKE, '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'],
  clipboard: [STROKE, '<rect x="8" y="3" width="8" height="4" rx="1.2"/><path d="M8 5H6.5A1.5 1.5 0 0 0 5 6.5v13A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-13A1.5 1.5 0 0 0 17.5 5H16"/>'],
  clock: [STROKE, '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  close: [STROKE, '<path d="M6 6l12 12M18 6L6 18"/>'],
  copy: [STROKE, '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>'],
  chevron: [STROKE, '<path d="M6 9l6 6 6-6"/>'],
  sparkle: [FILL, '<path d="M12 2.5c.6 4.6 2.9 7 9.5 9.5-6.6 2.5-8.9 4.9-9.5 9.5-.6-4.6-2.9-7-9.5-9.5 6.6-2.5 8.9-4.9 9.5-9.5z"/>'],
  bolt: [FILL, '<path d="M13.2 2.5 5 13.5h6.2l-1.4 8 8.2-11h-6.2l1.4-8z"/>'],
};

function icon(name) {
  const def = ICON_PATHS[name];
  return def ? `<svg class="ico" ${def[0]} aria-hidden="true">${def[1]}</svg>` : '';
}

/* ---------- Helpers ---------- */
function getSavedGistId() {
  const hashMatch = location.hash.match(/gist=([a-f0-9]{16,64})/i);
  const queryMatch = location.search.match(/gist=([a-f0-9]{16,64})/i);
  const found = (hashMatch && hashMatch[1]) || (queryMatch && queryMatch[1]);
  if (found) {
    localStorage.setItem('aiqm_gist_id', found);
    return found;
  }
  return localStorage.getItem('aiqm_gist_id') || '';
}

function getSavedGhToken() {
  return localStorage.getItem('aiqm_gh_token') || '';
}

function nowMs() {
  return Date.now() + clockOffset;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function formatClockLabel(ts, now) {
  if (!ts) return '';
  const d = new Date(ts);
  const cur = new Date(now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === cur.toDateString()) return `今天 ${hh}:${mm}`;
  const tomorrow = new Date(cur);
  tomorrow.setDate(cur.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `明天 ${hh}:${mm}`;
  if ((ts - now) / 86400000 < 6.5) return `${WEEKDAYS[d.getDay()]} ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function formatLiveCountdown(msLeft) {
  if (msLeft <= 0) return '回满中…';
  const total = Math.ceil(msLeft / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}天 ${h}时 ${String(m).padStart(2, '0')}分`;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

function formatRelative(ts, now) {
  if (!ts) return '';
  const mins = Math.floor(Math.max(0, now - ts) / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  return `${Math.floor(hrs / 24)} 天前`;
}

function toDatetimeLocalValue(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toneOf(pct) {
  if (pct <= 15) return 'danger';
  if (pct <= 35) return 'warn';
  return 'ok';
}

/* ---------- Ring gauge ---------- */
const RING_R = 34;
const RING_C = 2 * Math.PI * RING_R;

function ringSvg(pct, idealPct) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const offset = RING_C * (1 - p / 100);
  let tick = '';
  if (idealPct != null) {
    const theta = (Math.max(0, Math.min(100, idealPct)) / 100) * 2 * Math.PI;
    const x = 40 + RING_R * Math.sin(theta);
    const y = 40 - RING_R * Math.cos(theta);
    tick = `<circle class="ring-tick" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3.8"><title>理想配速 ${idealPct}%</title></circle>`;
  }
  return `<svg class="ring tone-${toneOf(p)}" viewBox="0 0 80 80" aria-hidden="true">
      <circle class="ring-track" cx="40" cy="40" r="${RING_R}"/>
      <circle class="ring-bar" cx="40" cy="40" r="${RING_R}" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 40 40)"/>
      ${tick}
    </svg>`;
}

/* ---------- Data sources ---------- */
async function fetchCloudGistState(showNotice = false) {
  const gistId = getSavedGistId();
  if (!gistId) {
    $('syncStatus').dataset.tone = 'warn';
    $('syncStatusText').textContent = '云端模式 · 请先绑定 Gist ID';
    openLanModal();
    return;
  }
  const headers = { Accept: 'application/vnd.github+json' };
  const token = getSavedGhToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`https://api.github.com/gists/${gistId}?t=${Date.now()}`, { headers, cache: 'no-store' });
  if (res.status === 403) throw new Error('GitHub 接口请求过于频繁，请稍后点刷新（或在手机看里填 Token 解锁限流）');
  if (!res.ok) throw new Error(`读取云端数据失败 (${res.status})`);
  const gist = await res.json();
  const content = gist?.files?.['quota-state.json']?.content;
  if (!content) throw new Error('云端数据为空');

  rawCloudState = JSON.parse(content);
  const now = Date.now();
  applyAutoResetsToState(rawCloudState, now);
  appData = {
    ok: true,
    mode: 'cloud-gist',
    serverTime: now,
    cloudSyncedAt: rawCloudState.syncedAt || 0,
    ...buildPlanSummary(rawCloudState.accounts || [], now),
  };
  renderAll();
  if (showNotice) showToast('已刷新云端快照');
}

async function saveCloudGistOverride() {
  if (!rawCloudState) return;
  const now = Date.now();
  applyAutoResetsToState(rawCloudState, now);
  appData = { ...appData, ...buildPlanSummary(rawCloudState.accounts, now) };
  renderAll();

  const gistId = getSavedGistId();
  const token = getSavedGhToken();
  if (!gistId || !token) {
    showToast('已在本机生效（填写 Token 后可写回云端）');
    return;
  }
  rawCloudState.syncedAt = now;
  const res = await fetch(`https://api.github.com/gists/${gistId}`, {
    method: 'PATCH',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: { 'quota-state.json': { content: JSON.stringify(rawCloudState, null, 2) } } }),
  });
  showToast(res.ok ? '已保存到云端' : '本机已生效，写回云端失败');
}

async function apiCall(url, options = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || '请求失败');
  return data;
}

async function fetchState(force = false) {
  const btn = $('btnSyncNow');
  if (force) btn.classList.add('is-loading');
  lastFetchAt = Date.now();
  try {
    if (IS_CLOUD_PAGE) {
      await fetchCloudGistState(force);
      return;
    }
    const data = force
      ? await apiCall('/api/sync', { method: 'POST', body: '{}' })
      : await apiCall('/api/state');
    appData = data;
    if (data.serverTime) clockOffset = data.serverTime - Date.now();
    $('btnSwitchAgy').hidden = false;
    renderAll();
    if (force) showToast(data.cloudPush?.ok ? '已读取最新额度并同步到云端' : '已读取最新额度');
  } catch (err) {
    $('syncStatus').dataset.tone = 'warn';
    $('syncStatusText').textContent = err.message;
  } finally {
    btn.classList.remove('is-loading');
  }
}

/* ---------- Top-level render ---------- */
function renderAll() {
  if (!appData) return;
  const now = nowMs();
  renderStatus(now);
  renderHero(now);
  renderCards(now);
}

function renderStatus(now) {
  let text;
  let tone;
  if (appData.mode === 'cloud-gist') {
    text = `云端快照 · ${formatRelative(appData.cloudSyncedAt, now)}同步`;
    tone = 'cloud';
  } else if (appData.agyStatus?.ok) {
    text = `实时连接 · ${appData.cloudStatus?.enabled ? '已同步云端' : '仅本地'}`;
    tone = 'live';
  } else {
    text = appData.agyStatus?.reason || '反重力待连接';
    tone = 'warn';
  }
  $('syncStatus').dataset.tone = tone;
  $('syncStatusText').textContent = text;
}

function renderHero(now) {
  const top = appData.topPick;
  if (top) {
    $('heroMain').dataset.accent = top.accent || 'gemini';
    $('recTopName').textContent = top.accountName;
    $('recTopPool').textContent = top.poolShort;
    $('recTopEff').textContent = Math.round(top.effectiveRemaining);
    $('recTopReason').textContent = top.reason;
  } else {
    $('heroMain').dataset.accent = 'none';
    $('recTopName').textContent = '全部冷却中';
    $('recTopPool').textContent = '等待回血';
    $('recTopEff').textContent = '0';
    $('recTopReason').textContent = '所有模型池都在冷却，看右侧最近一次回血时间。';
  }
  const lines = (appData.strategyLines || []).map((l) => l.replace(/^[^\u4e00-\u9fa5A-Za-z]+/, ''));
  $('recStrategies').innerHTML = lines.map((l) => `<li>${esc(l)}</li>`).join('');
  $('recStrategies').hidden = lines.length === 0;

  const next = (appData.timeline || []).find((t) => t.resetAt > now);
  const cd = $('nextResetCd');
  if (next) {
    $('nextResetName').textContent = `${next.accountName} · ${next.poolShort}`;
    $('nextResetBucket').textContent = next.bucket;
    cd.dataset.countdownTo = next.resetAt;
    cd.textContent = formatLiveCountdown(next.resetAt - now);
    $('nextResetAt').textContent = `${formatClockLabel(next.resetAt, now)} · 当前 ${Math.round(next.remainingPercent)}%`;
  } else {
    $('nextResetName').textContent = '全部满血';
    $('nextResetBucket').textContent = '暂无回血节点';
    delete cd.dataset.countdownTo;
    cd.textContent = '--:--:--';
    $('nextResetAt').textContent = '';
  }

  let ready = 0;
  let active = 0;
  let cooling = 0;
  for (const acc of appData.accounts) {
    for (const p of acc.pools || []) {
      if (p.id === 'claude' || p.accent === 'claude') continue;
      if (p.metrics.effectiveRemaining <= 1) cooling += 1;
      else if (p.metrics.status === 'active') active += 1;
      else ready += 1;
    }
  }
  $('statReady').textContent = ready;
  $('statActive').textContent = active;
  $('statCooling').textContent = cooling;
}

/* ---------- Cards ---------- */
const STATUS = {
  current: { text: '本机登录中', tone: 'live' },
  active: { text: '计时中', tone: 'info' },
  locked: { text: '冷却中', tone: 'danger' },
  idle: { text: '待命', tone: 'muted' },
};

function shortSource(src) {
  return String(src || '').replace(/\s*\([^)]*\)\s*$/, '');
}

function gaugeCell({ label, pct, idealPct, resetAt, now, idleHint, extra = '' }) {
  const reset = resetAt && resetAt > now ? resetAt : null;
  const info = reset
    ? `<div class="gauge-cd" data-countdown-to="${reset}">${formatLiveCountdown(reset - now)}</div>
       <div class="gauge-at">${formatClockLabel(reset, now)} 回满</div>`
    : `<div class="gauge-cd idle">满血待命</div><div class="gauge-at">${idleHint}</div>`;
  return `<div class="gauge">
      <div class="gauge-ring">
        ${ringSvg(pct, idealPct)}
        <div class="gauge-center">
          <span class="gauge-pct">${Math.round(pct)}<small>%</small></span>
          <span class="gauge-label">${label}</span>
        </div>
      </div>
      <div class="gauge-info">${info}${extra}</div>
    </div>`;
}

function renderPool(acc, pool, now) {
  const m = pool.metrics;
  const models = (String(pool.label || '').match(/\(([^)]+)\)/) || [])[1] || '';
  let pace = '';
  if (m.paceWeekly) {
    const d = m.paceWeekly.deltaPct;
    const map = { surplus: ['富余', 'ok'], deficit: ['超速', 'warn'], balanced: ['均衡', 'muted'] };
    const [txt, tone] = map[m.paceWeekly.state] || map.balanced;
    pace = `<span class="pace pace-${tone}" title="对比本周理想剩余进度">${txt} ${d > 0 ? '+' : ''}${d}% · 日均${Math.round(m.paceWeekly.dailyBudgetPct)}%</span>`;
  }
  const gaugesHtml = `<div class="gauges">
      ${gaugeCell({ label: '5 小时', pct: m.rem5h, idealPct: m.pace5h?.idealRemainingPct, resetAt: pool.quota5h?.resetAt, now, idleHint: '使用后起算 5 小时' })}
      ${gaugeCell({ label: '本周', pct: m.remWeekly, idealPct: m.paceWeekly?.idealRemainingPct, resetAt: pool.quotaWeekly?.resetAt, now, idleHint: '使用后起算 7 天', extra: pace })}
    </div>`;

  if (pool.id === 'claude' || pool.accent === 'claude') {
    const key = `${acc.id}:${pool.id}`;
    const isOpen = expandedPools.has(key);
    const t5 = toneOf(m.rem5h);
    const tw = toneOf(m.remWeekly);
    return `<details class="pool pool-claude pool-collapse" data-collapse-key="${esc(key)}" ${isOpen ? 'open' : ''}>
        <summary class="pool-summary">
          <span class="pool-name"><i class="pool-dot"></i>${esc(pool.shortLabel || pool.label)}</span>
          <span class="pool-pills">
            <span class="pool-pill tone-${t5}">5h ${Math.round(m.rem5h)}%</span>
            <span class="pool-pill tone-${tw}">周 ${Math.round(m.remWeekly)}%</span>
          </span>
          <span class="pool-chev">${icon('chevron')}</span>
        </summary>
        <div class="pool-body">
          <div class="pool-body-head">
            <span class="pool-models">${esc(models)}</span>
            <button class="link-btn" data-act="open-edit" data-id="${esc(acc.id)}" data-pool="${esc(pool.id)}">调整</button>
          </div>
          ${gaugesHtml}
        </div>
      </details>`;
  }

  return `<section class="pool pool-${esc(pool.accent || 'gemini')}">
      <header class="pool-head">
        <span class="pool-name"><i class="pool-dot"></i>${esc(pool.shortLabel || pool.label)}</span>
        <span class="pool-models">${esc(models)}</span>
        <button class="link-btn" data-act="open-edit" data-id="${esc(acc.id)}" data-pool="${esc(pool.id)}">调整</button>
      </header>
      ${gaugesHtml}
    </section>`;
}

function renderCards(now) {
  const topAccId = appData.topPick?.accountId;
  const sig = JSON.stringify({
    topAccId,
    accounts: appData.accounts.map((a) => [
      a.id, a.name, a.note, a.email, a.maskedEmail, a.summaryStatus, a.isCurrentAgyLogin,
      formatRelative(a.updatedAt, now), a.lastSyncSource,
      (a.pools || []).map((p) => [p.id, p.metrics.rem5h, p.metrics.remWeekly, p.quota5h?.resetAt, p.quotaWeekly?.resetAt, p.metrics.paceWeekly?.deltaPct]),
    ]),
  });
  if (hasRenderedCards && sig === lastCardsSig) return;
  lastCardsSig = sig;
  const enterCls = hasRenderedCards ? '' : 'is-enter';
  hasRenderedCards = true;

  $('cardsGrid').innerHTML = appData.accounts.map((acc, idx) => {
    const isAgy = acc.provider === 'antigravity';
    const isTop = acc.id === topAccId;
    const email = acc.maskedEmail || acc.email || '';
    let st = STATUS[acc.summaryStatus] || STATUS.idle;
    if (!IS_CLOUD_PAGE && isAgy && acc.isCurrentAgyLogin) st = STATUS.current;
    const updated = formatRelative(acc.updatedAt, now);
    return `<article class="panel acc ${enterCls} ${isTop ? 'is-top' : ''}" style="--i:${idx}">
        <header class="acc-head">
          <div class="avatar ${isAgy ? 'avatar-agy' : 'avatar-oai'}">${icon(isAgy ? 'sparkle' : 'bolt')}</div>
          <div class="acc-meta">
            <div class="acc-name">${esc(acc.name)}${isTop ? '<span class="top-tag">推荐</span>' : ''}</div>
            <div class="acc-sub">${esc(acc.plan)}${email ? ` · <span class="mono">${esc(email)}</span>` : ''}</div>
          </div>
          <span class="badge badge-${st.tone}"><i></i>${st.text}</span>
        </header>
        ${acc.note ? `<p class="acc-note">${esc(acc.note)}</p>` : ''}
        <div class="pools">${(acc.pools || []).map((p) => renderPool(acc, p, now)).join('')}</div>
        <footer class="acc-foot">
          <span class="acc-sync" title="${esc(acc.lastSyncSource || '')}">${icon('clock')}${esc(updated)}${updated ? ' · ' : ''}${esc(shortSource(acc.lastSyncSource))}</span>
          <div class="acc-actions">
            ${!IS_CLOUD_PAGE ? `<button class="btn btn-ghost btn-sm" data-act="open-paste" data-id="${esc(acc.id)}">${icon('clipboard')}粘贴</button>` : ''}
            <button class="btn btn-ghost btn-sm" data-act="open-edit" data-id="${esc(acc.id)}">${icon('sliders')}设置</button>
          </div>
        </footer>
      </article>`;
  }).join('');
}

/* ---------- Modals ---------- */
function accentVar(accent) {
  if (accent === 'claude') return 'var(--claude)';
  if (accent === 'openai') return 'var(--openai)';
  return 'var(--gemini)';
}

function bindSlider(inputEl, outputEl) {
  const sync = () => {
    const v = Number(inputEl.value);
    inputEl.style.setProperty('--val', `${v}%`);
    outputEl.textContent = `${v}%`;
  };
  sync();
  inputEl.addEventListener('input', sync);
}

function openEditModal(accId, selectedPoolId = null, focusPaste = false) {
  const acc = appData?.accounts?.find((a) => a.id === accId);
  if (!acc) return;
  const pool = acc.pools.find((p) => p.id === selectedPoolId) || acc.pools[0];
  const accColor = accentVar(pool.accent);

  $('modalTitle').textContent = acc.name;
  $('modalSub').textContent = `${pool.shortLabel || pool.label} · 手动校准或粘贴识别`;
  const body = $('editModalBody');
  body.style.setProperty('--acc', accColor);

  const segHtml = acc.pools.length > 1
    ? `<div class="seg">${acc.pools.map((p) => `<button type="button" class="seg-btn ${p.id === pool.id ? 'is-on' : ''}" data-switch-pool="${esc(p.id)}">${esc(p.shortLabel || p.label)}</button>`).join('')}</div>`
    : '';

  const pasteHtml = !IS_CLOUD_PAGE
    ? `<div class="field">
        <div class="field-label"><span>智能粘贴解析</span><span class="field-hint">支持 agy usage --json 或简写文本</span></div>
        <textarea class="input" id="pasteInput" rows="2" placeholder="示例：5h 65% 2小时15分，周 80% 周四 14:00"></textarea>
        <button class="btn btn-soft btn-sm" id="btnApplyPaste" type="button">${icon('clipboard')}识别并更新</button>
      </div>`
    : '';

  body.innerHTML = `
    ${segHtml}
    ${pasteHtml}
    <div class="field-row">
      <label class="field">
        <span class="field-label">账号名称</span>
        <input class="input" id="fName" value="${esc(acc.name)}" />
      </label>
      <label class="field">
        <span class="field-label">备注</span>
        <input class="input" id="fNote" value="${esc(acc.note || '')}" placeholder="如：主力开发号" />
      </label>
    </div>

    <div class="slider-block">
      <div class="slider-head"><span>5 小时剩余额度</span><output id="lbl5h">${Math.round(pool.metrics.rem5h)}%</output></div>
      <input class="range" type="range" min="0" max="100" step="1" id="fRem5h" value="${Math.round(pool.metrics.rem5h)}" />
      <input class="input mono" type="datetime-local" id="fReset5h" value="${toDatetimeLocalValue(pool.quota5h?.resetAt)}" />
      <div class="chips">
        <button class="chip" type="button" data-p5="300">+5h 刚触发</button>
        <button class="chip" type="button" data-p5="180">+3h</button>
        <button class="chip" type="button" data-p5="60">+1h</button>
        <button class="chip" type="button" data-p5="0">清空(满血)</button>
      </div>
    </div>

    <div class="slider-block">
      <div class="slider-head"><span>本周剩余额度</span><output id="lblWk">${Math.round(pool.metrics.remWeekly)}%</output></div>
      <input class="range" type="range" min="0" max="100" step="1" id="fRemWk" value="${Math.round(pool.metrics.remWeekly)}" />
      <input class="input mono" type="datetime-local" id="fResetWk" value="${toDatetimeLocalValue(pool.quotaWeekly?.resetAt)}" />
      <div class="chips">
        <button class="chip" type="button" data-pwk="168">+7天</button>
        <button class="chip" type="button" data-pwk="72">+3天</button>
        <button class="chip" type="button" data-pwk="24">+1天</button>
        <button class="chip" type="button" data-pwk="0">清空</button>
      </div>
    </div>

    <div class="modal-actions">
      <button class="btn btn-ghost" type="button" id="btnCancelEdit">取消</button>
      <button class="btn btn-primary" type="button" id="btnSaveEdit">保存并同步</button>
    </div>`;

  $('editModal').hidden = false;
  if (focusPaste) setTimeout(() => $('pasteInput')?.focus(), 60);

  bindSlider($('fRem5h'), $('lbl5h'));
  bindSlider($('fRemWk'), $('lblWk'));

  body.querySelectorAll('[data-switch-pool]').forEach((b) => {
    b.onclick = () => openEditModal(accId, b.dataset.switchPool, false);
  });
  body.querySelectorAll('[data-p5]').forEach((b) => {
    b.onclick = () => {
      const m = Number(b.dataset.p5);
      $('fReset5h').value = m > 0 ? toDatetimeLocalValue(nowMs() + m * 60000) : '';
    };
  });
  body.querySelectorAll('[data-pwk]').forEach((b) => {
    b.onclick = () => {
      const h = Number(b.dataset.pwk);
      $('fResetWk').value = h > 0 ? toDatetimeLocalValue(nowMs() + h * 3600000) : '';
    };
  });

  $('btnCancelEdit').onclick = () => { $('editModal').hidden = true; };

  const btnPaste = $('btnApplyPaste');
  if (btnPaste) {
    btnPaste.onclick = async () => {
      const text = $('pasteInput').value.trim();
      if (!text) return showToast('请先输入或粘贴状态文本');
      try {
        const res = await apiCall('/api/parse', {
          method: 'POST',
          body: JSON.stringify({ text, accountId: acc.id, poolId: pool.id, apply: true }),
        });
        appData = res;
        renderAll();
        $('editModal').hidden = true;
        showToast('已解析并同步上云');
      } catch (err) {
        showToast(err.message);
      }
    };
  }

  $('btnSaveEdit').onclick = async () => {
    const r5 = $('fReset5h').value ? new Date($('fReset5h').value).getTime() : null;
    const rWk = $('fResetWk').value ? new Date($('fResetWk').value).getTime() : null;
    if (IS_CLOUD_PAGE && rawCloudState) {
      const rawAcc = rawCloudState.accounts.find((a) => a.id === acc.id);
      const rawP = rawAcc?.pools?.find((p) => p.id === pool.id);
      if (rawAcc && rawP) {
        rawAcc.name = $('fName').value.trim() || rawAcc.name;
        rawAcc.note = $('fNote').value.trim();
        rawP.quota5h.remainingPercent = Number($('fRem5h').value);
        rawP.quota5h.resetAt = r5;
        rawP.quotaWeekly.remainingPercent = Number($('fRemWk').value);
        rawP.quotaWeekly.resetAt = rWk;
        await saveCloudGistOverride();
      }
      $('editModal').hidden = true;
      return;
    }
    try {
      const res = await apiCall(`/api/accounts/${encodeURIComponent(acc.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: $('fName').value,
          note: $('fNote').value,
          poolId: pool.id,
          quota5h: { remainingPercent: Number($('fRem5h').value), resetAt: r5 },
          quotaWeekly: { remainingPercent: Number($('fRemWk').value), resetAt: rWk },
        }),
      });
      appData = res;
      renderAll();
      $('editModal').hidden = true;
      showToast('已保存并同步上云');
    } catch (err) {
      showToast(err.message);
    }
  };
}

function openLanModal() {
  const cloudUrl = appData?.cloudStatus?.mobileCloudUrl || '';
  const curGist = getSavedGistId() || appData?.cloudStatus?.gistId || '';
  const lans = appData?.lanUrls || [];

  const body = $('lanModalBody');
  body.innerHTML = `
    ${cloudUrl ? `
      <div class="field">
        <div class="field-label"><span>24 小时云端链接</span><span class="field-hint">电脑关机 / 5G 可用</span></div>
        <div class="copy-row">
          <code>${esc(cloudUrl)}</code>
          <button class="btn btn-soft btn-sm" type="button" data-copy="${esc(cloudUrl)}">${icon('copy')}复制</button>
        </div>
        <p class="note">把上面带 <b>#gist=…</b> 的完整网址发到手机打开，点击浏览器「<b>添加到主屏幕</b>」，即可像原生小应用一样 24 小时随时查看实时倒计时与自动回满。</p>
      </div>` : ''}

    ${IS_CLOUD_PAGE ? `
      <label class="field">
        <span class="field-label">云端私有 Gist ID</span>
        <input class="input mono" id="fCloudGistId" value="${esc(curGist)}" placeholder="32 位 Gist ID" />
      </label>
      <label class="field">
        <span class="field-label"><span>GitHub Token</span><span class="field-hint">可选，用于手机端写回云端</span></span>
        <input class="input mono" type="password" id="fCloudToken" value="${esc(getSavedGhToken())}" placeholder="留空即可免登录只读查看" />
      </label>
      <div class="modal-actions">
        <button class="btn btn-primary" id="btnSaveCloudCfg" type="button">保存并连接</button>
      </div>` : ''}

    ${lans.length ? `
      <div class="field">
        <div class="field-label"><span>局域网直连</span><span class="field-hint">同 Wi-Fi 开机时可用</span></div>
        ${lans.slice(0, 2).map((u) => `
          <div class="copy-row">
            <code>${esc(u.url)}</code>
            <button class="btn btn-ghost btn-sm" type="button" data-copy="${esc(u.url)}">${icon('copy')}复制</button>
          </div>`).join('')}
      </div>` : ''}`;

  $('lanModal').hidden = false;

  body.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.onclick = () => {
      navigator.clipboard?.writeText(btn.dataset.copy);
      showToast('链接已复制');
    };
  });

  const btnSaveCfg = $('btnSaveCloudCfg');
  if (btnSaveCfg) {
    btnSaveCfg.onclick = () => {
      const gid = $('fCloudGistId').value.trim();
      const tok = $('fCloudToken').value.trim();
      if (gid) localStorage.setItem('aiqm_gist_id', gid);
      if (tok) localStorage.setItem('aiqm_gh_token', tok);
      else localStorage.removeItem('aiqm_gh_token');
      $('lanModal').hidden = true;
      fetchState(true);
    };
  }
}

/* ---------- Init & Events ---------- */
document.querySelectorAll('[data-icon]').forEach((el) => {
  el.innerHTML = icon(el.dataset.icon);
});

$('cardsGrid').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id;
  const pool = btn.dataset.pool || null;
  if (act === 'open-paste') openEditModal(id, pool, true);
  if (act === 'open-edit') openEditModal(id, pool, false);
});

$('cardsGrid').addEventListener('toggle', (e) => {
  const el = e.target;
  if (el?.matches?.('details[data-collapse-key]')) {
    const key = el.dataset.collapseKey;
    if (el.open) expandedPools.add(key);
    else expandedPools.delete(key);
  }
}, true);

$('btnSyncNow').onclick = () => fetchState(true);
$('btnMobileAccess').onclick = () => openLanModal();
$('btnCloseEdit').onclick = () => { $('editModal').hidden = true; };
$('btnCloseLan').onclick = () => { $('lanModal').hidden = true; };
$('editModal').onclick = (e) => { if (e.target === $('editModal')) $('editModal').hidden = true; };
$('lanModal').onclick = (e) => { if (e.target === $('lanModal')) $('lanModal').hidden = true; };
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('editModal').hidden = true;
    $('lanModal').hidden = true;
  }
});

$('btnSwitchAgy').onclick = async () => {
  if (!confirm('将打开浏览器切换本机反重力登录账号（用于读取第 2 个号，第 1 个号的数据会自动保留并继续倒计时）。是否继续？')) return;
  showToast('请在弹出的浏览器中完成第二个反重力账号登录…');
  try {
    const res = await apiCall('/api/agy-switch', { method: 'POST', body: '{}' });
    appData = res;
    renderAll();
    showToast(res.switchResult?.ok ? '已成功读取新账号并同步上云' : (res.switchResult?.reason || '未完成换号'));
  } catch (err) {
    showToast(err.message);
  }
};

let expireReloadLock = false;
setInterval(() => {
  const now = nowMs();
  let hitZero = false;
  document.querySelectorAll('[data-countdown-to]').forEach((el) => {
    const target = Number(el.dataset.countdownTo);
    const diff = target - now;
    el.textContent = formatLiveCountdown(diff);
    if (diff <= 0) hitZero = true;
  });
  if (hitZero && !expireReloadLock) {
    expireReloadLock = true;
    if (IS_CLOUD_PAGE && rawCloudState) {
      applyAutoResetsToState(rawCloudState, now);
      appData = { ...appData, ...buildPlanSummary(rawCloudState.accounts, now) };
      renderAll();
      setTimeout(() => { expireReloadLock = false; }, 3000);
    } else {
      fetchState(false).finally(() => setTimeout(() => { expireReloadLock = false; }, 3000));
    }
  }
}, 1000);

setInterval(() => {
  if (document.visibilityState === 'visible') fetchState(false);
}, IS_CLOUD_PAGE ? 90000 : 30000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastFetchAt > 10000) {
    fetchState(false);
  }
});

fetchState(false);
