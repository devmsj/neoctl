import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSessions, paginateSessions, parseSessionBefore, sessionPageOptions } from '../../src/session/session-pagination.js';

const sessions = Array.from({ length: 25 }, (_, i) => ({ sessionId: `s${i}`, title: `Title ${i}`, ownerUsername: i % 2 ? 'Alice' : 'Bob', updatedAt: new Date(1700000000000 + i * 1000).toISOString() }));
test('server pagination sorts globally, slices one page and reports totals without mutating source', () => {
  const first = paginateSessions(sessions, { page: '1', pageSize: '10' });
  const second = paginateSessions(sessions, { page: '2', pageSize: '10' });
  assert.equal(first.total, 25); assert.equal(first.totalPages, 3);
  assert.equal(first.sessions.length, 10); assert.equal(second.sessions.length, 10);
  assert.equal(first.sessions[0].sessionId, 's24'); assert.equal(second.sessions[0].sessionId, 's14');
  assert.equal(sessions[0].sessionId, 's0');
  assert.equal(paginateSessions(sessions, { page: 99 }).sessions.length, 5);
});
test('search happens before slicing and includes owner, title and id', () => {
  const result = paginateSessions(sessions, { q: ' alice ', page: 2, pageSize: 10 });
  assert.equal(result.total, 12); assert.equal(result.totalCount, 25); assert.equal(result.sessions.length, 2);
  assert.ok(result.sessions.every(s => s.ownerUsername === 'Alice'));
  assert.equal(paginateSessions(sessions, { q: 's24' }).sessions[0].sessionId, 's24');
  assert.equal(paginateSessions(sessions, { q: 'Title 24' }).total, 1);
  assert.deepEqual(paginateSessions(sessions, { q: 'absent', page: 3 }).sessions, []);
});
test('paging validates boundaries, handles empty/deleted last pages and preserves legacy requests', () => {
  assert.equal(paginateSessions(sessions, { page: '-1', pageSize: 'NaN' }).page, 1);
  assert.equal(paginateSessions(sessions, { pageSize: Infinity }).pageSize, 10);
  assert.equal(paginateSessions(sessions, { pageSize: 100000 }).pageSize, 100);
  assert.equal(paginateSessions([], { page: 3 }).page, 1);
  assert.equal(paginateSessions(sessions.slice(0, 20), { page: 3 }).page, 2);
  assert.equal(sessionPageOptions(new URLSearchParams('tabId=x')), undefined);
  assert.equal(sessionPageOptions(new URLSearchParams('page=2'))?.page, '2');
});
test('a time limit keeps sessions last updated strictly before it and combines with search', () => {
  const limit = new Date(1700000000000 + 10 * 1000).toISOString();
  assert.equal(paginateSessions(sessions, { before: limit }).total, 10);
  assert.equal(paginateSessions(sessions, { before: String(1700000000000 + 10 * 1000) }).total, 10);
  assert.equal(paginateSessions(sessions, { before: limit, q: 'alice' }).total, 5);
  assert.equal(paginateSessions(sessions, { before: 'garbage' }).total, 25);
  assert.equal(filterSessions(sessions, { before: 1700000000000 }).length, 0);
  assert.equal(parseSessionBefore(''), undefined); assert.equal(parseSessionBefore('2026-01-01T00:00:00Z'), Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(sessionPageOptions(new URLSearchParams('before=123'))?.before, '123');
});
test('a flag filter applies before slicing; any matches every flag and unknown values do not filter', () => {
  const flagged = sessions.map((session, i) => (i % 5 === 0 ? { ...session, flag: 'red' } : i % 5 === 1 ? { ...session, flag: 'blue' } : session));
  const red = paginateSessions(flagged, { flag: 'red', pageSize: 2, page: 2 });
  assert.equal(red.total, 5); assert.equal(red.totalPages, 3); assert.equal(red.totalCount, 25);
  assert.deepEqual(red.sessions.map(s => s.sessionId), ['s10', 's5']);
  assert.equal(paginateSessions(flagged, { flag: 'any' }).total, 10);
  assert.equal(paginateSessions(flagged, { flag: 'blue', q: 'alice' }).total, 3);
  assert.equal(paginateSessions(flagged, { flag: 'green' }).total, 0);
  assert.equal(paginateSessions(flagged, { flag: 'pink' }).total, 25);
  assert.equal(paginateSessions(flagged, { flag: '' }).total, 25);
  assert.equal(filterSessions(flagged, { flag: 'any', before: 1700000000000 + 6 * 1000 }).length, 3);
  assert.equal(sessionPageOptions(new URLSearchParams('flag=red'))?.flag, 'red');
});
