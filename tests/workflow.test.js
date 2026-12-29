import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { matching } from '../public/picker.js';
import { COUNTRIES } from '../public/places.js';
import { renderWorkspaces } from '../public/views.js';
import { cardStatus, currentRevision, profileForm, readProfile, renderReview, renderTemplates } from '../public/workflow.js';

const answers = {
  tiktok: { country: 'Saudi Arabia', language: 'Arabic', notes: '', settings: { duet: 'Turn off' } },
  youtube: { country: 'Saudi Arabia', language: 'Arabic', notes: '', settings: { madeForKids: 'No', category: 'Howto & Style' } },
  x: { country: 'Saudi Arabia', language: 'Arabic', notes: '', settings: { premium: 'No' } },
};

function account(id, platform, profile) {
  return { id, workspaceId: 'studio', platform, name: `Studio ${platform}`, identity: `@studio_${id}`, sessionStatus: 'unknown', lastSynced: null, profile };
}

function fixture({ destinations, ...changes } = {}) {
  const accounts = [account('tiktok', 'TikTok', answers.tiktok), account('youtube', 'YouTube', answers.youtube), account('x', 'X', answers.x)];
  const template = {
    id: 'template-1', workspaceId: 'studio', mediaId: 'video-1', revision: 3, ready: false, publishDate: '2032-02-03',
    title: 'Mango shake', caption: 'وصفة', tags: ['mango'], hashtags: ['shake'], coverSeconds: null, coverMediaId: null,
    visibility: 'Public', location: '', aiContent: 'No', promotion: 'No', updatedAt: '2032-01-01T00:00:00.000Z',
    destinations: destinations ?? accounts.map(item => ({ accountId: item.id, mode: 'now' })), ...changes,
  };
  const workspace = {
    id: 'studio', name: 'Studio', timezone: 'Asia/Riyadh', calendarZones: [],
    defaults: { titlePrefix: '', caption: '', hashtags: [], visibility: 'Public', aiContent: '', promotion: '', times: {} },
  };
  return {
    workspace, workspaces: [{ id: 'studio', name: 'Studio', accountCount: 3 }], accounts, templates: [template],
    media: [{ id: 'video-1', workspaceId: 'studio', filename: 'Mango.mp4', mime: 'video/mp4', size: 1, createdAt: '2032-01-01T00:00:00.000Z' }],
    reviews: [], deliveries: [], calendar: [], calendarAccounts: accounts, snapshots: [],
  };
}

const editor = state => renderTemplates(state, new URLSearchParams({ template: 'template-1' }));
const card = (html, id) => html.split('data-destination="').find(part => part.startsWith(`${id}"`));

test('the shared section has the common fields only', () => {
  const shared = editor(fixture()).split('2. Platforms')[0];
  for (const name of ['title', 'caption', 'hashtags', 'publishDate', 'location', 'aiContent', 'promotion']) assert.ok(shared.includes(`name="${name}"`), name);
  assert.ok(!shared.includes('name="visibility"') && !shared.includes('name="tags"'));
});

test('each card offers its own platform\'s choices', () => {
  const html = editor(fixture());
  const [tiktok, youtube, x] = ['tiktok', 'youtube', 'x'].map(id => card(html, id));
  assert.ok(tiktok.includes('name="setting-duet"') && tiktok.includes('Only you') && !tiktok.includes('Unlisted'));
  assert.ok(tiktok.includes('Turn off (account default)'));
  assert.ok(youtube.includes('name="tags"') && youtube.includes('name="setting-madeForKids"') && youtube.includes('data-override-enable="title"'));
  assert.ok(x.includes('name="setting-replies"') && !x.includes('name="setting-premium"') && !x.includes('data-override-enable="title"'));
});

test('a changed field is marked', () => {
  const html = editor(fixture({ destinations: [{ accountId: 'tiktok', mode: 'now', caption: 'Shorter' }, { accountId: 'x', mode: 'now' }] }));
  assert.match(card(html, 'tiktok'), /Different from template/);
  assert.doesNotMatch(card(html, 'x'), /Different from template/);
});

test('a private template shows as private on every card', () => {
  const html = editor(fixture({ visibility: 'Private' }));
  assert.match(card(html, 'youtube'), /Private \(template default\)/);
  assert.match(card(html, 'tiktok'), /Needs fixing/);
});

test('a saved choice the platform does not offer stays selected until it is changed', () => {
  const html = editor(fixture({ destinations: [{ accountId: 'tiktok', mode: 'now', visibility: 'Private' }] }));
  assert.match(card(html, 'tiktok'), /<option value="Private" selected>Private \(not available on TikTok\)<\/option>/);
  assert.match(card(html, 'tiktok'), /Needs fixing/);
});

test('an open form follows a renumbered template but never another edit', () => {
  const [opened] = fixture().templates;
  assert.equal(currentRevision(opened, { ...opened, revision: 5, updatedAt: '2032-01-02T00:00:00.000Z' }), 5);
  assert.equal(currentRevision(opened, { ...opened, revision: 5, caption: 'Edited elsewhere' }), 3);
  assert.equal(currentRevision(opened, undefined), 3);
});

test('card status counts the final text', () => {
  const state = fixture();
  const { checks, text } = cardStatus(state.accounts[2], { ...state.templates[0], hashtags: [] }, { accountId: 'x', mode: 'now', caption: 'a'.repeat(281) });
  assert.equal(text.length, 281);
  assert.equal(checks.length, 281);
  assert.match(checks.errors[0], /281.*280/);
});

test('a scheduled card without any publish time needs fixing', () => {
  const html = editor(fixture({ destinations: [{ accountId: 'tiktok', mode: 'schedule' }] }));
  assert.match(card(html, 'tiktok'), /Needs fixing/);
  assert.match(card(html, 'tiktok'), /publish time/i);
});

test('templates saved before shared answers existed still open', () => {
  const state = fixture();
  for (const key of ['location', 'aiContent', 'promotion']) delete state.templates[0][key];
  delete state.accounts[0].profile;
  assert.match(editor(state), /Answer whether the video has realistic AI content/);
});

test('the profile form shows unanswered questions and reads them back', () => {
  const youtube = account('youtube', 'YouTube', undefined);
  const html = profileForm(youtube);
  assert.match(html, /Made for kids/);
  assert.match(html, /Not answered/);
  const fields = new FormData();
  fields.set('country', 'Kuwait');
  fields.set('language', 'Arabic');
  fields.set('notes', '');
  fields.set('setting-madeForKids', 'No');
  const payload = readProfile(fields, youtube);
  assert.equal(payload.accountId, 'youtube');
  assert.equal(payload.country, 'Kuwait');
  assert.equal(payload.settings.madeForKids, 'No');
  assert.equal(payload.settings.category, '');
});

test('country and language offer a list to click or type in, and keep an earlier answer', () => {
  const blank = profileForm(account('tiktok', 'TikTok', undefined));
  const list = (html, name) => [...(html.match(new RegExp(`<ul[^>]*id="${name}-list"[^>]*>(.*?)</ul>`, 's'))?.[1] ?? '').matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map(([, text]) => text);
  assert.match(blank, /<input[^>]*name="country"[^>]*role="combobox"/);
  assert.deepEqual(list(blank, 'country').slice(0, 2), ['Saudi Arabia', 'United Arab Emirates']);
  assert.deepEqual(list(blank, 'language').slice(0, 2), ['Arabic', 'English']);
  for (const name of ['country', 'language']) assert.equal(new Set(list(blank, name)).size, list(blank, name).length);
  const saved = profileForm(account('tiktok', 'TikTok', { ...answers.tiktok, country: 'KSA' }));
  assert.match(saved, /name="country"[^>]*value="KSA"/);
  assert.equal(list(saved, 'country')[0], 'KSA');
});

test('typing narrows the list, best matches first', () => {
  assert.deepEqual(matching(COUNTRIES, 'sau'), ['Saudi Arabia']);
  assert.deepEqual(matching(COUNTRIES, ' UNITED '), ['United Arab Emirates', 'United Kingdom', 'United States']);
  assert.equal(matching(COUNTRIES, 'ar')[0], 'Argentina');
  assert.ok(matching(COUNTRIES, 'arabia').includes('Saudi Arabia'));
  assert.deepEqual(matching(COUNTRIES, 'turkiye'), ['Türkiye']);
  assert.deepEqual(matching(COUNTRIES, 'zzz'), []);
  assert.equal(matching(COUNTRIES, '').length, COUNTRIES.length);
});

test('workspaces flag unfinished profiles', () => {
  const state = fixture();
  state.accounts = [account('youtube', 'YouTube', undefined)];
  assert.match(renderWorkspaces(state), /4 answers needed/);
  state.accounts = [account('youtube', 'YouTube', answers.youtube)];
  assert.match(renderWorkspaces(state), /Profile saved/);
});

test('the sign-in status is shown as SMM found it, never chosen', () => {
  const state = fixture();
  state.accounts = [account('youtube', 'YouTube', answers.youtube)];
  const shown = signIns => renderWorkspaces({ ...state, signIns });
  assert.match(shown({}), /value="youtube" data-action="open-sign-in"/);
  assert.match(shown({}), /Not checked yet/);
  assert.match(shown({ youtube: { phase: 'open' } }), /Window open.*Close its window/s);
  assert.match(shown({ youtube: { phase: 'open', inside: true } }), /Browser open.*data-action="show-browser".*Done/s);
  assert.match(shown({ youtube: { phase: 'checking' } }), /Checking…/);
  state.accounts[0].sessionStatus = 'signed_in';
  const html = shown({ youtube: { message: 'Signed in as <b>' } });
  assert.match(html, /pill-good">Signed in</);
  assert.match(html, /Signed in as &lt;b&gt;/);
});

function reviewed(state, changes) {
  const [, youtube] = state.accounts;
  const { post, checks } = cardStatus(youtube, state.templates[0], { accountId: 'youtube', mode: 'now' });
  const current = { ...post, mediaId: 'video-1', mode: 'now', scheduledAt: null };
  state.reviews = [{ template: state.templates[0], error: null, needsSetup: false,
    destinations: [{ accountId: 'youtube', current, previous: null, checks, ...changes }] }];
  return current;
}

test('review shows the final text, choices and warnings', () => {
  const state = fixture();
  reviewed(state, { checks: { errors: [], warnings: ['Check the schedule window.'], length: 1, limit: 5000 } });
  const html = renderReview(state, new Set());
  assert.ok(html.includes('وصفة\n\n#shake'));
  assert.ok(html.includes('Made for kids') && html.includes('Video language'));
  assert.ok(html.includes('Check the schedule window.'));
});

test('an approval from before this change still renders in review', () => {
  const state = fixture();
  const current = reviewed(state);
  const { settings, location, aiContent, promotion, country, language, ...previous } = current;
  state.reviews[0].destinations[0].previous = { ...previous, caption: 'Old caption' };
  const html = renderReview(state, new Set());
  assert.match(html, /Old caption/);
  assert.match(html, /<dt>Made for kids<\/dt><dd class="wrap changed"/);
});
