import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {serve} from './serve.mjs';
import {newTeam, newBuild, newBattle, newOpp, normalizeBattle} from '../src/engine/battle.js';
const {server, url} = await serve();
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1180, height: 820}, hasTouch: true});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('.bottomnav');
  const team = newTeam();
  team.mons = [
    {...newBuild('garchomp'), item: 'garchompite', moves: ['earthquake', 'dragonclaw']},
    {...newBuild('rotomwash'), moves: ['voltswitch', 'hydropump']},
    {...newBuild('snorlax'), moves: ['bodyslam']},
    {...newBuild('pikachu'), moves: ['thunderbolt']},
  ];
  const b = newBattle({team});
  b.opp = [newOpp('charizard'), newOpp('lucario'), newOpp('umbreon')];
  normalizeBattle(b);
  b.pick.me = [];
  await page.evaluate(async b => { await window.__pokememo.store.saveBattle(b); }, b);
  await page.goto(`${url}#/battle/${b.id}`);
  await page.locator('.select').waitFor();
  const cov = page.locator('.sel-coverage');
  await cov.waitFor();
  // 選出前は案内だけ
  assert.match(await cov.innerText(), /選出を選ぶと/);
  // ガブリアスとロトムを選出する
  await page.locator('.sel-mon').nth(0).click();
  await page.locator('.sel-mon').nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll('.sel-coverage .cov-table tbody tr').length >= 3);
  const covText = await cov.innerText();
  assert.match(covText, /ルカリオ/);
  assert.match(covText, /じしん/); // ルカリオへの打点はガブリアスのじしん
  assert.match(covText, /勝てる|五分|厳しい/); // 判定バッジ
  assert.match(covText, /メガ相性/);
  assert.match(covText, /メガガブリアス/);
  assert.match(covText, /メガリザードン/);
  // 選出を変えると表が追随する: ガブリアスを外すとルカリオの打点からじしんが消える
  await page.locator('.sel-mon').nth(0).click();
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.sel-coverage .cov-table tbody tr')];
    const luc = rows.find(r => r.innerText.includes('ルカリオ'));
    return luc && !luc.innerText.includes('じしん');
  });
  assert.deepEqual(errors, []);
  console.log('ok: 選出カバー表とメガ相性マトリクスが選出画面に出て、選出変更に追随する');
} finally {
  await browser?.close();
  server.close();
}
