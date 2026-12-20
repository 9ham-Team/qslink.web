import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { fixture } from './helpers/database.mjs';
import auth from '../server/lib/auth.js';
import judging from '../server/lib/contest-judging.js';
import admin from '../server/lib/api/admin.js';
import me from '../server/lib/api/me.js';
import { Database } from '../server/lib/db.js';

const eventKey = 'qsl-design-2026-11';
const adminPath = '/api/admin/contests/:eventKey/judging';
const judgePath = '/api/contests/:eventKey/judging';

async function testNewJudgingMaterials() {
  const f = await createJudgingFixture();
  async function read(pattern = judgePath, viewer = 'judge1', params = {}) {
    const route = judging.routes.find(r => r.method === 'GET' && r.pattern === pattern);
    const token = viewer === 'admin' ? f.adminToken : f.judgeTokens[f.ids.indexOf(viewer)];
    if (!route.outsideTransaction) return f.db.transaction(unit => route.handler({ db: unit, user: unit.find('users', u => u.id === viewer), dataDir: f.dataDir, params: { eventKey, ...params }, query: new URLSearchParams() }));
    return route.handler({ db: f.db, config: f.config, req: { headers: { authorization: 'Bearer ' + token } }, params: { eventKey, ...params }, query: new URLSearchParams('from=1&to=3') });
  }
  async function write(pattern, body, viewer = 'admin', id = 'work1') {
    const route = judging.routes.find(r => r.method !== 'GET' && r.pattern === pattern);
    if (route.outsideTransaction) return route.handler({ db: f.db, config: f.config, req: { headers: { authorization: 'Bearer ' + f.adminToken } }, params: { eventKey }, body });
    return f.db.transaction(unit => route.handler({ db: unit, user: unit.find('users', u => u.id === viewer), params: { eventKey, id }, body }), { write: true });
  }
  try {
    await write(adminPath, { expectedRevision: 0, judgeUserIds: f.ids, deadline: new Date(Date.now() + 3600000).toISOString() });
    await write(adminPath + '/start', { expectedRevision: 1 });
    await write(judgePath + '/materials/:id/score', { expectedRevision: 0, score: 8.5, comment: 'keep me' }, 'judge1');
    await f.db.transaction(async unit => {
      await unit.client.query('UPDATE "contestJudges" SET "submittedAt"=clock_timestamp() WHERE "eventKey"=$1', [eventKey]);
      const card = structuredClone(unit.find('cards', c => c.id === 'card2'));
      unit.insert('cards', { ...card, id: 'card3', shareToken: 'new-share-token', shortToken: 'NewTok', status: 'pending' });
      unit.insert('contestWorks', { ...unit.find('contestWorks', w => w.id === 'work2'), id: 'work3', cardId: 'card3', number: 3 });
    }, { write: true });
    const before = (await read()).body;
    assert.equal(before.items.length, 2, 'unapproved cards stay out');
    await f.db.transaction(unit => {
      const entry = unit.find('contestEntries', e => e.id === 'entry');
      unit.insert('contestEntries', { ...entry, id: 'pending-entry', userId: 'outsider', status: 'pending', reviewReason: null, reviewedBy: null, reviewedAt: null });
      unit.find('cards', c => c.id === 'card3').status = 'approved';
      unit.find('cards', c => c.id === 'card3').ownerId = 'outsider';
      unit.find('contestWorks', w => w.id === 'work3').entryId = 'pending-entry';
    }, { write: true });
    assert.equal((await read()).body.items.length, 2, 'pending descriptions never enter frozen judging');
    await f.db.transaction(unit => { Object.assign(unit.find('contestEntries', e => e.id === 'pending-entry'), { status: 'rejected', reviewReason: 'Revise text' }); }, { write: true });
    assert.equal((await read()).body.items.length, 2, 'rejected descriptions never enter frozen judging');
    await f.db.transaction(unit => { Object.assign(unit.find('contestEntries', e => e.id === 'pending-entry'), { status: 'approved', reviewReason: null }); }, { write: true });
    const competing = await Promise.all([read(), read(adminPath, 'admin')]);
    assert.ok(competing.every(r => r.body.judging.totalWorks === 3), 'concurrent refreshes append once');
    const after = (await read()).body;
    assert.deepEqual(after.items.map(w => w.number), [1, 2, 3]);
    assert.deepEqual(after.items[0].score, before.items[0].score, 'old score and revision survive');
    assert.equal(after.items[2].score, null);
    assert.notEqual(after.judging.materialVersion, before.judging.materialVersion);
    assert.equal(after.judging.revision, before.judging.revision + 1);
    assert.equal(after.judging.submittedAt, null);
    const state = (await read(adminPath, 'admin')).body.judging;
    assert.ok(state.judges.every(j => j.submittedAt === null));
    const archive = await JSZip.loadAsync((await read(adminPath + '/materials.zip', 'admin')).body);
    assert.equal(JSON.parse(await archive.file('manifest.json').async('string')).materialVersion, after.judging.materialVersion);
    assert.ok(await archive.file('3/front.webp').async('nodebuffer'), 'new frozen images can be exported');
    assert.equal((await fs.readdir(path.join(f.dataDir, 'judging'))).length, 2, 'losing sync cleans its directory');
    const revision = state.revision;
    assert.equal((await read(adminPath, 'admin')).body.judging.revision, revision, 'unchanged reads do not mutate versions');
    await f.db.transaction(async unit => {
      unit.find('cards', c => c.id === 'card3').title = 'edited later';
      await unit.client.query('UPDATE "contestJudging" SET deadline=$2 WHERE id=$1', [eventKey, new Date(Date.now() - 1).toISOString()]);
      const card = structuredClone(unit.find('cards', c => c.id === 'card3'));
      unit.insert('cards', { ...card, id: 'card4', shareToken: 'late-token', shortToken: 'LatTok' });
      unit.insert('contestWorks', { ...unit.find('contestWorks', w => w.id === 'work3'), id: 'work4', cardId: 'card4', number: 4 });
    }, { write: true });
    const closed = (await read()).body;
    assert.equal(closed.items.length, 3, 'cutoff prevents adding new works');
    assert.equal(closed.items[2].title, after.items[2].title, 'existing material stays frozen');
    assert.equal(closed.judging.materialVersion, after.judging.materialVersion);
    // Withdrawal applies even after the cutoff; audit rows remain intact.
    await f.db.transaction(unit => { unit.find('cards', c => c.id === 'card1').status = 'rejected'; }, { write: true });
    const rejected = (await read()).body;
    assert.deepEqual(rejected.items.map(m => m.number), [2, 3]);
    assert.notEqual(rejected.judging.materialVersion, closed.judging.materialVersion);
    for (const viewer of ['judge1', 'admin']) await assert.rejects(read(judgePath + '/materials/:id/:side', viewer, { id: 'work1', side: 'front' }), e => e.status === 404);
    assert.equal((await read(adminPath, 'admin')).body.judging.judges[0].scoredCount, 0);
    await f.db.transaction(unit => { unit.removeWhere('cards', c => c.id === 'card2'); }, { write: true });
    assert.deepEqual((await read()).body.items.map(m => m.number), [3]);
    const withdrawnZip = await JSZip.loadAsync((await read(adminPath + '/materials.zip', 'admin')).body);
    assert.deepEqual(JSON.parse(await withdrawnZip.file('manifest.json').async('string')).items.map(m => m.number), [3]);
    const result = (await read(adminPath + '/results', 'admin')).body;
    assert.deepEqual(result.items.map(m => m.number), [3]);
    await f.db.transaction(async unit => {
      assert.equal((await unit.client.query('SELECT * FROM "contestMaterials"')).rows.length, 3);
      assert.equal((await unit.client.query('SELECT * FROM "contestScores"')).rows.length, 1);
    });
    // Reopen and prove new scores cannot target a withdrawn snapshot.
    await f.db.transaction(unit => unit.client.query('UPDATE "contestJudging" SET deadline=$2 WHERE id=$1', [eventKey, new Date(Date.now() + 3600000).toISOString()]), { write: true });
    await assert.rejects(write(judgePath + '/materials/:id/score', { expectedRevision: 1, score: 9, comment: '' }, 'judge1'), e => e.status === 404);
    for (const work of (await read()).body.items) await write(judgePath + '/materials/:id/score', { expectedRevision: 0, score: 7, comment: '' }, 'judge1', work.id);
    const ready = (await read()).body.judging;
    assert.ok((await write(judgePath + '/submit', { expectedRevision: ready.revision }, 'judge1')).body.judging.submittedAt, 'inactive audit scores do not block completion');
    // One download includes more than the former 20-entry limit, including gaps.
    await f.db.transaction(unit => {
      const source = unit.find('contestWorks', w => w.id === 'work3');
      const card = unit.find('cards', c => c.id === 'card3');
      for (let number = 5; number <= 26; number++) {
        unit.insert('cards', { ...card, id: 'card' + number, shareToken: 'share-' + number, shortToken: 'TestA' + String.fromCharCode(64 + number) });
        unit.insert('contestWorks', { ...source, id: 'work' + number, cardId: 'card' + number, number });
      }
    }, { write: true });
    const fullRoute = judging.routes.find(r => r.pattern === adminPath + '/materials.zip');
    const exportZip = query => fullRoute.handler({ db: f.db, config: f.config, req: { headers: { authorization: 'Bearer ' + f.adminToken } }, params: { eventKey }, query: new URLSearchParams(query) });
    const fullZip = await exportZip();
    const fullManifest = JSON.parse(await (await JSZip.loadAsync(fullZip.body)).file('manifest.json').async('string'));
    assert.equal(fullManifest.items.length, 24); // work3, work4, and 22 new works
    assert.ok(fullManifest.items.every(m => m.number >= 3));
    // One newly eligible image failure must not hide already-frozen scores.
    await f.db.transaction(unit => {
      const card = unit.find('cards', c => c.id === 'card3');
      unit.insert('cards', { ...card, id: 'broken-card', shareToken: 'broken-share', shortToken: 'Broken', backImage: '/uploads/missing.webp' });
      unit.insert('contestWorks', { ...unit.find('contestWorks', w => w.id === 'work3'), id: 'broken-work', cardId: 'broken-card', number: 27 });
      unit.insert('cards', { ...card, id: 'pending-card', shareToken: 'pending-share', shortToken: 'Pendng' });
      unit.insert('contestWorks', { ...unit.find('contestWorks', w => w.id === 'work3'), id: 'pending-work', cardId: 'pending-card', number: 28 });
      card.title = 'Edited after scoring';
      card.frontImage = '/uploads/replaced-original.webp';
    }, { write: true });
    const frozenBeforeFailure = (await fs.readdir(path.join(f.dataDir, 'judging'))).length;
    for (const imagePath of ['/uploads/missing.webp', '/uploads/broken.webp', 'https://invalid.test/image.png']) {
      await fs.writeFile(path.join(f.uploadsDir, 'broken.webp'), 'not an image');
      await f.db.transaction(unit => { unit.find('cards', c => c.id === 'broken-card').backImage = imagePath; }, { write: true });
      const readable = (await read()).body;
      assert.equal(readable.items.length, 24);
      assert.equal(readable.materialSyncError.number, 27);
      assert.ok(readable.materialSyncError.reason);
      assert.equal(readable.items.find(m => m.id === 'work3').title, after.items[2].title, 'editing the source never replaces the frozen title');
      assert.equal(readable.items.find(m => m.id === 'work3').score.value, 7);
      assert.equal((await read(adminPath, 'admin')).body.materialSyncError.number, 27);
      const isSyncError = e => e.status === 409 && e.code === 'MATERIALS_EXPORT_PENDING' &&
        e.fields.number === 27 && e.fields.reason === readable.materialSyncError.reason;
      await assert.rejects(exportZip(), isSyncError);
      await assert.rejects(exportZip('from=1&to=80'), isSyncError);
      await assert.rejects(exportZip('from=28&to=80'), isSyncError, 'a failed batch must not silently omit a healthy pending entry');
      const unaffected = await JSZip.loadAsync((await exportZip('from=1&to=26')).body);
      assert.deepEqual(JSON.parse(await unaffected.file('manifest.json').async('string')).items, fullManifest.items);
      await assert.rejects(exportZip('from=80&to=1'), e => e.status === 400 && e.message === e.fields.range);
      await assert.rejects(write(judgePath + '/submit', { expectedRevision: readable.judging.revision }, 'judge1'), e => e.code === 'MATERIALS_PENDING');
      assert.equal((await fs.readdir(path.join(f.dataDir, 'judging'))).length, frozenBeforeFailure, 'failed partial batch is removed');
    }
    const savedDespiteFailure = await write(judgePath + '/materials/:id/score', { expectedRevision: 1, score: 8, comment: 'can continue' }, 'judge1', 'work3');
    assert.equal(savedDespiteFailure.body.score.revision, 2);
    await assert.rejects(exportZip('from=27&to=27&skipFailed=1'), e => e.status === 409 && e.code === 'MATERIALS_EXPORT_EMPTY');
    assert.equal((await fs.readdir(path.join(f.dataDir, 'judging'))).length, frozenBeforeFailure, 'empty export leaves no staging directory');
    const partial = await exportZip('from=1&to=80&skipFailed=1');
    assert.equal(partial.headers['X-QSL-Export-Skipped'], '1;27');
    assert.match(partial.headers['Content-Disposition'], /-1-80-partial\.zip/);
    const partialZip = await JSZip.loadAsync(partial.body);
    const manifest = JSON.parse(await partialZip.file('manifest.json').async('string'));
    assert.equal(manifest.partial, true);
    assert.deepEqual(manifest.skipped, [{ number: 27, reason: '冻结图片必须使用有效站内上传路径' }]);
    assert.deepEqual(manifest.items.map(m => m.number), [...fullManifest.items.map(m => m.number), 28]);
    assert.equal(partialZip.file('27/front.webp'), null);
    const template = JSON.parse(await partialZip.file('template.json').async('string'));
    assert.deepEqual(template.items.map(m => m.number), manifest.items.map(m => m.number));
    const dir = path.join(f.dataDir, 'judging');
    const material28 = await f.db.transaction(async unit => (await unit.client.query('SELECT images FROM "contestMaterials" WHERE id=$1', ['pending-work'])).rows[0].images);
    assert.deepEqual(await fs.readdir(path.join(dir, material28.front.storageKey)), ['28-front.webp']);
    const back28 = { ...material28.front, file: '28-back.webp' };
    const setImages28 = images => f.db.transaction(unit => unit.client.query('UPDATE "contestMaterials" SET images=$2 WHERE id=$1', ['pending-work', images]), { write: true });
    await setImages28({ ...material28, back: back28 });
    await assert.rejects(exportZip('from=28&to=28'), e => e.status === 404 && e.message === '冻结图片不可用');
    const damaged = await exportZip('from=1&to=80&skipFailed=1');
    assert.equal(damaged.headers['X-QSL-Export-Skipped'], '2;27,28');
    const damagedZip = await JSZip.loadAsync(damaged.body);
    assert.equal(damagedZip.file('28/front.webp'), null, 'a bad back must not leave a good front in the archive');
    assert.deepEqual(JSON.parse(await damagedZip.file('manifest.json').async('string')).skipped.map(m => m.number), [27, 28]);
    await setImages28(material28);
    const original = await sharp(path.join(f.uploadsDir, 'original.png')).jpeg().toBuffer();
    const missingEnd = original.subarray(0, -2);
    assert.deepEqual(await judging.encodeJudgingImage(missingEnd), await judging.encodeJudgingImage(original));
    // A real scan truncation, not just a missing EOI: lose part of the last MCU row.
    const full = await sharp({ create: { width: 768, height: 1920, channels: 3, background: '#4795d4' } })
      .jpeg({ optimiseCoding: false }).toBuffer();
    const shortTail = full.subarray(0, -100);
    const withEnd = Buffer.concat([shortTail, Buffer.from([0xff, 0xd9])]);
    await assert.rejects(sharp(withEnd).webp().toBuffer(), /premature end of data segment/i);
    await assert.rejects(judging.encodeJudgingImage(full.subarray(0, Math.floor(full.length / 2))),
      e => e.fields?.images === '冻结图片解码失败', 'a decodable header alone must not authorize a damaged scan');
    const sourcePath = path.join(f.uploadsDir, 'recoverable.jpg');
    await fs.writeFile(sourcePath, shortTail);
    await f.db.transaction(unit => { unit.find('cards', c => c.id === 'broken-card').backImage = '/uploads/recoverable.jpg'; }, { write: true });
    const retry = await JSZip.loadAsync((await exportZip('from=27&to=80')).body);
    assert.deepEqual(JSON.parse(await retry.file('manifest.json').async('string')).items.map(m => m.number), [27, 28]);
    const back = await retry.file('27/back.webp').async('nodebuffer');
    const { info, data } = await sharp(back).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [768, 1920], 'keep the full frame');
    assert.ok(Math.abs(data[0] - 0x47) < 8 && Math.abs(data[2] - 0xd4) < 8, 'preserve the source colors');
    assert.deepEqual(await fs.readFile(sourcePath), shortTail, 'automatic repair leaves the uploaded original unchanged');
    const webp = await sharp(original).webp().toBuffer();
    const wrongSize = Buffer.from(webp);
    wrongSize.writeUInt32LE(webp.length + 800, 4);
    await assert.rejects(sharp(wrongSize).webp().toBuffer());
    assert.deepEqual(await judging.encodeJudgingImage(wrongSize), await judging.encodeJudgingImage(webp));
    await assert.rejects(judging.encodeJudgingImage(original.subarray(0, Math.floor(original.length / 2))),
      e => e.fields?.images === '冻结图片解码失败', 'missing JPEG pixel data must not become a judging image');
    const recovered = (await read()).body;
    assert.equal(recovered.items.length, 26);
    assert.equal(recovered.materialSyncError, undefined);
    assert.equal(recovered.items.find(m => m.id === 'work3').score.value, 8);
  } finally { await f.cleanup(); }
}

// All files live in an OS-temp directory, never an application's uploads/data.
export async function createJudgingFixture() {
  const f = await fixture();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qslink-judging-'));
  const uploadsDir = path.join(dataDir, 'uploads');
  await fs.mkdir(uploadsDir);
  const image = await sharp({ create: { width: 2200, height: 1100, channels: 3, background: '#347799' } }).png().toBuffer();
  await fs.writeFile(path.join(uploadsDir, 'original.png'), image);
  const adminToken = crypto.randomBytes(24).toString('hex');
  const judgeTokens = Array.from({ length: 5 }, () => crypto.randomBytes(24).toString('hex'));
  const extraTokens = Object.fromEntries(['author', 'outsider'].map(id => [id, crypto.randomBytes(24).toString('hex')]));
  const ids = ['judge1','judge2','judge3','judge4','judge5'];
  const now = new Date().toISOString();
  await f.db.transaction(unit => {
    for (const id of ['admin', 'author', 'outsider', ...ids]) {
      unit.insert('users', { id, username: id, email: id + '@example.test', displayName: id, callSign: '', bio: '', avatarColor: '#123456',
        role: id === 'admin' ? 'admin' : 'user', status: 'active', passwordHash: auth.hashPassword('JudgingFixture!2026'), address: null, createdAt: now, updatedAt: now });
    }
    for (const [userId, token] of [['admin', adminToken], ...Object.entries(extraTokens), ...ids.map((id,i) => [id, judgeTokens[i]])]) {
      unit.insert('sessions', { userId, token, createdAt: now, expiresAt: new Date(Date.now() + 86400000).toISOString() });
    }
    unit.insert('contestEntries', { id: 'entry', eventKey, userId: 'author', contactEmail: 'secret-author-contact@example.test', status: 'approved',
      reviewReason: null, reviewedBy: 'admin', reviewedAt: now, revision: 1, createdAt: now, updatedAt: now });
    for (let number = 1; number <= 2; number++) {
      unit.insert('cards', { id: 'card' + number, ownerId: 'author', title: number === 1 ? '=HYPERLINK("https://invalid.test")' : 'Frozen second title', callSign: '',
        band: '', mode: '', notes: '', stock: null, ratio: { w: 2, h: 1 }, frontImage: '/uploads/original.png',
        backImage: number === 1 ? '/uploads/original.png' : '', shareToken: 'private-share-token-' + number,
        status: 'approved', rejectReason: null, createdAt: now, updatedAt: now });
      unit.insert('contestWorks', { id: 'work' + number, eventKey, entryId: 'entry', cardId: 'card' + number,
        number, description: 'Frozen description ' + number, submittedAt: now, active: true });
    }
  }, { write: true });
  return { ...f, eventKey, dataDir, uploadsDir, config: { dataDir, uploadsDir }, adminToken, judgeTokens, extraTokens, ids,
    async cleanup() { await fs.rm(dataDir, { recursive: true, force: true }); await f.cleanup(); } };
}

export async function testContestJudging() {
  await testNewJudgingMaterials();
  const f = await createJudgingFixture();
  const second = new Database(f);
  const rejects = (promise, status, code) => assert.rejects(promise, error => error.status === status && (!code || error.code === code));
  async function call(method, pattern, { viewer = 'admin', id, side, body, query = '', db = f.db, reqToken } = {}) {
    const route = judging.routes.find(route => route.method === method && route.pattern === pattern);
    assert.ok(route, method + ' ' + pattern);
    if (route.outsideTransaction) {
      const token = reqToken || (viewer === 'admin' ? f.adminToken : f.extraTokens[viewer] || f.judgeTokens[f.ids.indexOf(viewer)]);
      return route.handler({ db, config: f.config, req: { headers: { authorization: token ? 'Bearer ' + token : '' } }, params: { eventKey, id, side }, body, query: new URLSearchParams(query) });
    }
    return db.transaction(unit => route.handler({ db: unit, config: f.config, dataDir: f.dataDir, uploadsDir: f.uploadsDir,
      user: viewer ? unit.find('users', u => u.id === viewer) : null, params: { eventKey, id, side }, body, query: new URLSearchParams(query) }), { write: method !== 'GET' });
  }
  const settings = () => call('GET', adminPath).then(r => r.body.judging);
  const own = (viewer = 'judge1') => call('GET', judgePath, { viewer }).then(r => r.body);
  const score = (viewer, id, value, revision = 0, options = {}) => call('PUT', judgePath + '/materials/:id/score', {
    viewer, id, body: { expectedRevision: revision, score: value, comment: 'private-comment-' + viewer }, ...options,
  });
  const configure = async (extra = {}) => call('PUT', adminPath, { body: { expectedRevision: (await settings()).revision,
    deadline: new Date(Date.now() + 3600000).toISOString(), judgeUserIds: f.ids, ...extra } });
  const start = () => settings().then(s => call('POST', adminPath + '/start', { body: { expectedRevision: s.revision } }));
  const zip = query => call('GET', adminPath + '/materials.zip', { query });
  const result = () => call('GET', adminPath + '/results').then(r => r.body);
  const setDeadline = time => f.db.transaction(unit => unit.client.query('UPDATE "contestJudging" SET deadline=$2 WHERE id=$1', [eventKey, time]), { write: true });
  try {
    await f.db.transaction(async unit => {
      const judge = unit.find('users', u => u.id === 'judge1');
      const list = admin.routes.find(r => r.method === 'GET' && r.pattern === '/api/admin/users');
      const found = await list.handler({ db: unit, user: unit.find('users', u => u.id === 'admin'), query: new URLSearchParams({ q: judge.uid, role: 'user', status: 'active' }) });
      assert.deepEqual(found.body.items.map(u => u.id), ['judge1'], 'admin judge picker supports UID');
    });
    assert.deepEqual(await settings(), { revision: 0, deadline: null, frozenAt: null, materialVersion: null, totalWorks: 0, judges: [], canViewResults: false });
    for (const pattern of [adminPath, adminPath + '/results', adminPath + '/scores.xlsx', adminPath + '/materials.zip']) {
      await rejects(call('GET', pattern, { viewer: null }), 401);
      await rejects(call('GET', pattern, { viewer: 'outsider' }), 403);
    }
    await rejects(call('GET', judgePath, { viewer: 'admin' }), 403);
    await rejects(call('GET', judgePath, { viewer: 'outsider' }), 403);
    await rejects(configure({ judgeUserIds: [...f.ids.slice(0,4), 'admin'] }), 400);
    await rejects(configure({ judgeUserIds: [...f.ids.slice(0,4), 'judge1'] }), 400);
    await rejects(configure({ deadline: '2026-02-30T00:00:00Z' }), 400);
    await rejects(configure({ deadline: '2026-12-01T00:00:00' }), 400);
    await rejects(configure({ expectedRevision: 1 }), 409, 'REVISION_CONFLICT');
    await configure();
    assert.equal((await own()).judging.isOpen, false);
    assert.deepEqual((await own()).items, []);
    await rejects(score('judge1','work1',1), 409, 'JUDGING_NOT_STARTED');
    await rejects(result(), 403);
    await rejects(call('GET', adminPath + '/scores.xlsx'), 403);
    await rejects(call('POST', judgePath + '/submit', { viewer: 'judge1', body: { expectedRevision: 0 } }), 409);
    // Only own preparation directories are removed; no source uploads touched.
    await f.db.transaction(unit => { unit.find('cards', c => c.id === 'card1').frontImage = 'https://invalid.test/private.png'; }, { write: true });
    await rejects(start(), 400);
    assert.deepEqual(await fs.readdir(path.join(f.dataDir,'judging')), []);
    assert.ok(await fs.stat(path.join(f.uploadsDir,'original.png')));
    await f.db.transaction(unit => { unit.find('cards', c => c.id === 'card1').frontImage = '/uploads/../outside.png'; }, { write: true });
    await rejects(start(), 400);
    await f.db.transaction(unit => { unit.find('cards', c => c.id === 'card1').frontImage = '/uploads/original.png'; }, { write: true });
    const originalBytes = await fs.readFile(path.join(f.uploadsDir, 'original.png'));
    await fs.truncate(path.join(f.uploadsDir, 'original.png'), 10 * 1024 * 1024 + 1);
    await rejects(start(), 400);
    await fs.writeFile(path.join(f.uploadsDir, 'original.png'), originalBytes);
    const competingStarts = await Promise.allSettled([start(), start()]);
    assert.equal(competingStarts.filter(r => r.status === 'fulfilled').length, 1, 'only one concurrent start can finalize');
    assert.equal(competingStarts.filter(r => r.status === 'rejected').length, 1);
    assert.equal((await fs.readdir(path.join(f.dataDir, 'judging'))).length, 1, 'losing preparation cleans only its own directory');
    const started = competingStarts.find(r => r.status === 'fulfilled').value.body.judging;
    assert.equal(started.revision, 2);
    assert.match(started.materialVersion, /^[a-f0-9]{64}$/);
    assert.equal(started.totalWorks, 2);
    await configure({ judgeUserIds: [...f.ids].reverse() });
    assert.equal((await settings()).materialVersion, started.materialVersion);
    assert.equal((await own()).judging.slot, 1, 'reordering preserves judge slots');
    for (const [viewer, allowed] of [['judge1', true], ['outsider', false], ['admin', false]]) {
      const overview = await f.db.transaction(unit => me.routes.find(r => r.pattern === '/api/me/overview').handler({ db: unit, user: unit.find('users', u => u.id === viewer) }));
      assert.equal(overview.body.canJudgeContest, allowed);
    }
    await rejects(start(), 409, 'JUDGING_STARTED');
    const ownBefore = await own();
    assert.equal(ownBefore.judging.slot, 1);
    assert.equal(ownBefore.judging.revision, 0);
    assert.ok(ownBefore.items.every(w => w.score === null));
    assert.equal(ownBefore.items[1].backUrl, null);
    assert.ok(!JSON.stringify(ownBefore).includes('private-share'));
    const updateUser = (id, body) => f.db.transaction(unit => admin.routes.find(r => r.method === 'PUT' && r.pattern === '/api/admin/users/:id').handler({
      db: unit, user: unit.find('users', u => u.id === 'admin'), params: { id }, body,
    }), { write: true });
    await rejects(updateUser('judge1', { newPassword: 'Replacement!2026' }), 409, 'JUDGING_ACCOUNT_LOCKED');
    await updateUser('judge1', { role: 'admin' });
    await rejects(updateUser('judge1', { newPassword: 'Replacement!2026' }), 409, 'JUDGING_ACCOUNT_LOCKED');
    await updateUser('judge1', { role: 'user' });
    await updateUser('outsider', { newPassword: 'Replacement!2026' });
    const imageRoute = judgePath + '/materials/:id/:side';
    await rejects(call('GET', imageRoute, { viewer: null, id: 'work1', side: 'front' }), 401);
    await rejects(call('GET', imageRoute, { viewer: 'outsider', id: 'work1', side: 'front' }), 403);
    await rejects(call('GET', imageRoute, { viewer: 'judge1', id: 'work1', side: 'nope' }), 404);
    const imageBefore = (await call('GET', imageRoute, { viewer: 'judge1', id: 'work1', side: 'front' })).body;
    assert.equal((await sharp(imageBefore).metadata()).width, 1920);
    assert.equal((await sharp(imageBefore).metadata()).height, 960);
    for (const body of [{ score: 10.1 }, { score: -1 }, { score: 0.11 }, { score: '5' }, { comment: 'x'.repeat(1001) }, { comment: '\0' }, { expectedRevision: -1 }]) {
      await rejects(score('judge1','work1',5,0,{ body: { expectedRevision: 0, score: 5, comment: '', ...body } }), 400);
    }
    await rejects(score('admin','work1',5), 403);
    await rejects(score('outsider','work1',5), 403);
    await rejects(score('judge1','missing',5), 404);
    const concurrent = await Promise.allSettled([score('judge1','work1',0), score('judge1','work1',10,0,{ db: second })]);
    assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(concurrent.find(r => r.status === 'rejected').reason.code, 'REVISION_CONFLICT');
    assert.equal((await own()).judging.revision, 1);
    await rejects(call('POST', judgePath + '/submit', { viewer: 'judge1', body: { expectedRevision: 1 } }), 409, 'JUDGING_INCOMPLETE');
    assert.equal((await own('judge2')).items[0].score, null);
    const progressText = JSON.stringify(await settings());
    assert.ok(!progressText.includes('private-comment') && !progressText.includes('value') && !progressText.includes('humanScore'));
    assert.equal((await settings()).judges[0].scoredCount, 1);
    await rejects(result(), 403);
    await rejects(call('GET', adminPath + '/scores.xlsx'), 403);
    // The material export has no input from the private score collection.
    const firstZip = (await zip('from=1&to=2')).body;
    const archive = await JSZip.loadAsync(firstZip);
    const manifest = JSON.parse(await archive.file('manifest.json').async('string'));
    const template = JSON.parse(await archive.file('template.json').async('string'));
    assert.equal(manifest.materialVersion, started.materialVersion);
    assert.equal(manifest.items.length, 2);
    assert.equal(template.items[0].aiScore, null);
    const allZipText = (await Promise.all(Object.values(archive.files).filter(file => !file.dir && !file.name.endsWith('.webp')).map(file => file.async('string')))).join('');
    for (const secret of ['private-comment','private-share','secret-author-contact','storageKey','userId','submittedAt','judge1','passwordHash','humanScore']) assert.ok(!allZipText.includes(secret), secret + ' excluded');
    assert.deepEqual(await archive.file('1/front.webp').async('nodebuffer'), imageBefore);
    assert.equal(JSON.parse(await (await JSZip.loadAsync((await zip('')).body)).file('manifest.json').async('string')).items.length, 2);
    for (const query of ['from=1', 'to=2', 'from=2&to=1', 'from=0&to=2', 'from=1.2&to=2']) await rejects(zip(query), 400);
    await rejects(zip('from=50&to=51'), 404);
    // Editing source text and bytes cannot alter still-eligible frozen material.
    await f.db.transaction(unit => {
      unit.find('cards', c => c.id === 'card1').title = 'changed source title';
      unit.find('contestWorks', w => w.id === 'work1').description = 'changed source description';
    }, { write: true });
    await fs.unlink(path.join(f.uploadsDir,'original.png'));
    assert.deepEqual((await own()).items.map(({ title, description }) => ({ title, description })), ownBefore.items.map(({ title, description }) => ({ title, description })));
    assert.deepEqual((await call('GET', imageRoute, { viewer: 'judge1', id: 'work1', side: 'front' })).body, imageBefore);
    const laterArchive = await JSZip.loadAsync((await zip('from=1&to=2')).body);
    assert.deepEqual(Object.keys(laterArchive.files), Object.keys(archive.files));
    for (const name of Object.keys(archive.files)) {
      assert.deepEqual(await laterArchive.file(name)?.async('nodebuffer'), await archive.file(name)?.async('nodebuffer'), 'frozen ZIP content stays fixed: ' + name);
    }
    // Completion confirmation is optional progress, not a lock or a condition for scoring results.
    const values = [0, 6.1, 7.2, 8.3, 10];
    for (const [index, viewer] of f.ids.entries()) {
      const before = await own(viewer);
      await score(viewer, 'work1', values[index], before.items[0].score?.revision || 0);
      if (index < 4) await score(viewer, 'work2', 10);
      const ready = await own(viewer);
      await rejects(call('POST', judgePath + '/submit', { viewer, body: { expectedRevision: ready.judging.revision - 1 } }), 409, 'REVISION_CONFLICT');
      if (index === 0) {
        const confirmed = (await call('POST', judgePath + '/submit', { viewer, body: { expectedRevision: ready.judging.revision } })).body.judging;
        assert.ok(confirmed.submittedAt);
        assert.equal(confirmed.isOpen, true);
        await rejects(call('POST', judgePath + '/submit', { viewer, body: { expectedRevision: ready.judging.revision } }), 409, 'REVISION_CONFLICT');
        const repeated = (await call('POST', judgePath + '/submit', { viewer, body: { expectedRevision: confirmed.revision } })).body.judging;
        assert.equal(repeated.revision, confirmed.revision + 1, 'current revision permits repeated confirmation');
        const edited = await score(viewer, 'work1', 1, ready.items[0].score.revision);
        assert.equal(edited.body.score.value, 1, 'a confirmed score can actually change before cutoff');
        assert.equal(edited.body.judging.submittedAt, null, 'editing after confirmation clears the marker');
        assert.equal(edited.body.judging.revision, repeated.revision + 1);
        assert.equal(edited.body.judging.isOpen, true);
        assert.equal((await own(viewer)).judging.submittedAt, null, 'marker clear persists');
        assert.equal((await settings()).judges[0].submittedAt, null);
        await rejects(call('POST', judgePath + '/submit', { viewer, body: { expectedRevision: repeated.revision } }), 409, 'REVISION_CONFLICT');
        await score(viewer, 'work1', values[index], edited.body.score.revision);
      }
    }
    assert.ok((await settings()).judges.every(j => j.submittedAt === null));
    await rejects(result(), 403);
    await rejects(call('GET', adminPath + '/scores.xlsx'), 403);
    // Hold the shared writer lock across the deadline; queued writes must use actual time, not BEGIN now().
    await setDeadline(new Date(Date.now() + 180).toISOString());
    let locked;
    const hasLock = new Promise(resolve => { locked = resolve; });
    let release;
    const releaseLock = new Promise(resolve => { release = resolve; });
    const blocker = f.db.transaction(async () => { locked(); await releaseLock; }, { write: true });
    await hasLock;
    const waiting = score('judge5', 'work1', 2, 1, { db: second });
    // Attach the rejection handler immediately to avoid an unhandled rejection while releasing the lock.
    const closedWrite = rejects(waiting, 409, 'JUDGING_CLOSED');
    await new Promise(resolve => setTimeout(resolve, 260));
    release();
    await blocker;
    await closedWrite;
    const partial = await result();
    assert.equal(partial.items[0].complete, true);
    assert.equal(partial.items[0].humanScore, 36, 'five saved scores count even when no judge has a completion marker');
    assert.ok(partial.items[0].scores.every(s => s.submittedAt === null));
    assert.equal(partial.items[1].complete, false);
    assert.equal(partial.items[1].humanScore, null, 'missing score is never filled with zero');
    assert.equal(partial.items[1].scores.length, 4);
    await rejects(score('judge5','work1',2,1), 409, 'JUDGING_CLOSED');
    await rejects(score('judge5','work2',10), 409, 'JUDGING_CLOSED');
    await rejects(call('POST', judgePath + '/submit', { viewer: 'judge5', body: { expectedRevision: 1 } }), 409, 'JUDGING_CLOSED');
    assert.equal((await own('judge5')).judging.isOpen, false);
    assert.equal((await own('judge5')).items[0].score.value, 10);
    // Fixture-only clock rewind adds the missing saved score without any completion confirmation.
    await setDeadline(new Date(Date.now() + 3600000).toISOString());
    await score('judge5', 'work2', 10);
    await setDeadline(new Date(Date.now() - 1).toISOString());
    const complete = await result();
    await updateUser('judge2', { newPassword: 'Replacement!2026' });
    assert.equal(complete.items[0].humanScore, 36);
    assert.equal(complete.items[1].humanScore, 50);
    assert.equal(complete.items[0].complete, true);
    assert.deepEqual(complete.items.map(i => i.number), [1,2], 'no ranking');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await call('GET', adminPath + '/scores.xlsx')).body);
    assert.equal(workbook.getWorksheet('人工评审').getCell('C2').value, ownBefore.items[0].title, 'formula-like user text is a string');
    assert.equal(workbook.getWorksheet('人工评审').getCell('F2').value, 36);
    assert.match(workbook.getWorksheet('评审说明').getCell('B4').value, /截止前可提前评分并随时修改/);
    assert.match(workbook.getWorksheet('评审说明').getCell('B4').value, /缺分不补0/);
    assert.ok(complete.judges.every(j => j.submittedAt === null));
    await f.db.transaction(unit => { unit.find('users', u => u.id === 'judge1').status = 'banned'; }, { write: true });
    await rejects(own('judge1'), 403);
    await rejects(call('GET', imageRoute, { viewer: 'judge1', id: 'work1', side: 'front' }), 403);
    await f.db.transaction(unit => { unit.removeWhere('users', u => u.id === 'judge1'); }, { write: true });
    const retained = await result();
    assert.equal(retained.items[0].humanScore, 36);
    assert.equal(retained.items[0].scores[0].comment, 'private-comment-judge1');
    assert.equal(retained.judges[0].userId, 'judge1');
    const replacementIds = ['outsider', ...f.ids.slice(1)];
    const oldRevision = (await settings()).revision;
    await configure({ judgeUserIds: replacementIds });
    await rejects(configure({ judgeUserIds: replacementIds, expectedRevision: oldRevision }), 409, 'REVISION_CONFLICT');
    await rejects(own('judge1'), 401);
    const replacement = await own('outsider');
    assert.ok(replacement.items.every(item => item.score === null), 'replacement never inherits scores');
    assert.equal((await own('judge2')).items[0].score.value, 6.1, 'retained judge keeps saved score');
    assert.equal((await settings()).materialVersion, started.materialVersion);
    await rejects(result(), 403, 'FORBIDDEN');
    await rejects(call('GET', adminPath + '/scores.xlsx'), 403);
    const archived = await f.db.transaction(async unit => (await unit.client.query('SELECT * FROM "contestJudgingChanges" WHERE "eventKey"=$1 ORDER BY id DESC LIMIT 1', [eventKey])).rows[0]);
    assert.ok(archived.previousScores.some(score => score.slot === 1 && score.comment === 'private-comment-judge1'));
    await setDeadline(new Date(Date.now() - 1).toISOString());
    assert.equal((await result()).items[0].complete, false, 'removed scores do not contribute to results');
    await configure({ judgeUserIds: ['outsider', 'author', ...f.ids.slice(2)] });
    await rejects(own('judge2'), 403);
    await rejects(score('judge2', 'work1', 9), 403);
    assert.ok((await own('author')).items.every(item => item.score === null));
    assert.equal((await own('judge3')).items[0].score.value, 7.2);
    const frozenDir = path.join(f.dataDir, 'judging', (await fs.readdir(path.join(f.dataDir,'judging')))[0]);
    await fs.writeFile(path.join(frozenDir,'1-front.webp'), 'corrupt');
    await rejects(call('GET', imageRoute, { viewer: 'judge3', id: 'work1', side: 'front' }), 409, 'MATERIAL_INTEGRITY');
  } finally { await second.close(); await f.cleanup(); }
}
