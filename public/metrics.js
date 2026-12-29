// Adds up views, likes, comments, shares, and watch time for Analytics.
export const COUNT_METRICS = ['views', 'likes', 'comments', 'shares'];
export const AVAILABLE_METRICS = [...COUNT_METRICS, 'watchMinutes'];
const asTime = value => value ? Date.parse(value) : NaN;

/** Groups the saved numbers by video, oldest first. */
function sortedSeries(snapshots, accountIds, end) {
  const series = new Map();
  for (const sample of snapshots) {
    if (!accountIds.has(sample.accountId)) continue;
    const captured = asTime(sample.capturedAt);
    if (!Number.isFinite(captured) || captured > end) continue;
    const key = JSON.stringify([sample.accountId, sample.videoId]);
    if (!series.has(key)) series.set(key, []);
    series.get(key).push({ ...sample, captured });
  }
  for (const list of series.values()) list.sort((a, b) => a.captured - b.captured);
  return series.values();
}

/** What a video gained in the time range. Studio shows totals, so the first total is taken from the last. */
function measureSeries(series, start) {
  const latest = series.at(-1);
  const metrics = {};
  if (latest.captured < start) return metrics;
  const published = asTime(latest.publishedAt);
  const inside = series.filter(sample => sample.captured >= start);
  for (const metric of AVAILABLE_METRICS) {
    const observations = inside.filter(sample => Number.isFinite(sample.metrics?.[metric]));
    const last = observations.at(-1);
    if (!last) continue;
    // A video published inside the range counts in full.
    if (published >= start && published <= last.captured) {
      metrics[metric] = last.metrics[metric];
    } else if (observations.length > 1 && observations[0].captured < last.captured) {
      const delta = last.metrics[metric] - observations[0].metrics[metric];
      if (delta >= 0) metrics[metric] = delta;
    }
  }
  return metrics;
}

function addMetrics(target, values, keys = AVAILABLE_METRICS) {
  for (const key of keys) {
    if (key in values) target[key] = (target[key] ?? 0) + values[key];
  }
}

/** Totals for the chosen accounts, by account, platform, and video. */
export function measurePerformance(state, { start, end = Date.now(), platforms, accounts, signedIn = false }) {
  const selected = state.accounts.filter(account =>
    (!signedIn || account.sessionStatus === 'signed_in') &&
    (!platforms?.length || platforms.includes(account.platform)) &&
    (!accounts?.length || accounts.includes(account.id)),
  );
  const members = new Map(selected.map(account => [account.id, account]));
  const byAccount = new Map(selected.map(account => [account.id, { account, metrics: {}, videos: 0 }]));
  const metrics = {};
  const top = [];
  for (const serie of sortedSeries(state.snapshots, new Set(members.keys()), end)) {
    const measured = measureSeries(serie, start);
    if (!Object.keys(measured).length) continue;
    const last = serie.at(-1);
    const row = byAccount.get(last.accountId);
    addMetrics(row.metrics, measured);
    row.videos++;
    addMetrics(metrics, measured, COUNT_METRICS);
    top.push({ account: row.account, videoId: last.videoId, title: last.title, metrics: measured });
  }
  const covered = [...byAccount.values()].filter(row => row.videos).length;
  const byPlatform = new Map();
  for (const row of byAccount.values()) {
    if (!byPlatform.has(row.account.platform)) byPlatform.set(row.account.platform, { platform: row.account.platform, metrics: {}, accounts: 0, covered: 0 });
    const group = byPlatform.get(row.account.platform);
    addMetrics(group.metrics, row.metrics);
    group.accounts++;
    if (row.videos) group.covered++;
  }
  top.sort((a, b) => (b.metrics.views ?? -1) - (a.metrics.views ?? -1));
  return { metrics, covered, totalAccounts: selected.length, partial: covered < selected.length,
    top, byAccount: [...byAccount.values()], byPlatform: [...byPlatform.values()] };
}
