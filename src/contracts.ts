// The records that SMM saves and sends to its pages.
export const PLATFORMS = ['TikTok', 'YouTube', 'Instagram', 'Facebook', 'X'] as const;
export type Platform = typeof PLATFORMS[number];
export type SessionStatus = 'unknown' | 'signed_in' | 'sign_in_needed';
export type DeliveryStatus = 'queued' | 'running' | 'scheduled' | 'published' | 'needs_attention' | 'superseded';

export interface Workspace {
  id: string;
  name: string;
  timezone: string;
  defaults: {
    titlePrefix: string;
    caption: string;
    hashtags: string[];
    visibility: string;
    aiContent?: string;
    promotion?: string;
    times: Partial<Record<Platform, string>>;
  };
  calendarZones: string[];
}

/** Answers the owner gives once per account and SMM reuses for every post. An empty string means unanswered. */
export interface PostingProfile {
  country: string;
  language: string;
  notes: string;
  settings: Record<string, string>;
}

export interface Account {
  id: string;
  workspaceId: string;
  platform: Platform;
  name: string;
  identity: string;
  sessionStatus: SessionStatus;
  lastSynced: string | null;
  profile?: PostingProfile;
  /** How the owner signs in, such as Google. Missing until the owner chooses. */
  login?: string;
  /** A second account on the same platform cannot share the browser of its workspace. */
  ownBrowser?: boolean;
}

export interface Media {
  id: string;
  workspaceId: string;
  filename: string;
  mime: string;
  size: number;
  createdAt: string;
}

/** The parts of a post that a platform card may change. */
export interface PostFields {
  title: string;
  caption: string;
  tags: string[];
  hashtags: string[];
  coverSeconds: number | null;
  coverMediaId: string | null;
  visibility: string;
}

/** Facts about the video that every platform shares. Records saved before they existed do not have them. */
export interface SharedAnswers {
  location?: string;
  aiContent?: string;
  promotion?: string;
}

/** One platform card: the account, and only what differs from the template. */
export interface Destination extends Partial<PostFields> {
  accountId: string;
  settings?: Record<string, string>;
  mode: 'schedule' | 'now';
  scheduledAt?: string | null;
}

/** One video with the text and settings that all platforms share. */
export interface Template extends PostFields, SharedAnswers {
  id: string;
  workspaceId: string;
  mediaId: string;
  revision: number;
  ready: boolean;
  publishDate: string;
  destinations: Destination[];
  updatedAt: string;
}

/** The exact post that the owner approved for one account. */
export interface ApprovedPost extends PostFields, SharedAnswers {
  mediaId: string;
  platform: Platform;
  accountName: string;
  identity: string;
  mode: 'schedule' | 'now';
  scheduledAt: string | null;
  country?: string;
  language?: string;
  settings?: Record<string, string>;
}

export interface PostChecks {
  errors: string[];
  warnings: string[];
  length: number;
  limit: number | null;
}

/** One approved post on its way to one account. */
export interface Delivery {
  id: string;
  workspaceId: string;
  templateId: string;
  accountId: string;
  revision: number;
  status: DeliveryStatus;
  approved: ApprovedPost;
  createdAt: string;
  confirmedAt: string | null;
  platformUrl: string | null;
  issue: string | null;
  uncertain: boolean;
}

export const METRICS = ['views', 'likes', 'comments', 'shares', 'watchMinutes'] as const;
export type Metrics = Partial<Record<typeof METRICS[number], number>>;

/** The numbers of one video at one moment. */
export interface Snapshot {
  id: string;
  workspaceId: string;
  accountId: string;
  videoId: string;
  title: string;
  capturedAt: string;
  publishedAt: string | null;
  metrics: Metrics;
}

export interface ReviewItem {
  template: Template;
  destinations: { accountId: string; current: ApprovedPost; previous: ApprovedPost | null; checks: PostChecks }[];
  error: string | null;
  /** The only thing stopping approval is an answer or a platform limit, so the planned time still stands. */
  needsSetup: boolean;
}

export interface WorkspaceState {
  workspace: Workspace;
  workspaces: { id: string; name: string; accountCount: number }[];
  accounts: Account[];
  media: Media[];
  templates: Template[];
  reviews: ReviewItem[];
  deliveries: Delivery[];
  calendar: Delivery[];
  calendarAccounts: Account[];
  snapshots: Snapshot[];
  demo?: boolean;
}
