'use strict';

const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

function overdue(exchange, now = Date.now()) {
  return exchange.receiptPolicy === 1 && exchange.status === 'approved' &&
    !!exchange.decidedAt && now >= Date.parse(exchange.decidedAt) + THIRTY_DAYS &&
    (!exchange.fromReceivedAt || !exchange.toReceivedAt);
}

// A receipt credits the sender, never the person clicking the button.
function receiptStats(db) {
  const totals = new Map();
  function count(id, receivedAt) {
    const stats = totals.get(id) || { received: 0, confirmed: 0 };
    stats.confirmed++;
    if (receivedAt) stats.received++;
    totals.set(id, stats);
  }
  for (const ex of db.data.exchanges) {
    if (ex.receiptPolicy !== 1 || !['approved', 'completed'].includes(ex.status)) continue;
    count(ex.fromUserId, ex.toReceivedAt);
    count(ex.toUserId, ex.fromReceivedAt);
  }
  return id => totals.get(id) || { received: 0, confirmed: 0 };
}

function dispatchInfo(exchange, side) {
  const sentAt = exchange[side + 'SentAt'];
  if (!sentAt) return null;
  return { sentAt, mailType: exchange[side + 'MailType'], trackingNumber: exchange[side + 'TrackingNumber'] };
}

function receiptView(exchange, direction, peer) {
  if (direction === 'admin') return {};
  const outgoing = direction === 'outgoing';
  const result = { receiptPolicy: exchange.receiptPolicy === 1 };
  if (!['approved', 'completed'].includes(exchange.status)) return result;
  if (exchange.status === 'completed' && !exchange.fromReceivedAt && !exchange.toReceivedAt) return result;
  result.dispatch = {
    mine: dispatchInfo(exchange, outgoing ? 'from' : 'to'),
    peer: dispatchInfo(exchange, outgoing ? 'to' : 'from'),
  };
  result.receipt = {
    mineAt: (outgoing ? exchange.fromReceivedAt : exchange.toReceivedAt) || null,
    peerAt: (outgoing ? exchange.toReceivedAt : exchange.fromReceivedAt) || null,
  };
  if (overdue(exchange) && peer?.status === 'active' && peer.email) {
    result.receipt.peerEmail = peer.email;
  }
  return result;
}

function receiptMail(db, config, ex, recipient, sender, kind) {
  if (!config.publicOrigin || !config.sendExchangeMail || !recipient?.email || recipient.status !== 'active') return;
  const box = recipient.id === ex.fromUserId ? 'outgoing' : 'incoming';
  const email = recipient.email;
  const notification = {
    exchangeId: ex.id, kind,
    cardTitle: db.find('cards', card => card.id === ex.cardId)?.title || '未命名卡片',
    peerName: sender.displayName || sender.username,
    url: config.publicOrigin + '/dashboard/exchanges?box=' + box,
  };
  return async () => {
    try {
      await config.sendExchangeMail(email, notification);
      return true;
    } catch {
      console.warn('[mail] 换卡签收邮件发送失败');
      return false;
    }
  };
}

async function remindReceipts(db, config, now = Date.now()) {
  if (!config.publicOrigin || !config.sendExchangeMail) return;
  const stamp = new Date(now).toISOString();
  // Claim each missing side under the same cross-process lock as confirmation.
  const jobs = await db.transaction(unit => {
    const jobs = [];
    const users = new Map(unit.data.users.map(user => [user.id, user]));
    for (const ex of unit.data.exchanges) {
      if (!overdue(ex, now)) continue;
      for (const [side, other] of [['from', 'to'], ['to', 'from']]) {
        const field = side + 'RemindedAt';
        if (ex[field] || ex[side + 'ReceivedAt']) continue;
        const send = receiptMail(unit, config, ex, users.get(ex[side + 'UserId']),
          users.get(ex[other + 'UserId']), 'reminder');
        if (!send) continue;
        ex[field] = stamp;
        jobs.push({ id: ex.id, field, send });
      }
    }
    return jobs;
  }, { write: true });

  const failed = [];
  for (const job of jobs) {
    if (!await job.send()) failed.push(job);
  }
  if (failed.length) {
    await db.transaction(unit => {
      for (const { id, field } of failed) {
        const ex = unit.find('exchanges', row => row.id === id);
        if (ex?.[field] === stamp) ex[field] = null;
      }
    }, { write: true });
  }
}

function startReceiptReminders(server, db, config) {
  if (!config.publicOrigin || !config.sendExchangeMail) return;
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    try { await remindReceipts(db, config); }
    catch { console.warn('[mail] 签收提醒检查失败'); }
    finally { running = false; }
  }
  server.once('listening', run);
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
}

module.exports = { receiptStats, receiptView, receiptMail, remindReceipts, startReceiptReminders };
