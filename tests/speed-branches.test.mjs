// 素早さ推定のスカーフ分岐表示: speedBranches の分岐範囲と、チップ・判明タブの文言。
// ゲンガー (種族値110) が実数値176の相手に先手を取った想定:
// スカーフなしなら実数値176以上、スカーフなら実数値118以上 (118*1.5=177) が必要。
import test from 'node:test';
import assert from 'node:assert/strict';
import {newOpp} from '../src/engine/battle.js';
import {speedBranches, inferenceChips} from '../src/engine/estimate.js';
import {knownFacts} from '../src/engine/infer-negative.js';
import {speFromCombo} from '../src/engine/assume.js';

const mask99 = fn => Array.from({length: 99}, (_, c) => (fn(c) ? '1' : '0')).join('');
const NONE = '0'.repeat(99);
const plainMask = mask99(c => speFromCombo('gengar', c) >= 176);
const scarfMask = mask99(c => Math.floor(speFromCombo('gengar', c) * 1.5) >= 176);
const oppWith = speOk => ({...newOpp('gengar'), speOk});

test('両分岐生存: 分岐ごとの実数値範囲が取り出せる', () => {
  const br = speedBranches(oppWith({plain: plainMask, scarf: scarfMask}), 'gengar');
  assert.equal(br.full.valLo, 117); // 性格下降・無振り
  assert.equal(br.full.valHi, 178); // 性格上昇・全振り
  assert.equal(br.plain.valLo, 176);
  assert.equal(br.plain.valHi, 178);
  assert.equal(br.scarf.valLo, 118);
  assert.equal(br.scarf.valHi, 178);
  assert.equal(br.merged, false);
});

test('scarfのみ生存: plain は null', () => {
  const br = speedBranches(oppWith({plain: NONE, scarf: scarfMask}), 'gengar');
  assert.equal(br.plain, null);
  assert.equal(br.scarf.valLo, 118);
});

test('plainのみ生存: scarf は null', () => {
  const br = speedBranches(oppWith({plain: plainMask, scarf: NONE}), 'gengar');
  assert.equal(br.scarf, null);
  assert.equal(br.plain.valLo, 176);
});

test('speOk がなければ null', () => {
  assert.equal(speedBranches(newOpp('gengar'), 'gengar'), null);
});

test('チップ: 先手を取られて両分岐が生きていれば「S下限以上 or スカーフ」', () => {
  const opp = oppWith({plain: plainMask, scarf: scarfMask});
  assert.deepEqual(inferenceChips(opp, 'gengar').map(c => c.text), ['S176以上 or スカーフ']);
  // 持ち物が確定していれば分岐チップは出さない
  assert.ok(!inferenceChips({...opp, item: 'leftovers'}, 'gengar').some(c => c.text.includes('or スカーフ')));
  // plain 分岐が死んでいればスカーフ濃厚の従来表示
  const scarfOnly = {...oppWith({plain: NONE, scarf: scarfMask}), scarfLikely: true};
  assert.deepEqual(inferenceChips(scarfOnly, 'gengar').map(c => c.text), ['スカーフ濃厚']);
});

test('判明タブ: 素早さの絞り込みが分岐で表示される', () => {
  const facts = knownFacts(oppWith({plain: plainMask, scarf: scarfMask}), null, 'gengar', {hp: 100, boosts: {}});
  assert.ok(facts.progress.some(t => t.includes('スカーフなし 176〜178') && t.includes('スカーフ 118〜178')), facts.progress.join(' / '));
  const plainOnly = knownFacts(oppWith({plain: plainMask, scarf: NONE}), null, 'gengar', {hp: 100, boosts: {}});
  assert.ok(plainOnly.progress.some(t => t.includes('176〜178') && t.includes('スカーフは否定')), plainOnly.progress.join(' / '));
});
