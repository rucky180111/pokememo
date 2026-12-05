// 倒れて動けなかったターンの素早さ推定:
// 相手の技で自分のポケモンが倒れて技を出せなかったターンは、相手先手が確定するので
// 実数値 ≧ 自分の素早さとして絞り込む。逆向き (自分の技で相手が倒れた) も同様。
// 交代で出てきたポケモンが倒れた場合と、優先度技で倒れた場合は比較に使わない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {dex} from '../src/engine/dex.js';
import {newBattle, newTeam, newOpp, normalizeBattle, sendOut} from '../src/engine/battle.js';
import {addAct, finishTurn} from '../src/engine/flow.js';
import {SPE_COMBOS, speFromCombo} from '../src/engine/assume.js';

const B = (species, o = {}) => ({species, ability: dex.species[species].ab[0], nature: 'Serious', sp: [0, 0, 0, 0, 0, 0], item: '', moves: [], ...o});
function battle(mine, opps) {
  const t = newTeam(); t.mons = Array.isArray(mine) ? mine : [mine];
  const b = newBattle({team: t});
  b.opp = opps.map(o => ({...newOpp(o.species), ...o}));
  normalizeBattle(b);
  sendOut(b, 'me', 0, 0);
  sendOut(b, 'opp', 0, 0);
  return b;
}
const FAST_GAR = () => B('garchomp', {nature: 'Jolly', sp: [0, 0, 0, 0, 0, 32]}); // 素早さ 169
const NONE = '0'.repeat(SPE_COMBOS);

test('相手の技で倒れて動けなかったターン: 自分の行動がなくても素早さが絞れる', () => {
  const b = battle(FAST_GAR(), [B('milotic')]); // ミロカロスは最速でも 133 < 169
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'scald', hpAfter: 0, sameTurn: true});
  const log = finishTurn(b, null, {});
  assert.ok(b.opp[0].speOk, '推定が入る');
  assert.equal(b.opp[0].speOk.plain, NONE, 'スカーフなしでは説明がつかない');
  assert.ok(b.opp[0].speOk.scarf.includes('1'));
  assert.equal(b.opp[0].scarfLikely, true);
  assert.ok(log.some(x => x.includes('先に動いて倒したため')), 'ログに根拠が出る');
});

test('行動不能として記録されていても、攻撃の後なら比較に使う', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'scald', hpAfter: 0, sameTurn: true});
  addAct(b, {side: 'me', mon: 0, type: 'move', cant: true, sameTurn: true});
  finishTurn(b, null, {});
  assert.ok(b.opp[0].speOk);
  assert.equal(b.opp[0].speOk.plain, NONE);
});

test('自分の技で相手が倒れて動けなかったターン: 相手 ≦ 自分で絞れる', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'earthquake', hpAfter: 0, sameTurn: true});
  const log = finishTurn(b, null, {});
  assert.ok(b.opp[0].speOk, '推定が入る');
  assert.ok(b.opp[0].speOk.plain.split('').every(c => c === '1'), 'スカーフなしなら全配分が可能 (最速133 ≦ 169)');
  for (let i = 0; i < SPE_COMBOS; i++)
    assert.equal(b.opp[0].speOk.scarf[i] === '1', Math.floor(speFromCombo('milotic', i) * 1.5) <= 169, `combo ${i}`);
  assert.ok(log.some(x => x.includes('倒れて動けなかったため')), 'ログに根拠が出る');
});

test('優先度技で倒れたターンは比較に使わない', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'quickattack', hpAfter: 0, sameTurn: true});
  finishTurn(b, null, {});
  assert.equal(b.opp[0].speOk, null);
});

test('自分の優先度技で相手が倒れたターンも比較に使わない', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'quickattack', hpAfter: 0, sameTurn: true});
  finishTurn(b, null, {});
  assert.equal(b.opp[0].speOk, null);
});

test('交代で出てきたポケモンが倒れたターンは比較に使わない', () => {
  const b = battle([B('rotomwash'), FAST_GAR()], [B('milotic')]);
  addAct(b, {side: 'me', mon: 0, type: 'switch', to: 1, sameTurn: true});
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'scald', hpAfter: 0, sameTurn: true});
  finishTurn(b, null, {});
  assert.equal(b.opp[0].speOk, null);
});

test('行動不能が攻撃より前に記録されていたら比較に使わない (眠り・まひ等)', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, {side: 'me', mon: 0, type: 'move', cant: true, sameTurn: true});
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'scald', hpAfter: 0, sameTurn: true});
  finishTurn(b, null, {});
  assert.equal(b.opp[0].speOk, null);
});

test('倒れていない (HPが残った) だけでは比較に使わない', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'scald', hpAfter: 40, sameTurn: true});
  finishTurn(b, null, {});
  assert.equal(b.opp[0].speOk, null);
});
