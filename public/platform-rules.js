// Posting limits and settings per platform, shared by the server and the browser.
// Errors are limits from the platforms' documentation and block approval.
// Warnings are reported limits, or limits that depend on when the post is submitted.
export const KEEP = 'Keep Studio setting';
export const AI_ANSWERS = ['No', 'Yes'];
export const PROMOTIONS = ['No', 'My own brand', 'Paid partnership'];

const allow = [KEEP, 'Allow', 'Turn off'];
const yesNo = [KEEP, 'Yes', 'No'];
const youtubeCategories = [
  'Film & Animation', 'Autos & Vehicles', 'Music', 'Pets & Animals', 'Sports', 'Travel & Events', 'Gaming', 'People & Blogs',
  'Comedy', 'Entertainment', 'News & Politics', 'Howto & Style', 'Education', 'Science & Technology', 'Nonprofits & Activism',
];

// ask: the owner answers once in the posting profile. profileOnly: describes the account, so one post cannot change it.
export const RULES = {
  TikTok: {
    text: 2200, hashtagWarning: 5, visibility: ['Everyone', 'Friends', 'Followers', 'Only you'],
    schedule: { from: 15, to: 10 * 1440, label: '15 minutes to 10 days' }, aiLabel: 'AI-generated content label',
    settings: [
      { key: 'comments', label: 'Comments', options: allow },
      { key: 'duet', label: 'Duet', options: allow },
      { key: 'stitch', label: 'Stitch', options: allow },
    ],
  },
  YouTube: {
    title: 100, text: 5000, plainTextOnly: true, hashtags: 60, tags: 500, visibility: ['Public', 'Unlisted', 'Private'],
    aiLabel: 'AI use', videoLanguage: true,
    settings: [
      { key: 'madeForKids', label: 'Made for kids', options: ['No', 'Yes'], ask: true },
      { key: 'category', label: 'Category', options: youtubeCategories, ask: true },
      { key: 'ageRestriction', label: 'Age restriction', options: ['No', 'Yes, 18+'] },
      { key: 'playlist', label: 'Playlist' },
      { key: 'license', label: 'License', options: [KEEP, 'Standard YouTube License', 'Creative Commons'] },
      { key: 'comments', label: 'Comments', options: allow },
      { key: 'remixing', label: 'Shorts remixing', options: allow },
      { key: 'notify', label: 'Notify subscribers', options: yesNo },
    ],
  },
  Instagram: {
    text: 2200, hashtags: 30, hashtagWarning: 5, mentions: 20, visibility: ['Public'],
    duration: { from: 3, to: 900, label: '3 seconds to 15 minutes' }, aiLabel: 'AI label',
    settings: [
      { key: 'collaborators', label: 'Collaborators', max: 3 },
      { key: 'showInFeed', label: 'Also show in feed', options: yesNo },
    ],
  },
  Facebook: {
    title: Infinity, visibility: ['Public'], schedule: { from: 10, to: 29 * 1440, label: '10 minutes to 29 days' },
    duration: { from: 3, to: 90, label: '3 to 90 seconds' }, aiLabel: 'AI label',
    settings: [
      { key: 'audienceCountries', label: 'Audience countries', fallback: 'Everywhere' },
      { key: 'audienceAge', label: 'Minimum age', options: ['Everyone', '13+', '15+', '18+', '21+', '25+'] },
      { key: 'collaborators', label: 'Collaborators' },
    ],
  },
  X: {
    text: 280, premiumText: 25000, weighted: true, visibility: ['Public'], aiLabel: 'Made with AI label',
    settings: [
      { key: 'premium', label: 'X Premium account', options: ['No', 'Yes'], ask: true, profileOnly: true },
      { key: 'replies', label: 'Who can reply', options: ['Everyone', 'Accounts you follow', 'Verified accounts', 'Only accounts you mention', 'Subscribers'] },
    ],
  },
};

const SIGN_IN = {
  TikTok: 'https://www.tiktok.com/tiktokstudio', YouTube: 'https://studio.youtube.com/', Instagram: 'https://www.instagram.com/',
  Facebook: 'https://business.facebook.com/', X: 'https://x.com/',
};

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

/** The exact account name with its @. Facebook Page names and YouTube channel IDs are not handles, so they stay as typed. */
export function handle(platform, typed) {
  const text = typed.trim();
  return platform === 'Facebook' || (platform === 'YouTube' && CHANNEL_ID.test(text)) ? text : `@${text.replace(/^[@\s]+/, '')}`;
}

/** Platforms that refuse a browser shown inside SMM. */
export const WINDOW_ONLY = ['X'];

export const PASSWORD = 'Own password';

/** How each platform lets the owner sign in. */
export const LOGINS = {
  TikTok: ['Google', 'Facebook', 'Apple', PASSWORD], YouTube: ['Google'], Instagram: ['Facebook', PASSWORD],
  Facebook: ['Facebook'], X: ['Google', 'Apple', PASSWORD],
};

/** Sign-ins that open several accounts, and where to sign in to them. */
export const MAIN_LOGINS = { Google: 'https://accounts.google.com/', Facebook: 'https://www.facebook.com/' };

/** How this account signs in. Empty until the owner chooses, unless its platform has only one way. */
export function accountLogin({ platform, login }) {
  return login ?? (LOGINS[platform].length === 1 ? LOGINS[platform][0] : '');
}

/** The other accounts of a workspace share one browser, so one main login reaches them all. */
export function hasOwnBrowser({ platform, ownBrowser }) {
  return Boolean(ownBrowser) || WINDOW_ONLY.includes(platform);
}

/** Where to sign in to an account. A YouTube channel ID opens that exact channel. */
export function signInUrl({ platform, identity }) {
  return platform === 'YouTube' && CHANNEL_ID.test(identity) ? `${SIGN_IN.YouTube}channel/${identity}/` : SIGN_IN[platform];
}

/** The saved posting profile with every field present, including for accounts saved before profiles existed. */
export function accountProfile(account) {
  return { country: '', language: '', notes: '', settings: {}, ...account.profile };
}

export function accountDefault(account, setting) {
  return accountProfile(account).settings[setting.key] || (setting.ask ? '' : setting.options?.[0] ?? setting.fallback ?? '');
}

function unanswered(platform, country, language, answer) {
  return [
    ...(country ? [] : ['Country']), ...(language ? [] : ['Language']),
    ...RULES[platform].settings.filter(setting => setting.ask && !answer(setting)).map(setting => setting.label),
  ];
}

/** Labels of the one-time questions this account still needs answered. */
export function missingAnswers(account) {
  const { country, language } = accountProfile(account);
  return unanswered(account.platform, country, language, setting => accountDefault(account, setting));
}

/** "Public" is called "Everyone" on TikTok. */
export function platformVisibility(platform, visibility) {
  if (['public', 'everyone'].includes(visibility.toLowerCase())) return platform === 'TikTok' ? 'Everyone' : 'Public';
  return visibility;
}

/** Combine the shared template, the account's profile, and this destination's own changes. */
export function resolveFields(account, template, destination) {
  const { platform } = account;
  const { country, language } = accountProfile(account);
  const settings = {};
  for (const setting of RULES[platform].settings) {
    settings[setting.key] = (!setting.profileOnly && destination.settings?.[setting.key]) || accountDefault(account, setting);
  }
  return {
    platform, accountName: account.name, identity: account.identity,
    title: destination.title ?? template.title, caption: destination.caption ?? template.caption,
    tags: destination.tags ?? template.tags, hashtags: destination.hashtags ?? template.hashtags,
    visibility: platformVisibility(platform, destination.visibility ?? template.visibility),
    coverSeconds: destination.coverSeconds === undefined ? template.coverSeconds : destination.coverSeconds,
    coverMediaId: destination.coverMediaId === undefined ? template.coverMediaId : destination.coverMediaId,
    location: template.location ?? '', aiContent: template.aiContent ?? '', promotion: template.promotion ?? '',
    country, language, settings,
  };
}

// Hashtags and @mentions in any language, but not inside a word, a link, or an email address.
const HASHTAG = /(?<![\p{L}\p{M}\p{N}_&/])#[\p{L}\p{M}\p{N}_]+/gu;
const MENTION = /(?<![\p{L}\p{M}\p{N}_./])@[\p{L}\p{N}_]+/gu;

/** The text to paste. Platforms without a title post the caption, or the title when the caption is empty. */
export function postText(post) {
  const body = post.caption.trim() || (RULES[post.platform].title ? '' : post.title.trim());
  const used = new Set((body.match(HASHTAG) ?? []).map(tag => tag.toLowerCase()));
  const added = [];
  for (const value of post.hashtags.flatMap(entry => entry.split(/[,،\n]|(?=#)/))) {
    const tag = `#${value.replace(/[#\s]+/g, '')}`;
    if (tag === '#' || used.has(tag.toLowerCase())) continue;
    used.add(tag.toLowerCase());
    added.push(tag);
  }
  return [body, added.join(' ')].filter(Boolean).join(post.platform === 'X' ? ' ' : '\n\n');
}

// What X counts as a link: a full address, or a name with a common ending.
const LINK = /https?:\/\/\S+|(?<![\p{L}\p{N}@._-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|me|tv|app|dev|info|sa|ae|kw|bh|qa|om|uk)(?![\p{L}\p{N}_-])(?:\/\S*)?/giu;
const EMOJI = /\p{RGI_Emoji}/gv;
// Character ranges that X counts as 1. Everything else counts as 2.
const SINGLE_WEIGHT = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];

/** X counts a link as 23, an emoji as 2, and Latin or Arabic letters as 1 (twitter-text configuration v3). */
export function weightedLength(text) {
  let total = 0;
  const plain = text.normalize('NFC')
    .replace(LINK, () => { total += 23; return ''; })
    .replace(EMOJI, () => { total += 2; return ''; });
  for (const character of plain) {
    const code = character.codePointAt(0);
    total += SINGLE_WEIGHT.some(([from, to]) => code >= from && code <= to) ? 1 : 2;
  }
  return total;
}

/** YouTube counts the separators between tags, and two quotation marks around a tag that contains a space. */
export function tagLength(tags) {
  return tags.reduce((sum, tag) => sum + tag.length + (/\s/.test(tag) ? 2 : 0), Math.max(0, tags.length - 1));
}

const number = value => value.toLocaleString('en-US');

/** Compares a post with the limits of its platform. */
export function checkPost(post, { now = Date.now(), duration } = {}) {
  const rule = RULES[post.platform];
  const errors = [];
  const warnings = [];
  const text = postText(post);
  const length = rule.weighted ? weightedLength(text) : text.length;
  const limit = (post.settings.premium === 'Yes' && rule.premiumText) || rule.text || null;

  const missing = unanswered(post.platform, post.country, post.language, setting => post.settings[setting.key]);
  if (missing.length) errors.push(`Answer once in the posting profile: ${missing.join(', ')}.`);
  if (!post.aiContent) errors.push('Answer whether the video has realistic AI content.');
  if (!post.promotion) errors.push('Answer whether the video is promotional.');

  if (post.title.length > rule.title) errors.push(`The title has ${number(post.title.length)} characters. The limit is ${rule.title}.`);
  if (limit && length > limit) errors.push(`The text counts as ${number(length)} characters. The limit is ${number(limit)}.`);
  if (rule.plainTextOnly && /[<>]/.test(post.title + text)) errors.push('Remove < and > from the title and description.');
  if (!rule.visibility.includes(post.visibility)) errors.push(`Choose who can see this post: ${rule.visibility.join(', ')}.`);
  if (post.platform === 'TikTok' && post.promotion === 'Paid partnership' && post.visibility === 'Only you') {
    errors.push('TikTok does not allow a paid partnership that only you can see.');
  }

  const hashtags = `${rule.title ? post.title : ''} ${text}`.match(HASHTAG)?.length ?? 0;
  if (hashtags > rule.hashtags) errors.push(`Use up to ${rule.hashtags} hashtags. This post has ${hashtags}.`);
  else if (hashtags > rule.hashtagWarning) warnings.push(`This post has ${hashtags} hashtags. ${post.platform} is reported to allow ${rule.hashtagWarning}.`);
  const mentions = text.match(MENTION)?.length ?? 0;
  if (mentions > rule.mentions) errors.push(`Use up to ${rule.mentions} mentions. This post has ${mentions}.`);
  if (rule.tags) {
    const total = tagLength(post.tags);
    if (total > rule.tags) errors.push(`The keyword tags count as ${number(total)} characters. The limit is ${rule.tags}.`);
    if (post.tags.some(tag => tag.length > 100)) errors.push('Shorten the keyword tags to 100 characters each.');
  }

  for (const setting of rule.settings) {
    if (!setting.max) continue;
    const entries = post.settings[setting.key].split(/[,،]/).filter(entry => entry.trim()).length;
    if (entries > setting.max) warnings.push(`${post.platform} documents up to ${setting.max} ${setting.label.toLowerCase()}. This post has ${entries}.`);
  }
  if (rule.schedule && post.scheduledAt) {
    const minutes = (Date.parse(post.scheduledAt) - now) / 60000;
    if (minutes < rule.schedule.from || minutes > rule.schedule.to) {
      warnings.push(`${post.platform} accepts schedules ${rule.schedule.label} ahead. Submit it in Studio inside that window.`);
    }
  }
  if (rule.duration && Number.isFinite(duration) && (duration < rule.duration.from || duration > rule.duration.to)) {
    warnings.push(`${post.platform} documents Reels of ${rule.duration.label}. This video is ${Math.round(duration)} seconds.`);
  }
  return { errors, warnings, length, limit };
}

/** What to set in Studio besides the text, cover, and time. Approvals from before settings existed list only visibility. */
export function studioChecklist(post) {
  const rows = [['Who can see it', post.visibility]];
  if (!post.settings) return rows;
  const rule = RULES[post.platform];
  rows.push([rule.aiLabel, post.aiContent === 'Yes' ? 'On' : 'Off'], ['Promotional content', post.promotion]);
  if (post.location) rows.push(['Location', post.location]);
  if (rule.videoLanguage) rows.push(['Video language', post.language]);
  for (const setting of rule.settings) {
    const value = post.settings[setting.key];
    if (!setting.profileOnly && value && value !== KEEP) rows.push([setting.label, value]);
  }
  return rows;
}
