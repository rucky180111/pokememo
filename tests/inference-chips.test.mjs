// 型の推定チップ (inferenceChips): 絞り込めた結論だけを短い文にし、絞れていない能力は出さない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {newTeam, newBuild, newBattle, newOpp, normalizeBattle, sendOut} from '../src/engine/battle.js';
import {addAct, replay} from '../src/engine/flow.js';
import {inferenceChips} from '../src/engine/estimate.js';
import {comboOf, comboSP} from '../src/engine/assume.js';

const mask99 = fn => Array.from({length: 99}, (_, c) => (fn(c) ? '1' : '0')).join('');
const texts = (opp, sid = 'garchomp') => inferenceChips(opp, sid).map(c => c.text);

test('絞り込みがなければ何も出さない', () => {
  assert.deepEqual(texts(newOpp('garchomp')), []);
  // 絞り込み済みでも範囲が全域なら結論は言えない
  assert.deepEqual(texts({...newOpp('garchomp'), statOk: {atk: '1'.repeat(99)}}), []);
});

test('確定ケース: 性格上昇+Pt32 で固定なら特化確定', () => {
  const opp = {...newOpp('garchomp'), statOk: {atk: mask99(c => c === comboOf(1.1, 32))}};
  assert.deepEqual(texts(opp), ['A特化確定']);
});

test('確定ケース: Pt が1点に固定なら Pt確定、0 なら無振り確定', () => {
  const opp = {...newOpp('garchomp'), statOk: {spa: mask99(c => comboSP(c) === 0)}};
  assert.deepEqual(texts(opp), ['C無振り確定']);
  const hp = {...newOpp('garchomp'), statOk: {hp: '0'.repeat(32) + '1'}};
  assert.deepEqual(texts(hp), ['H全振り確定']);
});

test('範囲が狭まったケース: Pt の下限が半分以上なら厚め・濃厚', () => {
  assert.deepEqual(texts({...newOpp('garchomp'), statOk: {atk: mask99(c => comboSP(c) >= 16)}}), ['A厚め']);
  const def = Array.from({length: 33 * 99}, (_, i) => (comboSP(i % 99) >= 16 ? '1' : '0')).join('');
  assert.deepEqual(texts({...newOpp('garchomp'), statOk: {def}}), ['B厚め']);
});

test('スカーフでないと説明がつかない行動順はスカーフ濃厚', () => {
  assert.deepEqual(texts({...newOpp('garchomp'), scarfLikely: true}), ['スカーフ濃厚']);
});

test('受けたダメージから: 満タンから倒す火力は A特化濃厚 になり、再生後も保たれる', () => {
  const team = newTeam();
  team.mons = [{...newBuild('garchomp'), item: 'leftovers', nature: 'Adamant', sp: [0, 32, 0, 0, 0, 0], moves: ['dragonclaw']}];
  const b = newBattle({team});
  b.opp = [{...newOpp('garchomp'), ability: 'roughskin', item: 'leftovers', moves: ['dragonclaw']}];
  normalizeBattle(b);
  sendOut(b, 'me', 0, 0);
  sendOut(b, 'opp', 0, 0);
  addAct(b, {side: 'opp', type: 'move', move: 'dragonclaw', hpAfter: 0, exact: true}, null);
  assert.deepEqual(texts(b.opp[0]), ['A特化濃厚']);
  replay(b, null);
  assert.deepEqual(texts(b.opp[0]), ['A特化濃厚']);
});

test('与えたダメージから: 硬い相手は H振り濃厚・B特化濃厚 になる', () => {
  const team = newTeam();
  team.mons = [{...newBuild('garchomp'), item: 'leftovers', nature: 'Adamant', sp: [0, 32, 0, 0, 0, 0], moves: ['earthquake']}];
  const b = newBattle({team});
  b.opp = [{...newOpp('tyranitar'), item: 'leftovers', moves: ['stoneedge']}];
  normalizeBattle(b);
  sendOut(b, 'me', 0, 0);
  sendOut(b, 'opp', 0, 0);
  addAct(b, {side: 'me', type: 'move', move: 'earthquake', hpAfter: 36}, null);
  assert.deepEqual(texts(b.opp[0], 'tyranitar'), ['H振り濃厚', 'B特化濃厚']);
});
