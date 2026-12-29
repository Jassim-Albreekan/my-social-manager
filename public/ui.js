// Small pieces shared by all pages: icons, buttons, lists, labels, and dates.
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Makes text safe to place in the page. */
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => entities[char]);

export const platforms = ['TikTok', 'YouTube', 'Instagram', 'Facebook', 'X'];

const shapes = {
  home: '<path d="m3 11 9-8 9 8v9H3v-9Z"/><path d="M9 20v-6h6v6"/>',
  people: '<path d="M3 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2m1-6a4 4 0 0 1 3 4v2"/><circle cx="10" cy="7" r="4"/><path d="M17 3a4 4 0 0 1 0 8"/>',
  media: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m3 16 5-5 4 4 3-3 6 6"/><circle cx="15.5" cy="8.5" r="1.5"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>',
  review: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M9 3h6v4H9zM8 13l3 3 5-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>',
  chart: '<path d="M4 20h16M7 16v-4m5 4V7m5 9V4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M10 3h4l.8 3 2 .9 2.6-1.1 2 3.5-2.2 2v2.3l2.2 2-2 3.5-2.6-1.1-2 .9-.8 3h-4l-.8-3-2-.9-2.6 1.1-2-3.5 2.2-2v-2.3l-2.2-2 2-3.5 2.6 1.1 2-.9.8-3Z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  external: '<path d="M13 4h7v7m0-7-9 9"/><path d="M16 13v7H4V8h7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  warning: '<path d="M12 3 2.6 20h18.8L12 3Zm0 6v5m0 3h.01"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.5 6.5h.01M9.5 6.5h.01"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5M4 17v3h16v-3"/>',
  play: '<path d="m9 5 11 7-11 7V5Z"/>',
  timeline: '<path d="M3 6h18M3 12h18M3 18h18"/><circle cx="8" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="11" cy="18" r="2" fill="currentColor"/>',
};

export function icon(name, size = 18) {
  const pixels = Number(size) || 18;
  return `<svg class="icon" width="${pixels}" height="${pixels}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name] ?? shapes.file}</svg>`;
}

const marks = {
  TikTok: '<path fill="currentColor" d="M13.5 4h2.4c.3 1.7 1.4 2.6 3 2.8v2.4a5 5 0 0 1-3-.9v6.4a4.4 4.4 0 1 1-4.4-4.4v2.4a2 2 0 1 0 2 2V4Z"/>',
  YouTube: '<rect fill="currentColor" x="4" y="6" width="16" height="12" rx="3"/><path fill="#d92d39" d="m10 9 5 3-5 3Z"/>',
  Instagram: '<rect x="5" y="5" width="14" height="14" rx="4" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="16.2" cy="7.9" r="1" fill="currentColor"/>',
  Facebook: '<path fill="currentColor" d="M13.9 20v-7h2.5l.4-2.8h-2.9V8.7c0-.8.2-1.4 1.5-1.4h1.5V4.8a13 13 0 0 0-2.2-.2c-2.2 0-3.7 1.4-3.7 3.8v1.8H8.5V13H11v7h2.9Z"/>',
  X: '<path fill="currentColor" d="M5 5h3.3l4.2 5.7L17.4 5H19l-5.7 6.7L19 19h-3.3l-4.6-6L6 19H4.4l6-7L5 5Zm2.2 1.1 9 11.8h1.2L8.3 6.1H7.2Z"/>',
};

export function platformBadge(platform, { small = false } = {}) {
  const slug = platforms.includes(platform) ? platform.toLowerCase() : 'other';
  return `<span class="platform-mark platform-${slug}${small ? ' platform-small' : ''}" title="${escapeHtml(platform)}" aria-hidden="true"><svg viewBox="0 0 24 24">${marks[platform] ?? '<circle cx="12" cy="12" r="4" fill="currentColor"/>'}</svg></span>`;
}

export function button(label, { kind = '', name, value, iconName, type = 'button', disabled = false, id, action, pressed } = {}) {
  return `<button type="${escapeHtml(type)}" class="button${kind ? ` button-${escapeHtml(kind)}` : ''}"${name ? ` name="${escapeHtml(name)}"` : ''}${value !== undefined ? ` value="${escapeHtml(value)}"` : ''}${id ? ` id="${escapeHtml(id)}"` : ''}${action ? ` data-action="${escapeHtml(action)}"` : ''}${pressed !== undefined ? ` aria-pressed="${Boolean(pressed)}"` : ''}${disabled ? ' disabled' : ''}>${iconName ? icon(iconName) : ''}${escapeHtml(label)}</button>`;
}

export function formatDate(iso, zone, options = { dateStyle: 'medium', timeStyle: 'short' }) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return 'Time unavailable';
  return new Intl.DateTimeFormat('en', { timeZone: zone, ...options }).format(new Date(iso));
}

/** A saved time as the date field of the page needs it. */
export function dateTimeInput(iso, zone) {
  if (!iso) return '';
  const parts = timeParts(new Date(iso), zone);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function timeParts(date, zone) {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return Object.fromEntries(format.formatToParts(date).map(part => [part.type, part.value]));
}

/** Converts a time typed in a time zone to UTC. */
export function localInstant(value, zone) {
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? value : '';
  const anchor = Date.parse(normalized + ':00Z');
  if (!Number.isFinite(anchor)) throw new Error('Choose a valid local time.');
  // Try the zone's offset a day before, now, and a day after. Two matches mean the clocks changed.
  const offsets = new Set([-24, 0, 24].map(hours => {
    const sample = anchor + hours * 3600000;
    return Date.parse(dateTimeInput(new Date(sample).toISOString(), zone) + ':00Z') - sample;
  }));
  const candidates = [...offsets].map(offset => anchor - offset).filter(time => dateTimeInput(new Date(time).toISOString(), zone) === normalized);
  if (!candidates.length) throw new Error(`This local time does not occur in ${zone}.`);
  if (candidates.length > 1) throw new Error(`This local time occurs twice in ${zone}. Choose an unambiguous time.`);
  return new Date(candidates[0]).toISOString();
}

/** The link if it is a plain HTTPS address, or nothing. */
export function httpsLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export const mediaSrc = id => `/media/${encodeURIComponent(id)}`;
export const thumbSrc = id => `/thumb/${encodeURIComponent(id)}`;

export function thumb(id) {
  return id ? `<video class="thumb" src="${mediaSrc(id)}" preload="metadata" muted playsinline aria-hidden="true"></video>` : `<span class="thumb-placeholder" aria-hidden="true">${icon('media')}</span>`;
}

export function pill(label, kind = '') {
  return `<span class="pill${kind ? ` pill-${escapeHtml(kind)}` : ''}">${escapeHtml(label)}</span>`;
}

export function choice(name, options, selected, extra = '') {
  return `<select name="${escapeHtml(name)}" ${extra}>${options.map(([value, label]) => `<option value="${escapeHtml(value)}"${String(value) === String(selected) ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>`;
}

export const tags = value => String(value ?? '').split(/[,،\n]/).map(tag => tag.trim()).filter(Boolean);
