import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { KEEP, checkPost, handle, missingAnswers, postText, resolveFields, signInUrl, studioChecklist, weightedLength } from '../public/platform-rules.js';
import { tags } from '../public/ui.js';

const settings = {
  TikTok: { comments: KEEP, duet: KEEP, stitch: KEEP },
  YouTube: { madeForKids: 'No', category: 'Howto & Style', ageRestriction: 'No', playlist: '', license: KEEP, comments: KEEP, remixing: KEEP, notify: KEEP },
  Instagram: { collaborators: '', showInFeed: KEEP },
  Facebook: { audienceCountries: 'Everywhere', audienceAge: 'Everyone', collaborators: '' },
  X: { premium: 'No', replies: 'Everyone' },
};

function post(platform, changes = {}) {
  return {
    platform, accountName: 'Studio', identity: '@studio', title: 'Mango', caption: '', tags: [], hashtags: [],
    visibility: platform === 'TikTok' ? 'Everyone' : 'Public', coverSeconds: null, coverMediaId: null, scheduledAt: null,
    location: '', aiContent: 'No', promotion: 'No', country: 'Saudi Arabia', language: 'Arabic', settings: settings[platform], ...changes,
  };
}

test('X counts Arabic, emoji and links like twitter-text', () => {
  assert.equal(weightedLength('شيك المانجو'), 11);
  assert.equal(weightedLength('👨‍👩‍👧'), 2);
  assert.equal(weightedLength('Hi https://x.com/abc 🥭'), 29);
});

test('sign-in links point at each platform, or at the exact YouTube channel', () => {
  assert.equal(signInUrl({ platform: 'TikTok', identity: '@studio' }), 'https://www.tiktok.com/tiktokstudio');
  assert.equal(signInUrl({ platform: 'YouTube', identity: '@studio' }), 'https://studio.youtube.com/');
  const channel = `UC${'a'.repeat(22)}`;
  assert.equal(signInUrl({ platform: 'YouTube', identity: channel }), `https://studio.youtube.com/channel/${channel}/`);
});

test('post text adds hashtags once and uses the title only when there is no caption', () => {
  const tiktok = post('TikTok', { caption: 'وصفة #مانجو', hashtags: ['#مانجو', 'shake'] });
  assert.equal(postText(tiktok), 'وصفة #مانجو\n\n#shake');
  assert.equal(postText({ ...tiktok, caption: 'وصفة #مانجو.', hashtags: ['مانجو'] }), 'وصفة #مانجو.');
  assert.equal(postText({ ...tiktok, caption: '', hashtags: [] }), 'Mango');
  assert.equal(postText(post('YouTube', { caption: '', hashtags: [] })), '');
});

test('hashtags typed with spaces, # signs or Arabic commas stay separate', () => {
  const added = hashtags => postText(post('TikTok', { caption: 'وصفة', hashtags })).split('\n\n')[1];
  assert.equal(added(['#شيك #مانجو']), '#شيك #مانجو');
  assert.equal(added(['شيك، مانجو']), '#شيك #مانجو');
  assert.equal(added(['#شيك#مانجو']), '#شيك #مانجو');
  assert.equal(added(['mango shake']), '#mangoshake');
  assert.deepEqual(tags('شيك، مانجو, shake'), ['شيك', 'مانجو', 'shake']);
  assert.match(checkPost(post('Instagram', { settings: { collaborators: '@a، @b، @c، @d', showInFeed: KEEP } })).warnings[0], /up to 3 collaborators.*4/);
});

test('documented limits are errors at one past the limit', () => {
  const errors = (platform, changes) => checkPost(post(platform, changes)).errors;
  assert.deepEqual(errors('TikTok', { caption: 'a'.repeat(2200) }), []);
  assert.match(errors('TikTok', { caption: 'a'.repeat(2201) })[0], /2,201.*2,200/);
  assert.match(errors('YouTube', { title: 'a'.repeat(101) })[0], /101.*100/);
  assert.match(errors('YouTube', { caption: 'a < b' })[0], /< and >/);
  assert.match(errors('YouTube', { tags: Array(6).fill('a'.repeat(90)) })[0], /545.*500/);
  assert.match(errors('YouTube', { tags: ['a'.repeat(101)] })[0], /100 characters each/);
  assert.match(errors('YouTube', { hashtags: Array.from({ length: 61 }, (_, index) => `t${index}`) })[0], /60.*61/);
  assert.match(errors('Instagram', { hashtags: Array.from({ length: 31 }, (_, index) => `t${index}`) })[0], /30.*31/);
  assert.match(errors('Instagram', { caption: Array.from({ length: 21 }, (_, index) => `@u${index}`).join(' ') })[0], /20 mentions.*21/);
  assert.match(errors('X', { caption: 'a'.repeat(281) })[0], /281.*280/);
  assert.deepEqual(errors('X', { caption: 'a'.repeat(281), settings: { premium: 'Yes', replies: 'Everyone' } }), []);
  assert.match(errors('Facebook', { visibility: 'Private' })[0], /who can see/i);
  assert.match(errors('TikTok', { promotion: 'Paid partnership', visibility: 'Only you' })[0], /paid partnership/);
});

test('reported and time-dependent limits only warn', () => {
  const six = checkPost(post('Instagram', { hashtags: ['a', 'b', 'c', 'd', 'e', 'f'] }));
  assert.deepEqual(six.errors, []);
  assert.match(six.warnings[0], /6 hashtags/);
  const late = checkPost(post('TikTok', { scheduledAt: '2032-02-03T16:00:00.000Z' }), { now: Date.parse('2032-01-01T00:00:00Z') });
  assert.deepEqual(late.errors, []);
  assert.match(late.warnings[0], /10 days/);
  assert.match(checkPost(post('Facebook'), { duration: 120 }).warnings[0], /3 to 90 seconds/);
  assert.match(checkPost(post('Instagram', { settings: { collaborators: '@a, @b, @c, @d', showInFeed: KEEP } })).warnings[0], /up to 3 collaborators.*4/);
});

test('unanswered questions are reported and never guessed', () => {
  assert.deepEqual(missingAnswers({ platform: 'YouTube' }), ['Country', 'Language', 'Made for kids', 'Category']);
  assert.deepEqual(missingAnswers({ platform: 'X' }), ['Country', 'Language', 'X Premium account']);
  assert.equal(checkPost(post('TikTok', { country: '', aiContent: '', promotion: '' })).errors.length, 3);
});

test('a destination overrides the profile, which overrides the built-in default', () => {
  const account = { platform: 'TikTok', name: 'A', identity: '@a', profile: { country: 'SA', language: 'Arabic', settings: { duet: 'Turn off' } } };
  const template = { title: 'T', caption: 'C', tags: [], hashtags: [], visibility: 'Public', coverSeconds: 1, coverMediaId: null };
  const resolved = resolveFields(account, template, { settings: { stitch: 'Allow' } });
  assert.deepEqual(resolved.settings, { comments: KEEP, duet: 'Turn off', stitch: 'Allow' });
  assert.equal(resolved.visibility, 'Everyone');
});

test('the Studio checklist lists choices and tolerates approvals from before this change', () => {
  const labels = studioChecklist(post('YouTube')).map(([label]) => label);
  assert.ok(labels.includes('Made for kids') && labels.includes('Video language') && !labels.includes('License'));
  assert.deepEqual(studioChecklist({ platform: 'TikTok', visibility: 'Everyone' }), [['Who can see it', 'Everyone']]);
});

test('a handle gets its @, while Page names and channel IDs stay as typed', () => {
  assert.equal(handle('TikTok', ' name '), '@name');
  assert.equal(handle('X', '@name'), '@name');
  assert.equal(handle('YouTube', '@ name'), '@name');
  assert.equal(handle('YouTube', 'UCabcdefghijklmnopqrstuv'), 'UCabcdefghijklmnopqrstuv');
  assert.equal(handle('Facebook', 'Studio North'), 'Studio North');
});
