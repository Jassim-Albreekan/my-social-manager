// The database. It checks and saves workspaces, accounts, media, templates, deliveries, and numbers in one SQLite file.
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  METRICS, PLATFORMS, type Account, type ApprovedPost, type Delivery, type DeliveryStatus,
  type Destination, type Media, type Metrics, type Platform, type PostFields, type ReviewItem,
  type SessionStatus, type SharedAnswers, type Snapshot, type Template, type Workspace, type WorkspaceState,
} from './contracts.ts';
import { AI_ANSWERS, LOGINS, PROMOTIONS, RULES, accountProfile, checkPost, handle, resolveFields } from '../public/platform-rules.js';
import { calendarZone, localTimeToUtc, publishDate, utcTime } from './domain-time.ts';

type Input = Record<string, unknown>;
type EntityTable = 'workspaces' | 'accounts' | 'media' | 'templates' | 'deliveries';

export const DATABASE_FILE = 'smm.sqlite';

const SESSION_STATES: SessionStatus[] = ['unknown', 'signed_in', 'sign_in_needed'];
/** Which status a delivery may move to from each status. */
const DELIVERY_TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  queued: ['running', 'needs_attention', 'scheduled', 'published'],
  running: ['running', 'queued', 'needs_attention', 'scheduled', 'published'],
  needs_attention: ['needs_attention', 'queued', 'scheduled', 'published'],
  scheduled: ['scheduled', 'published'],
  published: ['published'],
  superseded: [],
};

/** Each table keeps the full record as JSON in "data". The other columns are for searching and links. */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK (json_valid(data))) STRICT;
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    platform TEXT NOT NULL, identity_key TEXT NOT NULL, data TEXT NOT NULL CHECK (json_valid(data)),
    UNIQUE (workspace_id, platform, identity_key)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), data TEXT NOT NULL CHECK (json_valid(data))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    media_id TEXT NOT NULL REFERENCES media(id), data TEXT NOT NULL CHECK (json_valid(data))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    template_id TEXT NOT NULL REFERENCES templates(id), account_id TEXT NOT NULL REFERENCES accounts(id),
    revision INTEGER NOT NULL, data TEXT NOT NULL CHECK (json_valid(data)),
    UNIQUE (template_id, account_id, revision)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS snapshots (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    account_id TEXT NOT NULL REFERENCES accounts(id), video_id TEXT NOT NULL, captured_at TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)), UNIQUE (account_id, video_id, captured_at)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS media_workspace ON media (workspace_id);
  CREATE INDEX IF NOT EXISTS templates_workspace ON templates (workspace_id);
  CREATE INDEX IF NOT EXISTS deliveries_workspace ON deliveries (workspace_id);
  CREATE INDEX IF NOT EXISTS deliveries_template ON deliveries (template_id);
  CREATE INDEX IF NOT EXISTS deliveries_account ON deliveries (account_id);
  CREATE INDEX IF NOT EXISTS snapshots_workspace_time ON snapshots (workspace_id, captured_at);
`;

// Checks for incoming values. Each one returns the value or stops with a message for the owner.
function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode });
}

function object(value: unknown, label = 'Request'): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object.`);
  return value as Input;
}

function str(value: unknown, label: string, max: number, optional = false) {
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    fail(`${label} must be ${optional ? 'up to ' : 'between 1 and '}${max} characters.`);
  }
  return value;
}

function id(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) fail('Invalid record ID.');
  return value;
}

function option<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) fail(`Choose a valid ${label}.`);
  return value as T;
}

function list(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail(`${label} must contain up to ${max} entries.`);
  return value;
}

function flag(value: unknown, label: string) {
  if (typeof value !== 'boolean') fail(`${label} must be true or false.`);
  return value;
}

function integer(value: unknown, label: string, minimum: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) fail(`${label} must be a whole number of at least ${minimum}.`);
  return value;
}

function validTime(value: unknown) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) fail('A platform default must be a 24-hour time such as 19:30.');
  return value;
}

function validUrl(value: unknown) {
  if (value === null) return null;
  const link = str(value, 'Platform link', 2000);
  if (!URL.canParse(link)) fail('Use an HTTPS platform link.');
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.username || url.password) fail('Use an HTTPS platform link.');
  return url.toString();
}

/** A new workspace starts in the PC's time zone. */
function makeWorkspace(id: string, name: string, timezone = Temporal.Now.timeZoneId()): Workspace {
  return {
    id, name, timezone,
    defaults: { titlePrefix: '', caption: '', hashtags: [], visibility: 'Public', aiContent: '', promotion: '', times: {} },
    calendarZones: [],
  };
}

function now() { return new Date().toISOString(); }

/** Validate settings for one platform. An empty value clears that setting. */
function platformSettings(value: unknown, platform: Platform, inProfile: boolean) {
  const settings: Record<string, string> = {};
  for (const [key, entry] of Object.entries(object(value, 'Platform settings'))) {
    const rule = RULES[platform].settings.find(setting => setting.key === key);
    if (!rule) fail(`${platform} has no setting named ${key.slice(0, 80)}.`);
    if (rule.profileOnly && !inProfile) fail(`Change ${rule.label} in the account's posting profile.`);
    settings[key] = str(entry, rule.label, 500, true).trim();
    if (settings[key] && rule.options) option(settings[key], rule.options, rule.label);
  }
  return settings;
}

const answered = (settings: Record<string, string>) => Object.fromEntries(Object.entries(settings).filter(([, value]) => value));

function sharedAnswers(input: Input): SharedAnswers {
  const answers: SharedAnswers = {};
  if (input.location !== undefined) answers.location = str(input.location, 'Location', 200, true).trim();
  if (input.aiContent !== undefined) answers.aiContent = option(input.aiContent, ['', ...AI_ANSWERS], 'AI content answer');
  if (input.promotion !== undefined) answers.promotion = option(input.promotion, ['', ...PROMOTIONS], 'promotion answer');
  return answers;
}

// Deliveries grouped by video and account, to notice when the same video would be posted twice.
type DeliveryIndex = Map<string, Delivery[]>;
const deliveryKey = (mediaId: string, accountId: string) => `${mediaId}/${accountId}`;

function addToIndex(index: DeliveryIndex, delivery: Delivery) {
  if (delivery.status === 'superseded') return;
  const key = deliveryKey(delivery.approved.mediaId, delivery.accountId);
  const entries = index.get(key) ?? [];
  entries.push(delivery);
  index.set(key, entries);
}

function indexDeliveries(deliveries: Delivery[]): DeliveryIndex {
  const index: DeliveryIndex = new Map();
  for (const delivery of deliveries) addToIndex(index, delivery);
  return index;
}

/** One form for a handle, so @Name and @name count as the same account. */
function identityKey(identity: string) { return identity.normalize('NFKC').toLowerCase(); }

function read<T>(row: Record<string, unknown>): T { return JSON.parse(row.data as string) as T; }

/** Opens the database, creates it on the first start, and updates older data. */
export function createStore(location: string) {
  const directory = resolve(location);
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(resolve(directory, DATABASE_FILE));
  try {
    // Wait up to 5 seconds for a lock, enforce links between tables, and allow reading while writing (WAL).
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF; PRAGMA journal_mode = WAL;');
    db.exec(SCHEMA);
    transaction(() => {
      if (db.prepare('PRAGMA user_version').get()?.user_version === 0) {
        // Previously verified sign-ins belonged to dedicated browser profiles.
        db.exec(`
          UPDATE accounts SET data = json_set(data, '$.sessionStatus', 'unknown')
            WHERE json_extract(data, '$.sessionStatus') = 'signed_in';
          PRAGMA user_version = 1;
        `);
      }
      nameAccountsAfterHandles();
      separateSecondAccounts();
      if (!db.prepare('SELECT 1 FROM workspaces LIMIT 1').get()) putWorkspace(makeWorkspace('my-workspace', 'My workspace'));
    });
  } catch (error) {
    db.close();
    throw error;
  }

  /** Accounts saved earlier could have a separate display name or a handle without its @. */
  function nameAccountsAfterHandles() {
    const taken = db.prepare('SELECT 1 FROM accounts WHERE workspace_id = ? AND platform = ? AND identity_key = ? AND id <> ?');
    const delivered = db.prepare('SELECT 1 FROM deliveries WHERE account_id = ? LIMIT 1');
    const save = db.prepare('UPDATE accounts SET identity_key = ?, data = ? WHERE id = ?');
    for (const row of db.prepare('SELECT data FROM accounts').all()) {
      const account = read<Account>(row);
      const full = handle(account.platform, account.identity);
      // Approved deliveries keep the exact identity that was approved.
      const keep = delivered.get(account.id) || taken.get(account.workspaceId, account.platform, identityKey(full), account.id);
      const identity = keep ? account.identity : full;
      if (account.name === identity && account.identity === identity) continue;
      save.run(identityKey(identity), JSON.stringify({ ...account, name: identity, identity }), account.id);
    }
  }

  /** Accounts saved before workspaces shared a browser do not say which one they use. */
  function separateSecondAccounts() {
    const sharing = new Set<string>();
    for (const row of db.prepare('SELECT data FROM accounts ORDER BY rowid').all()) {
      const account = read<Account>(row);
      const place = `${account.workspaceId}/${account.platform}`;
      if (account.ownBrowser) continue;
      if (sharing.has(place)) db.prepare('UPDATE accounts SET data = ? WHERE id = ?').run(JSON.stringify({ ...account, ownBrowser: true }), account.id);
      sharing.add(place);
    }
  }

  /** Runs all the changes or none of them. */
  function transaction<T>(run: () => T) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function get<T>(table: EntityTable, key: string) {
    const row = db.prepare(`SELECT data FROM ${table} WHERE id = ?`).get(key);
    return row && read<T>(row);
  }

  function rows<T>(sql: string, ...params: SQLInputValue[]) {
    return db.prepare(sql).all(...params).map(row => read<T>(row));
  }

  function inWorkspace<T>(table: Exclude<EntityTable, 'workspaces'>, workspaceId: string) {
    return rows<T>(`SELECT data FROM ${table} WHERE workspace_id = ? ORDER BY rowid`, workspaceId);
  }

  function requireWorkspace(value: unknown) {
    return get<Workspace>('workspaces', id(value)) ?? fail('Workspace not found.', 404);
  }

  function requireAccount(value: unknown, workspaceId?: string) {
    const account = get<Account>('accounts', id(value));
    if (!account || (workspaceId && account.workspaceId !== workspaceId)) fail('Account not found in this workspace.', 404);
    return account;
  }

  function requireMedia(value: unknown, workspaceId: string, kind: 'video' | 'image') {
    const media = get<Media>('media', id(value));
    if (!media || media.workspaceId !== workspaceId || !media.mime.startsWith(`${kind}/`)) {
      fail(`Choose ${kind === 'video' ? 'a video' : 'an image'} from this workspace's media library.`);
    }
    return media;
  }

  function putWorkspace(workspace: Workspace) {
    db.prepare('INSERT INTO workspaces (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data')
      .run(workspace.id, JSON.stringify(workspace));
    return workspace;
  }

  function saveRecord(table: Exclude<EntityTable, 'workspaces' | 'media'>, value: { id: string }) {
    db.prepare(`UPDATE ${table} SET data = ? WHERE id = ?`).run(JSON.stringify(value), value.id);
  }

  function pastDeliveries(templateId: string) {
    return rows<Delivery>('SELECT data FROM deliveries WHERE template_id = ? ORDER BY revision DESC, rowid DESC', templateId);
  }

  /** Gives the ready templates a new revision when something they use has changed, so an old review cannot approve them. */
  function bumpOpenReviews(workspaceId: string, relevant: (template: Template) => boolean) {
    for (const template of inWorkspace<Template>('templates', workspaceId)) {
      if (template.ready && relevant(template) && !pastDeliveries(template.id).some(job => job.revision === template.revision)) {
        saveRecord('templates', { ...template, revision: template.revision + 1, updatedAt: now() });
      }
    }
  }

  /** Creates a workspace, or changes its name and settings. */
  function updateWorkspace(input: Input, settings: boolean) {
    const existing = settings ? requireWorkspace(input.workspaceId) : input.id === undefined ? undefined : requireWorkspace(input.id);
    const workspace = existing ?? makeWorkspace(randomUUID(), str(input.name, 'Workspace name', 120).trim());
    const beforeTimezone = workspace.timezone;
    const beforeTimes = JSON.stringify(workspace.defaults.times);
    if (input.name !== undefined) workspace.name = str(input.name, 'Workspace name', 120).trim();
    if (input.timezone !== undefined) workspace.timezone = calendarZone(input.timezone);
    if (input.calendarZones !== undefined) workspace.calendarZones = [...new Set(list(input.calendarZones, 'Calendar time zones', 32).map(calendarZone))];
    if (input.defaults !== undefined) {
      const defaults = object(input.defaults, 'Workspace defaults');
      for (const key of ['titlePrefix', 'caption', 'visibility'] as const) {
        if (defaults[key] !== undefined) workspace.defaults[key] = str(defaults[key], key, key === 'caption' ? 15000 : 240, key !== 'visibility');
      }
      const { aiContent, promotion } = sharedAnswers(defaults);
      if (aiContent !== undefined) workspace.defaults.aiContent = aiContent;
      if (promotion !== undefined) workspace.defaults.promotion = promotion;
      if (defaults.hashtags !== undefined) workspace.defaults.hashtags = list(defaults.hashtags, 'Hashtags', 100).map(tag => str(tag, 'Hashtag', 200));
      if (defaults.times !== undefined) {
        const times = object(defaults.times, 'Platform times');
        for (const [name, time] of Object.entries(times)) {
          const platform = option(name, PLATFORMS, 'platform');
          if (time === '' || time === null) delete workspace.defaults.times[platform];
          else workspace.defaults.times[platform] = validTime(time);
        }
      }
    }
    if (beforeTimezone !== workspace.timezone || beforeTimes !== JSON.stringify(workspace.defaults.times)) {
      bumpOpenReviews(workspace.id, template => template.destinations.some(destination => destination.mode === 'schedule' && !destination.scheduledAt));
    }
    return putWorkspace(workspace);
  }

  /** Adds or edits an account. An account with history cannot change to another handle. */
  function saveAccount(input: Input) {
    const workspace = requireWorkspace(input.workspaceId);
    const existing = input.id === undefined ? undefined : requireAccount(input.id, workspace.id);
    const platform = option(input.platform, PLATFORMS, 'platform');
    const identity = handle(platform, str(input.identity, 'Account handle', 240));
    if (identity === '@') fail('Enter the account handle.');
    const key = identityKey(identity);
    const duplicate = db.prepare('SELECT id FROM accounts WHERE workspace_id = ? AND platform = ? AND identity_key = ?').get(workspace.id, platform, key);
    if (duplicate && duplicate.id !== existing?.id) fail('This platform identity is already connected to the workspace.', 409);
    const identityChanged = existing && (platform !== existing.platform || identity !== existing.identity);
    if (identityChanged && (db.prepare('SELECT 1 FROM deliveries WHERE account_id = ? LIMIT 1').get(existing.id) ||
      db.prepare('SELECT 1 FROM snapshots WHERE account_id = ? LIMIT 1').get(existing.id))) {
      fail('This account has delivery or analytics history. Add a new account for a different identity.', 409);
    }
    const samePlatform = platform === existing?.platform;
    const login = input.login === undefined ? (samePlatform ? existing.login : undefined)
      : input.login === '' ? undefined : option(input.login, LOGINS[platform], 'way to sign in');
    const ownBrowser = samePlatform ? existing.ownBrowser : rows<Account>('SELECT data FROM accounts')
      .some(other => other.workspaceId === workspace.id && other.platform === platform && !other.ownBrowser && other.id !== existing?.id);
    const account: Account = {
      id: existing?.id ?? randomUUID(), workspaceId: workspace.id, platform, name: identity, identity,
      sessionStatus: identityChanged ? 'unknown' : existing?.sessionStatus ?? 'unknown',
      lastSynced: identityChanged ? null : existing?.lastSynced ?? null,
      ...(samePlatform && existing.profile ? { profile: existing.profile } : {}),
      ...(login ? { login } : {}), ...(ownBrowser ? { ownBrowser } : {}),
    };
    db.prepare(`INSERT INTO accounts (id, workspace_id, platform, identity_key, data) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET platform = excluded.platform, identity_key = excluded.identity_key, data = excluded.data`)
      .run(account.id, workspace.id, platform, key, JSON.stringify(account));
    if (identityChanged) {
      bumpOpenReviews(workspace.id, template => template.destinations.some(destination => destination.accountId === account.id));
    }
    return account;
  }

  /** Saves the answers that are reused for every post of an account. */
  function saveProfile(input: Input) {
    const account = requireAccount(input.accountId);
    const before = accountProfile(account);
    const profile = {
      country: input.country === undefined ? before.country : str(input.country, 'Country', 120, true).trim(),
      language: input.language === undefined ? before.language : str(input.language, 'Language', 120, true).trim(),
      notes: input.notes === undefined ? before.notes : str(input.notes, 'Writing notes', 2000, true).trim(),
      settings: input.settings === undefined ? before.settings
        : answered({ ...before.settings, ...platformSettings(input.settings, account.platform, true) }),
    };
    const updated: Account = { ...account, profile };
    saveRecord('accounts', updated);
    if (JSON.stringify({ ...before, notes: '' }) !== JSON.stringify({ ...profile, notes: '' })) {
      bumpOpenReviews(account.workspaceId, template => template.destinations.some(destination => destination.accountId === account.id));
    }
    return updated;
  }

  function addMedia(input: Input) {
    const workspace = requireWorkspace(input.workspaceId);
    const filename = basename(str(input.filename, 'File name', 400)).trim();
    if (!filename || filename === '.' || filename === '..') fail('Choose a file with a valid name.');
    const mime = str(input.mime, 'Media type', 100).toLowerCase();
    if (!/^(video|image)\/[a-z0-9.+-]+$/.test(mime)) fail('Choose a video or image file.');
    const media: Media = { id: id(input.id), workspaceId: workspace.id, filename, mime, size: integer(input.size, 'Media size', 1), createdAt: now() };
    if (get<Media>('media', media.id)) fail('This media record already exists.', 409);
    db.prepare('INSERT INTO media (id, workspace_id, data) VALUES (?, ?, ?)').run(media.id, workspace.id, JSON.stringify(media));
    return media;
  }

  /** Checks the post fields that a template or a platform card may set. */
  function postFields(input: Input, workspaceId: string): Partial<PostFields> {
    const fields: Partial<PostFields> = {};
    if (input.title !== undefined) fields.title = str(input.title, 'Title', 500, true);
    if (input.caption !== undefined) fields.caption = str(input.caption, 'Caption', 15000, true);
    if (input.visibility !== undefined) fields.visibility = str(input.visibility, 'Visibility', 80);
    if (input.tags !== undefined) fields.tags = list(input.tags, 'Keyword tags', 100).map(value => str(value, 'Keyword tag', 250));
    if (input.hashtags !== undefined) fields.hashtags = list(input.hashtags, 'Hashtags', 100).map(value => str(value, 'Hashtag', 200));
    if (input.coverSeconds !== undefined) {
      const seconds = input.coverSeconds;
      if (seconds !== null && (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0)) fail('Choose a valid cover timestamp.');
      fields.coverSeconds = seconds;
    }
    if (input.coverMediaId !== undefined) {
      fields.coverMediaId = input.coverMediaId === null ? null : requireMedia(input.coverMediaId, workspaceId, 'image').id;
    }
    return fields;
  }

  /** Checks the platform cards of a template. */
  function destinationList(value: unknown, workspaceId: string) {
    const selected = new Set<string>();
    return list(value, 'Destinations', 100).map(entry => {
      const input = object(entry, 'Destination');
      const { id: accountId, platform } = requireAccount(input.accountId, workspaceId);
      if (selected.has(accountId)) fail('Choose each destination account once.');
      selected.add(accountId);
      const mode = option(input.mode, ['schedule', 'now'] as const, 'publishing mode');
      const destination: Destination = { accountId, mode, ...postFields(input, workspaceId) };
      if (input.scheduledAt !== undefined) {
        destination.scheduledAt = input.scheduledAt === null ? null : utcTime(input.scheduledAt, 'Publish time');
      }
      if (input.settings !== undefined) destination.settings = answered(platformSettings(input.settings, platform, false));
      return destination;
    });
  }

  /** Saves a template as a new revision. Approvals that were not sent yet are cancelled. */
  function saveTemplate(input: Input) {
    const workspace = requireWorkspace(input.workspaceId);
    const media = requireMedia(input.mediaId, workspace.id, 'video');
    const existing = input.id === undefined ? undefined : get<Template>('templates', id(input.id));
    if (input.id !== undefined && (!existing || existing.workspaceId !== workspace.id)) fail('Template not found in this workspace.', 404);
    if (existing && input.revision !== existing.revision) fail('This template changed in another window. Reload the latest revision.', 409);
    const approved = existing ? pastDeliveries(existing.id) : [];
    if (approved.some(job => job.status === 'running')) fail('A delivery is in progress. Wait for its result before editing this template.', 409);
    const template: Template = {
      id: existing?.id ?? randomUUID(), workspaceId: workspace.id, mediaId: media.id,
      revision: (existing?.revision ?? 0) + 1,
      ready: input.ready === undefined ? existing?.ready ?? false : flag(input.ready, 'Ready'),
      publishDate: input.publishDate === undefined
        ? existing?.publishDate ?? Temporal.Now.plainDateISO(workspace.timezone).toString()
        : input.publishDate === '' ? '' : publishDate(str(input.publishDate, 'Publish date', 10)),
      title: existing?.title ?? `${workspace.defaults.titlePrefix}${basename(media.filename, extname(media.filename))}`,
      caption: existing?.caption ?? workspace.defaults.caption,
      tags: existing?.tags ?? [], hashtags: existing?.hashtags ?? workspace.defaults.hashtags,
      visibility: existing?.visibility ?? workspace.defaults.visibility,
      coverSeconds: existing?.coverSeconds ?? null, coverMediaId: existing?.coverMediaId ?? null,
      location: existing?.location ?? '',
      aiContent: (existing ? existing.aiContent : workspace.defaults.aiContent) ?? '',
      promotion: (existing ? existing.promotion : workspace.defaults.promotion) ?? '',
      ...postFields(input, workspace.id), ...sharedAnswers(input),
      destinations: input.destinations === undefined ? existing?.destinations ?? [] : destinationList(input.destinations, workspace.id),
      updatedAt: now(),
    };
    db.prepare(`INSERT INTO templates (id, workspace_id, media_id, data) VALUES (?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET media_id = excluded.media_id, data = excluded.data`)
      .run(template.id, workspace.id, media.id, JSON.stringify(template));
    for (const job of approved) {
      if (job.status === 'queued' || (job.status === 'needs_attention' && !job.uncertain)) {
        saveRecord('deliveries', { ...job, status: 'superseded', issue: 'The template changed after approval.' });
      }
    }
    return template;
  }

  /** Makes one template per selected video from the workspace defaults. */
  function saveTemplateBatch(input: Input) {
    const workspace = requireWorkspace(input.workspaceId);
    const mediaIds = [...new Set(list(input.mediaIds, 'Videos', 500).map(id))];
    const accountIds = [...new Set(list(input.accountIds ?? [], 'Destinations', 100).map(id))];
    if (!mediaIds.length) fail('Choose at least one video.');
    const destinations = accountIds.map(accountId => ({ accountId, mode: 'schedule' }));
    return mediaIds.map(mediaId => saveTemplate({
      workspaceId: workspace.id, mediaId, publishDate: input.publishDate, ready: input.ready, destinations,
    }));
  }

  /** The final post for one account, with its publish time in UTC. */
  function resolvePost(workspace: Workspace, template: Template, destination: Destination) {
    const account = requireAccount(destination.accountId, workspace.id);
    let scheduledAt = destination.mode === 'now' ? null : destination.scheduledAt ?? null;
    if (destination.mode === 'schedule' && scheduledAt === null) {
      const time = workspace.defaults.times[account.platform];
      if (!time || !template.publishDate) fail(`Choose a publish date and time for ${account.name}.`);
      scheduledAt = localTimeToUtc(template.publishDate, time, workspace.timezone);
    }
    const approved: ApprovedPost = {
      mediaId: template.mediaId, mode: destination.mode, scheduledAt, ...resolveFields(account, template, destination),
    };
    if (!approved.title.trim()) fail(`Enter a title for ${account.name}.`);
    return approved;
  }

  /** Builds one row of the Review page: what will be posted, what changed, and what blocks approval. */
  function reviewItem(workspace: Workspace, template: Template, history: Delivery[], deliveries: DeliveryIndex): ReviewItem {
    const review: ReviewItem = { template, destinations: [], error: null, needsSetup: false };
    let setupError: string | undefined;
    if (history.some(job => job.revision === template.revision)) return review;
    if (!template.destinations.length) review.error = 'Choose at least one destination.';
    for (const destination of template.destinations) {
      const prior = history.filter(job => job.accountId === destination.accountId);
      if (prior.some(job => job.status === 'scheduled' || job.status === 'published')) continue;
      try {
        const current = resolvePost(workspace, template, destination);
        if (prior.some(job => job.uncertain || job.status === 'running')) {
          review.error ??= `Verify the uncertain delivery for ${current.accountName} in Studio before approving it again.`;
        }
        const duplicate = deliveries.get(deliveryKey(current.mediaId, destination.accountId))?.some(job =>
          job.templateId !== template.id && (job.uncertain || job.status === 'running' ||
            (current.scheduledAt === job.approved.scheduledAt && (current.scheduledAt !== null ||
              job.status === 'queued' || job.status === 'needs_attention'))),
        );
        if (duplicate) review.error ??= `This video is already queued, submitted, or awaiting verification for ${current.accountName}. Check Planner or choose a different publish time.`;
        const checks = checkPost(current);
        if (checks.errors.length) setupError ??= `${current.accountName}: ${checks.errors[0]}`;
        review.destinations.push({ accountId: destination.accountId, current, previous: prior[0]?.approved ?? null, checks });
      } catch (error) {
        review.error ??= (error as Error).message;
      }
    }
    if (!review.error && setupError) {
      review.error = setupError;
      review.needsSetup = true;
    }
    return review;
  }

  /** Turns reviewed templates into deliveries. The approved post is copied, so later edits cannot change it. */
  function approveTemplates(input: Input) {
    const workspace = requireWorkspace(input.workspaceId);
    const selected = new Set<string>();
    const deliveries = indexDeliveries(inWorkspace<Delivery>('deliveries', workspace.id));
    const entries = list(input.templates, 'Templates to approve', 500);
    if (!entries.length) fail('Choose at least one ready template.');
    return entries.flatMap(entry => {
      const selection = object(entry, 'Selected template');
      const template = get<Template>('templates', id(selection.id));
      if (!template || template.workspaceId !== workspace.id) fail('Template not found in this workspace.', 404);
      if (template.revision !== selection.revision) fail('This review changed in another window. Reload and review the latest revision.', 409);
      if (!template.ready) fail('Mark the template ready before approving it.', 409);
      if (selected.has(template.id)) fail('Choose each template once.');
      selected.add(template.id);
      const history = pastDeliveries(template.id);
      const existing = history.filter(job => job.revision === template.revision);
      if (existing.length) return existing.reverse();
      const review = reviewItem(workspace, template, history, deliveries);
      if (review.error) fail(review.error, 409);
      return review.destinations.map(({ accountId, current }) => {
        const job: Delivery = {
          id: randomUUID(), workspaceId: workspace.id, templateId: template.id, accountId,
          revision: template.revision, status: 'queued', approved: current,
          createdAt: now(), confirmedAt: null, platformUrl: null, issue: null, uncertain: false,
        };
        db.prepare('INSERT INTO deliveries (id, workspace_id, template_id, account_id, revision, data) VALUES (?, ?, ?, ?, ?, ?)')
          .run(job.id, workspace.id, template.id, accountId, job.revision, JSON.stringify(job));
        addToIndex(deliveries, job);
        return job;
      });
    });
  }

  /** Moves a delivery to its next status. An uncertain one must be checked in Studio before a retry. */
  function updateDelivery(input: Input) {
    const job = get<Delivery>('deliveries', id(input.deliveryId));
    if (!job) fail('Delivery not found.', 404);
    if (input.expectedStatus !== undefined && input.expectedStatus !== job.status) fail('The delivery status changed.', 409);
    const status = option(input.status, DELIVERY_TRANSITIONS[job.status], 'delivery status transition');
    const confirmed = status === 'scheduled' || status === 'published';
    const reconciled = input.reconciled === true;
    if (job.uncertain && !confirmed && !reconciled && (status === 'queued' || input.uncertain === false)) {
      fail('Verify the uncertain delivery in Studio before retrying.', 409);
    }
    const requestedUncertainty = input.uncertain === undefined ? job.uncertain : flag(input.uncertain, 'Uncertain');
    const confirmedAt = input.confirmedAt === undefined || input.confirmedAt === null ? job.confirmedAt : utcTime(input.confirmedAt, 'Confirmed time');
    if (confirmed && !confirmedAt) fail('Record the platform-confirmed time before changing the status.');
    if (!confirmed && input.confirmedAt != null) fail('The selected status cannot have a confirmed time.');
    const updated: Delivery = {
      ...job, status, confirmedAt,
      uncertain: confirmed || status === 'queued' ? false : requestedUncertainty,
      platformUrl: input.platformUrl === undefined ? job.platformUrl : validUrl(input.platformUrl),
      issue: input.issue === undefined ? (confirmed || status === 'queued' ? null : job.issue) : input.issue === null ? null : str(input.issue, 'Issue', 2400),
    };
    saveRecord('deliveries', updated);
    return updated;
  }

  /** Saves numbers read from Studio. The same video and time is saved once. */
  function addAnalytics(input: Input) {
    const account = requireAccount(input.accountId);
    const values = list(input.snapshots, 'Analytics snapshots', 10000);
    const snapshots = values.map(value => {
      const data = object(value, 'Analytics snapshot');
      const numbers = object(data.metrics, 'Metrics');
      const metrics: Metrics = {};
      for (const key of METRICS) {
        const metric = numbers[key];
        if (metric == null) continue;
        if (typeof metric !== 'number' || !Number.isFinite(metric) || metric < 0 || (key !== 'watchMinutes' && !Number.isSafeInteger(metric))) {
          fail(`Invalid ${key} metric.`);
        }
        metrics[key] = metric;
      }
      const snapshot: Snapshot = {
        id: randomUUID(), workspaceId: account.workspaceId, accountId: account.id,
        videoId: str(data.videoId, 'Platform video ID', 500), title: str(data.title, 'Video title', 1500),
        capturedAt: utcTime(data.capturedAt, 'Capture time'),
        publishedAt: data.publishedAt == null ? null : utcTime(data.publishedAt, 'Published time'), metrics,
      };
      if (snapshot.publishedAt && snapshot.publishedAt > snapshot.capturedAt) fail('Published time cannot follow capture time.');
      const insertion = db.prepare(`INSERT INTO snapshots (id, workspace_id, account_id, video_id, captured_at, data) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (account_id, video_id, captured_at) DO NOTHING`)
        .run(snapshot.id, account.workspaceId, account.id, snapshot.videoId, snapshot.capturedAt, JSON.stringify(snapshot));
      if (!account.lastSynced || account.lastSynced < snapshot.capturedAt) account.lastSynced = snapshot.capturedAt;
      if (!insertion.changes) {
        const row = db.prepare('SELECT data FROM snapshots WHERE account_id = ? AND video_id = ? AND captured_at = ?')
          .get(account.id, snapshot.videoId, snapshot.capturedAt);
        return read<Snapshot>(row!);
      }
      return snapshot;
    });
    if (snapshots.length) saveRecord('accounts', account);
    return snapshots;
  }

  /** Deletes an item when nothing else needs it. Returns the files that the server must delete. */
  function removeItem(action: string, input: Input) {
    const workspace = requireWorkspace(input.workspaceId);
    const target = action === 'workspace.delete' ? workspace.id : id(input.id);
    const removedMedia: string[] = [];
    const removedDeliveries: string[] = [];
    const jobs = inWorkspace<Delivery>('deliveries', workspace.id);
    const templates = inWorkspace<Template>('templates', workspace.id);
    const unresolved = (job: Delivery) => job.status === 'running' || job.uncertain;
    const confirmed = (job: Delivery) => job.status === 'scheduled' || job.status === 'published';
    if (action === 'workspace.delete') {
      if (!db.prepare('SELECT 1 FROM workspaces WHERE id != ? LIMIT 1').get(target)) fail('Create another workspace before deleting the last workspace.', 409);
      if (jobs.some(unresolved)) fail('Verify the in-progress or uncertain deliveries in Studio before deleting this workspace.', 409);
      removedMedia.push(...inWorkspace<Media>('media', target).map(item => item.id));
      removedDeliveries.push(...jobs.map(job => job.id));
      // The foreign keys on existing databases require child rows to be removed first.
      for (const table of ['snapshots', 'deliveries', 'templates', 'media', 'accounts']) {
        db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).run(target);
      }
      db.prepare('DELETE FROM workspaces WHERE id = ?').run(target);
    } else if (action === 'account.delete') {
      requireAccount(target, workspace.id);
      if (templates.some(template => template.destinations.some(item => item.accountId === target)) ||
          jobs.some(job => job.accountId === target && job.status !== 'superseded')) {
        fail('This account is used in a template or Planner. Remove the destination from the template and resolve its deliveries first.', 409);
      }
      removedDeliveries.push(...jobs.filter(job => job.accountId === target).map(job => job.id));
      db.prepare('DELETE FROM deliveries WHERE account_id = ?').run(target);
      db.prepare('DELETE FROM snapshots WHERE account_id = ?').run(target);
      db.prepare('DELETE FROM accounts WHERE id = ?').run(target);
    } else if (action === 'template.delete') {
      if (!templates.some(template => template.id === target)) fail('Template not found in this workspace.', 404);
      const related = jobs.filter(job => job.templateId === target);
      if (related.some(job => unresolved(job) || confirmed(job))) fail('This template has a confirmed or unresolved delivery in Planner.', 409);
      removedDeliveries.push(...related.map(job => job.id));
      db.prepare('DELETE FROM deliveries WHERE template_id = ?').run(target);
      db.prepare('DELETE FROM templates WHERE id = ?').run(target);
    } else if (action === 'media.delete') {
      const asset = get<Media>('media', target);
      if (asset?.workspaceId !== workspace.id) fail('Media not found in this workspace.', 404);
      if (templates.some(template => template.mediaId === target || template.coverMediaId === target ||
          template.destinations.some(item => item.coverMediaId === target)) ||
          jobs.some(job => job.approved.mediaId === target || job.approved.coverMediaId === target)) {
        fail('This file is used in a template or delivery. Remove that reference first.', 409);
      }
      db.prepare('DELETE FROM media WHERE id = ?').run(target);
      removedMedia.push(target);
    } else if (action === 'delivery.cancel') {
      const job = jobs.find(item => item.id === target);
      if (!job) fail('Delivery not found in this workspace.', 404);
      if (unresolved(job) || !['queued', 'needs_attention'].includes(job.status)) fail('Only unsubmitted deliveries can be removed from Planner.', 409);
      saveRecord('deliveries', { ...job, status: 'superseded', issue: 'Removed from Planner.' });
      removedDeliveries.push(target);
    } else {
      const snapshot = db.prepare('SELECT account_id FROM snapshots WHERE id = ? AND workspace_id = ?').get(target, workspace.id);
      if (!snapshot) fail('Analytics snapshot not found in this workspace.', 404);
      const account = requireAccount(snapshot.account_id, workspace.id);
      db.prepare('DELETE FROM snapshots WHERE id = ?').run(target);
      const latest = db.prepare('SELECT MAX(captured_at) AS last FROM snapshots WHERE account_id = ?').get(account.id);
      saveRecord('accounts', { ...account, lastSynced: latest?.last ?? null });
    }
    return { removedMedia, removedDeliveries };
  }

  /** Every change goes through here, inside one transaction. */
  function mutate(action: string, input: Input) {
    try {
      return transaction(() => {
        object(input);
        switch (action) {
          case 'workspace.delete': case 'account.delete': case 'template.delete': case 'media.delete':
          case 'delivery.cancel': case 'analytics.delete': return removeItem(action, input);
          case 'workspace.save': return updateWorkspace(input, false);
          case 'workspace.settings': return updateWorkspace(input, true);
          case 'account.save': return saveAccount(input);
          case 'account.profile': return saveProfile(input);
          case 'account.session': {
            const account = requireAccount(input.accountId);
            account.sessionStatus = option(input.sessionStatus, SESSION_STATES, 'session status');
            saveRecord('accounts', account);
            return account;
          }
          case 'media.add': return addMedia(input);
          case 'template.save': return saveTemplate(input);
          case 'template.batch': return saveTemplateBatch(input);
          case 'review.approve': return approveTemplates(input);
          case 'delivery.update': return updateDelivery(input);
          case 'analytics.add': return addAnalytics(input);
          default: return fail('Unknown action.', 404);
        }
      });
    } catch (error) {
      if (error instanceof Error && !('statusCode' in error) && !('code' in error)) {
        throw Object.assign(error, { statusCode: 400 });
      }
      throw error;
    }
  }

  /** Everything the pages need for one workspace. */
  function state(workspaceId?: string): WorkspaceState {
    const allWorkspaces = rows<Workspace>('SELECT data FROM workspaces ORDER BY rowid');
    const workspace = workspaceId === undefined ? allWorkspaces[0] : requireWorkspace(workspaceId);
    const calendarAccounts = rows<Account>('SELECT data FROM accounts ORDER BY rowid');
    const allDeliveries = rows<Delivery>('SELECT data FROM deliveries ORDER BY revision DESC, rowid DESC');
    const deliveries = indexDeliveries(allDeliveries);
    const allTemplates = rows<Template>('SELECT data FROM templates ORDER BY rowid DESC');
    const history = new Map<string, Delivery[]>();
    for (const job of allDeliveries) {
      const group = history.get(job.templateId) ?? [];
      group.push(job);
      history.set(job.templateId, group);
    }
    const workspaceById = new Map(allWorkspaces.map(item => [item.id, item]));
    const reviews: ReviewItem[] = [];
    const calendar = allDeliveries.filter(job => job.status !== 'superseded');
    for (const template of allTemplates) {
      const prior = history.get(template.id) ?? [];
      const review = reviewItem(workspaceById.get(template.workspaceId)!, template, prior, deliveries);
      if (template.ready && template.workspaceId === workspace.id && (review.error || review.destinations.length)) reviews.push(review);
      if (review.error && !review.needsSetup) continue;
      for (const { accountId, current } of review.destinations) {
        if (!current.scheduledAt || prior.some(job => job.accountId === accountId && job.uncertain)) continue;
        // Show posts that are not approved yet in the calendar as planned.
        calendar.push({
          id: `planned:${template.id}:${accountId}`, workspaceId: template.workspaceId, templateId: template.id,
          revision: template.revision, accountId, approved: current, createdAt: template.updatedAt,
          status: 'queued', confirmedAt: null, uncertain: false, platformUrl: null, issue: null,
        });
      }
    }
    return {
      workspace,
      workspaces: allWorkspaces.map(item => ({ id: item.id, name: item.name, accountCount: calendarAccounts.filter(account => account.workspaceId === item.id).length })),
      accounts: calendarAccounts.filter(account => account.workspaceId === workspace.id),
      media: inWorkspace<Media>('media', workspace.id).reverse(),
      templates: allTemplates.filter(template => template.workspaceId === workspace.id),
      reviews, deliveries: allDeliveries.filter(job => job.workspaceId === workspace.id),
      calendar, calendarAccounts,
      snapshots: rows<Snapshot>('SELECT data FROM snapshots WHERE workspace_id = ? ORDER BY captured_at, rowid', workspace.id),
    };
  }

  return {
    db, directory, state, mutate, close: () => db.close(),
    getMedia: (id: string) => get<Media>('media', id),
    getAccount: (id: string) => get<Account>('accounts', id),
    getDelivery: (id: string) => get<Delivery>('deliveries', id),
    getWorkspace: (id: string) => get<Workspace>('workspaces', id),
  };
}

export type Store = ReturnType<typeof createStore>;
