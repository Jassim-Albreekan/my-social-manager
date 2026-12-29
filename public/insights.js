// The Calendar and Analytics pages.
import { DEFAULT_ZONE, cityName, dayInZone, isDay, periodDays, shiftDay, shiftPeriod, timeInZone, validZone } from './calendar-time.js';
import { COUNT_METRICS, measurePerformance } from './metrics.js';
import { dateTimeInput, localInstant } from './ui.js';

const platformNames = ['TikTok', 'YouTube', 'Instagram', 'Facebook', 'X'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const option = (value, label, selected) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`;
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const metricLabels = { views: 'Views', likes: 'Likes', comments: 'Comments', shares: 'Shares', watchMinutes: 'Watch time (minutes)' };
const platformColors = { TikTok: '#15121b', YouTube: '#b72c3a', Instagram: '#a93374', Facebook: '#2e569c', X: '#1b242a' };
const icons = { TikTok: '♪', YouTube: '▶', Instagram: '◎', Facebook: 'f', X: '𝕏' };
const circle = platform => `<span class="insight-icon" style="background:${platformColors[platform] ?? '#67427a'}" title="${escape(platform)}">${icons[platform] ?? '•'}</span>`;
const localDate = (day, options) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${day}T12:00:00Z`));
const metric = value => value == null ? '<span class="insight-muted">Unavailable</span>' : number.format(value);
const dateTime = (value, zone) => value ? `${localDate(dayInZone(value, zone), { month: 'short', day: 'numeric' })}, ${timeInZone(value, zone)}` : 'Never';

/** The time range and filters chosen in Analytics. */
function performanceOptions(params, zone, now = Date.now()) {
  const window = params.get('window') ?? '7d';
  const durations = { '12h': 12, '24h': 24, '7d': 168, '30d': 720 };
  let start = now - (durations[window] ?? 168) * 3600_000;
  let end = now;
  if (window === 'custom') {
    const from = params.get('from');
    const to = params.get('to');
    if (isDay(from) && isDay(to) && from <= to) {
      // Convert dates on the selected workspace's clock, including historical DST.
      start = firstInstant(from, zone);
      end = Math.min(now, firstInstant(shiftDay(to, 1), zone) - 1);
    }
  }
  return { start, end, signedIn: params.get('signedIn') === '1',
    platforms: (params.get('platforms') ?? '').split(',').filter(Boolean),
    accounts: (params.get('accounts') ?? '').split(',').filter(Boolean) };
}

/** The moment a day starts in a time zone. It searches for it, because clock changes move midnight. */
function firstInstant(day, zone) {
  const midnight = Date.parse(day + 'T00:00:00Z');
  let lower = midnight - 36 * 3600_000;
  let upper = midnight + 36 * 3600_000;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (dayInZone(middle, zone) < day) lower = middle + 1;
    else upper = middle;
  }
  return lower;
}

export function dashboardPerformance(state) {
  const end = Date.now();
  const stats = measurePerformance(state, { start: end - 12 * 3600_000, end, signedIn: true });
  const coverage = stats.totalAccounts ? `${stats.covered} of ${stats.totalAccounts} signed-in accounts with data` : 'Performance appears once an account is signed in.';
  return `<div class="insight-metrics dashboard-metrics">${COUNT_METRICS.slice(0, 3).map(key => `<span><strong>${metric(stats.metrics[key])}</strong><small>${metricLabels[key]}</small></span>`).join('')}</div><small class="insight-muted">${coverage}</small>`;
}

function calendarSelection(state, params) {
  const defaultZone = state.workspace.timezone || DEFAULT_ZONE;
  const zones = [...new Set([defaultZone, ...state.workspace.calendarZones])];
  const selected = params.get('calendarZone');
  const zone = zones.includes(selected) ? selected : defaultZone;
  const mode = ['3day', 'week', 'month', 'year'].includes(params.get('calendarMode')) ? params.get('calendarMode') : 'week';
  const requested = params.get('calendarDay');
  const day = isDay(requested) ? requested : dayInZone(Date.now(), zone);
  return { zone, mode, day, zones };
}

function renderCalendarEvent(delivery, when, zone, zones, workspace, includeWorkspace) {
  const confirmed = ['scheduled', 'published'].includes(delivery.status) && !!delivery.confirmedAt;
  const alternates = zones.filter(other => other !== zone).map(other => {
    const local = dayInZone(when, other);
    const date = local === dayInZone(when, zone) ? '' : `${localDate(local, { month: 'short', day: 'numeric' })}, `;
    return `<span>${escape(cityName(other))} ${escape(date + timeInZone(when, other))}</span>`;
  }).join('');
  const link = new URLSearchParams({ workspace: delivery.workspaceId, view: 'templates', template: delivery.templateId });
  return `<a class="calendar-event ${confirmed ? 'calendar-confirmed' : ''}" href="?${escape(link)}" title="View template">
    <span class="calendar-event-time">${escape(timeInZone(when, zone))} · ${confirmed ? 'Confirmed' : 'Planned'}</span>
    <strong>${escape(delivery.approved.title)}</strong>
    <span class="calendar-account">${circle(delivery.approved.platform)} ${escape(delivery.approved.identity)}${includeWorkspace ? ` · ${escape(workspace)}` : ''}</span>
    ${alternates ? `<span class="calendar-alternates">${alternates}</span>` : ''}</a>`;
}

export function renderCalendar(state, params) {
  const { day, mode, zone, zones } = calendarSelection(state, params);
  const scope = params.get('calendarScope') === 'all' ? 'all' : 'workspace';
  const platform = params.get('calendarPlatform') ?? '';
  const account = params.get('calendarAccount') ?? '';
  const status = params.get('calendarStatus') ?? '';
  const focusedToday = dayInZone(Date.now(), zone);
  const workspaceNames = new Map(state.workspaces.map(item => [item.id, item.name]));
  const candidateAccounts = scope === 'all' ? state.calendarAccounts : state.accounts;
  const selectedAccounts = candidateAccounts.filter(item => !platform || item.platform === platform);
  const calendar = new Map();
  const period = periodDays(day, mode);
  for (const delivery of state.calendar) {
    if ((scope === 'workspace' && delivery.workspaceId !== state.workspace.id) ||
      (platform && delivery.approved.platform !== platform) || (account && delivery.accountId !== account) ||
      delivery.status === 'superseded') continue;
    const confirmed = ['scheduled', 'published'].includes(delivery.status) && !!delivery.confirmedAt;
    if ((status === 'planned' && confirmed) || (status === 'confirmed' && !confirmed) ||
        (status === 'needs_attention' && delivery.status !== 'needs_attention')) continue;
    const when = confirmed ? delivery.confirmedAt : delivery.approved.scheduledAt;
    if (!when || !Number.isFinite(Date.parse(when))) continue;
    const dated = dayInZone(when, zone);
    const key = mode === 'year' ? `${dated.slice(0, 7)}-01` : dated;
    if (!calendar.has(key)) calendar.set(key, []);
    calendar.get(key).push({ delivery, when, dated });
  }
  const allZones = Intl.supportedValuesOf('timeZone');
  const options = `<datalist id="city-options">${allZones.map(id => `<option value="${escape(id)}" label="${escape(cityName(id))}"></option>`).join('')}</datalist>`;
  const panels = period.map(date => {
    const slots = (calendar.get(date) ?? []).sort((a, b) => Date.parse(a.when) - Date.parse(b.when));
    const abbreviated = mode === 'month' ? { day: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' };
    const heading = mode === 'year' ? localDate(date, { month: 'short' }) : localDate(date, abbreviated);
    return `<section class="calendar-day${date === focusedToday ? ' calendar-today' : ''}${mode === 'month' && date.slice(0, 7) !== day.slice(0, 7) ? ' calendar-off-month' : ''}">
      <div class="calendar-day-header">${mode === 'year' ? `<button type="button" data-insight-date="${date}" data-insight-mode="month">${heading}</button><small>${slots.length} ${slots.length === 1 ? 'item' : 'items'}</small>` : heading}</div>
      ${slots.map(item => renderCalendarEvent(item.delivery, item.when, zone, zones, workspaceNames.get(item.delivery.workspaceId), scope === 'all')).join('')}
      ${!slots.length && ['week', '3day'].includes(mode) ? '<span class="insight-muted calendar-empty">No posts</span>' : ''}</section>`;
  }).join('');
  return `<div class="insights-page">
    <div class="insight-toolbar"><div class="insight-segments" aria-label="Calendar view">${[['3day', '3-day'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year']].map(([value, label]) => `<button type="button" data-insight-mode="${value}" class="${mode === value ? 'insight-selected' : ''}">${label}</button>`).join('')}</div>
      <div class="calendar-nav"><button type="button" data-insight-date="${shiftPeriod(day, mode, -1)}" aria-label="Previous period">‹</button><button type="button" data-insight-date="${focusedToday}">Today</button><button type="button" data-insight-date="${shiftPeriod(day, mode, 1)}" aria-label="Next period">›</button></div>
      <strong>${localDate(day, mode === 'year' ? { year: 'numeric' } : { month: 'long', year: 'numeric' })}</strong>
    </div>
    <form class="insight-toolbar insight-filters" data-insight-form="calendar-filter">
      <label>Workspace<select name="calendarScope">${option('workspace', state.workspace.name, scope)}${option('all', 'All Workspaces', scope)}</select></label>
      <label>Platform<select name="calendarPlatform">${option('', 'All platforms', platform)}${platformNames.map(name => option(name, name, platform)).join('')}</select></label>
      <label>Account<select name="calendarAccount">${option('', 'All accounts', account)}${selectedAccounts.map(item => option(item.id, `${item.identity} · ${item.platform}`, account)).join('')}</select></label>
      <label>Status<select name="calendarStatus">${option('', 'All statuses', status)}${option('planned', 'Planned', status)}${option('confirmed', 'Confirmed', status)}${option('needs_attention', 'Needs attention', status)}</select></label>
      <label>Display time zone<select name="calendarZone">${zones.map(id => option(id, `${cityName(id)} · ${id}`, zone)).join('')}</select></label>
      <button type="submit">Apply</button>
    </form>
    <form class="insight-toolbar calendar-zones" data-insight-form="add-zone"><label for="city-zone">Calendar cities</label><input id="city-zone" name="zone" list="city-options" placeholder="City or time zone" required>${options}<button type="submit">Add city</button>
      ${zones.filter(id => id !== (state.workspace.timezone || DEFAULT_ZONE)).map(id => `<button type="button" class="insight-chip" data-insight-remove-zone="${escape(id)}" title="Remove ${escape(cityName(id))}">${escape(cityName(id))} <span aria-hidden="true">×</span></button>`).join('')}
    </form>
    <div class="calendar-grid calendar-${mode}">${panels}</div>
  </div>`;
}

/** Splits the time range into 7 bars of views. */
function trend(state, settings, zone) {
  if (settings.end <= settings.start) return '';
  const cuts = 7;
  const step = (settings.end - settings.start) / cuts;
  const values = Array.from({ length: cuts }, (_, index) => {
    const start = settings.start + index * step;
    const end = start + step;
    return { end, value: measurePerformance(state, { ...settings, start, end }).metrics.views };
  });
  if (values.every(item => item.value == null)) return '<p class="insight-muted">View trend unavailable for this range.</p>';
  const max = Math.max(1, ...values.map(item => item.value ?? 0));
  return `<div class="insight-trend" aria-label="Observed view changes by time interval">${values.map(({ end, value }) => `<div title="${escape(dateTime(end, zone))} · ${value == null ? 'Unavailable' : number.format(value) + ' views'}">
    <span>${value == null ? '—' : number.format(value)}</span><div class="insight-bar-track"><i${value == null ? ' class="no-sample"' : ''} style="height:${value == null ? 8 : Math.max(2, Math.round(value / max * 100))}%"></i></div>
    <small>${escape(settings.end - settings.start <= 86400_000 ? timeInZone(end, zone) : localDate(dayInZone(end, zone), { month: 'short', day: 'numeric' }))}</small></div>`).join('')}</div>`;
}

function tabular(title, firstColumn, rows) {
  return `<section class="insight-panel"><h2>${title}</h2><div class="insight-table-wrap"><table class="insight-table"><thead><tr><th>${firstColumn}</th><th>Views</th><th>Likes</th><th>Comments</th><th>Watch time (minutes)</th></tr></thead><tbody>${rows.length ? rows.join('') : '<tr><td colspan="5">No measurements for this range.</td></tr>'}</tbody></table></div></section>`;
}

const metricCells = stats => [stats.views, stats.likes, stats.comments, stats.watchMinutes].map(value => `<td>${metric(value)}</td>`).join('');

export function renderAnalytics(state, params) {
  const zone = state.workspace.timezone || DEFAULT_ZONE;
  const selectedWindow = params.get('window') ?? '7d';
  const settings = performanceOptions(params, zone);
  const stats = measurePerformance(state, settings);
  const accounted = stats.byAccount.map(({ account: row, metrics: values }) => `<tr><th>${circle(row.platform)} ${escape(row.identity)}</th>${metricCells(values)}</tr>`);
  const platformRows = stats.byPlatform.map(row => `<tr><th>${circle(row.platform)} ${escape(row.platform)} <small class="insight-muted">${row.covered}/${row.accounts} with data</small></th>${metricCells(row.metrics)}</tr>`);
  const top = stats.top.slice(0, 10).map(row => `<tr><th>${escape(row.title)} <small class="insight-muted">${escape(row.account.platform)} · ${escape(row.account.identity)}</small></th>${metricCells(row.metrics)}</tr>`);
  const sync = state.accounts.map(account => `<div class="insight-sync-row">${circle(account.platform)}<span><strong>${escape(account.identity)}</strong><small>${account.sessionStatus === 'sign_in_needed' ? 'Sign in needed' : `Last synced ${escape(dateTime(account.lastSynced, zone))}`}</small></span><button type="button" data-insight-refresh="${escape(account.id)}">Refresh now</button></div>`).join('');
  const accountOptions = state.accounts.map(account => option(account.id, `${account.platform} · ${account.identity}`, '')).join('');
  const snapshotAccounts = new Map(state.accounts.map(account => [account.id, account]));
  const snapshots = state.snapshots.filter(item => (!settings.accounts.length || settings.accounts.includes(item.accountId)) &&
    (!settings.platforms.length || settings.platforms.includes(snapshotAccounts.get(item.accountId)?.platform)));
  return `<div class="insights-page">
    <form class="insight-panel insight-analytics-filter" data-insight-form="analytics-filter">
      <label>Date range<select name="window">${[['12h', 'Last 12 hours'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['custom', 'Custom dates']].map(([value, label]) => option(value, label, selectedWindow)).join('')}</select></label>
      <div class="insight-date-inputs" ${selectedWindow === 'custom' ? '' : 'hidden'}><label>From<input name="from" type="date" value="${escape(params.get('from') ?? '')}"></label><label>To<input name="to" type="date" value="${escape(params.get('to') ?? '')}"></label></div>
      <label class="insight-check"><input name="signedIn" value="1" type="checkbox" ${settings.signedIn ? 'checked' : ''}> Signed-in accounts only</label>
      <fieldset><legend>Platforms</legend>${platformNames.map(name => `<label class="insight-check"><input name="platform" value="${name}" type="checkbox" ${settings.platforms.includes(name) ? 'checked' : ''}> ${circle(name)} ${name}</label>`).join('')}</fieldset>
      <fieldset><legend>Accounts</legend>${state.accounts.map(account => `<label class="insight-check"><input name="account" value="${escape(account.id)}" type="checkbox" ${settings.accounts.includes(account.id) ? 'checked' : ''}> ${escape(account.identity)}</label>`).join('') || '<span class="insight-muted">No connected accounts.</span>'}</fieldset>
      <button class="insight-primary" type="submit">Apply filters</button>
    </form>
    <div class="insight-analytics-panels">
      <section class="insight-panel"><h2>Performance</h2><div class="insight-metrics">${COUNT_METRICS.map(key => `<span><strong>${metric(stats.metrics[key])}</strong><small>${metricLabels[key]}</small></span>`).join('')}</div><p class="insight-muted">${stats.covered} of ${stats.totalAccounts} selected accounts with data. Counts reflect observed changes from available samples in the range.</p></section>
      <section class="insight-panel"><h2>Views trend</h2>${trend(state, settings, zone)}</section>
      ${tabular('By platform', 'Platform', platformRows)}${tabular('By account', 'Account', accounted)}${tabular('Top videos', 'Video', top)}
      <section class="insight-panel"><h2>Account sync</h2>${sync || '<p class="insight-muted">Add an account in Workspaces to start collecting performance data.</p>'}
      ${state.accounts.length ? `<details class="insight-entry"><summary>Record a Studio snapshot</summary><form class="insight-import" data-insight-form="record">
        <label>Account<select name="accountId" required>${accountOptions}</select></label><label>Video ID<input name="videoId" required maxlength="500"></label><label>Title<input name="title" required maxlength="500" dir="auto"></label>
        <label>Observed at (${escape(zone)})<input type="datetime-local" name="capturedAt" value="${escape(dateTimeInput(new Date().toISOString(), zone))}" required></label>
        <label>Published at (${escape(zone)}, if shown)<input type="datetime-local" name="publishedAt"></label>
        ${[...COUNT_METRICS, 'watchMinutes'].map(key => `<label>${metricLabels[key]}<input type="number" name="${key}" min="0" step="${key === 'watchMinutes' ? 'any' : '1'}"></label>`).join('')}
        <button type="submit">Save snapshot</button></form><p class="insight-muted">Enter the cumulative values shown in Studio. Leave unavailable metrics blank.</p></details>
      <details class="insight-entry"><summary>Import snapshots</summary><form class="insight-import" data-insight-form="import"><label>Account<select name="accountId" required>${accountOptions}</select></label><label>Cumulative snapshots (CSV or JSON)<input type="file" name="file" accept=".csv,.json" required></label><button type="submit">Import snapshots</button></form><p class="insight-muted">CSV columns: videoId, title, capturedAt, publishedAt, views, likes, comments, shares, watchMinutes. Use ISO timestamps with an offset.</p></details>` : ''}</section>
    ${snapshots.length ? `<section class="insight-panel"><details><summary>Saved snapshots (${snapshots.length})</summary>${snapshots.reverse().map(item => `<div class="insight-sync-row">${circle(snapshotAccounts.get(item.accountId)?.platform)}<span><strong>${escape(item.title)}</strong><small>${escape(snapshotAccounts.get(item.accountId)?.identity)} · ${escape(dateTime(item.capturedAt, zone))}</small></span><button type="button" data-action="delete-snapshot" value="${escape(item.id)}">Delete snapshot</button></div>`).join('')}</details></section>` : ''}
    </div></div>`;
}

/** Reads a CSV file, including values in quotes. */
function readCsv(text) {
  const rows = [];
  let values = [];
  let value = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '"') {
      if (quoted && input[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && char === ',') {
      values.push(value); value = '';
    } else if (!quoted && (char === '\n' || char === '\r')) {
      values.push(value);
      if (values.some(Boolean)) rows.push(values);
      values = []; value = '';
      if (char === '\r' && input[i + 1] === '\n') i++;
    } else value += char;
  }
  if (quoted) throw new Error('The CSV has an open quoted value.');
  values.push(value);
  if (values.some(Boolean)) rows.push(values);
  const names = rows.shift()?.map(name => name.trim()) ?? [];
  if (!['videoId', 'title', 'capturedAt'].every(key => names.includes(key))) throw new Error('CSV needs videoId, title, and capturedAt columns.');
  return rows.map(row => {
    const fields = Object.fromEntries(names.map((name, index) => [name, row[index]?.trim()]));
    const metrics = Object.fromEntries([...COUNT_METRICS, 'watchMinutes'].filter(key => fields[key] !== undefined && fields[key] !== '').map(key => [key, Number(fields[key])]));
    if (Object.values(metrics).some(value => !Number.isFinite(value))) throw new Error('Metric values must be numbers.');
    return { videoId: fields.videoId, title: fields.title, capturedAt: fields.capturedAt, publishedAt: fields.publishedAt || null, metrics };
  });
}

/** Connects the buttons and forms of both pages. */
export function bindInsights(root, { state, params, go, mutate, call, notify, showAccount }) {
  const act = async run => { try { await run(); } catch (error) { notify(error instanceof Error ? error.message : String(error), 'error'); } };
  root.querySelectorAll('[data-insight-date], [data-insight-mode]').forEach(button => button.addEventListener('click', () => {
    const dates = {};
    if (button.dataset.insightDate) dates.calendarDay = button.dataset.insightDate;
    if (button.dataset.insightMode) dates.calendarMode = button.dataset.insightMode;
    go('calendar', dates);
  }));
  root.querySelectorAll('[data-insight-remove-zone]').forEach(button => button.addEventListener('click', () => act(() => mutate('workspace.settings', {
    workspaceId: state.workspace.id,
    calendarZones: state.workspace.calendarZones.filter(id => id !== button.dataset.insightRemoveZone),
  }))));
  root.querySelector('select[name="window"]')?.addEventListener('change', event => {
    root.querySelector('.insight-date-inputs').hidden = event.target.value !== 'custom';
  });
  root.querySelectorAll('[data-insight-form]').forEach(form => form.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    act(async () => {
      switch (form.dataset.insightForm) {
        case 'calendar-filter': {
          const patch = Object.fromEntries(data.entries());
          if (patch.calendarScope !== (params.get('calendarScope') ?? 'workspace') || patch.calendarPlatform !== (params.get('calendarPlatform') ?? '')) patch.calendarAccount = '';
          go('calendar', patch);
          break;
        }
        case 'add-zone': {
          const query = String(data.get('zone')).trim();
          const matches = Intl.supportedValuesOf('timeZone').filter(id => cityName(id).toLowerCase() === query.toLowerCase());
          const zone = query.includes('/') || query === 'UTC' ? query : matches.length === 1 ? matches[0] : '';
          if (!zone || !validZone(zone)) throw new Error('Choose a city or enter an IANA zone such as America/New_York.');
          const zones = [...new Set([...state.workspace.calendarZones, zone])];
          await mutate('workspace.settings', { workspaceId: state.workspace.id, calendarZones: zones });
          notify(`${cityName(zone)} added to Calendar.`);
          break;
        }
        case 'analytics-filter': {
          const window = String(data.get('window'));
          if (window === 'custom' && (!isDay(data.get('from')) || !isDay(data.get('to')) || data.get('from') > data.get('to'))) throw new Error('Choose a start and end date in order.');
          go('analytics', { window, from: data.get('from'), to: data.get('to'), signedIn: data.has('signedIn') ? '1' : '',
            platforms: data.getAll('platform').join(','), accounts: data.getAll('account').join(',') });
          break;
        }
        case 'import': {
          const file = data.get('file');
          if (!file?.size || file.size > 5 * 1024 ** 2) throw new Error('Choose a snapshot file up to 5 MB.');
          const content = await file.text();
          const parsed = file.name.toLowerCase().endsWith('.json') ? JSON.parse(content.replace(/^\uFEFF/, '')) : readCsv(content);
          const snapshots = Array.isArray(parsed) ? parsed : parsed?.snapshots;
          if (!Array.isArray(snapshots) || !snapshots.length) throw new Error('No snapshots were found.');
          await mutate('analytics.add', { accountId: data.get('accountId'), snapshots });
          notify(`Imported ${snapshots.length} snapshot${snapshots.length === 1 ? '' : 's'}.`);
          break;
        }
        case 'record': {
          const zone = state.workspace.timezone || DEFAULT_ZONE;
          const metrics = Object.fromEntries([...COUNT_METRICS, 'watchMinutes'].filter(key => data.get(key) !== '').map(key => [key, Number(data.get(key))]));
          if (!Object.keys(metrics).length) throw new Error('Enter at least one observed metric.');
          const snapshot = { videoId: data.get('videoId'), title: data.get('title'), metrics,
            capturedAt: localInstant(data.get('capturedAt'), zone), publishedAt: data.get('publishedAt') ? localInstant(data.get('publishedAt'), zone) : null };
          await mutate('analytics.add', { accountId: data.get('accountId'), snapshots: [snapshot] });
          notify('Studio snapshot saved.');
          break;
        }
      }
    });
  }));
  root.querySelectorAll('[data-insight-refresh]').forEach(button => button.addEventListener('click', () => act(async () => {
    const body = await call('/api/runner', { action: 'refresh', accountId: button.dataset.insightRefresh });
    const result = body?.result ?? body;
    showAccount(button.dataset.insightRefresh, result?.shown);
    notify(result?.message ?? 'Opened Studio Analytics. Record or import the observed counts here.');
  })));
}
