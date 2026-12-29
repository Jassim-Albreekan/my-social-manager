// The main page script. It loads the data, draws the current page, and handles every button and form.
import { renderCalendar, renderAnalytics, bindInsights } from './insights.js';
import { createLive } from './live.js';
import { bindPickers } from './picker.js';
import { LOGINS, PASSWORD, RULES, accountLogin, postText, studioChecklist } from './platform-rules.js';
import { createSignInAll, isSignedIn, mainLogin, sameBrowser } from './sign-in-all.js';
import { button, choice, dateTimeInput, escapeHtml as e, formatDate, icon, localInstant, platformBadge, platforms, tags } from './ui.js';
import { batchForm, currentRevision, profileForm, readProfile, readTemplate, renderMedia, renderReview, renderTemplates, setCoverFrame, startOverride, updateCards } from './workflow.js';
import { navigation, renderDashboard, renderPlanner, renderSettings, renderWorkspaces, shell } from './views.js';

const app = document.getElementById('app');
const modal = document.getElementById('dialog');
const announcement = document.getElementById('announcement');
const viewNames = new Set(navigation.map(([id]) => id));
let params = new URLSearchParams(location.search);
let state;
let requestId = 0;
let toastTimer;
let modalAction;
let busy = false;
let templateEdited = false;
let behind = false;
let openedTemplate;
let mediaSelection = new Set();
let reviewSelection = new Set();

const currentView = () => viewNames.has(params.get('view')) ? params.get('view') : 'dashboard';

function notify(message, kind = 'good') {
  announcement.textContent = message;
  announcement.dataset.kind = kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { announcement.textContent = ''; }, kind === 'error' ? 9000 : 5000);
}

/** Calls the server and turns a failed answer into an error with its message. */
async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const failed = new Error(error.error || `SMM request failed (${response.status}).`);
    failed.status = response.status;
    throw failed;
  }
  return response;
}

async function call(path, input) {
  const response = await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SMM': '1' }, body: JSON.stringify(input) });
  return (await response.json()).result;
}

const live = createLive(document.getElementById('live'), {
  call, notify,
  accounts: () => state.accounts,
  signIns: () => state.signIns ?? {},
  deliveries: () => state.deliveries,
  connect: connectAccount,
  onDetails: async job => deliveryDialog(job, await runner('details', { jobId:job.id })),
  onChange: () => {
    app.querySelector('[data-action="browser"]')?.setAttribute('aria-pressed', live.shown());
    if (!live.shown()) signInAll.stop();
  },
  onClosed: () => load({ quiet:true }).catch(() => {}),
  onPage: (accountId, url) => signInAll.pageChanged(accountId, url),
});

const signInAll = createSignInAll({
  state: () => ({ accounts: state.accounts, signIns: state.signIns ?? {}, logins: state.logins ?? {} }),
  open: async ({ account, login }) => await live.open(account, login) !== KEPT,
  close: accountId => call('/api/live', { accountId, action: 'close' }).catch(() => {}),
  check: accountId => runner('check', { accountId }),
  guide: next => live.guide(next),
  finish: left => {
    live.hide();
    notify(left ? `${left} ${left === 1 ? 'account still needs' : 'accounts still need'} a sign-in.` : 'All accounts are signed in.');
    load().catch(showError);
  },
});

/** The owner kept the pages that a new window would close. */
const KEPT = 'kept';

/** Starts the account's browser inside SMM, or in a separate window when that is where it runs. Unsaved forms stay. */
async function connectAccount(accountId, window = false, login = undefined) {
  if ((window || login) && !await makeRoom(accountId, login)) return KEPT;
  const { shown } = await runner('connect', { accountId, window, login });
  await load({ keepForm: templateEdited, quiet: currentView() === 'settings' });
  return shown;
}

/** A window takes the workspace's browser over, so the pages that are open inside SMM close first. */
async function makeRoom(accountId, login) {
  const account = state.accounts.find(item => item.id === accountId);
  const open = state.accounts.filter(item => state.signIns?.[item.id]?.inside && sameBrowser(item, account) && (login || item !== account));
  return !open.length || ask('Close the open pages?', `<p>The Edge window needs the same browser, so SMM closes the page of ${e(open.map(item => item.identity).join(', '))} first. Wait if a video is still uploading.</p>${button('Close and continue', { type: 'submit', kind: 'primary' })}`);
}

async function openMainLogin(login) {
  const account = state.accounts.find(item => mainLogin(item) === login && !item.ownBrowser);
  if (account && await connectAccount(account.id, false, login) !== KEPT) notify(`Sign in to ${login} in the Edge window, then close it.`);
}

/** Asks once how each account signs in, then goes through the sign-ins. */
async function signInToAll() {
  const undecided = state.accounts.filter(account => !isSignedIn(account) && !accountLogin(account));
  if (undecided.length && !await ask('How do these accounts sign in?', `<p>Choose what you use for each account. SMM remembers it.</p>${undecided.map(account => `<label class="field"><span class="account-line">${platformBadge(account.platform, { small: true })}<span class="wrap" dir="auto">${e(account.identity)}</span></span>${loginChoice(account.platform, '', { name: account.id, required: true })}</label>`).join('')}${button('Continue', { type: 'submit', kind: 'primary' })}`, async fields => {
    for (const { id, workspaceId, platform, identity } of undecided) await call('/api/mutate', { action: 'account.save', payload: { id, workspaceId, platform, identity, login: fields.get(id) } });
    await load({ keepForm: templateEdited });
  })) return;
  await signInAll.start();
}

async function openAccount(accountId) {
  showAccount(accountId, await connectAccount(accountId));
}

function showAccount(accountId, shown) {
  const account = state.accounts.find(item => item.id === accountId);
  if (!account) return;
  if (shown === 'inside') live.show(account);
  else notify('The account opened in a separate window. Close it when you are done.');
}

/** Saves a change, then loads the data again. */
async function mutate(action, payload) {
  const result = await call('/api/mutate', { action, payload });
  await load();
  return result;
}

/** Loads the workspace and draws the page. A quiet load leaves a page alone while the owner uses it. */
async function load({ quiet = false, keepForm = false } = {}) {
  const id = ++requestId;
  const requested = params.get('workspace');
  const encoded = new URLSearchParams(requested ? { workspace: requested } : {});
  let result;
  try {
    result = await (await request(`/api/state?${encoded}`)).json();
  } catch (error) {
    if (error.status !== 404 || !requested) throw error;
    result = await (await request('/api/state')).json();
  }
  // The owner may have started typing while a background refresh was loading.
  if (id !== requestId) return;
  if (quiet && inUse()) return signInAll.active() ? followSignIns(result) : undefined;
  if (state?.workspace.id !== result.workspace.id) {
    signInAll.stop();
    mediaSelection = new Set();
    reviewSelection = new Set();
  }
  const same = quiet && !behind && state && JSON.stringify(state) === JSON.stringify(result);
  if (keepForm && app.querySelector('#templateForm')) return keepEditing(result);
  state = result;
  params.set('workspace', state.workspace.id);
  history.replaceState(null, '', `?${params}`);
  if (!same) render();
  signInAll.follow().catch(showError);
}

/** The page on screen is in use, so only the sign-ins move on. The page is drawn again later. */
function followSignIns(result) {
  if (busy || modal.open || result.workspace.id !== state.workspace.id) return;
  state = { ...state, accounts: result.accounts, signIns: result.signIns, logins: result.logins };
  behind = true;
  live.update();
  return signInAll.follow();
}

/** Take the new state without redrawing, so unsaved template edits stay on screen. */
function keepEditing(result) {
  const form = app.querySelector('#templateForm');
  // Compare with the template as it was opened. The latest state may already hold another window's edit.
  if (openedTemplate) form.dataset.revision = currentRevision(openedTemplate, result.templates.find(entry => entry.id === openedTemplate.id));
  state = result;
  updateCards(form, state);
  live.update();
  signInAll.follow().catch(showError);
}

/** Opens a page. The address keeps the page, workspace, and filters. */
function go(view, patch = {}) {
  const next = currentView() === view ? new URLSearchParams(params) : new URLSearchParams({ workspace: state.workspace.id });
  next.set('view', view);
  for (const [key, value] of patch instanceof URLSearchParams ? patch.entries() : Object.entries(patch)) {
    if (value === undefined || value === null || value === '') next.delete(key);
    else next.set(key, String(value));
  }
  navigate(next);
}

function navigate(next) {
  const workspaceChanged = next.get('workspace') !== state.workspace.id;
  live.makeWay();
  params = next;
  history.pushState(null, '', `?${params}`);
  if (workspaceChanged) {
    load().then(focusMain).catch(showError);
  } else {
    render();
    focusMain();
  }
}

function focusMain() {
  app.querySelector('#main')?.focus({ preventScroll: true });
}

function showError(error) {
  notify(error.message || 'SMM could not finish the operation.', 'error');
}

/** Draws the whole page from the current data. */
function render() {
  const view = currentView();
  for (const id of [...mediaSelection]) if (!state.media.some(asset => asset.id === id)) mediaSelection.delete(id);
  for (const id of [...reviewSelection]) if (!state.reviews.some(review => review.template.id === id && !review.error)) reviewSelection.delete(id);
  const renderPage = {
    dashboard: () => renderDashboard(state), workspaces: () => renderWorkspaces(state),
    media: () => renderMedia(state, mediaSelection), templates: () => renderTemplates(state, params),
    review: () => renderReview(state, reviewSelection), planner: () => renderPlanner(state, params),
    calendar: () => renderCalendar(state, params), analytics: () => renderAnalytics(state, params),
    settings: () => renderSettings(state),
  };
  app.innerHTML = shell(state, view, renderPage[view](), live.shown());
  behind = false;
  live.update();
  templateEdited = false;
  openedTemplate = state.templates.find(entry => entry.id === params.get('template'));
  document.title = `SMM · ${state.workspace.name}`;
  if (view === 'analytics' || view === 'calendar') bindInsights(app, { state, params, go, mutate, call, notify, showAccount });
  const form = app.querySelector('#templateForm');
  if (form) app.querySelector('#templateVideo').addEventListener('loadedmetadata', () => updateCards(form, state));
  const video = app.querySelector('#templateVideo[data-frame]');
  if (video) setCoverFrame(video, video.dataset.frame).catch(() => {});
  app.querySelectorAll('[data-review-row] details').forEach(details => details.addEventListener('toggle', () => {
    if (!details.open) return;
    details.querySelectorAll('video[data-frame]').forEach(video => {
      if (!video.dataset.seeked) {
        video.dataset.seeked = '1';
        video.preload = 'metadata';
        setCoverFrame(video, video.dataset.frame).catch(showError);
      }
    });
  }));
}

function openDialog(title, content, action) {
  modalAction = action;
  modal.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${e(title)}</h2><button type="button" class="button button-ghost" data-dismiss aria-label="Close dialog">${icon('close')}</button></div><form class="dialog-body">${content}</form>`;
  if (!modal.open) modal.showModal();
  modal.querySelector('[data-dismiss]').addEventListener('click', () => modal.close());
}

/** Resolves to whether the owner went ahead. */
function ask(title, content, action) {
  return new Promise(resolve => {
    let agreed = false;
    openDialog(title, content, async fields => {
      await action?.(fields);
      agreed = true;
    });
    modal.addEventListener('close', () => resolve(agreed), { once: true });
  });
}

bindPickers(modal);
modal.addEventListener('submit', event => {
  event.preventDefault();
  if (!modalAction || busy) return;
  const action = modalAction;
  const fields = new FormData(event.target);
  run(async () => {
    if (await action(fields) !== false) modal.close();
  });
});

/** Runs one action at a time and shows its error. */
async function run(action) {
  if (busy) return;
  busy = true;
  try { await action(); }
  catch (error) { showError(error); }
  finally { busy = false; }
}

function editWorkspace(workspace) {
  openDialog(workspace ? 'Rename workspace' : 'Add workspace', `<label class="field">Workspace name <input name="name" required maxlength="100" value="${e(workspace?.name)}" dir="auto"></label>${button('Save workspace', { type: 'submit', kind: 'primary' })}`, async fields => {
    const result = await mutate('workspace.save', { id: workspace?.id, name: fields.get('name') });
    go('workspaces', { workspace: result.id });
    notify('Workspace saved.');
  });
}

/** Asks before deleting anything. */
function confirmRemoval(action, id, name, detail) {
  const workspaceId = action === 'workspace.delete' ? id : state.workspace.id;
  const fallback = action === 'workspace.delete' && workspaceId === state.workspace.id
    ? state.workspaces.find(item => item.id !== id)?.id : null;
  const label = action === 'delivery.cancel' ? 'Remove delivery' : 'Delete';
  openDialog(`${label} ${name}?`, `<p>${e(detail)}</p>${button(label, { type: 'submit', kind: 'danger' })}`, async () => {
    const result = await call('/api/mutate', { action, payload: { workspaceId, id } });
    if (fallback && params.get('workspace') === id) params = new URLSearchParams({ view: 'workspaces', workspace: fallback });
    await load();
    notify(result?.cleanupPending ? 'Removed from SMM. Some local copies could not be deleted.' : 'Removed from SMM.', result?.cleanupPending ? 'error' : 'good');
  });
}

/** The ways a platform lets the owner sign in. */
function loginChoice(platform, selected, { name = 'login', required = false } = {}) {
  const ways = LOGINS[platform].map(way => [way, way === PASSWORD ? 'Its own password' : way]);
  return choice(name, ways.length > 1 ? [['', required ? 'Choose' : 'Choose later'], ...ways] : ways, selected ?? '', required ? 'required' : '');
}

function editAccount(account) {
  openDialog(account ? 'Edit account' : 'Add account', `<label class="field">Platform ${choice('platform', platforms.map(platform => [platform, platform]), account?.platform ?? 'TikTok')}</label><label class="field">Exact handle or Page name <input name="identity" required maxlength="120" value="${e(account?.identity)}" dir="auto"></label><label class="field">Signs in with <span data-login>${loginChoice(account?.platform ?? 'TikTok', account?.login)}</span></label>${button('Save account', { type: 'submit', kind: 'primary' })}`, async fields => {
    await mutate('account.save', { id: account?.id, workspaceId: state.workspace.id, ...Object.fromEntries(fields) });
    notify('Account saved. Use Sign in to all if it needs a sign-in.');
  });
  modal.querySelector('[name="platform"]').addEventListener('change', event => { modal.querySelector('[data-login]').innerHTML = loginChoice(event.target.value); });
}

function editProfile(account) {
  if (!account) return;
  openDialog('Posting profile', profileForm(account), async fields => {
    await call('/api/mutate', { action: 'account.profile', payload: readProfile(fields, account) });
    await load({ keepForm: templateEdited });
    notify('Posting profile saved.');
  });
}

const runner = (action, fields = {}) => call('/api/runner', { action, ...fields });

async function upload(file) {
  const query = new URLSearchParams({ workspace: state.workspace.id, filename: file.name });
  const response = await request(`/api/media?${query}`, { method: 'POST', headers: { 'X-SMM': '1', 'Content-Type': file.type || 'application/octet-stream' }, body: file });
  return (await response.json()).result;
}

/** Uploads the chosen files one by one. A failed file does not stop the others. */
async function importMedia(files) {
  const errors = [];
  let imported = 0;
  for (const file of files) {
    try { await upload(file); imported++; }
    catch (error) { errors.push(`${file.name}: ${error.message}`); }
  }
  await load();
  notify(errors.length ? `Imported ${imported}. ${errors.join(' ')}` : `Imported ${imported} media file${imported === 1 ? '' : 's'}.`, errors.length ? 'error' : 'good');
}

function batchDefaults() {
  const selected = [...mediaSelection];
  if (!selected.length) return;
  openDialog('Apply workspace defaults', batchForm(state, selected.length), async fields => {
    const accountIds = fields.getAll('accountId');
    await mutate('template.batch', { workspaceId: state.workspace.id, mediaIds: selected, accountIds, publishDate: fields.get('publishDate'), ready: fields.has('ready') });
    mediaSelection.clear();
    go(fields.has('ready') ? 'review' : 'templates');
    notify(`Applied defaults to ${selected.length} ${selected.length === 1 ? 'template' : 'templates'}.`);
  });
}

/** Asks once, then approves the selected templates. */
function approve(selected) {
  const reviews = state.reviews.filter(review => selected.includes(review.template.id) && !review.error);
  if (!reviews.length) return;
  const count = reviews.reduce((sum, review) => sum + review.destinations.length, 0);
  openDialog('Approve templates', `<p>Queue ${count} ${count === 1 ? 'destination' : 'destinations'} from ${reviews.length} ${reviews.length === 1 ? 'template' : 'templates'} using the reviewed fields and times.</p><ul>${reviews.map(review => `<li><strong dir="auto">${e(review.template.title)}</strong>${review.destinations.map(destination => `<div class="small">${platformBadge(destination.current.platform, { small: true })} ${e(destination.current.identity)} · ${e(destination.current.mode === 'now' ? 'Post now' : formatDate(destination.current.scheduledAt, state.workspace.timezone))}</div>`).join('')}</li>`).join('')}</ul>${button('Approve and queue', { type: 'submit', kind: 'primary' })}`, async () => {
    const templates = reviews.map(review => ({ id: review.template.id, revision: review.template.revision }));
    try { await mutate('review.approve', { workspaceId: state.workspace.id, templates }); }
    catch (error) { if (error.status === 409) { modal.close(); await load(); } throw error; }
    reviewSelection.clear();
    render();
    notify('Approved deliveries added to Planner.');
  });
}

/** The approved text and settings, with copy buttons for Studio. */
function handoffDetails(job, result) {
  const post = job.approved;
  const cover = result?.coverPath ?? (post.coverSeconds == null ? 'Choose in Studio' : `${post.coverSeconds} seconds`);
  const publish = post.mode === 'now' ? 'Post after approval' : formatDate(post.scheduledAt, state.workspace.timezone);
  const fields = [['Account', post.identity], ...(RULES[post.platform].title ? [['Title', post.title]] : []), ['Caption', postText(post)],
    ...(post.platform === 'YouTube' ? [['Keyword tags', post.tags.join(', ')]] : []), ['Cover', cover], ...studioChecklist(post), ['Publish time', publish]];
  if (result?.videoPath) fields.unshift(['Video path', result.videoPath]);
  const copyable = new Set(['Video path', 'Title', 'Caption', 'Keyword tags', 'Location', 'Collaborators']);
  if (result?.coverPath) copyable.add('Cover');
  return `<dl class="proof-details">${fields.map(([key, value]) => `<dt>${key}</dt><dd class="h-stack"><span class="wrap" dir="auto">${e(value || 'None')}</span>${value && copyable.has(key) ? button(`Copy ${key.toLowerCase()}`, { action:'copy-handoff', value, kind:'tiny' }) : ''}</dd>`).join('')}</dl>`;
}

/** One delivery and the steps that fit its status. */
function deliveryDialog(job, result) {
  if (!job) return;
  const controls = [];
  if (state.signIns?.[job.accountId]?.inside) controls.push(button('Show Studio', { action:'show-browser', value:job.accountId, kind:'primary' }));
  if (job.status === 'queued') controls.push(button('Prepare in Studio', { action:'prepare-delivery', value:job.id, kind:'primary' }));
  if (job.status === 'running' || job.status === 'scheduled' || job.uncertain) controls.push(button('Record Studio result', { action:'record-delivery', value:job.id, kind:'primary' }));
  if (job.uncertain || job.status === 'running') controls.push(button('Verify no submission', { action:'verify-delivery', value:job.id }));
  if (job.status === 'needs_attention' && !job.uncertain) controls.push(button('Queue a retry', { action:'retry-delivery', value:job.id }));
  if (!job.uncertain && ['queued', 'needs_attention'].includes(job.status)) controls.push(button('Remove from Planner', { action:'cancel-delivery', value:job.id, kind:'danger' }));
  if (!['published', 'superseded'].includes(job.status)) controls.push(button('Open account Studio', { action:'open-delivery-studio', value:job.accountId }));
  openDialog('Approved delivery', `<div class="account-line">${platformBadge(job.approved.platform)}<strong>${e(job.approved.identity)}</strong></div>${handoffDetails(job, result)}
    ${result?.instructions?.length ? `<ol class="handoff-steps">${result.instructions.map(instruction => `<li>${e(instruction)}</li>`).join('')}</ol>` : job.issue ? `<p class="notice">${e(job.issue)}</p>` : ''}
    <div class="h-stack">${controls.join('')}</div>`);
}

function confirmDelivery(job) {
  if (!job) return;
  const zone = state.workspace.timezone;
  const statuses = job.approved.mode === 'schedule' ? [['scheduled','Scheduled'], ['published','Published']] : [['published','Published']];
  openDialog('Record Studio result', `<p>Read the result directly from Studio for <strong>${e(job.approved.identity)}</strong>.</p><label class="field">Exact handle or Page name shown in Studio <input name="identity" required dir="auto"></label>
    <label class="field">Confirmed status ${choice('status', statuses, job.status === 'scheduled' ? 'published' : statuses[0][0])}</label>
    <label class="field">Exact time shown in Studio (${e(zone)}) <input type="datetime-local" name="confirmedAt" value="${e(dateTimeInput(job.approved.scheduledAt, zone))}" required></label><label class="field">Platform link, if available <input type="url" name="platformUrl"></label>
    <label class="checkline"><input type="checkbox" required>I checked the actual cover, visibility, and time in Studio.</label>
    ${job.approved.platform === 'YouTube' && job.approved.tags.length ? '<label class="checkline"><input type="checkbox" name="tagsVerified" required>Studio saved the approved YouTube keyword tags.</label>' : ''}${button('Save confirmed result', { type:'submit', kind:'primary' })}`, async fields => {
    await runner('confirm', { jobId:job.id, identity:fields.get('identity'), status:fields.get('status'), confirmedAt:localInstant(fields.get('confirmedAt'), zone), platformUrl:fields.get('platformUrl') || null, tagsVerified:fields.has('tagsVerified') });
    await load();
    notify('Studio result saved.');
  });
}

function reconcile(job) {
  if (!job) return;
  openDialog('Verify no submission', '<p>Check Studio’s scheduled and published lists for the approved delivery before allowing a retry.</p><label class="field">Exact account checked <input name="identity" required dir="auto"></label><label class="field">What you checked in Studio <textarea name="reason" required maxlength="1000"></textarea></label>' + button('Record no submission found', { type:'submit', kind:'primary' }), async fields => {
    await runner('verify', { jobId:job.id, outcome:'not_found', ...Object.fromEntries(fields) });
    await load();
    notify('Verification recorded. You can queue a retry.');
  });
}

async function downloadBackup() {
  const name = `SMM-${new Date().toISOString().slice(0, 10)}.smm-backup`;
  let file;
  if (window.showSaveFilePicker) {
    try { file = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'SMM backup', accept: { 'application/octet-stream': ['.smm-backup'] } }] }); }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  const response = await request('/api/backup', { method:'POST', headers:{ 'X-SMM':'1' } });
  if (file && response.body) {
    const stream = await file.createWritable();
    await response.body.pipeTo(stream);
  } else {
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  notify('Backup saved.');
}

function restoreBackup() {
  openDialog('Restore backup', `<p>SMM will open the workspaces, media, and records in this backup. Sign in to the restored social accounts again.</p><label class="field">SMM backup file <input name="backup" type="file" accept=".smm-backup" required></label><label class="checkline"><input type="checkbox" required>Use this backup as the active SMM data.</label>${button('Restore backup', { type:'submit', kind:'primary' })}`, async fields => {
    const file = fields.get('backup');
    if (!file?.size) throw new Error('Choose an SMM backup file.');
    await request('/api/restore', { method:'POST', headers:{ 'X-SMM':'1', 'Content-Type':'application/octet-stream' }, body:file });
    await load();
    notify('Backup restored.');
  });
}

function openWorkspaceWindow(id) {
  const url = new URL(location.pathname, location.origin);
  url.search = new URLSearchParams({ view: 'dashboard', workspace: id });
  if (!window.open(url.href, `SMM-${crypto.randomUUID()}`, 'popup,width=1260,height=850')) throw new Error('Allow SMM to open a new window.');
}

// Links with data-nav change the page. Buttons with data-action run the action of that name.
document.addEventListener('click', event => {
  const link = event.target.closest('a[data-nav]');
  if (link && event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
    event.preventDefault();
    navigate(new URL(link.href).searchParams);
    return;
  }
  const control = event.target.closest('button[data-action]');
  if (!control || control.disabled || !state) return;
  const action = control.dataset.action;
  const id = control.value;
  // These wait for an answer in a dialog, so they do not hold up the rest of SMM.
  const waiting = {
    browser: () => live.toggle(), 'sign-in-all': signInToAll, 'main-login': () => openMainLogin(control.value),
    'sign-in-again': signInAll.again, 'sign-in-skip': signInAll.skip, 'sign-in-stop': () => live.hide(),
  }[action];
  if (waiting) return void Promise.resolve(waiting()).catch(showError);
  const account = () => state.accounts.find(item => item.id === id);
  const job = () => state.deliveries.find(item => item.id === id);
  run(async () => {
    switch (action) {
      case 'workspace-here': go('dashboard', { workspace: id }); break;
      case 'workspace-new-window': openWorkspaceWindow(id); control.closest('details').open = false; break;
      case 'new-workspace': editWorkspace(); break;
      case 'rename-workspace': editWorkspace(state.workspace); break;
      case 'delete-workspace': {
        const workspace = state.workspaces.find(item => item.id === id);
        if (workspace) confirmRemoval('workspace.delete', id, workspace.name, 'This permanently deletes the workspace and its local accounts, media, templates, Planner records, and analytics. Existing Studio posts and schedules remain on their platforms. Its saved sign-ins are removed. Existing backups stay on this PC.');
        break;
      }
      case 'new-account': editAccount(); break;
      case 'account-profile': editProfile(account()); break;
      case 'open-sign-in': await openAccount(id); break;
      case 'show-browser': modal.close(); showAccount(id, 'inside'); break;
      case 'check-sign-ins': {
        const checks = Promise.allSettled(state.accounts.map(item => runner('check', { accountId:item.id })));
        await load();
        const failed = (await checks).find(item => item.status === 'rejected');
        await load();
        if (failed) throw failed.reason;
        notify('Sign-ins checked.');
        break;
      }
      case 'edit-account': editAccount(account()); break;
      case 'delete-account': if (account()) confirmRemoval('account.delete', id, account().identity, 'This removes the account and its analytics from SMM.'); break;
      case 'import': app.querySelector('#mediaImport').click(); break;
      case 'select-videos': mediaSelection = new Set(state.media.filter(item => item.mime.startsWith('video/')).map(item => item.id)); render(); break;
      case 'batch-defaults': batchDefaults(); break;
      case 'delete-media': {
        const media = state.media.find(item => item.id === id);
        if (media) confirmRemoval('media.delete', id, media.filename, 'This deletes the imported copy from the SMM library. Your original file stays where it was.');
        break;
      }
      case 'delete-template': {
        const template = state.templates.find(item => item.id === id);
        if (template) confirmRemoval('template.delete', id, template.title, 'This deletes the template and its unsubmitted deliveries. Its imported media stays in the library.');
        break;
      }
      case 'delete-snapshot': {
        const snapshot = state.snapshots.find(item => item.id === id);
        if (snapshot) confirmRemoval('analytics.delete', id, snapshot.title, 'This deletes the selected analytics observation from SMM.');
        break;
      }
      case 'template-from-media': go('templates', { media:id, template:'' }); break;
      case 'use-frame': {
        const video = app.querySelector('#templateVideo');
        if (video.readyState < 1) throw new Error('Wait for the video to load.');
        const form = app.querySelector('#templateForm');
        form.querySelector('[name="coverMediaId"]').value = '';
        form.querySelector('[name="coverSeconds"]').value = video.currentTime.toFixed(3);
        templateEdited = true;
        updateCards(form, state);
        break;
      }
      case 'preview-frame': {
        const value = app.querySelector('#templateForm [name="coverSeconds"]').value;
        if (!value) throw new Error('Choose a frame time first.');
        await setCoverFrame(app.querySelector('#templateVideo'), value);
        break;
      }
      case 'select-reviews': reviewSelection = new Set(state.reviews.filter(item => !item.error).map(item => item.template.id)); syncReviewSelection(); break;
      case 'approve-template': approve([id]); break;
      case 'approve-selected': approve([...reviewSelection]); break;
      case 'planner-view': go('planner', { plannerView:id }); break;
      case 'delivery-details': {
        const delivery = job();
        const handoff = ['running', 'needs_attention'].includes(delivery?.status)
          ? await runner('details', { jobId:id }).catch(() => null) : null;
        deliveryDialog(delivery, handoff);
        break;
      }
      case 'copy-handoff': {
        try { await navigator.clipboard.writeText(id); }
        catch { throw new Error('Clipboard access is unavailable. Select and copy the field text.'); }
        notify('Copied to clipboard.');
        break;
      }
      case 'prepare-delivery': {
        let result;
        try { result = await runner('prepare', { jobId:id }); }
        finally { await load(); }
        deliveryDialog(job(), result);
        if (result?.message) notify(result.message);
        break;
      }
      case 'open-delivery-studio': modal.close(); await openAccount(id); break;
      case 'record-delivery': confirmDelivery(job()); break;
      case 'verify-delivery': reconcile(job()); break;
      case 'retry-delivery': await runner('retry', { jobId:id }); await load(); modal.close(); notify('Retry queued.'); break;
      case 'cancel-delivery': if (job()) confirmRemoval('delivery.cancel', id, job().approved.title, 'This removes this unsubmitted delivery from Planner and Calendar. Other destinations for the same video stay in Planner.'); break;
      case 'backup': await downloadBackup(); break;
      case 'restore': restoreBackup(); break;
    }
  });
});

function syncReviewSelection() {
  app.querySelectorAll('[data-review-select]').forEach(box => { box.checked = reviewSelection.has(box.value); });
  const control = app.querySelector('#approveSelected');
  if (control) { control.disabled = !reviewSelection.size; control.textContent = `Approve selected (${reviewSelection.size})`; }
}

app.addEventListener('change', event => {
  const input = event.target;
  if (input.id === 'workspaceSwitch') go('dashboard', { workspace:input.value });
  if (input.id === 'plannerCount') go('planner', { plannerCount:input.value });
  if (input.id === 'chooseVideo' && input.value) go('templates', { media:input.value, template:'' });
  if (input.id === 'mediaImport' && input.files.length) run(() => importMedia([...input.files]));
  if (input.hasAttribute('data-media-select')) {
    if (input.checked) mediaSelection.add(input.value); else mediaSelection.delete(input.value);
    app.querySelector('#mediaCount').textContent = `${mediaSelection.size} selected`;
    app.querySelector('#batchDefaults').disabled = !mediaSelection.size;
  }
  if (input.hasAttribute('data-review-select')) {
    if (input.checked) reviewSelection.add(input.value); else reviewSelection.delete(input.value);
    syncReviewSelection();
  }
  if (input.hasAttribute('data-override-enable')) startOverride(input.form, input);
  if (input.hasAttribute('data-override-enable')) input.closest('.field').querySelector('[data-override-field]').hidden = !input.checked;
  if (input.hasAttribute('data-destination-mode')) input.closest('[data-destination]').querySelector('[data-time-field]').hidden = input.value === 'now';
  if (input.form?.id === 'templateForm') updateCards(input.form, state);
});

function editTemplate({ target }) {
  if (target.form?.id !== 'templateForm') return;
  templateEdited = true;
  updateCards(target.form, state);
}
app.addEventListener('input', editTemplate);
// A half-typed date sends no input event.
app.addEventListener('keyup', event => { if (event.target.type === 'datetime-local') editTemplate(event); });

// The browser cannot focus an invalid field inside a closed card, so open the card first.
app.addEventListener('invalid', event => event.target.closest('details')?.setAttribute('open', ''), true);

// Saves the template or the workspace settings.
app.addEventListener('submit', event => {
  if (!['templateForm', 'settingsForm'].includes(event.target.id)) return;
  event.preventDefault();
  const form = event.target;
  run(async () => {
    if (form.id === 'templateForm') {
      const { payload, coverFile } = readTemplate(form, event.submitter, state);
      const problem = updateCards(form, state);
      if (payload.ready && problem) throw new Error(problem);
      const video = app.querySelector('#templateVideo');
      const frames = [payload.coverSeconds, ...payload.destinations.map(item => item.coverSeconds)].filter(frame => frame != null);
      if (video?.readyState >= 1 && frames.some(frame => frame >= video.duration)) throw new Error('Choose a cover frame inside the video.');
      if (coverFile) payload.coverMediaId = (await upload(coverFile)).id;
      const saved = await mutate('template.save', payload);
      if (payload.ready) go('review');
      else go('templates', { template:saved.id, media:'' });
      notify(payload.ready ? 'Template sent to review.' : 'Template saved.');
    } else {
      const fields = new FormData(form);
      const times = Object.fromEntries(platforms.map(platform => [platform, fields.get(`time-${platform}`)]));
      await mutate('workspace.settings', { workspaceId:state.workspace.id, timezone:fields.get('timezone'), defaults:{ times, titlePrefix:fields.get('titlePrefix'), caption:fields.get('caption'), hashtags:tags(fields.get('hashtags')), visibility:fields.get('visibility'), aiContent:fields.get('aiContent'), promotion:fields.get('promotion') } });
      notify('Workspace settings saved.');
    }
  });
});

addEventListener('popstate', () => { live.makeWay(); params = new URLSearchParams(location.search); load().catch(showError); });

/** Whether a background redraw would interrupt the owner. An untouched template refreshes, so changes made to it elsewhere appear. */
function inUse() {
  if (busy || modal.open) return true;
  const view = currentView();
  if (view === 'templates') return templateEdited || app.querySelector('#templateVideo')?.paused === false;
  return view === 'settings' || Boolean(app.querySelector('details[open]'));
}

// Follow a sign-in closely while a browser window is open or being checked, and refresh calmly otherwise.
let ticks = 0;
setInterval(() => {
  ticks = (ticks + 1) % 8;
  const signingIn = signInAll.active() || Object.values(state?.signIns ?? {}).some(note => note.phase);
  if ((signingIn || !ticks) && !document.hidden && !inUse()) load({ quiet:true }).catch(() => {});
}, 1500);

load().catch(error => {
  app.innerHTML = `<main class="loading"><p>${e(error.message)}</p><a href="/">Try again</a></main>`;
});
