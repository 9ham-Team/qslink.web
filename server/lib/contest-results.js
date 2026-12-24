'use strict';

const { createHash } = require('node:crypto');
const { requireAdmin, requireUser } = require('./auth');
const { badRequest, conflict, notFound } = require('./errors');
const { requireContest } = require('./contests');
const { visibleWork } = require('./contest-materials');

const publishAt = '2026-12-25T00:00:00+08:00';
const key = 'contestResults:qsl-design-2026-11';
// Pin the reviewed package without publishing any scores in the repository.
// Revisions require a new digest from tools/prepare-contest-results.mjs.
const digest = 'f739c16b88986c3c68b7a4833ecee7d12ac92c1a569f4f24822fee4534e847df';

function published(db) {
  return Date.now() >= Date.parse(publishAt) && db.contestResults?.length > 0;
}

async function manage(ctx) {
  const admin = requireAdmin(ctx);
  const contest = requireContest(ctx.params.eventKey);
  const db = ctx.db;
  if (ctx.req.method === 'PUT') {
    const { eventKey, items } = ctx.body || {};
    if (eventKey !== contest.key || !Array.isArray(items) ||
        createHash('sha256').update(JSON.stringify(items)).digest('hex') !== digest) {
      throw badRequest({}, '请使用本届赛事核对通过的成绩文件');
    }
    const works = new Map(db.data.contestWorks.filter(w => w.eventKey === eventKey).map(w => [w.id, w]));
    if (items.some(row => works.get(row.id)?.number !== row.number)) {
      throw conflict('RESULTS_MISMATCH', '成绩文件与本站作品 ID 或编号不符，未导入');
    }
    await db.client.query('INSERT INTO app_meta (key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value',
      [key, JSON.stringify(items)]);
    return { body: { count: items.length, publishAt, published: Date.now() >= Date.parse(publishAt) },
      afterCommit: () => console.info('[admin:contest]', { action: 'results.import', eventKey, actorId: admin.id }) };
  }
  return { body: { count: db.contestResults?.length || 0, publishAt, published: !!published(db) } };
}

function publicResults(ctx) {
  const { db, user } = ctx;
  const { key: eventKey } = requireContest(ctx.params.eventKey);
  const items = [];
  if (!published(db)) return { body: { published: false, publishAt, items } };
  const works = new Map(db.data.contestWorks.filter(w => w.eventKey === eventKey).map(w => [w.id, w]));
  for (const row of db.contestResults) {
    const work = works.get(row.id);
    if (work?.number !== row.number || !visibleWork(db, work)) continue;
    const card = db.find('cards', c => c.id === work.cardId);
    const owner = db.find('users', u => u.id === card.ownerId);
    items.push({ ...row, title: card.title, frontImage: card.frontImage,
      username: owner.username, callSign: card.callSign || owner.callSign || '', mine: user?.id === owner.id });
  }
  return { body: { published: true, publishAt, items } };
}

function certificate(ctx) {
  requireUser(ctx);
  const winner = publicResults(ctx).body.items.find(row => row.mine && row.best && row.userRank <= 10);
  if (!winner) throw notFound('暂无可下载的电子奖状');
  const { number, username, callSign, title, userRank, total } = winner;
  return { body: { number, username, callSign, title, userRank, total } };
}

function award(db, card) {
  if (!published(db) || card.status !== 'approved') return undefined;
  const work = db.data.contestWorks.find(w => w.cardId === card.id && w.eventKey === 'qsl-design-2026-11');
  if (!visibleWork(db, work)) return undefined;
  const winner = db.contestResults.find(r => r.id === work.id && r.number === work.number && r.best && r.userRank <= 3);
  return winner?.userRank;
}

module.exports = { manage, publicResults, certificate, award };
