// 受けの最悪ケース警告 (worstCaseWarnings):
// 相手の持ち物が未判明なときだけ、「残りPtを攻撃に振り切り + 火力アップ持ち物」の
// 最悪ケースで落ちる技を、通常予測では落ちないものに限って警告する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {newTeam, newBuild, newBattle, newOpp, normalizeBattle, sendOut} from '../src/engine/battle.js';
import {boardContext} from '../src/engine/board.js';
import {damageRange} from '../src/engine/damage-range.js';
import {worstCaseWarnings, boostingItemCandidates} from '../src/engine/worst-case.js';

function setup({me, opp, hp = null, oppItem = '', extraOpp = []}) {
  const team = newTeam();
  team.mons = [{...newBuild(me.species), nature: me.nature, sp: me.sp, item: me.item || '', moves: ['tackle']}];
  const b = newBattle({team});
  b.opp = [{...newOpp(opp.species), moves: opp.moves, item: oppItem}, ...extraOpp];
  normalizeBattle(b);
  sendOut(b, 'me', 0, 0);
  sendOut(b, 'opp', 0, 0);
  if (hp != null) b.state.mons.me[0].hp = hp;
  return b;
}
const umbreonHB = {species: 'umbreon', nature: 'Bold', sp: [32, 0, 32, 0, 2, 0]}; // 最大HP 202
const umbreonHD = {species: 'umbreon', nature: 'Calm', sp: [32, 0, 2, 0, 32, 0]};
const warns = b => worstCaseWarnings(boardContext(b), 0);

test('火力持ち物の候補はチャンピオンズに実在するものだけ (こだわり系の火力アップはない)', () => {
  const c = boostingItemCandidates('dragonclaw');
  assert.ok(c.includes('lifeorb'));
  assert.ok(c.includes('dragonfang')); // タイプ強化
  assert.ok(c.includes('expertbelt'));
  assert.ok(c.includes('muscleband'));
  assert.ok(!c.includes('choiceband') && !c.includes('choicespecs'));
  assert.ok(boostingItemCandidates('flamethrower').includes('wiseglasses'));
  assert.deepEqual(boostingItemCandidates('swordsdance'), []); // 変化技は対象外
});

test('警告が出る: 通常予測では落ちないが、攻撃全振り+いのちのたまで落ちる', () => {
  // ブラッキー (HB, HP202) が残り35% (70.7)。通常予測の最大は61、最悪ケースは79
  const b = setup({me: umbreonHB, opp: {species: 'garchomp', moves: ['dragonclaw']}, hp: 35});
  const ctx = boardContext(b);
  assert.ok(damageRange(ctx, 'opp', 0, 0, 'dragonclaw').max < 202 * 0.35, '前提: 通常予測では落ちない');
  const w = warns(b);
  assert.equal(w.length, 1);
  assert.equal(w[0].move, 'dragonclaw');
  assert.equal(w[0].item, 'lifeorb');
  assert.equal(w[0].stat, 'atk');
  assert.ok(w[0].max >= 202 * 0.35);
});

test('特殊技でも警告が出る (特攻全振り+いのちのたま)', () => {
  // ブラッキー (HD, HP202) が残り45% (90.9)。通常予測の最大は78、最悪ケースは101
  const b = setup({me: umbreonHD, opp: {species: 'salamence', moves: ['dracometeor']}, hp: 45});
  const w = warns(b);
  assert.equal(w.length, 1);
  assert.equal(w[0].move, 'dracometeor');
  assert.equal(w[0].item, 'lifeorb');
  assert.equal(w[0].stat, 'spa');
});

test('持ち物が判明済みなら警告は出ない (通常予測に任せる)', () => {
  for (const item of ['leftovers', 'lifeorb']) {
    const b = setup({me: umbreonHB, opp: {species: 'garchomp', moves: ['dragonclaw']}, hp: 35, oppItem: item});
    assert.deepEqual(warns(b), [], `item=${item}`);
  }
});

test('Ptを振り切って火力持ち物を持っても落ちないなら警告は出ない', () => {
  // 満タンのブラッキーは最悪ケース (79) でも落ちない
  assert.deepEqual(warns(setup({me: umbreonHB, opp: {species: 'garchomp', moves: ['dragonclaw']}, hp: 100})), []);
  // 弱い攻撃側 (ピカチュウの10まんボルト) ではカビゴン (HD) は最悪ケースでも落ちない
  const b = setup({me: {species: 'snorlax', nature: 'Careful', sp: [32, 0, 2, 0, 32, 0]}, opp: {species: 'pikachu', moves: ['thunderbolt']}});
  assert.deepEqual(warns(b), []);
});

test('通常予測で既に落ちると出ている技は重複して警告しない', () => {
  // 無振りボーマンダは通常予測 (最大127%) で既にドラゴンクローで落ちる
  const b = setup({me: {species: 'salamence', nature: 'Serious', sp: [0, 0, 0, 0, 0, 0]}, opp: {species: 'garchomp', moves: ['dragonclaw']}});
  const ctx = boardContext(b);
  assert.ok(damageRange(ctx, 'opp', 0, 0, 'dragonclaw').max >= 170, '前提: 通常予測で落ちる');
  assert.deepEqual(warns(b), []);
});

test('ほかの相手が持つと判明した持ち物は候補から外す (持ち物条項)', () => {
  // 残り37% (74.7): いのちのたま (79) なら落ちるが、りゅうのキバ (73) では落ちない
  const base = {me: umbreonHB, opp: {species: 'garchomp', moves: ['dragonclaw']}, hp: 37};
  assert.equal(warns(setup(base))[0]?.item, 'lifeorb');
  const taken = setup({...base, extraOpp: [{...newOpp('gengar'), item: 'lifeorb'}]});
  assert.deepEqual(warns(taken), []);
});

test('満タンで倒れない受け手 (タスキ所持) には警告しない', () => {
  const b = setup({me: {...umbreonHB, item: 'focussash'}, opp: {species: 'garchomp', moves: ['dragonclaw']}});
  assert.deepEqual(warns(b), []);
});

test('判明していない技 (推定だけの技) は警告の対象にしない', () => {
  // 技が1つも判明していない相手 (使用率データなしでは推定技もない) からは何も出ない
  const b = setup({me: umbreonHB, opp: {species: 'garchomp', moves: []}, hp: 35});
  assert.deepEqual(warns(b), []);
});
