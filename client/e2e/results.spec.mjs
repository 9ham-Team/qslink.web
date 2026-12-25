import { test, expect } from './fixtures.mjs';
import { readFile } from 'node:fs/promises';

const path = '/events/qsl-design-2026-11/results';
const api = '/api/contests/qsl-design-2026-11';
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
  const { demoAccounts } = await (await request.get('/api/config')).json();
  const account = demoAccounts[1];
  const session = await (await request.post('/api/auth/login', {data:{identifier:account.id, password:account.pass}})).json();
  await page.goto('/');
  await page.evaluate(({session, path}) => {
    window.__appTest.api.setToken(session.token);
    window.__appTest.setUser(session.user);
    window.__appTest.navigate(path);
  }, {session,path});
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
  const target = cards.find(c => c.owner.id !== session.user.id && c.stock !== 0);
  await page.route('**/api/cards/' + target.id, async route => {
    const data = await (await route.fetch()).json();
    await route.fulfill({json:{...data, card:{...data.card, contestAward:2, canApply:true, myExchange:null}}});
  });
  await page.evaluate(id => window.__appTest.navigate('/card/' + id), target.id);
  await expect(page.locator('.g-detail .g-award').first()).toContainText('亚军');
  await page.locator('[data-apply]').click();
  const modal = page.locator('.f-xreq-card');
  await expect(modal.locator('.g-award')).toContainText('第一届QSLink杯QSL卡片设计大赛亚军');
  await modal.screenshot({path:info.outputPath('badge.png')});
  expect(errors).toEqual([]);
});
