import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers/database.mjs';
import exchanges from '../server/lib/api/exchanges.js';
import { remindReceipts } from '../server/lib/exchange-receipts.js';

test('receipt reminders, contact privacy, and legacy eligibility across transactions', async t => {
  const f = await fixture();
  t.after(() => f.cleanup());
  const now = Date.now();
  const due = now - 30 * 86400000;
  const decidedAt = new Date(due).toISOString();
  const createdAt = new Date(due - 86400000).toISOString();
  const dates = { createdAt, updatedAt: decidedAt };
  await f.db.transaction(db => {
    for (const id of ['owner', 'sender', 'legacy', 'admin']) {
      db.insert('users', { id, username: id, email: id + '@example.test', displayName: id, callSign: '',
        bio: '', avatarColor: '#123456', role: id === 'admin' ? 'admin' : 'user', status: 'active', passwordHash: 'unused', ...dates });
    }
    db.insert('cards', { id: 'target', ownerId: 'owner', title: 'Card', callSign: '', band: '', mode: '', notes: '',
      backImage: '', ratio: { w: 3, h: 2 }, frontImage: '/uploads/test.png', shareToken: 'legacy_receipts', status: 'approved', ...dates });
    const row = { cardId: 'target', toUserId: 'owner', status: 'approved', message: 'private',
      contactName: 'private', fromAddress: { name: 'private' }, decidedAt, ...dates };
    db.insert('exchanges', { ...row, id: 'old', fromUserId: 'legacy' });
    db.insert('exchanges', { ...row, id: 'done', fromUserId: 'legacy', status: 'completed' });
    db.insert('exchanges', { ...row, id: 'pending', fromUserId: 'admin', status: 'pending', decidedAt: null });
    db.insert('exchanges', { ...row, id: 'new', fromUserId: 'sender', receiptPolicy: 1 });
  }, { write: true });

  const call = (viewer, id = 'new', sign = false) => {
    const route = exchanges.routes.find(r => r.pattern === '/api/exchanges/:id' + (sign ? '/complete' : ''));
    return f.db.transaction(async db => (await route.handler({
      db, user: db.find('users', u => u.id === viewer), params: { id }, config: {},
    })).body.exchange, { write: sign });
  };
  const dispatch = (viewer, body, id = 'new') => f.db.transaction(async db => {
    const route = exchanges.routes.find(r => r.pattern.endsWith('/dispatch'));
    return (await route.handler({ db, user: db.find('users', u => u.id === viewer), params: { id }, body })).body.exchange;
  }, { write: true });
  const ordinary = { mailType: 'ordinary' };
  const registered = { mailType: 'registered', trackingNumber: ' rr 001234567 cn ' };
  await assert.rejects(dispatch('admin', ordinary), err => err.status === 403);
  await assert.rejects(dispatch('owner', ordinary, 'pending'), err => err.status === 400);
  await assert.rejects(dispatch('owner', ordinary, 'done'), err => err.status === 400);
  for (const body of [{}, { ...ordinary, trackingNumber: '123' }, { ...registered, trackingNumber: '<a>' },
    { ...registered, trackingNumber: 123 }, { ...registered, trackingNumber: '3'.repeat(65) }]) {
    await assert.rejects(dispatch('sender', body), err => err.status === 400);
  }
  const [first] = await Promise.all([
    dispatch('sender', { mailType: 'registered', side: 'to', sentAt: decidedAt }),
    dispatch('owner', ordinary),
  ]);
  assert.equal(first.dispatch.mine.trackingNumber, null);
  assert.notEqual(first.dispatch.mine.sentAt, decidedAt);
  const saved = await dispatch('sender', registered);
  assert.equal(saved.dispatch.mine.sentAt, first.dispatch.mine.sentAt);
  assert.equal(saved.dispatch.mine.trackingNumber, 'RR001234567CN');
  assert.equal(saved.dispatch.peer.mailType, 'ordinary');
  assert.equal(saved.dispatch.peer.trackingNumber, null);
  assert.deepEqual(saved.dispatch.mine, (await call('owner')).dispatch.peer);
  assert.equal((await call('admin')).dispatch, undefined);
  assert.equal((await dispatch('sender', registered)).updatedAt, saved.updatedAt);
  assert.equal(saved.receipt.mineAt, null);
  assert.equal(saved.receipt.peerAt, null);
  assert.equal(saved.decidedAt, decidedAt);
  const sent = [];
  const config = { publicOrigin: 'https://example.test', sendExchangeMail: async (email, msg) => sent.push({ email, msg }) };
  const scan = stamp => remindReceipts(f.db, config, stamp);
  await scan(now - 1);
  assert.equal(sent.length, 0, '30 days from approval, not request');
  assert.equal((await call('admin')).receipt, undefined);
  assert.equal((await call('owner', 'old')).receipt.peerEmail, undefined);
  assert.equal((await call('owner', 'done')).receipt, undefined);
  await assert.rejects(call('owner', 'done', true), err => err.status === 400);
  assert.ok((await call('legacy', 'old', true)).receipt.mineAt);
  assert.equal((await call('owner', 'old', true)).status, 'completed');
  assert.deepEqual((await call('owner')).toUser.receiptStats, { confirmed: 1, received: 0 });
  assert.equal((await call('owner')).receipt.peerEmail, 'sender@example.test');
  assert.equal((await call('sender')).receipt.peerEmail, 'owner@example.test');
  await call('owner', 'new', true);
  await Promise.all([scan(now), scan(now)]);
  await scan(now + 86400000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].email, 'sender@example.test');
  assert.equal(sent[0].msg.kind, 'reminder');
  assert.ok(!JSON.stringify(sent[0].msg).includes('RR001234567CN'));
  assert.ok(!JSON.stringify(sent[0].msg).includes('private'));
  assert.equal((await call('sender')).receipt.peerEmail, 'owner@example.test');
  const finished = await call('sender', 'new', true);
  assert.equal(finished.receipt.peerEmail, undefined);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.dispatch.mine.trackingNumber, 'RR001234567CN');
  await assert.rejects(dispatch('sender', ordinary), err => err.status === 400);
  assert.deepEqual(finished.toUser.receiptStats, { confirmed: 1, received: 1 });
});
