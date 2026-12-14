'use strict';

/** 换卡申请路由：创建 / 详情 / 同意 / 拒绝 / 撤回 / 完成 */

const { badRequest, conflict, forbidden, notFound } = require('../errors');
const { validateExchangeCreate, validateDispatch, validateRejectReason, isObj, parsePagination } = require('../validate');
const auth = require('../auth');
const { createId, paginate } = require('../db');
const serialize = require('../serialize');
const { receiptMail } = require('../exchange-receipts');
const { snapshotSelectedLogs } = require('../exchange-contact-logs');

function findExchange(ctx) {
  const exchange = ctx.db.find('exchanges', (item) => item.id === ctx.params.id);
  if (!exchange) throw notFound('换卡申请不存在');
  return exchange;
}

function mailAfterCommit(ctx, recipient, notification, path) {
  if (!ctx.config.publicOrigin || !ctx.config.sendExchangeMail || !recipient ||
      !recipient.email || recipient.status === 'banned') return undefined;
  const email = recipient.email;
  const payload = { ...notification, url: ctx.config.publicOrigin + path };
  return async () => {
    try { await ctx.config.sendExchangeMail(email, payload); }
    catch {
      // Never undo committed changes or log recipient data / SDK errors.
      console.warn('[mail] 换卡申请提醒发送失败');
    }
  };
}

function decisionMail(ctx, exchange, owner) {
  const applicant = serialize.findUser(ctx.db, exchange.fromUserId);
  const card = ctx.db.find('cards', item => item.id === exchange.cardId);
  return mailAfterCommit(ctx, applicant, {
    exchangeId: exchange.id,
    status: exchange.status,
    ownerName: owner.displayName || owner.username,
    callSign: owner.callSign || '',
    cardTitle: card && card.title || '未命名卡片',
  }, '/dashboard/exchanges?box=outgoing&status=' + exchange.status);
}

/** POST /api/cards/:cardId/exchanges：发起换卡申请 */
async function create(ctx) {
  const user = auth.requireUser(ctx);
  const card = ctx.db.find('cards', (item) => item.id === ctx.params.cardId);
  if (!card) throw notFound('卡片不存在');

  const payload = validateExchangeCreate(ctx.body || {});

  if (card.ownerId === user.id) {
    throw badRequest({ cardId: '不能申请自己的卡片' }, '不能申请自己的卡片');
  }
  if (card.status !== 'approved') {
    throw badRequest(null, '该卡片尚未通过审核，暂不可申请');
  }
  if (card.stock === 0) throw conflict('OUT_OF_STOCK', '该卡片库存不足，暂不可申请');
  const owner = serialize.findUser(ctx.db, card.ownerId);
  if (!owner || owner.status === 'banned') {
    throw badRequest(null, '该卡片暂不可申请');
  }
  const duplicated = ctx.db.find(
    'exchanges',
    (item) =>
      item.cardId === card.id &&
      item.fromUserId === user.id &&
      (item.status === 'pending' || item.status === 'approved')
  );
  if (duplicated) {
    throw conflict('CONFLICT', '你已申请过这张卡片，请等待对方处理');
  }

  const now = new Date().toISOString();
  const selectedContactLogs = snapshotSelectedLogs(ctx.db, user.id, payload.contactLogIds);
  const exchange = {
    id: createId('e'),
    cardId: card.id,
    fromUserId: user.id,
    toUserId: card.ownerId,
    status: 'pending',
    receiptPolicy: 1,
    message: payload.message,
    rejectReason: null,
    contactName: payload.contactName,
    fromAddress: payload.address,
    selectedContactLogs,
    createdAt: now,
    updatedAt: now,
    decidedAt: null,
  };
  ctx.db.insert('exchanges', exchange);
  await ctx.db.save();
  // Snapshot only public identity/card fields. Addresses and the private message stay in QSLink.
  // Use the configured origin rather than an untrusted Host header in outbound mail.
  return {
    status: 201,
    body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) },
    afterCommit: mailAfterCommit(ctx, owner, {
      exchangeId: exchange.id,
      applicantName: user.displayName || user.username,
      callSign: user.callSign || '',
      cardTitle: card.title || '未命名卡片',
      contactLogCount: selectedContactLogs.length,
    }, '/dashboard/exchanges?box=incoming&status=pending'),
  };
}

/** GET /api/exchanges/:id：参与者或管理员 */
async function detail(ctx) {
  const user = auth.requireUser(ctx);
  const exchange = findExchange(ctx);
  const isParticipant = exchange.fromUserId === user.id || exchange.toUserId === user.id;
  if (!isParticipant && user.role !== 'admin') {
    throw forbidden('无权查看该换卡申请');
  }
  return { body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) } };
}

/** POST /api/exchanges/:id/approve：仅卡片主人；每笔申请独立审批 */
function requirePendingOwner(ctx) {
  const user = auth.requireUser(ctx);
  const exchange = findExchange(ctx);
  if (exchange.toUserId !== user.id) throw forbidden('只有卡片主人可以处理申请');
  if (exchange.status !== 'pending') throw badRequest(null, '该申请已处理，无法再次审批');
  return { user, exchange };
}

function applicantCards(ctx, exchange) {
  const applicant = serialize.findUser(ctx.db, exchange.fromUserId);
  const uploaded = ctx.db.filter('cards', card => card.ownerId === exchange.fromUserId);
  return {
    hasUploadedCards: uploaded.length > 0,
    available: applicant && applicant.status !== 'banned' ? uploaded.filter(card => card.status === 'approved') : [],
  };
}

/** GET /api/exchanges/:id/applicant-cards：仅该申请的接收人，公开卡片展柜。 */
async function choices(ctx) {
  const { exchange } = requirePendingOwner(ctx);
  const { hasUploadedCards, available } = applicantCards(ctx, exchange);
  available.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const { page, limit } = parsePagination(ctx.query);
  const result = paginate(available, page, limit);
  return { body: { ...result, hasUploadedCards, items: result.items.map(card => serialize.cardPublic(ctx.db, card, ctx.user)) } };
}

async function approve(ctx) {
  const { user, exchange } = requirePendingOwner(ctx);
  const body = ctx.body == null ? {} : ctx.body;
  if (!isObj(body)) throw badRequest(null, '请检查选卡信息');
  const id = body.preferredCardId == null ? null : body.preferredCardId;
  if (id !== null && (typeof id !== 'string' || !id || id.length > 100)) throw badRequest({ preferredCardId: '请选择有效卡片或无所谓' });
  if (body.confirmNoCards !== undefined && typeof body.confirmNoCards !== 'boolean') throw badRequest({ confirmNoCards: '请确认是否进行交换' });
  const { hasUploadedCards, available } = applicantCards(ctx, exchange);
  if (!hasUploadedCards && body.confirmNoCards !== true) {
    throw conflict('APPLICANT_HAS_NO_CARDS', '该申请者没有上传卡片哦，请确认是否进行交换');
  }
  const preferred = id === null ? null : available.find(card => card.id === id);
  if (id !== null && !preferred) throw badRequest({ preferredCardId: '所选卡片已不可用，请重新选择' });

  const now = new Date().toISOString();
  const card = ctx.db.find('cards', item => item.id === exchange.cardId);
  if (!card) throw notFound('卡片不存在');
  if (card.stock === 0) throw conflict('OUT_OF_STOCK', '该卡片库存不足，请补充库存后再同意');
  // The existing database write transaction serializes approval and manual stock changes.
  // A preferred card is a wish, not a second exchange or a stock reservation.
  if (card.stock != null) {
    card.stock--;
    card.updatedAt = now;
  }
  exchange.status = 'approved';
  exchange.preferredCardId = preferred ? preferred.id : null;
  exchange.preferredCardTitle = preferred ? preferred.title || '未命名卡片' : null;
  exchange.decidedAt = now;
  exchange.updatedAt = now;
  await ctx.db.save();
  return { body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) }, afterCommit: decisionMail(ctx, exchange, user) };
}

/** POST /api/exchanges/:id/reject：仅卡片主人，可附拒绝原因 */
async function reject(ctx) {
  const user = auth.requireUser(ctx);
  const exchange = findExchange(ctx);
  if (exchange.toUserId !== user.id) throw forbidden('只有卡片主人可以处理申请');
  if (exchange.status !== 'pending') throw badRequest(null, '该申请已处理，无法再次审批');

  const reason = validateRejectReason(ctx.body || {});
  const now = new Date().toISOString();
  exchange.status = 'rejected';
  exchange.rejectReason = reason || null;
  exchange.decidedAt = now;
  exchange.updatedAt = now;
  await ctx.db.save();
  return { body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) }, afterCommit: decisionMail(ctx, exchange, user) };
}

/** POST /api/exchanges/:id/cancel：仅申请人，仅 pending */
async function cancel(ctx) {
  const user = auth.requireUser(ctx);
  const exchange = findExchange(ctx);
  if (exchange.fromUserId !== user.id) throw forbidden('只有申请人可以撤回申请');
  if (exchange.status !== 'pending') throw badRequest(null, '该申请已处理，无法撤回');

  const now = new Date().toISOString();
  exchange.status = 'cancelled';
  exchange.decidedAt = now;
  exchange.updatedAt = now;
  await ctx.db.save();
  return { body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) } };
}

/** POST /api/exchanges/:id/dispatch：只修改本人的发出记录，补录单号不更改首次发出时间。 */
async function dispatch(ctx) {
  const user = auth.requireUser(ctx);
  const exchange = findExchange(ctx);
  const side = user.id === exchange.fromUserId ? 'from' : user.id === exchange.toUserId ? 'to' : null;
  if (!side) throw forbidden('只有换卡双方可以登记发出');
  if (exchange.status !== 'approved') throw badRequest(null, '仅已同意且未完成的换卡可以登记发出');
  const { mailType, trackingNumber } = validateDispatch(ctx.body);
  if (exchange[side + 'MailType'] !== mailType || exchange[side + 'TrackingNumber'] !== trackingNumber) {
    const now = new Date().toISOString();
    exchange[side + 'SentAt'] ??= now;
    exchange[side + 'MailType'] = mailType;
    exchange[side + 'TrackingNumber'] = trackingNumber;
    exchange.updatedAt = now;
    await ctx.db.save();
  }
  return { body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) } };
}

/** POST /api/exchanges/:id/complete：参与者各自确认签收，双方均已签收才完成 */
async function complete(ctx) {
  const user = auth.requireUser(ctx);
  const exchange = findExchange(ctx);
  const isParticipant = exchange.fromUserId === user.id || exchange.toUserId === user.id;
  if (!isParticipant) throw forbidden('只有换卡双方可以确认签收');
  const outgoing = exchange.fromUserId === user.id;
  const field = outgoing ? 'fromReceivedAt' : 'toReceivedAt';
  if (exchange[field]) return { body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) } };
  if (exchange.status !== 'approved') throw badRequest(null, '仅已同意的申请可以确认签收');

  const now = new Date().toISOString();
  exchange[field] = now;
  if (exchange.fromReceivedAt && exchange.toReceivedAt) exchange.status = 'completed';
  exchange.updatedAt = now;
  await ctx.db.save();
  const peer = serialize.findUser(ctx.db, outgoing ? exchange.toUserId : exchange.fromUserId);
  return {
    body: { exchange: serialize.exchangeItem(ctx.db, exchange, user) },
    afterCommit: receiptMail(ctx.db, ctx.config, exchange, peer, user, 'receipt'),
  };
}

module.exports = {
  routes: [
    { method: 'POST', pattern: '/api/cards/:cardId/exchanges', handler: create },
    { method: 'GET', pattern: '/api/exchanges/:id', handler: detail },
    { method: 'GET', pattern: '/api/exchanges/:id/applicant-cards', handler: choices },
    { method: 'POST', pattern: '/api/exchanges/:id/approve', handler: approve },
    { method: 'POST', pattern: '/api/exchanges/:id/reject', handler: reject },
    { method: 'POST', pattern: '/api/exchanges/:id/cancel', handler: cancel },
    { method: 'POST', pattern: '/api/exchanges/:id/dispatch', handler: dispatch },
    { method: 'POST', pattern: '/api/exchanges/:id/complete', handler: complete },
  ],
};
