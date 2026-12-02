import test from 'node:test';
import assert from 'node:assert/strict';
import {koVsCurrentHp} from '../src/engine/team-damage.js';

// moveDamageVsTeam (受ける側全員へのダメージ一覧) は、盤面の予測表示が対象切替式に変わったため撤去した。
// ここでは残った koVsCurrentHp (選出カバー表が使用) の判定だけを検証する。
test('koVsCurrentHp: 確定/乱数/無効/ひんしの判定', () => {
  const r = (minPct, maxPct) => ({ok: true, minPct, maxPct});
  assert.deepEqual(koVsCurrentHp(r(50, 60), 50), {kind: 'sure', label: '確1', hits: 1, sureHits: 1});
  assert.equal(koVsCurrentHp(r(40, 60), 50).label, '乱1');
  assert.equal(koVsCurrentHp(r(40, 60), 50).kind, 'maybe');
  assert.equal(koVsCurrentHp(r(30, 40), 100).label, '乱3'); // 最大で3発、最小だと4発
  assert.equal(koVsCurrentHp(r(30, 40), 60).label, '確2'); // どちらで数えても2発
  assert.equal(koVsCurrentHp(r(0, 0), 100).kind, 'immune');
  assert.equal(koVsCurrentHp(r(50, 60), 0).kind, 'fainted');
  assert.equal(koVsCurrentHp(null, 100), null);
  assert.equal(koVsCurrentHp({ok: false}, 100), null);
});

test('koVsCurrentHp: 確定数はフルHPでなく現在の残りHP基準で出す', () => {
  const r = (minPct, maxPct) => ({ok: true, minPct, maxPct});
  // フルHPなら2発以上かかる相手でも、残り25%なら確1になる
  assert.equal(koVsCurrentHp(r(30, 40), 100).label, '乱3');
  assert.deepEqual(koVsCurrentHp(r(30, 40), 25), {kind: 'sure', label: '確1', hits: 1, sureHits: 1});
});
