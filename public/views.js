// The page frame, and the Dashboard, Workspaces, Planner, and Settings pages.
import { dashboardPerformance } from './insights.js';
import { AI_ANSWERS, PASSWORD, PROMOTIONS, accountLogin, missingAnswers } from './platform-rules.js';
import { isSignedIn, mainLogins } from './sign-in-all.js';
import { button, choice, escapeHtml as e, formatDate, httpsLink, icon, pill, platformBadge, platforms, thumb } from './ui.js';

export const navigation = [
  ['dashboard', 'Dashboard', 'home'], ['workspaces', 'Workspaces', 'people'],
  ['media', 'Media library', 'media'], ['templates', 'Templates', 'file'],
  ['review', 'Review & approve', 'review'], ['planner', 'Planner', 'list'],
  ['calendar', 'Calendar', 'calendar'], ['analytics', 'Analytics', 'chart'],
  ['settings', 'Settings & backup', 'settings'],
];

export function viewUrl(view, workspace, fields = {}) {
  return `?${e(new URLSearchParams({ view, workspace, ...fields }))}`;
}

const statusLabels = {
  queued: ['Approved', 'note'], running: ['In Studio', 'note'], scheduled: ['Scheduled', 'good'],
  published: ['Published', 'good'], needs_attention: ['Needs attention', 'warning'], superseded: ['Superseded', ''],
};

/** The sign-in status shown next to an account. */
function session(account, note) {
  if (note?.phase === 'open') return pill(note.inside ? 'Browser open' : 'Window open', 'note');
  if (note?.phase === 'checking') return pill('Checking…', 'note');
  if (account.sessionStatus === 'signed_in') return pill('Signed in', 'good');
  if (account.sessionStatus === 'sign_in_needed') return pill('Sign in needed', 'warning');
  return pill('Not checked yet');
}

function signInMessage(note) {
  if (note?.shared) return '<p class="muted small">Another window of this workspace is open. Close it so SMM can check this account.</p>';
  if (note?.phase === 'open') return `<p class="muted small">${note.inside ? 'Press <strong>Done</strong> in its browser' : 'Close its window'} when you are finished. SMM then checks the account by itself.</p>`;
  return note?.message ? `<p class="muted small">${e(note.message)}</p>` : '';
}

/** How the account signs in, next to its platform. */
function signsInWith(account) {
  const login = accountLogin(account);
  return [login === PASSWORD ? 'own password' : login && `with ${login}`, account.ownBrowser && 'own browser'].filter(Boolean).join(', ');
}

/** One place to sign in to every account. The button comes back only for what is missing. */
function signInAll({ accounts, logins = {} }) {
  const missing = accounts.filter(account => !isSignedIn(account));
  const mains = mainLogins(accounts, logins);
  return `<div class="sign-ins">${mains.length ? `<div class="h-stack"><small class="muted">Main logins</small>${mains.map(({ login, signedIn }) => signedIn
    ? `<span class="pill">${e(login)} ${icon('check', 14)}<span class="visually-hidden">signed in</span></span>`
    : button(`${login}: sign in`, { kind: 'tiny', value: login, action: 'main-login', iconName: 'external' })).join('')}</div>` : ''}
    <div class="h-stack">${missing.length
      ? `${button(missing.length === 1 ? `Sign in to ${missing[0].identity}` : 'Sign in to all', { kind: 'primary', action: 'sign-in-all' })}<small class="muted">${accounts.length - missing.length} of ${accounts.length} signed in</small>`
      : pill('All signed in', 'good')}</div></div>`;
}

function profileStatus(account) {
  const { length } = missingAnswers(account);
  return length ? pill(`${length} ${length === 1 ? 'answer' : 'answers'} needed`, 'warning') : pill('Profile saved', 'good');
}

/** The top bar and menu around every page. */
export function shell(state, view, content, browserShown = false) {
  const connected = state.accounts;
  const marks = [...new Set(connected.map(account => account.platform))].slice(0, 3);
  return `<div class="shell"><header class="topbar">
    <a class="wordmark" data-nav href="${viewUrl('dashboard', state.workspace.id)}"><img src="/smm.ico" width="28" height="28" alt=""><strong>SMM</strong></a>
    ${choice('activeWorkspace', state.workspaces.map(item => [item.id, item.name]), state.workspace.id, 'id="workspaceSwitch" class="workspace-switch" aria-label="Current workspace"')}
    <div class="top-actions">${button('Browser', { action: 'browser', iconName: 'browser', pressed: browserShown })}<details class="account-picker"><summary class="button" aria-label="Connected accounts (${connected.length})"><span class="account-icons">${marks.map(platform => platformBadge(platform, { small: true })).join('')}</span><span>Accounts (${connected.length})</span>${icon('chevron', 15)}</summary>
      <div class="account-popover"><h2>Connected accounts</h2>${connected.map(account => `<div class="account-line">${platformBadge(account.platform)}<span class="line" title="${e(account.identity)}">${e(account.identity)} <small class="muted">${e(account.platform)}</small></span>${session(account, state.signIns?.[account.id])}</div>`).join('') || '<p class="empty">No accounts in this workspace.</p>'}<a class="button button-tiny" href="${viewUrl('workspaces', state.workspace.id)}" data-nav>Manage accounts</a></div>
    </details></div></header>
    <aside class="sidebar"><nav aria-label="SMM pages">${navigation.map(([id, label, glyph], index) => `<a class="nav-item" style="--nav-color:${['#63428c','#2a638a','#287051','#986017','#65346f','#644683','#8e376d','#594287','#614779'][index]}" data-nav href="${viewUrl(id, state.workspace.id)}"${view === id ? ' aria-current="page"' : ''} title="${label}">${icon(glyph)} <span>${label}</span></a>`).join('')}</nav></aside>
    <main id="main" class="main v-stack" tabindex="-1">${content}</main></div>`;
}

const isUpcoming = delivery => ['queued', 'scheduled', 'running'].includes(delivery.status);
const deliveryTime = delivery => delivery.confirmedAt ?? delivery.approved.scheduledAt ?? delivery.createdAt;
const orderDelivery = (a, b) => deliveryTime(a).localeCompare(deliveryTime(b));
const when = (delivery, zone) => delivery.approved.mode === 'now' && !delivery.confirmedAt ? 'Post now' : formatDate(deliveryTime(delivery), zone);

export function renderDashboard(state) {
  const upcoming = state.deliveries.filter(isUpcoming).sort(orderDelivery).slice(0, 5);
  const workspace = state.workspace.id;
  return `<div class="dashboard-cards"><a class="panel panel-lavender dashboard-analytics" data-nav href="${viewUrl('analytics', workspace, { window: '12h', signedIn: '1' })}">
    <h2>Last 12 hours</h2>${dashboardPerformance(state)}<span class="text-action">Open analytics ${icon('arrow', 15)}</span></a>
    <section class="panel panel-peach dashboard-review"><h2>Review</h2>${icon('review', 24)}<strong>${state.reviews.length} ${state.reviews.length === 1 ? 'template' : 'templates'} ready</strong><a class="button button-primary" data-nav href="${viewUrl('review', workspace)}">Review templates</a></section>
    <section class="panel panel-mint upcoming"><div class="between"><h2>Next posts</h2><a class="button button-tiny" data-nav href="${viewUrl('planner', workspace)}">Open Planner</a></div>
    ${upcoming.length ? `<div class="v-stack">${upcoming.map(item => `<div class="next-item">${thumb(item.approved.mediaId)}<div><strong dir="auto">${e(item.approved.title)}</strong><small class="muted">${platformBadge(item.approved.platform, { small: true })} ${e(item.approved.identity)}</small></div><span>${e(when(item, state.workspace.timezone))}</span>${item.confirmedAt ? pill('Confirmed', 'good') : pill('Planned', 'note')}</div>`).join('')}</div>` : '<p class="empty">Approved videos will appear here as they are queued or scheduled.</p>'}</section></div>`;
}

export function renderWorkspaces(state) {
  return `<div class="toolbar">${button('Add workspace', { action: 'new-workspace', iconName: 'plus', kind: 'primary' })}</div><div class="workspace-cards">${state.workspaces.map((workspace, index) => {
    const active = workspace.id === state.workspace.id;
    return `<section class="panel workspace-card ${index % 2 ? 'panel-lavender' : 'panel-mint'}"><div class="between"><div><h2>${e(workspace.name)}</h2><small class="muted">${workspace.accountCount} ${workspace.accountCount === 1 ? 'account' : 'accounts'}${active ? ' · Current window' : ''}</small></div>
      <div class="h-stack"><details class="workspace-menu"><summary class="button">Use this workspace ${icon('chevron', 15)}</summary><div class="workspace-popover">${button('Use in this window', { action: 'workspace-here', value: workspace.id })}${button('Use in a new window', { action: 'workspace-new-window', value: workspace.id, iconName: 'external' })}</div></details>${button('Delete workspace', { action: 'delete-workspace', value: workspace.id, kind: 'danger' })}</div></div>
      ${active ? `<div class="account-panel">${state.accounts.length ? signInAll(state) + state.accounts.map(account => `<div class="account-line"><div class="account-who">${platformBadge(account.platform)}<div class="account-name"><strong class="line">${e(account.identity)}</strong><small class="muted">${e(account.platform)}${signsInWith(account) ? `<span class="sign-in-way">${e(signsInWith(account))}</span>` : ''}</small></div></div>${profileStatus(account)}${session(account, state.signIns?.[account.id])}<div class="h-stack">${button('Posting profile', { kind: 'tiny', action: 'account-profile', value: account.id })}${state.signIns?.[account.id]?.inside ? button('Show browser', { kind: 'tiny', action: 'show-browser', value: account.id }) : button('Open sign-in', { kind: 'tiny', action: 'open-sign-in', value: account.id })}${button('Edit', { kind: 'tiny', action: 'edit-account', value: account.id })}${button('Delete', { kind: 'tiny button-danger', action: 'delete-account', value: account.id })}</div></div>${signInMessage(state.signIns?.[account.id])}`).join('') : '<p class="empty">Connect the social accounts you use for this workspace.</p>'}<div class="h-stack">${button('Add account', { action: 'new-account', iconName: 'plus' })}${state.accounts.length ? button('Check sign-ins', { action: 'check-sign-ins' }) : ''}${button('Rename workspace', { action: 'rename-workspace' })}</div></div>` : ''}</section>`;
  }).join('')}</div>`;
}

function deliveryRow(delivery, state) {
  const [label, kind] = statusLabels[delivery.status] ?? statusLabels.queued;
  const url = httpsLink(delivery.platformUrl);
  return `<article class="delivery-row"><div class="account-line">${thumb(delivery.approved.mediaId)}<div class="wrap"><strong dir="auto">${e(delivery.approved.title)}</strong>${delivery.issue ? `<small class="muted">${e(delivery.issue)}</small>` : ''}</div></div>
    <div class="account-line">${platformBadge(delivery.approved.platform, { small: true })}<span class="wrap">${e(delivery.approved.identity)}</span></div>
    <div>${pill(label, kind)}<small class="muted">${e(when(delivery, state.workspace.timezone))}${delivery.confirmedAt ? ' · Confirmed' : ''}</small></div>
    <div class="h-stack">${url ? `<a class="button button-tiny" target="_blank" rel="noopener noreferrer" href="${e(url)}">Open in Studio ${icon('external', 13)}</a>` : ''}${button('Details', { kind: 'tiny', action: 'delivery-details', value: delivery.id })}</div></article>`;
}

/** Groups deliveries by template and stops after the chosen number of videos. */
function groupVideos(deliveries, count) {
  const groups = new Map();
  for (const delivery of deliveries) {
    if (!groups.has(delivery.templateId)) {
      if (groups.size >= count) continue;
      groups.set(delivery.templateId, []);
    }
    groups.get(delivery.templateId).push(delivery);
  }
  return [...groups.values()];
}

function groupMarkup(group, state) {
  return `<div class="v-stack planner-video">${group.map(item => deliveryRow(item, state)).join('')}</div>`;
}

export function renderPlanner(state, params) {
  const view = params.get('plannerView') === 'platforms' ? 'platforms' : 'list';
  const count = params.get('plannerCount') === '5' ? 5 : 10;
  const upcoming = state.deliveries.filter(isUpcoming).sort(orderDelivery);
  const attention = state.deliveries.filter(delivery => delivery.status === 'needs_attention');
  const history = state.deliveries.filter(delivery => delivery.status === 'published').sort((a, b) => orderDelivery(b, a));
  const activePlatforms = platforms.filter(platform => state.accounts.some(account => account.platform === platform) || upcoming.some(job => job.approved.platform === platform));
  const list = view === 'list' ? groupVideos(upcoming, count).map(group => groupMarkup(group, state)).join('') :
    activePlatforms.map(platform => `<section class="panel panel-lavender timeline-section"><div class="account-line">${platformBadge(platform)}<strong>${platform}</strong></div><div class="timeline-items">${groupVideos(upcoming.filter(item => item.approved.platform === platform), count).map(group => groupMarkup(group, state)).join('') || '<p class="empty">No upcoming videos.</p>'}</div></section>`).join('');
  return `<div class="toolbar"><div class="h-stack segmented">${button('Upcoming list', { action: 'planner-view', value: 'list', pressed: view === 'list' })}${button('Platform timelines', { action: 'planner-view', value: 'platforms', pressed: view === 'platforms', iconName: 'timeline' })}</div><label class="checkline">Show ${choice('plannerCount', [['5', 'Next 5 videos'], ['10', 'Next 10 videos']], String(count), 'id="plannerCount"')}</label></div>
    <section class="v-stack"><h2>Upcoming videos</h2>${list || '<p class="panel panel-lavender empty">Approve a template to add a video to Planner.</p>'}</section>
    <details class="panel panel-peach" ${attention.length ? 'open' : ''}><summary>Needs attention (${attention.length})</summary><div class="v-stack">${attention.map(item => deliveryRow(item, state)).join('') || '<p class="empty">No deliveries need attention.</p>'}</div></details>
    <details class="panel"><summary>Publishing history (${history.length})</summary><div class="v-stack">${history.map(item => deliveryRow(item, state)).join('') || '<p class="empty">No published deliveries yet.</p>'}</div></details>`;
}

export function renderSettings(state) {
  const { defaults, timezone } = state.workspace;
  return `<form id="settingsForm" class="v-stack"><div class="settings-grid"><section class="panel panel-mint"><div class="between"><h2>Publishing times</h2><label class="field">Workspace time zone <input name="timezone" value="${e(timezone)}" required></label></div><p class="muted">Choose a preferred time for each platform. Adjust a video's destination in Templates before approval.</p>
    ${platforms.map(platform => `<label class="time-row"><span>${platformBadge(platform)} ${platform}</span><input type="time" name="time-${platform}" aria-label="${platform} preferred time" value="${e(defaults.times[platform])}"></label>`).join('')}</section>
    <section class="panel panel-lavender v-stack"><h2>Workspace defaults</h2><label class="field">Title prefix <input name="titlePrefix" value="${e(defaults.titlePrefix)}" dir="auto"></label><label class="field">Caption <textarea name="caption" dir="auto">${e(defaults.caption)}</textarea></label><label class="field">Hashtags <input name="hashtags" value="${e(defaults.hashtags.join(', '))}"></label><label class="field">Visibility ${choice('visibility', ['Everyone','Public','Unlisted','Private','Friends','Followers','Only you'].map(value => [value,value]), defaults.visibility)}</label>
      <h3>Usual answers</h3><p class="muted small">New templates start with these. You can change them for each video.</p>
      ${[['aiContent', 'Realistic AI content', AI_ANSWERS], ['promotion', 'Promotional', PROMOTIONS]].map(([name, label, options]) => `<label class="field">${label} ${choice(name, [['', 'Ask for every video'], ...options.map(value => [value, value])], defaults[name] ?? '')}</label>`).join('')}</section></div><div class="h-stack align-end">${button('Save changes', { type: 'submit', kind: 'primary' })}</div></form>
    <section class="panel panel-peach"><h2>Backup & restore</h2><p class="muted">Save workspaces, media, templates, history, and analytics to an SMM backup.</p><div class="h-stack">${button('Create backup', { action: 'backup', iconName: 'download' })}${button('Restore backup', { action: 'restore', iconName: 'upload' })}</div></section>`;
}
