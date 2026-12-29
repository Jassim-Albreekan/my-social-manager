// The Media library, Templates, and Review pages, and the posting profile form.
import { dayInZone } from './calendar-time.js';
import { AI_ANSWERS, KEEP, PROMOTIONS, RULES, accountDefault, accountProfile, checkPost, missingAnswers, platformVisibility, postText, resolveFields, studioChecklist } from './platform-rules.js';
import { picker } from './picker.js';
import { COUNTRIES, LANGUAGES } from './places.js';
import { button, choice, dateTimeInput, escapeHtml as e, formatDate, icon, localInstant, mediaSrc, pill, platformBadge, tags, thumb } from './ui.js';

const isVideo = media => media?.mime.startsWith('video/');
const isCover = media => media?.mime.startsWith('image/');

export function renderMedia(state, selected) {
  const videos = state.media.filter(isVideo);
  return `<div class="toolbar">
    <div class="h-stack">${button('Import videos or covers', { kind: 'primary', action: 'import', iconName: 'upload' })}
    <input id="mediaImport" class="visually-hidden" type="file" accept="video/*,image/jpeg,image/png,image/webp" multiple tabindex="-1" aria-label="Choose media files">
    ${videos.length ? button('Select all videos', { action: 'select-videos' }) : ''}
    <span class="muted" id="mediaCount">${selected.size} selected</span></div>
    ${button('Apply defaults', { action: 'batch-defaults', id: 'batchDefaults', disabled: !selected.size })}
  </div>
  ${state.media.length ? `<div class="media-grid">${state.media.map(media => `
    <article class="media-item">
      ${isVideo(media) ? `<label class="media-select">
        <input type="checkbox" data-media-select value="${e(media.id)}" ${selected.has(media.id) ? 'checked' : ''} aria-label="Select ${e(media.filename)}">
        ${thumb(media.id)}<span class="line" title="${e(media.filename)}">${e(media.filename)}</span>
      </label>` : `<img class="thumb" src="${mediaSrc(media.id)}" alt="" loading="lazy"><span class="line" title="${e(media.filename)}">${e(media.filename)}</span>`}
      <div class="between"><span class="muted small">${isVideo(media) ? 'Video' : 'Cover image'}</span><div class="h-stack">${isVideo(media) ? button('Use video', { kind: 'tiny', action: 'template-from-media', value: media.id }) : ''}${button('Delete', { kind: 'danger', action: 'delete-media', value: media.id })}</div></div>
    </article>`).join('')}</div>` : `<section class="panel panel-lavender"><p class="empty">Import a video to build your first template. Cover images can go in the same library.</p></section>`}`;
}

export function batchForm(state, count) {
  const zone = state.workspace.timezone;
  return `<p>Apply the workspace defaults to ${count} ${count === 1 ? 'video' : 'videos'}.</p>
    <label class="field">Publish date <input type="date" name="publishDate" min="${e(dayInZone(Date.now(), zone))}" value="${e(dayInZone(Date.now(), zone))}" required></label>
    <fieldset><legend>Destinations</legend><div class="v-stack">${state.accounts.length ? state.accounts.map(account => `<label class="checkline"><input name="accountId" type="checkbox" value="${e(account.id)}">${platformBadge(account.platform, { small: true })}${e(account.identity)}</label>`).join('') : '<p class="muted">Connect an account to select a destination.</p>'}</div></fieldset>
    <label class="checkline"><input type="checkbox" name="ready">Mark the templates ready for review</label>
    ${button('Apply defaults', { type: 'submit', kind: 'primary' })}`;
}

const asLabel = media => media ? media.filename : 'Unknown video';

const same = values => values.map(value => [value, value]);

/** A box that lets one platform differ from the template. */
function override(label, field, destination, input) {
  const active = Object.hasOwn(destination, field);
  return `<div class="field wide"><label class="checkline"><input type="checkbox" data-override-enable="${field}" ${active ? 'checked' : ''}>${label}</label><div data-override-field="${field}" ${active ? '' : 'hidden'}>${input}</div></div>`;
}

/** Resolve one card exactly as the server will, and check it against the platform's limits. */
export function cardStatus(account, template, destination, { duration, scheduledAt = destination.scheduledAt ?? null } = {}) {
  const post = { ...resolveFields(account, template, destination), scheduledAt };
  const checks = checkPost(post, { duration });
  if (!post.title.trim()) checks.errors.unshift('Enter a title.');
  return { checks, text: postText(post), post };
}

/** The card's status, or the reason its publish time cannot be used. */
function fullStatus(account, template, destination, workspace, duration) {
  let scheduledAt = null;
  let timeError = destination.timeError;
  if (destination.mode !== 'now' && !timeError) {
    const time = workspace.defaults.times[account.platform];
    if (destination.scheduledAt) scheduledAt = destination.scheduledAt;
    else if (!time || !template.publishDate) timeError = 'Choose a publish time.';
    else {
      try { scheduledAt = localInstant(`${template.publishDate}T${time}`, workspace.timezone); }
      catch (error) { timeError = error.message; }
    }
  }
  const status = cardStatus(account, template, destination, { duration, scheduledAt });
  if (timeError) status.checks.errors.push(timeError);
  return status;
}

const isDifferent = destination => ['title', 'caption', 'hashtags', 'coverSeconds', 'coverMediaId'].some(field => Object.hasOwn(destination, field));

function cardPills(destination, status) {
  if (!status) return pill('Not included');
  return `${isDifferent(destination) ? pill('Different from template', 'note') : ''}${status.checks.errors.length ? pill('Needs fixing', 'warning') : pill('Ready', 'good')}`;
}

function cardDetails(account, status) {
  if (!status) return '';
  const { checks: { errors, warnings, length, limit }, text, post } = status;
  const { title } = RULES[account.platform];
  const count = (used, maximum) => `${used.toLocaleString('en-US')}${maximum ? ` / ${maximum.toLocaleString('en-US')}` : ' characters'}`;
  return `${errors.map(error => `<p class="notice small">${e(error)}</p>`).join('')}
    ${warnings.map(warning => `<p class="muted small">${e(warning)}</p>`).join('')}
    <div class="between small"><strong>What will be posted</strong><span class="muted">${title ? `Title ${count(post.title.length, Number.isFinite(title) ? title : 0)} · ` : ''}Text ${count(length, limit)}</span></div>
    ${title ? `<strong class="wrap" dir="auto">${e(post.title)}</strong>` : ''}<p class="wrap" dir="auto">${e(text || 'No text')}</p>
    ${missingAnswers(account).length ? `<div>${button('Posting profile', { action: 'account-profile', value: account.id, kind: 'tiny' })}</div>` : ''}`;
}

function settingField(account, setting, saved) {
  const inherited = `${accountDefault(account, setting) || (setting.ask ? 'Not answered' : 'None')} (account default)`;
  const name = `setting-${setting.key}`;
  return `<label class="field">${e(setting.label)} ${setting.options
    ? choice(name, [['', inherited], ...same(setting.options)], saved ?? '')
    : `<input name="${name}" value="${e(saved)}" placeholder="${e(inherited)}" dir="auto">`}</label>`;
}

/** A saved choice this platform does not offer stays selected, so it is never replaced without the owner. */
function visibilityChoice(account, template, destination) {
  const { platform } = account;
  const offered = RULES[platform].visibility;
  const saved = destination.visibility ? platformVisibility(platform, destination.visibility) : '';
  return choice('visibility', [['', `${platformVisibility(platform, template.visibility)} (template default)`], ...same(offered),
    ...(saved && !offered.includes(saved) ? [[saved, `${saved} (not available on ${platform})`]] : [])], saved);
}

/** The card of one account in the template editor. */
function destinationEditor(account, template, current, state) {
  const destination = current ?? { mode: 'schedule' };
  const rule = RULES[account.platform];
  const zone = state.workspace.timezone;
  const covers = state.media.filter(isCover);
  const platformTime = state.workspace.defaults.times[account.platform];
  const status = current && fullStatus(account, template, current, state.workspace);
  return `<details class="destination-editor" data-destination="${e(account.id)}" ${current ? 'open' : ''}>
    <summary>${platformBadge(account.platform, { small: true })} ${e(account.identity)} <span class="muted small">${e(account.platform)}</span> <span class="card-pills" data-card-pills>${cardPills(destination, status)}</span></summary>
    <div class="fields">
      <label class="checkline wide"><input type="checkbox" data-destination-selected ${current ? 'checked' : ''}>Include this account</label>
      <div class="card-status wide v-stack" data-card-status ${current ? '' : 'hidden'}>${cardDetails(account, status)}</div>
      ${rule.title ? override('Use a different title', 'title', destination, `<input name="title" aria-label="Title for ${e(account.platform)}" value="${e(destination.title)}" dir="auto">`) : ''}
      ${override('Write a different caption', 'caption', destination, `<textarea name="caption" aria-label="Caption for ${e(account.platform)}" dir="auto">${e(destination.caption)}</textarea>`)}
      ${override('Use different hashtags', 'hashtags', destination, `<input name="hashtags" aria-label="Hashtags for ${e(account.platform)}" value="${e(destination.hashtags?.join(', '))}" placeholder="Separate with commas" dir="auto">`)}
      ${rule.tags ? `<label class="field wide">Keyword tags <input name="tags" value="${e((destination.tags ?? template.tags).join(', '))}" placeholder="Separate with commas" dir="auto"></label>` : ''}
      <label class="field">Who can see it ${visibilityChoice(account, template, destination)}</label>
      ${rule.settings.filter(setting => !setting.profileOnly).map(setting => settingField(account, setting, destination.settings?.[setting.key])).join('')}
      <label class="field">Publishing method ${choice('mode', [['schedule','Schedule'],['now','Post after approval']], destination.mode,'data-destination-mode')}</label>
      <label class="field" data-time-field ${destination.mode === 'now' ? 'hidden' : ''}>Different publish time <input type="datetime-local" name="destinationTime" value="${e(dateTimeInput(destination.scheduledAt, zone))}"><small>${platformTime ? `Blank uses ${e(platformTime)} on the publish date (${e(zone)}).` : `Set a time in ${e(zone)} or add a platform default in Settings & backup.`}</small></label>
      ${override('Use a different cover', 'cover', { ...(Object.hasOwn(destination, 'coverSeconds') || Object.hasOwn(destination, 'coverMediaId') ? { cover: true } : {}) }, `
        <label class="field">Cover image ${choice('coverMediaId', [['','Use a video frame'], ...covers.map(cover => [cover.id, cover.filename])], destination.coverMediaId ?? '')}</label>
        <label class="field">Frame time (seconds)<input name="coverSeconds" type="number" min="0" step="0.001" value="${e(destination.coverSeconds)}"></label>`)}
    </div>
  </details>`;
}

/** The list of templates, or the editor when a template or video is chosen. */
export function renderTemplates(state, params) {
  const videos = state.media.filter(isVideo);
  const template = state.templates.find(entry => entry.id === params.get('template'));
  const media = videos.find(entry => entry.id === (template?.mediaId ?? params.get('media')));
  if (!media) return `<div class="toolbar template-bar">
    <label class="field">Create from a video ${choice('chooseVideo', [['','Select a video'], ...videos.map(video => [video.id, video.filename])], '', 'id="chooseVideo"')}</label>
    <a class="button" data-nav href="${viewUrl('media',state.workspace.id)}">${icon('upload')}Import videos</a>
  </div>
  <section class="panel"><h2>Saved templates</h2>${!state.templates.length ? '<p class="empty">Saved templates will appear here.</p>' : `<div class="v-stack">${state.templates.map(entry => {
    const item = state.media.find(record => record.id === entry.mediaId);
    const approved = state.deliveries.some(delivery => delivery.templateId === entry.id && delivery.revision === entry.revision);
    return `<div class="next-item">${thumb(entry.mediaId)}<div><strong dir="auto">${e(entry.title || asLabel(item))}</strong><small class="muted">${entry.destinations.length} destinations</small></div>${approved ? pill('Approved','good') : entry.ready ? pill('Ready for review','note') : pill('Draft')}<a class="button button-tiny" data-nav href="${viewUrl('templates',state.workspace.id,{template:entry.id})}">Edit template</a>${button('Delete template', { kind:'danger', action:'delete-template', value:entry.id })}</div>`;
  }).join('')}</div>`}</section>`;

  const coverOptions = [['', 'Use a frame from the video'], ...state.media.filter(isCover).map(cover => [cover.id, cover.filename])];
  const shared = savedOrDefault(state, template, media);
  const zone = state.workspace.timezone;
  return `<div class="toolbar"><a class="button button-ghost" data-nav href="${viewUrl('templates',state.workspace.id)}">Back to saved templates</a>
    ${template ? `<div class="h-stack">${pill(`Revision ${template.revision}`)}${button('Delete template', { kind:'danger', action:'delete-template', value:template.id })}</div>` : ''}
  </div>
  <div class="editor-grid">
    <section class="panel panel-lavender editor-media">
      <video id="templateVideo" controls playsinline preload="metadata" src="${mediaSrc(media.id)}" ${template?.coverSeconds == null ? '' : `data-frame="${e(template.coverSeconds)}"`}></video>
      <h2 dir="auto">${e(media.filename)}</h2>
      <div class="h-stack">${button('Use current frame', { action:'use-frame', kind:'tiny' })}${button('Preview cover frame', { action:'preview-frame', kind:'tiny' })}</div>
    </section>
    <form id="templateForm" class="v-stack" data-media-id="${e(media.id)}" data-template-id="${e(template?.id)}" data-revision="${e(template?.revision)}">
      <section class="panel v-stack">
        <div><h2>1. Template</h2><p class="muted small">Everything the platforms share.</p></div>
        <div class="fields">
          <label class="field wide">Title <input name="title" value="${e(shared.title)}" required dir="auto"></label>
          <label class="field wide">Caption or description <textarea name="caption" dir="auto">${e(shared.caption)}</textarea></label>
          <label class="field">Hashtags <input name="hashtags" value="${e(shared.hashtags.join(', '))}" placeholder="Separate with commas" dir="auto"></label>
          <label class="field">Filming location <input name="location" maxlength="200" value="${e(shared.location)}" placeholder="Optional" dir="auto"></label>
          <label class="field">Realistic AI content ${choice('aiContent', [['', 'Choose an answer'], ...same(AI_ANSWERS)], shared.aiContent)}<small>People, places, or events that look real but were made or changed with AI.</small></label>
          <label class="field">Promotional ${choice('promotion', [['', 'Choose an answer'], ...same(PROMOTIONS)], shared.promotion)}</label>
          <label class="field">Publish date <input type="date" name="publishDate" value="${e(shared.publishDate)}"><small>Platform times use ${e(zone)}.</small></label>
          <label class="field">Cover frame time (seconds) <input name="coverSeconds" type="number" min="0" step="0.001" value="${e(template?.coverSeconds)}"></label>
          <label class="field">Cover image ${choice('coverMediaId',coverOptions,template?.coverMediaId ?? '')}</label>
          <label class="field wide">Or import a cover image <input name="coverFile" type="file" accept="image/jpeg,image/png,image/webp"></label>
          ${template?.coverMediaId ? `<img class="thumb" src="${mediaSrc(template.coverMediaId)}" alt="Selected cover">` : ''}
        </div>
      </section>
      <section class="panel v-stack"><div><h2>2. Platforms</h2><p class="muted small">Each card starts from the template. A field you change here stays changed.</p></div>
        ${state.accounts.length ? state.accounts.map(account => destinationEditor(account, shared, template?.destinations.find(item => item.accountId === account.id),state)).join('') : `<p class="empty">Add an account before sending this template to review. <a data-nav href="${viewUrl('workspaces',state.workspace.id)}">Open Workspaces</a></p>`}
      </section>
      <div class="h-stack align-end">${button('Save draft', { type: 'submit', name:'saveAs', value:'draft' })}${button('Send to review', { type:'submit', kind:'primary', name:'saveAs', value:'ready', disabled:!state.accounts.length })}</div>
    </form>
  </div>`;
}

/** The template being edited, with workspace defaults where a new video has no saved value yet. */
function savedOrDefault(state, template, media) {
  const { defaults, timezone } = state.workspace;
  return {
    title: template?.title ?? `${defaults.titlePrefix ?? ''}${media.filename.replace(/\.[^.]+$/, '')}`,
    caption: template?.caption ?? defaults.caption, hashtags: template?.hashtags ?? defaults.hashtags,
    tags: template?.tags ?? [], visibility: template?.visibility ?? defaults.visibility,
    coverSeconds: template?.coverSeconds ?? null, coverMediaId: template?.coverMediaId ?? null,
    publishDate: template?.publishDate || dayInZone(Date.now(), timezone), location: template?.location ?? '',
    aiContent: (template ? template.aiContent : defaults.aiContent) ?? '',
    promotion: (template ? template.promotion : defaults.promotion) ?? '',
  };
}

function readShared(form) {
  const fields = new FormData(form);
  const coverMediaId = fields.get('coverMediaId') || null;
  const coverFile = fields.get('coverFile')?.size ? fields.get('coverFile') : null;
  return {
    coverFile,
    shared: {
      ...Object.fromEntries(['title', 'caption', 'publishDate', 'location', 'aiContent', 'promotion'].map(name => [name, fields.get(name)])),
      hashtags: tags(fields.get('hashtags')), coverMediaId,
      coverSeconds: coverMediaId || coverFile || !fields.get('coverSeconds') ? null : Number(fields.get('coverSeconds')),
    },
  };
}

const included = row => row.querySelector('[data-destination-selected]').checked;

/** Read one card. An unusable publish time is returned as timeError so it cannot stop the other cards. */
function readCard(row, account, zone) {
  const input = name => row.querySelector(`[name="${name}"]`);
  const get = name => input(name)?.value ?? '';
  const enabled = name => row.querySelector(`[data-override-enable="${name}"]`)?.checked;
  const destination = { accountId: row.dataset.destination, mode: get('mode') };
  if (destination.mode === 'schedule') {
    if (input('destinationTime').validity.badInput) destination.timeError = 'Finish the publish time or clear it.';
    else if (get('destinationTime')) {
      try { destination.scheduledAt = localInstant(get('destinationTime'), zone); }
      catch (error) { destination.timeError = error.message; }
    }
  }
  for (const field of ['title', 'caption']) if (enabled(field)) destination[field] = get(field);
  if (enabled('hashtags')) destination.hashtags = tags(get('hashtags'));
  if (input('tags')) destination.tags = tags(get('tags'));
  if (get('visibility')) destination.visibility = get('visibility');
  destination.settings = Object.fromEntries(RULES[account.platform].settings
    .map(setting => [setting.key, get(`setting-${setting.key}`).trim()]).filter(([, value]) => value));
  if (enabled('cover')) {
    destination.coverMediaId = get('coverMediaId') || null;
    destination.coverSeconds = destination.coverMediaId || !get('coverSeconds') ? null : Number(get('coverSeconds'));
  }
  return destination;
}

function cards(form, state) {
  return [...form.querySelectorAll('[data-destination]')]
    .map(row => ({ row, account: state.accounts.find(account => account.id === row.dataset.destination) }))
    .filter(({ account }) => account);
}

/** The revision an open form may save over. Follow a renumbered template, but never hide another window's edit. */
export function currentRevision(opened, current) {
  const contents = entry => JSON.stringify({ ...entry, revision: 0, updatedAt: '' });
  return current && contents(opened) === contents(current) ? current.revision : opened.revision;
}

/** Refresh every card from the form. Returns the first problem on an included card, or null. */
export function updateCards(form, state) {
  const template = state.templates.find(entry => entry.id === form.dataset.templateId);
  const media = state.media.find(entry => entry.id === form.dataset.mediaId);
  const shared = { ...savedOrDefault(state, template, media), ...readShared(form).shared };
  const duration = document.getElementById('templateVideo')?.duration;
  let problem = null;
  // The browser refuses to save a form with an invalid field, even a hidden one that is not used.
  for (const part of form.querySelectorAll('[data-time-field], [data-override-field]')) {
    for (const input of part.querySelectorAll('input, select, textarea')) input.disabled = part.hidden;
  }
  for (const { row, account } of cards(form, state)) {
    const destination = readCard(row, account, state.workspace.timezone);
    const status = included(row) ? fullStatus(account, shared, destination, state.workspace, duration) : null;
    row.querySelector('[data-card-pills]').innerHTML = cardPills(destination, status);
    const details = row.querySelector('[data-card-status]');
    details.hidden = !status;
    details.innerHTML = cardDetails(account, status);
    if (status?.checks.errors.length) problem ??= `${account.name}: ${status.checks.errors[0]}`;
  }
  return problem;
}

/** Start a changed field from the template's value, so there is something to shorten. */
export function startOverride(form, box) {
  const field = box.dataset.overrideEnable;
  const target = box.closest('[data-destination]').querySelector(`[data-override-field="${field}"] [name="${field}"]`);
  if (box.checked && target && !target.value) target.value = form.elements[field][0]?.value ?? form.elements[field].value;
}

/** Collects the whole form for saving. */
export function readTemplate(form, submitter, state) {
  const ready = submitter?.value === 'ready';
  const destinations = cards(form, state).filter(({ row }) => included(row)).map(({ row, account }) => {
    const { timeError, ...destination } = readCard(row, account, state.workspace.timezone);
    if (timeError) throw new Error(`${account.name}: ${timeError}`);
    return destination;
  });
  if (ready && !destinations.length) throw new Error('Select at least one platform before sending to review.');
  const { coverFile, shared } = readShared(form);
  return {
    coverFile,
    payload: {
      ...(form.dataset.templateId ? { id: form.dataset.templateId, revision: Number(form.dataset.revision) } : {}),
      workspaceId: state.workspace.id, mediaId: form.dataset.mediaId, ready, ...shared, destinations,
    },
  };
}

/** The questions the owner answers once per account. */
export function profileForm(account) {
  const profile = accountProfile(account);
  const missing = missingAnswers(account);
  return `<p>These answers are saved for <strong>${e(account.identity)}</strong> on ${e(account.platform)} and reused for every post.</p>
    ${missing.length ? `<p class="notice small">Still needed: ${e(missing.join(', '))}.</p>` : ''}
    <div class="fields">
      ${picker('country', 'Country', COUNTRIES, profile.country)}
      ${picker('language', 'Language', LANGUAGES, profile.language)}
      ${RULES[account.platform].settings.map(setting => `<label class="field">${e(setting.label)} ${setting.options
        ? choice(`setting-${setting.key}`, [...(setting.ask ? [['', 'Not answered']] : []), ...same(setting.options)], accountDefault(account, setting))
        : `<input name="setting-${setting.key}" value="${e(profile.settings[setting.key])}" placeholder="${e(setting.fallback ?? 'None')}" dir="auto">`}</label>`).join('')}
      <label class="field wide">Writing notes <textarea name="notes" maxlength="2000" dir="auto" placeholder="Tone, dialect, words to use or avoid">${e(profile.notes)}</textarea></label>
    </div>
    <p class="muted small">${e(KEEP)} means SMM leaves that choice as it is in Studio.</p>
    ${button('Save posting profile', { type: 'submit', kind: 'primary' })}`;
}

export function readProfile(fields, account) {
  const get = name => String(fields.get(name) ?? '').trim();
  return {
    accountId: account.id, country: get('country'), language: get('language'), notes: get('notes'),
    settings: Object.fromEntries(RULES[account.platform].settings.map(setting => [setting.key, get(`setting-${setting.key}`)])),
  };
}

function viewUrl(view, workspace, values = {}) {
  return `?${e(new URLSearchParams({ view, workspace, ...values }).toString())}`;
}

const coverName = (post, state) => post.coverMediaId ? state.media.find(media => media.id === post.coverMediaId)?.filename ?? 'Cover image' : post.coverSeconds == null ? 'Platform default' : `${post.coverSeconds} seconds`;
const showList = value => value?.length ? value.join(', ') : 'None';

/** The final post in Review, with the old and new value where something changed. */
function proofFields(current, previous, state) {
  const zone = state.workspace.timezone;
  const schedule = post => post.mode === 'now' ? 'Post after approval' : formatDate(post.scheduledAt, zone);
  const rule = RULES[current.platform];
  const rows = post => new Map([
    ...(rule.title ? [['Title', post.title]] : []),
    ['Text', postText(post) || 'None'],
    ...(rule.tags ? [['Keyword tags', showList(post.tags)]] : []),
    ['Cover', coverName(post, state)],
    ...studioChecklist(post),
    ['Publish time', schedule(post)],
  ]);
  const after = rows(current);
  const before = previous ? rows(previous) : after;
  return `<dl>${[...new Set([...after.keys(), ...before.keys()])].map(label => {
    const [old, value] = [before.get(label) ?? 'Not set', after.get(label) ?? 'Not set'];
    if (old === value) return `<dt>${e(label)}</dt><dd class="wrap" dir="auto">${e(value)}</dd>`;
    return `<dt>${e(label)}</dt><dd class="wrap changed" dir="auto"><small>Before</small> <del>${e(old)}</del><br><small>After</small> <strong>${e(value)}</strong></dd>`;
  }).join('')}</dl>`;
}

export function renderReview(state, selected) {
  const reviews = state.reviews;
  return `<div class="toolbar">
    <div class="h-stack"><span class="muted">${reviews.length} ready ${reviews.length === 1 ? 'template' : 'templates'}</span>
      ${reviews.length ? button('Select all ready', { action:'select-reviews' }) : ''}
    </div>
    ${button(`Approve selected (${selected.size})`, { kind:'primary', action:'approve-selected', id:'approveSelected', disabled:!selected.size })}
  </div>
  ${reviews.length ? `<div class="v-stack">${reviews.map(({ template, destinations, error }) => `
    <section class="review-row" data-review-row="${e(template.id)}">
      <div class="review-summary">
        <input type="checkbox" value="${e(template.id)}" data-review-select ${error ? 'disabled' : ''} ${selected.has(template.id) ? 'checked' : ''} aria-label="Select ${e(template.title)} for approval">
        <details><summary><bdi>${e(template.title)}</bdi> <span class="muted small">${destinations.length} destinations · Revision ${template.revision}</span></summary>
          <div class="review-details">${error ? `<p class="notice">${e(error)}</p>` : ''}
          <div class="h-stack">${thumb(template.mediaId)}<a class="button button-tiny" data-nav href="${viewUrl('templates',state.workspace.id,{template:template.id})}">Edit template</a></div>
          ${destinations.map(({ current, previous, checks }) => `<article class="proof">
            <div class="account-line">${platformBadge(current.platform)}<strong>${e(current.identity)}</strong><span class="muted small">${e(current.platform)}</span>${previous && JSON.stringify(previous) !== JSON.stringify(current) ? pill('Changed','warning') : ''}</div>
            ${checks.errors.map(problem => `<p class="notice small">${e(problem)}</p>`).join('')}${checks.warnings.map(warning => `<p class="muted small">${e(warning)}</p>`).join('')}
            ${proofFields(current,previous,state)}
            ${current.coverMediaId ? `<img class="review-frame" src="${mediaSrc(current.coverMediaId)}" alt="Approved cover" loading="lazy">` : current.coverSeconds != null ? `<video class="review-frame" data-frame="${e(current.coverSeconds)}" controls playsinline preload="none" src="${mediaSrc(current.mediaId)}" aria-label="Preview selected cover frame"></video>` : ''}
          </article>`).join('')}</div>
        </details>
        ${button('Approve template', { action:'approve-template', value:template.id, kind:'tiny', disabled:Boolean(error) })}
      </div>
      ${error ? `<p class="notice small">${e(error)}</p>` : ''}
    </section>`).join('')}</div>` : `<section class="panel panel-lavender"><p class="empty">Ready templates appear here after you send them to review.</p><a class="button" href="${viewUrl('templates',state.workspace.id)}" data-nav>Open Templates</a></section>`}`;
}

/** Moves the video to the cover frame. */
export function setCoverFrame(video, value) {
  const requested = Number(value);
  if (!video || !Number.isFinite(requested) || requested < 0) throw new Error('Enter a valid frame time.');
  const seek = () => {
    if (!Number.isFinite(video.duration) || requested >= video.duration) throw new Error('Choose a frame time inside the video.');
    video.pause();
    video.currentTime = requested;
  };
  if (video.readyState >= 1) {
    seek();
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    video.addEventListener('loadedmetadata', () => { try { seek(); resolve(); } catch (error) { reject(error); } }, { once:true });
    video.addEventListener('error', () => reject(new Error('The player could not open this video.')), { once:true });
    video.preload = 'metadata';
    video.load();
  });
}
