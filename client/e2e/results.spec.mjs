import { test, expect } from './fixtures.mjs';
import { readFile } from 'node:fs/promises';

const path = '/events/qsl-design-2026-11/results';
const api = '/api/contests/qsl-design-2026-11';

async function signIn(page, request) {
  const { demoAccounts } = await (await request.get('/api/config')).json();
  const account = demoAccounts[1];
  const session = await (await request.post('/api/auth/login', {data:{identifier:account.id, password:account.pass}})).json();
  await page.goto('/');
  await page.evaluate(session => {
    window.__appTest.api.setToken(session.token);
    window.__appTest.setUser(session.user);
  }, session);
  return session;
}

test('results separate entrants and entries, filter and download a printable certificate', async ({page, request}, info) => {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const cards = (await (await request.get('/api/cards?sort=popular&limit=24')).json()).items;
  const items = ['山间电波', '海岸信标', '晨曦', '一张来自远方的 QSL 卡'].map((title, i) => ({
    id: 'cw_' + i, number: 21 + i, title, username: 'Operator' + (i || 1), callSign: 'TEST' + (i || 1),
    workRank: i + 1, userRank: i || 1, best: i !== 1, mine: i < 2, frontImage: cards[i % cards.length].frontImage,
    ai: 24.3, judges: 42.75, votes: 18 - i, total: 85.05 - i,
  }));
  await page.route('**' + api + '/results', route => route.fulfill({json:{published:true, items}}));
  const pdf = Buffer.from('%PDF-1.4\n% test certificate\n%%EOF');
  await page.route('**' + api + '/certificate?format=a4', route => route.fulfill({contentType:'application/pdf',body:pdf}));
  await signIn(page, request);
  await page.evaluate(route => window.__appTest.navigate(route), path);
  const board = page.locator('.g-results');
  await expect(board.locator('.entry')).toHaveCount(3);
  await expect(board.locator('[data-place="2"]')).toContainText('晨曦');
  await expect(board.locator('.entry').first()).toContainText('85.05');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect.poll(() => board.locator('.art img').evaluateAll(imgs => imgs.filter(img => img.naturalWidth > 0).length)).toBe(3);
  await page.screenshot({path:info.outputPath('results.png'), fullPage:true});
  await board.getByRole('button',{name:/作品榜/}).click();
  await expect(board.locator('.entry')).toHaveCount(4);
  await board.getByRole('searchbox').fill('022');
  await expect(board.locator('.entry')).toHaveCount(1);
  await expect(board.locator('.entry')).toContainText('海岸信标');
  await board.getByRole('button',{name:'只看我的'}).click();
  await expect(board.locator('.entry')).toHaveCount(2);
  const selector = board.getByRole('combobox', {name:'奖状格式'});
  await expect(selector).toHaveValue('a4');
  await expect(selector.locator('option')).toHaveCount(5);
  await selector.selectOption('png');
  const png = Buffer.from([137,80,78,71,13,10,26,10]);
  await page.route('**' + api + '/certificate?format=png', route => route.fulfill({contentType:'image/png',body:png}));
  const pngDownload = page.waitForEvent('download');
  await board.getByRole('button',{name:/下载电子奖状/}).click();
  expect(await readFile(await (await pngDownload).path())).toEqual(png);
  await selector.selectOption('a4');
  const pending = page.waitForEvent('download');
  await board.getByRole('button',{name:/下载电子奖状/}).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('QSLink-CUP-2026-01-a4.pdf');
  expect(await readFile(await download.path())).toEqual(pdf);
  await board.locator('header a').click();
  await expect(page.locator('.f-contest')).toBeVisible();
  await page.goBack();
  await expect(board.locator('.entry')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('account badge follows the callsign in the gallery, card details, profile and exchange request', async ({page, request}, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const cards = (await (await request.get('/api/cards?sort=popular&limit=24')).json()).items;
  const session = await signIn(page, request);
  const target = cards.find(c => c.owner.id !== session.user.id && c.stock !== 0);
  const owner = { ...target.owner, displayName: 'Operator', callSign: 'TEST2', contestAward: 2 };
  const exploreRanks = [2, 1, 3];
  await page.route('**/api/cards?*', route => route.fulfill({json:{
    items: cards.slice(0, 3).map((card, i) => ({
      ...card,
      owner: { ...owner, callSign: 'TEST' + exploreRanks[i], contestAward: exploreRanks[i] },
    })),
    page: 1, pages: 1, total: 3, limit: 12
  }}));
  await page.evaluate(() => window.__appTest.navigate('/explore'));
  const grid = page.locator('.g-explore__grid');
  await expect(grid.locator('.owner-line .owner-call + .g-award')).toHaveCount(3);
  await expect(grid.locator('.qsl-tile-info > .g-award')).toHaveCount(0);
  await expect(grid.locator('.g-award').first()).toHaveAttribute('title', /第一届QSLink杯QSL卡片设计大赛 · 亚军/);
  const badge = grid.locator('.g-award').first();
  await expect(badge.getByText('第一届QSLink杯', { exact:true })).toBeVisible();
  await expect(badge.getByText('QSL卡片设计大赛', { exact:false })).toBeVisible();
  await expect(badge.locator('strong')).toContainText('亚军');
  expect(await badge.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight <= 34)).toBe(true);
  const rankStyles = await Promise.all([1, 2, 3].map(r =>
    grid.locator(`.g-award[data-rank="${r}"]`).evaluate(el => {
      const s = getComputedStyle(el);
      return { backgroundColor: s.backgroundColor, color: s.color };
    }),
  ));
  expect(rankStyles[0]).toEqual({ backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(139, 83, 5)' });
  expect(rankStyles[1].backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(rankStyles[1].color).toBe('rgb(65, 90, 118)');
  expect(rankStyles[2]).toEqual({ backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(143, 70, 37)' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await grid.screenshot({path:info.outputPath('owner-badges.png')});
  await page.route('**/api/cards/' + target.id, async route => {
    const data = await (await route.fetch()).json();
    await route.fulfill({json:{...data, owner, card:{...data.card, owner, canApply:true, myExchange:null}}});
  });
  await page.evaluate(id => window.__appTest.navigate('/card/' + id), target.id);
  const detailAward = page.locator('.g-detail__owner .owner-call + .g-award');
  await expect(detailAward).toContainText('QSL卡片设计大赛 · 亚军');
  expect(await detailAward.evaluate(el => {
    const badge = el.getBoundingClientRect();
    const call = el.previousElementSibling.getBoundingClientRect();
    return badge.left >= call.right && badge.top < call.bottom && badge.bottom > call.top;
  })).toBe(true);
  await page.locator('.g-detail__owner').screenshot({path:info.outputPath('detail.png')});
  await page.route('**/api/public/spaces/' + owner.uid + '*', async route => {
    const data = await (await route.fetch()).json();
    const spaceCards = (data.cards?.items || []).map((card, i) => ({
      ...card,
      owner: { ...card.owner, displayName: owner.displayName, callSign: owner.callSign, contestAward: i === 0 ? 1 : 3 },
    }));
    await route.fulfill({json:{
      ...data,
      user:{...data.user, displayName:owner.displayName, callSign:owner.callSign, contestAward:2},
      cards: data.cards ? { ...data.cards, items: spaceCards } : data.cards,
    }});
  });
  await page.locator('.g-detail__owner a').click();
  await expect(page.locator('.g-space__name .g-space__call + .g-award')).toHaveAttribute('aria-label', /亚军/);
  await expect(page.locator('.g-space__name .g-award')).toContainText('QSL卡片设计大赛 · 亚军');
  expect(await page.locator('.g-space__name .g-award').evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  if (await page.locator('.g-space__grid .g-award').count() > 0) {
    const spaceCardBgs = await page.locator('.g-space__grid .g-award').evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
    for (const bg of spaceCardBgs) expect(bg).not.toBe('rgba(0, 0, 0, 0)');
  }
  await page.locator('.g-space__hero').screenshot({path:info.outputPath('profile.png')});
  await page.goBack();
  await page.locator('[data-apply]').click();
  const modal = page.locator('.f-xreq-card');
  await expect(modal.locator('.owner-line .owner-call + .g-award')).toHaveAttribute('aria-label', '第一届QSLink杯QSL卡片设计大赛 · 亚军');
  await modal.screenshot({path:info.outputPath('badge.png')});
  expect(errors).toEqual([]);
});
