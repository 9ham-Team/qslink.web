'use strict';

const { conflict } = require('./errors');

// The published registration date includes all of Dec 20 in Beijing.
// Voting and judging each have their own independently managed window.
const closesAt = Date.parse('2026-12-21T00:00:00+08:00');
function isOpen(now = Date.now()) {
  return now < closesAt;
}

function requireOpen() {
  if (!module.exports.isOpen()) throw conflict('REGISTRATION_CLOSED', '本届比赛报名已截止');
}

module.exports = { isOpen, requireOpen };
