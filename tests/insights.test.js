import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayInZone, periodDays, timeInZone } from '../public/calendar-time.js';
import { measurePerformance } from '../public/metrics.js';

test('calendar city times change date and account for DST without moving the instant', () => {
  const instant = '2026-11-18T22:30:00.000Z';
  assert.equal(dayInZone(instant, 'Asia/Riyadh'), '2026-11-19');
  assert.equal(dayInZone(instant, 'America/New_York'), '2026-11-18');
  assert.equal(timeInZone(instant, 'Asia/Riyadh'), '1:30 AM');
  assert.equal(timeInZone('2026-07-18T22:30:00.000Z', 'America/New_York'), '6:30 PM');
  assert.equal(timeInZone(instant, 'America/New_York'), '5:30 PM');
  assert.equal(periodDays('2026-11-18', 'week')[0], '2026-11-16');
});

test('12-hour totals use samples within the interval and respect signed-in account coverage', () => {
  const end = Date.parse('2026-11-18T15:00:00Z');
  const start = end - 12 * 3600_000;
  const accounts = [
    { id: 't', platform: 'TikTok', sessionStatus: 'signed_in' },
    { id: 'y', platform: 'YouTube', sessionStatus: 'signed_in' },
    { id: 'x', platform: 'X', sessionStatus: 'sign_in_needed' },
  ];
  const sample = (accountId, videoId, hour, metrics, publishedAt = null) => ({
    accountId, videoId, title: videoId, capturedAt: `2026-11-18T${hour}:00:00Z`, metrics, publishedAt,
  });
  const state = { accounts, snapshots: [
    sample('t', 'clip', '01', { views: 100 }),
    sample('t', 'clip', '05', { views: 125 }),
    sample('t', 'clip', '13', { views: 180, likes: 15 }),
    sample('t', 'new', '14', { views: 12, likes: 0 }, '2026-11-18T12:15:00Z'),
    sample('y', 'clip', '13', { views: 900 }),
    sample('x', 'clip', '13', { views: 700 }, '2026-11-18T12:15:00Z'),
  ] };
  const stats = measurePerformance(state, { start, end, signedIn: true });
  assert.equal(stats.metrics.views, 67);
  assert.equal(stats.metrics.likes, 0);
  assert.equal(stats.metrics.shares, undefined);
  assert.equal(stats.covered, 1);
  assert.equal(stats.totalAccounts, 2);
  assert.equal(stats.partial, true);
  assert.deepEqual(measurePerformance(state, { start, end, platforms: ['YouTube'] }).metrics, {});
});
