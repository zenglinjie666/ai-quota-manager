export const FIVE_HOURS_MS = 5 * 3600 * 1000;
export const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function formatDurationShort(ms) {
  if (!ms || ms <= 0) return '即将重置';
  const totalMins = Math.ceil(ms / 60000);
  const days = Math.floor(totalMins / 1440);
  const hrs = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}天${hrs}小时`;
  if (hrs > 0) return `${hrs}小时${mins}分`;
  return `${mins}分钟`;
}

export function normalizeAccountPools(acc) {
  if (Array.isArray(acc.pools) && acc.pools.length > 0) return acc;
  // Migrate V1 single-pool schema smoothly
  if (acc.provider === 'openai') {
    acc.pools = [
      {
        id: 'codex',
        label: 'Codex / Agent 额度池',
        shortLabel: 'Codex 池',
        accent: 'openai',
        quota5h: acc.quota5h || { remainingPercent: 100, resetAt: null, windowMinutes: 300 },
        quotaWeekly: acc.quotaWeekly || { remainingPercent: 100, resetAt: null, windowMinutes: 10080, autoCycle: true },
      },
    ];
  } else {
    acc.provider = 'antigravity';
    acc.pools = [
      {
        id: 'gemini',
        label: 'Gemini 模型池 (Neon / Carbon / Hydrogen)',
        shortLabel: 'Gemini 池',
        accent: 'gemini',
        quota5h: acc.quota5h || { remainingPercent: 100, resetAt: null, windowMinutes: 300 },
        quotaWeekly: acc.quotaWeekly || { remainingPercent: 100, resetAt: null, windowMinutes: 10080, autoCycle: true },
      },
      {
        id: 'claude',
        label: 'Claude & 第三方池 (Sonnet / Opus)',
        shortLabel: 'Claude 池',
        accent: 'claude',
        quota5h: { remainingPercent: 100, resetAt: null, windowMinutes: 300 },
        quotaWeekly: { remainingPercent: 100, resetAt: null, windowMinutes: 10080, autoCycle: true },
      },
    ];
  }
  delete acc.quota5h;
  delete acc.quotaWeekly;
  return acc;
}

export function applyAutoResetsToState(state, now = Date.now()) {
  let dirty = false;
  if (!state || !Array.isArray(state.accounts)) return false;
  for (const acc of state.accounts) {
    normalizeAccountPools(acc);
    for (const pool of acc.pools) {
      if (pool.quota5h?.resetAt && now >= pool.quota5h.resetAt) {
        pool.quota5h.remainingPercent = 100;
        pool.quota5h.resetAt = null;
        dirty = true;
      }
      if (pool.quotaWeekly?.resetAt && now >= pool.quotaWeekly.resetAt) {
        pool.quotaWeekly.remainingPercent = 100;
        if (pool.quotaWeekly.autoCycle !== false) {
          let next = pool.quotaWeekly.resetAt;
          while (next <= now) next += SEVEN_DAYS_MS;
          pool.quotaWeekly.resetAt = next;
        } else {
          pool.quotaWeekly.resetAt = null;
        }
        dirty = true;
      }
    }
  }
  return dirty;
}

export function enrichPoolMetrics(pool, now = Date.now()) {
  const rem5h = clamp(Number(pool.quota5h?.remainingPercent ?? 100), 0, 100);
  const remWeekly = clamp(Number(pool.quotaWeekly?.remainingPercent ?? 100), 0, 100);
  const reset5h = pool.quota5h?.resetAt && pool.quota5h.resetAt > now ? pool.quota5h.resetAt : null;
  const resetWeekly = pool.quotaWeekly?.resetAt && pool.quotaWeekly.resetAt > now ? pool.quotaWeekly.resetAt : null;

  const effectiveRemaining = Math.min(rem5h, remWeekly);

  let status = 'idle';
  if (remWeekly <= 0) status = 'weekly-locked';
  else if (rem5h <= 0) status = '5h-cooldown';
  else if (reset5h) status = 'active';

  let pace5h = null;
  if (reset5h) {
    const msLeft = reset5h - now;
    const idealRemainingPct = Math.round(clamp((msLeft / FIVE_HOURS_MS) * 100, 0, 100));
    pace5h = { msLeft, idealRemainingPct, deltaPct: Math.round(rem5h - idealRemainingPct) };
  }

  let paceWeekly = null;
  if (resetWeekly) {
    const msLeft = resetWeekly - now;
    const idealRemainingPct = Math.round(clamp((msLeft / SEVEN_DAYS_MS) * 100, 0, 100));
    const deltaPct = Math.round(remWeekly - idealRemainingPct);
    const daysLeft = msLeft / 86400000;
    const dailyBudgetPct = daysLeft >= 1 ? Math.min(100, Math.round((remWeekly / daysLeft) * 10) / 10) : Math.round(remWeekly);
    const state = deltaPct >= 10 ? 'surplus' : deltaPct <= -12 ? 'deficit' : 'balanced';
    paceWeekly = { msLeft, idealRemainingPct, deltaPct, daysLeft: Math.round(daysLeft * 10) / 10, dailyBudgetPct, state };
  }

  let score = -999;
  const reasons = [];
  if (effectiveRemaining > 1) {
    score = effectiveRemaining;
    if (reset5h && remWeekly > 12) {
      const urgency5h = 1 - clamp(pace5h.msLeft / FIVE_HOURS_MS, 0, 1);
      score += 18 + urgency5h * 24;
      reasons.push(`5h 窗口已激活（剩 ${rem5h}%，${formatDurationShort(pace5h.msLeft)}后回满），优先刷完防浪费`);
    }
    if (paceWeekly) {
      score += paceWeekly.deltaPct * 0.65;
      if (paceWeekly.msLeft < 48 * 3600000 && remWeekly > 15) {
        const urgencyWk = 1 - paceWeekly.msLeft / (48 * 3600000);
        score += 28 * urgencyWk * (remWeekly / 100);
        reasons.push(`距周重置仅 ${formatDurationShort(paceWeekly.msLeft)}，周剩 ${remWeekly}%，优先清库存`);
      } else if (paceWeekly.state === 'surplus') {
        reasons.push(`周配速富余 +${paceWeekly.deltaPct}%（日均 ${paceWeekly.dailyBudgetPct}%）`);
      } else if (paceWeekly.state === 'deficit') {
        reasons.push(`周消耗偏快（${paceWeekly.deltaPct}%）`);
      }
    }
    if (remWeekly <= 15 && (!paceWeekly || paceWeekly.msLeft > 24 * 3600000)) {
      score -= 30;
    }
  }

  if (reasons.length === 0) {
    if (status === 'weekly-locked') reasons.push('周额度已耗尽');
    else if (status === '5h-cooldown') reasons.push(`5h 冷却中（${formatDurationShort(reset5h ? reset5h - now : 0)}后恢复）`);
    else reasons.push(`满血待命（可用 ${effectiveRemaining}%）`);
  }

  return {
    ...pool,
    metrics: {
      rem5h,
      remWeekly,
      effectiveRemaining,
      status,
      pace5h,
      paceWeekly,
      score: Math.round(score * 10) / 10,
      reasonText: reasons.join('；'),
    },
  };
}

export function buildPlanSummary(accountsInput = [], now = Date.now()) {
  const isClaudePool = (p) => p.id === 'claude' || p.accent === 'claude';

  const accounts = accountsInput.map((raw) => {
    const acc = normalizeAccountPools({ ...raw });
    const pools = acc.pools.map((p) => enrichPoolMetrics(p, now));
    const primaryPools = pools.filter((p) => !isClaudePool(p));
    const evalPools = primaryPools.length ? primaryPools : pools;
    const bestPool = [...evalPools].sort((a, b) => b.metrics.score - a.metrics.score)[0];
    const hasActive5h = evalPools.some((p) => p.metrics.status === 'active');
    const allLocked = evalPools.every((p) => p.metrics.effectiveRemaining <= 1);
    return {
      ...acc,
      pools,
      summaryStatus: allLocked ? 'locked' : hasActive5h ? 'active' : 'idle',
      bestScore: bestPool ? bestPool.metrics.score : -999,
    };
  });

  const allCandidates = [];
  for (const acc of accounts) {
    for (const p of acc.pools) {
      if (isClaudePool(p)) continue;
      if (p.metrics.effectiveRemaining > 1) {
        allCandidates.push({
          accountId: acc.id,
          accountName: acc.name,
          provider: acc.provider,
          poolId: p.id,
          poolShort: p.shortLabel || p.label,
          accent: p.accent,
          effectiveRemaining: p.metrics.effectiveRemaining,
          score: p.metrics.score,
          reason: p.metrics.reasonText,
        });
      }
    }
  }
  allCandidates.sort((a, b) => b.score - a.score);

  const topPick = allCandidates[0] || null;
  const bestGemini = allCandidates.find((c) => c.provider === 'antigravity' && c.poolId === 'gemini') || null;
  const bestCodex = allCandidates.find((c) => c.provider === 'openai') || null;

  const strategyLines = [];
  if (bestGemini) strategyLines.push(`反重力首选：「${bestGemini.accountName}」（${bestGemini.reason}）`);
  if (bestCodex) strategyLines.push(`Codex 状态：「${bestCodex.accountName}」（${bestCodex.reason}）`);

  const timeline = [];
  for (const acc of accounts) {
    for (const p of acc.pools) {
      if (isClaudePool(p)) continue;
      if (p.quota5h?.resetAt > now) {
        timeline.push({ accountId: acc.id, accountName: acc.name, poolShort: p.shortLabel || p.label, bucket: '5h 回满', resetAt: p.quota5h.resetAt, remainingPercent: p.metrics.rem5h });
      }
      if (p.quotaWeekly?.resetAt > now) {
        timeline.push({ accountId: acc.id, accountName: acc.name, poolShort: p.shortLabel || p.label, bucket: '周重置', resetAt: p.quotaWeekly.resetAt, remainingPercent: p.metrics.remWeekly });
      }
    }
  }
  timeline.sort((a, b) => a.resetAt - b.resetAt);

  return { accounts, topPick, bestGemini, bestCodex, strategyLines, timeline };
}
