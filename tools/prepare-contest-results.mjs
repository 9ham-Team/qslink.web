import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// Offline only: discard the embedded photos, individual reviews and account details.
const [, , input, output = 'data/qsl-design-2026-11-results.json'] = process.argv;
assert(input && output.endsWith('.json'), 'node tools/prepare-contest-results.mjs <xlsx> [output.json]');
const book = new ExcelJS.Workbook();
await book.xlsx.readFile(input);
function rows(name, idColumn) {
  const sheet = book.getWorksheet(name);
  const result = [];
  sheet.eachRow((row, index) => {
    if (index < 4 || !/^cw_[a-z0-9]+$/.test(row.getCell(idColumn).text)) return;
    const fields = row.values.map(value => value?.formula ? value.result : value);
    result.push(fields);
  });
  return result;
}
const users = rows('用户排名', 7);
const works = rows('综合得分', 5);
assert.equal(users.length, 77);
assert.equal(works.length, 106);
const cents = n => Math.round(n * 100);
const rank = (list, column, score) => 1 + list.filter(row => row[column] > score).length;
const items = works.map(row => {
  const [, , workRank, userRank, number, id, , account, , a, b, c, , , , votes, judges, total] = row;
  const ai = cents(a + b + c) / 100;
  const user = users.find(row => row[2] === account);
  assert(user && user[1] === userRank && userRank === rank(users, 3, user[3]), '用户排名异常 #' + number);
  assert.equal(workRank, rank(works, 17, total), '作品排名异常 #' + number);
  assert.equal(cents(ai) + cents(votes) + cents(judges), cents(total), '综合评分异常 #' + number);
  const best = user[7] === id;
  assert(user[3] >= total && (!best || (user[3] === total && user[5] === number && user[4] === workRank)));
  return { id, number, workRank, userRank, best, ai, judges, votes, total };
});
assert.equal(new Set(items.map(item => item.id)).size, works.length);
assert.equal(new Set(items.map(item => item.number)).size, works.length);
assert.equal(items.filter(item => item.best).length, users.length);
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({ eventKey: 'qsl-design-2026-11', items }) + '\n');
console.log('SHA-256:', createHash('sha256').update(JSON.stringify(items)).digest('hex'));
console.log(output, works.length, 'works,', users.length, 'users');
