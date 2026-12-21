'use strict';

const { requireContest } = require('./contests');

// Public voting may start before the entry description has been approved.
function hiddenReason(db, work) {
  if (!work || !work.entryId || !work.cardId) return '作品关联已移除';
  if (!work.active) return '作品已撤回';
  const entry = db.find('contestEntries', item => item.id === work.entryId);
  const card = db.find('cards', item => item.id === work.cardId);
  if (!entry || !card) return '作品关联已移除';
  if (card.status !== 'approved') return card.status === 'pending' ? '卡片待审核' : '卡片未通过审核';
  const user = db.find('users', item => item.id === entry.userId);
  if (!user || user.status !== 'active') return '参赛账号不可用';
  if (card.ownerId !== user.id) return '卡片归属不符';
  return '';
}

function visibleWork(db, work) {
  return !hiddenReason(db, work);
}

function reviewedWork(db, work) {
  return visibleWork(db, work) && db.find('contestEntries', item => item.id === work.entryId).status === 'approved';
}

// A read-only snapshot shared by judges and exports. Never trigger a sync here.
async function materials(ctx, includeInactive = false) {
  const eventKey = requireContest(ctx.params.eventKey).key;
  const rows = (await ctx.db.client.query('SELECT * FROM "contestMaterials" WHERE "eventKey"=$1 ORDER BY number', [eventKey])).rows;
  if (includeInactive) return rows;
  const eligible = new Set(ctx.db.data.contestWorks.filter(w => w.eventKey === eventKey && reviewedWork(ctx.db, w)).map(w => w.id));
  return rows.filter(m => eligible.has(m.id));
}

module.exports = { hiddenReason, visibleWork, reviewedWork, materials };
