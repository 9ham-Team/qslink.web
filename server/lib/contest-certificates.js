'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { requireAdmin } = require('./auth');
const { requireContest } = require('./contests');
const { badRequest, notFound } = require('./errors');
const { certificate } = require('./contest-results');
const hashes = require('./certificate-hashes.json');
const formats = { a4: 'application/pdf', png: 'image/png', print: 'application/pdf', web: 'image/jpeg', preview: 'image/png' };
const directory = ctx => path.join(ctx.dataDir, 'certificates', requireContest(ctx.params.eventKey).key);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// The file name is always a known digest, never a name from the archive or request.
async function inventory(ctx) {
  requireAdmin(ctx);
  const names = new Set(await fs.readdir(directory(ctx)).catch(err => {
    if (err.code === 'ENOENT') return [];
    throw err;
  }));
  const missing = [];
  for (const [rank, row] of Object.entries(hashes)) {
    for (const [format, digest] of Object.entries(row)) {
      if (!names.has(digest)) missing.push({ rank: Number(rank), format });
    }
  }
  return { body: { missing } };
}

async function upload(ctx) {
  requireAdmin(ctx);
  const root = directory(ctx);
  const { rank, format, content } = ctx.body || {};
  const digest = Number.isInteger(rank) && typeof format === 'string' && Object.hasOwn(formats, format) && hashes[rank]?.[format];
  const bytes = typeof content === 'string' ? Buffer.from(content, 'base64') : null;
  if (!digest || !bytes || hash(bytes) !== digest) throw badRequest({}, '奖状与本届核对过的原件不符');
  await fs.mkdir(root, { recursive: true });
  const temporary = path.join(root, randomUUID());
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path.join(root, digest));
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return { body: { ok: true } };
}

async function download(ctx) {
  const { userRank } = certificate(ctx).body;
  const format = ctx.query.get('format') || 'a4';
  if (!Object.hasOwn(formats, format)) throw notFound();
  const digest = hashes[userRank][format];
  const body = await fs.readFile(path.join(directory(ctx), digest)).catch(err => {
    if (err.code === 'ENOENT') throw notFound('奖状原件尚未上传');
    throw err;
  });
  if (hash(body) !== digest) throw notFound('奖状原件不可用');
  const type = formats[format];
  const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1];
  const name = 'QSLink-CUP-2026-' + String(userRank).padStart(2, '0') + '-' + format + '.' + extension;
  return { body, headers: { 'Content-Type': type, 'Content-Disposition': 'attachment; filename="' + name + '"' } };
}

module.exports = { inventory, upload, download };
