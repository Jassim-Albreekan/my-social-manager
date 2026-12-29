// Takes an approved delivery to the platform's upload page and records the result.
import { constants, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { MAIN_LOGINS, accountLogin, handle, postText, signInUrl, studioChecklist } from '../public/platform-rules.js';
import { mediaPath } from './backup.ts';
import type { Account, Delivery, Metrics, Platform } from './contracts.ts';
import type { SignIns } from './sign-in.ts';
import type { createStore } from './store.ts';

type Store = ReturnType<typeof createStore>;
type Input = Record<string, unknown>;
type SnapshotInput = { videoId: string; title: string; capturedAt: string; publishedAt: string | null; metrics: Metrics };
type BrowserTarget = 'connect' | 'publish' | 'analytics';

export type PlatformReceipt = {
  identity: string;
  status: 'scheduled' | 'published';
  confirmedAt: string;
  platformUrl?: string | null;
  tagsVerified?: boolean;
};

/** Everything needed to publish one approved post. */
type Dispatch = {
  delivery: Delivery;
  account: Account;
  videoPath: string;
  coverPath: string | null;
  packagePath: string;
  studioUrl: string;
  instructions: string[];
};

/** A platform that SMM could post to by itself. None exists yet, so the owner finishes each post in Studio. */
export interface PublishingAdapter {
  checkIdentity(account: Account): Promise<string | null>;
  submit(dispatch: Dispatch): Promise<PlatformReceipt | null>;
  reconcile(delivery: Delivery, account: Account): Promise<PlatformReceipt | 'not_found' | null>;
  readAnalytics?(account: Account): Promise<SnapshotInput[]>;
}

type RunnerOptions = {
  scratchDir: string;
  browser: Pick<SignIns, 'open' | 'check' | 'hasWindow'>;
  adapters?: Partial<Record<Platform, PublishingAdapter>>;
};

const studios: Record<Platform, Record<Exclude<BrowserTarget, 'connect'>, string>> = {
  TikTok: {
    publish: 'https://www.tiktok.com/tiktokstudio/upload',
    analytics: 'https://www.tiktok.com/tiktokstudio',
  },
  YouTube: {
    publish: 'https://studio.youtube.com/',
    analytics: 'https://studio.youtube.com/',
  },
  Instagram: {
    publish: 'https://business.facebook.com/',
    analytics: 'https://business.facebook.com/',
  },
  Facebook: {
    publish: 'https://business.facebook.com/',
    analytics: 'https://business.facebook.com/',
  },
  X: {
    publish: 'https://x.com/compose/post',
    analytics: 'https://studio.x.com/',
  },
};

/** Sites that a post link may point to. */
const receiptHosts: Record<Platform, string[]> = {
  TikTok: ['www.tiktok.com', 'tiktok.com', 'vm.tiktok.com'],
  YouTube: ['www.youtube.com', 'youtube.com', 'youtu.be', 'studio.youtube.com'],
  Instagram: ['www.instagram.com', 'instagram.com', 'business.facebook.com'],
  Facebook: ['www.facebook.com', 'facebook.com', 'fb.watch', 'business.facebook.com'],
  X: ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'studio.x.com'],
};

function reject(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode });
}

function requiredText(value: unknown, label: string, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) reject(`Enter ${label}.`);
  return value.trim();
}

function receiptUrl(value: unknown, platform: Platform) {
  if (value === undefined || value === null || value === '') return null;
  try {
    const url = new URL(requiredText(value, 'an official post or Studio link', 2000));
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && receiptHosts[platform].includes(url.hostname)) {
      return url.href;
    }
  } catch {
    // Present the same validation error for invalid URLs and unsupported hosts.
  }
  return reject('Enter an HTTPS link on the approved platform.');
}

function officialStudio(account: Account, target: BrowserTarget) {
  const home = signInUrl(account);
  if (target === 'connect') return home;
  if (home.includes('/channel/')) return target === 'analytics' ? `${home}analytics/` : home;
  return studios[account.platform][target];
}

/** Stops when the account is no longer the one that was approved. */
function approvedAccount(store: Store, job: Delivery) {
  const account = store.getAccount(job.accountId);
  if (!account || account.workspaceId !== job.workspaceId || account.platform !== job.approved.platform ||
      account.identity !== job.approved.identity) reject('The account no longer matches the approval. Review the destination again.', 409);
  return account;
}

/** Stops when Studio shows a different account. */
function exactIdentity(account: Account, identity: unknown) {
  if (typeof identity !== 'string' || (identity.trim() !== account.identity && handle(account.platform, identity) !== account.identity)) {
    reject(`Verify the exact account in Studio: ${account.identity}`, 409);
  }
}

function update(store: Store, job: Delivery, status: Delivery['status'], data: Input = {}) {
  return store.mutate('delivery.update', { deliveryId: job.id, expectedStatus: job.status, status, ...data }) as Delivery;
}

/** Records what Studio showed, after comparing it with the approved post. */
function acceptReceipt(store: Store, job: Delivery, account: Account, value: Input) {
  exactIdentity(account, value.identity);
  if (value.status !== 'scheduled' && value.status !== 'published') reject('Choose the confirmed status shown in Studio.');
  if (value.status === 'scheduled' && job.approved.mode !== 'schedule') reject('This delivery was approved to publish immediately.', 409);
  const rawTime = requiredText(value.confirmedAt, 'the time shown in Studio');
  // A full date and time with its offset, such as 2026-01-31T19:30:00+03:00.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime) || !Number.isFinite(Date.parse(rawTime))) {
    reject('Enter the platform-confirmed date, time, and timezone.');
  }
  const confirmedAt = new Date(rawTime).toISOString();
  if (value.status === 'scheduled' && confirmedAt !== job.approved.scheduledAt) {
    reject('Studio shows a different schedule. Reconcile it in Studio before confirming the approved time.', 409);
  }
  if (value.status === 'published' && job.approved.scheduledAt && confirmedAt < job.approved.scheduledAt) {
    reject('The displayed publication precedes the approved schedule. Check the date and timezone in Studio.', 409);
  }
  if (account.platform === 'YouTube' && job.approved.tags.length > 0 && value.tagsVerified !== true) {
    reject('Check that Studio saved the approved YouTube tags before recording the delivery.');
  }
  const platformUrl = receiptUrl(value.platformUrl, account.platform);
  if (job.status === 'scheduled' || job.status === 'published') {
    if (job.status === value.status && job.confirmedAt === confirmedAt && (!platformUrl || platformUrl === job.platformUrl)) return job;
    if (job.status === 'published' || value.status === 'scheduled') reject('This delivery already has a different confirmation.', 409);
  } else if (job.status !== 'running' && (job.status !== 'needs_attention' || !job.uncertain)) {
    reject('Prepare the approved delivery before recording a Studio confirmation.', 409);
  }
  return update(store, job, value.status, { confirmedAt, platformUrl: platformUrl ?? job.platformUrl });
}

/** Copies the approved file into the folder of this delivery. */
async function stageAsset(store: Store, job: Delivery, directory: string, id: string, kind: 'video' | 'cover') {
  const asset = store.getMedia(id);
  if (!asset || asset.workspaceId !== job.workspaceId || !(asset.mime.startsWith(kind === 'video' ? 'video/' : 'image/'))) {
    reject(`The approved ${kind} is unavailable. Check the media library.`, 409);
  }
  const extension = extname(asset.filename).toLowerCase();
  if (!/^\.[a-z0-9]{1,8}$/.test(extension)) reject(`The approved ${kind} has an unsupported filename extension.`, 409);
  const source = mediaPath(store.directory, asset.id);
  const target = join(directory, `${kind}${extension}`);
  if ((await stat(source)).size !== asset.size) reject(`The approved ${kind} is incomplete.`, 409);
  // FICLONE copies instantly where the disk supports it, and normally elsewhere.
  await copyFile(source, target, constants.COPYFILE_FICLONE);
  return target;
}

/** Runs one action at a time for each account. */
export function createRunner(getStore: () => Store, { scratchDir, browser, adapters = {} }: RunnerOptions) {
  const activeAccounts = new Set<string>();
  let closed = false;

  function open(account: Account, target: BrowserTarget, window = false) {
    return browser.open(account, officialStudio(account, target), { window });
  }

  /** Google and Facebook may refuse a browser inside SMM, so a main login always opens in a window. */
  function openMainLogin(account: Account, login: unknown) {
    const url = Object.entries(MAIN_LOGINS).find(([name]) => name === login && name === accountLogin(account))?.[1];
    if (!url) reject(`${account.identity} does not sign in with ${requiredText(login, 'a main login', 40)}.`, 409);
    return browser.open(account, url, { window: true });
  }

  /** Checks the sign-in, puts the approved files and text in one folder, and opens the upload page. */
  async function prepare(store: Store, job: Delivery, account: Account, adapter?: PublishingAdapter) {
    if (job.status !== 'queued' || job.uncertain) reject('This delivery is no longer ready to prepare. Check its status and verify Studio before retrying.', 409);
    let running = update(store, job, 'running', { issue: null, uncertain: false });
    try {
      if (job.approved.mode === 'schedule' && (!job.approved.scheduledAt || Date.parse(job.approved.scheduledAt) <= Date.now())) {
        reject('The approved schedule is in the past. Choose a new time and approve it before submitting.', 409);
      }
      if (adapter) {
        const identity = await adapter.checkIdentity(account);
        store.mutate('account.session', { accountId: account.id, sessionStatus: identity === account.identity ? 'signed_in' : 'sign_in_needed' });
        exactIdentity(account, identity);
      } else {
        if (!browser.hasWindow(account)) await browser.check(account);
        if (store.getAccount(account.id)?.sessionStatus !== 'signed_in') {
          reject(`Sign in as ${account.identity} from Workspaces before preparing this delivery.`, 409);
        }
      }
      const directory = join(scratchDir, 'dispatch', job.id);
      await mkdir(directory, { recursive: true });
      const videoPath = await stageAsset(store, job, directory, job.approved.mediaId, 'video');
      const coverPath = job.approved.coverMediaId === null ? null : await stageAsset(store, job, directory, job.approved.coverMediaId, 'cover');
      const instructions = [
        `Check that Studio shows ${account.identity} before entering the approved fields.`,
        `Select ${job.approved.mode === 'schedule' ? 'Schedule at the approved time' : 'Publish now'} in Studio only after verifying the fields and account.`,
        'Return to SMM and record the status and exact time shown in Studio.',
      ];
      if (job.approved.coverSeconds !== null) instructions.splice(1, 0, `Select the approved cover frame at ${job.approved.coverSeconds} seconds and verify the preview.`);
      if (account.platform === 'YouTube' && job.approved.tags.length > 0) instructions.splice(1, 0, 'Compare the saved Studio tags with the approved tags. Preserve other advanced settings.');
      const packagePath = join(directory, 'approved-post.json');
      const dispatch: Dispatch = { delivery: running, account, videoPath, coverPath, packagePath, studioUrl: officialStudio(account, 'publish'), instructions };
      await writeFile(packagePath, JSON.stringify({
        deliveryId: job.id, approved: job.approved, text: postText(job.approved), checklist: studioChecklist(job.approved), videoPath, coverPath, instructions,
      }, null, 2), 'utf8');
      if (!adapter) {
        const shown = await open(account, 'publish');
        running = update(store, running, 'running', { uncertain: true, issue: 'Waiting for verification in Studio.' });
        return { mode: 'assisted', shown, ...dispatch, delivery: running, approved: running.approved,
          message: `Studio opened for ${account.identity}. Check the account, apply the approved post, then record the result.` };
      }
      // From here the post may be live even if SMM stops, so it stays uncertain until it is confirmed.
      running = update(store, running, 'running', { uncertain: true });
      const receipt = await adapter.submit({ ...dispatch, delivery: running });
      if (!receipt) reject('Studio has not confirmed this delivery. Verify it before retrying.', 409);
      return { mode: 'automatic', delivery: acceptReceipt(store, running, account, receipt), approved: running.approved, packagePath };
    } catch (error) {
      const issue = error instanceof Error ? error.message : 'SMM could not prepare this delivery.';
      update(store, running, 'needs_attention', { issue, uncertain: running.uncertain });
      throw error;
    }
  }

  /** Entry point for every runner action. */
  async function execute(input: Input) {
    if (closed) reject('The local runner is closed.', 503);
    const action = input.action;
    if (!['connect', 'check', 'prepare', 'verify', 'confirm', 'refresh', 'retry', 'details'].includes(String(action))) reject('Unknown runner action.', 404);
    const store = getStore();
    const requestedJob = input.deliveryId ?? input.jobId;
    const job = requestedJob === undefined ? undefined : store.getDelivery(requiredText(requestedJob, 'a delivery'));
    if (requestedJob !== undefined && !job) reject('Delivery not found.', 404);
    const account = job ? approvedAccount(store, job) : store.getAccount(requiredText(input.accountId, 'an account'));
    if (!account) reject('Account not found.', 404);
    if (activeAccounts.has(account.id)) reject('Wait for the active operation on this account.', 409);
    activeAccounts.add(account.id);
    const adapter = adapters[account.platform];
    try {
      if (action === 'connect' && !job) {
        const shown = input.login === undefined ? await open(account, 'connect', input.window === true) : await openMainLogin(account, input.login);
        return { mode: 'assisted', shown, account, studioUrl: officialStudio(account, 'connect') };
      }
      if (action === 'refresh' && !job) {
        if (adapter?.readAnalytics) {
          exactIdentity(account, await adapter.checkIdentity(account));
          const snapshots = await adapter.readAnalytics(account);
          return { mode: 'automatic', snapshots: store.mutate('analytics.add', { accountId: account.id, snapshots }) };
        }
        const shown = await open(account, 'analytics');
        return { mode: 'assisted', shown, account, studioUrl: officialStudio(account, 'analytics'),
          instructions: ['Check the account in Studio. Bring back per-video cumulative counts with their observed time.'] };
      }
      if (action === 'check' && !job) {
        await browser.check(account);
        return store.getAccount(account.id);
      }
      if (!job) reject('Choose an approved delivery.');
      if (action === 'details') {
        const packagePath = join(scratchDir, 'dispatch', job.id, 'approved-post.json');
        if (!existsSync(packagePath)) return null;
        const saved = JSON.parse(await readFile(packagePath, 'utf8'));
        if (saved.deliveryId !== job.id || JSON.stringify(saved.approved) !== JSON.stringify(job.approved)) {
          reject('The saved dispatch does not match the approved delivery.', 409);
        }
        return { packagePath, approved: job.approved, videoPath: saved.videoPath, coverPath: saved.coverPath, instructions: saved.instructions };
      }
      if (action === 'prepare') return await prepare(store, job, account, adapter);
      if (action === 'confirm') return acceptReceipt(store, job, account, input);
      if (action === 'verify') {
        if (job.status !== 'running' && (job.status !== 'needs_attention' || !job.uncertain)) reject('This delivery does not need reconciliation.', 409);
        let check: PlatformReceipt | 'not_found' | null;
        if (adapter) {
          exactIdentity(account, await adapter.checkIdentity(account));
          check = await adapter.reconcile(job, account);
        } else {
          exactIdentity(account, input.identity);
          if (input.outcome !== 'not_found' && input.outcome !== 'unknown') reject('Record what Studio displayed.');
          if (input.outcome === 'not_found') requiredText(input.reason, 'what you checked in Studio', 1000);
          check = input.outcome === 'not_found' ? 'not_found' : null;
        }
        if (check === 'not_found') return update(store, job, 'needs_attention', {
          reconciled: true, uncertain: false, issue: adapter ? 'Studio found no submission. A retry can be queued.'
            : `Studio check: ${String(input.reason).trim()} A retry can be queued.`,
        });
        if (!check) return update(store, job, 'needs_attention', { issue: 'Studio has not confirmed the result. Verify before retrying.', uncertain: true });
        return acceptReceipt(store, job, account, check);
      }
      if (action === 'retry' && job.status === 'needs_attention' && !job.uncertain) return update(store, job, 'queued');
      return reject('Verify the delivery in Studio before retrying.', 409);
    } finally {
      activeAccounts.delete(account.id);
    }
  }

  return { execute, busy: () => activeAccounts.size > 0, close: () => { closed = true; } };
}
