// 想定外の先行への警告フラグ (t.speWarn): 推定に反する行動順が起きたターンにだけ、理由つきで印が付く。
// 検出は inferSpeeds が絞り込み前の候補で行い、endTurn がターンへ保存する。推定エンジン自体は変えない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {dex} from '../src/engine/dex.js';
import {newBattle, newTeam, newOpp, normalizeBattle, sendOut} from '../src/engine/battle.js';
import {addAct, finishTurn} from '../src/engine/flow.js';
import {inferSpeeds} from '../src/engine/infer.js';
import {SPE_COMBOS, speFromCombo} from '../src/engine/assume.js';

const B = (species, o = {}) => ({species, ability: dex.species[species].ab[0], nature: 'Serious', sp: [0, 0, 0, 0, 0, 0], item: '', moves: [], ...o});
function battle(mine, opps) {
  const t = newTeam(); t.mons = [mine];
  const b = newBattle({team: t});
  b.opp = opps.map(o => ({...newOpp(o.species), ...o}));
  normalizeBattle(b);
  sendOut(b, 'me', 0, 0);
  sendOut(b, 'opp', 0, 0);
  return b;
}
const FAST_GAR = () => B('garchomp', {nature: 'Jolly', sp: [0, 0, 0, 0, 0, 32]}); // 素早さ 169
const mask = fn => Array.from({length: SPE_COMBOS}, (_, c) => (fn(c) ? '1' : '0')).join('');
const NONE = '0'.repeat(SPE_COMBOS);
const act = (side, move) => ({side, mon: 0, type: 'move', move, hpUnknown: true, sameTurn: true});

test('(a) 想定外の先行: スカーフでないと説明がつかない先行で警告が立つ', () => {
  const b = battle(FAST_GAR(), [B('milotic')]); // ミロカロスは最速でも 133 < 169
  addAct(b, act('opp', 'scald'));
  addAct(b, act('me', 'earthquake'));
  finishTurn(b, null, {});
  assert.deepEqual(b.turns[0].speWarn, [{mon: 0, kind: 'scarf'}]);
  assert.equal(b.opp[0].scarfLikely, true, '警告の根拠は素早さ推定にも反映される');
});

test('(d) 推定どおりの行動順では警告は立たない', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, act('me', 'earthquake'));
  addAct(b, act('opp', 'scald'));
  finishTurn(b, null, {});
  assert.equal(b.turns[0].speWarn, undefined);
  assert.ok(b.opp[0].speOk, '推定自体は絞り込まれる');
  assert.ok(!b.opp[0].scarfLikely);
});

test('(b) 優先度技の先行は警告しない (比較自体をしない)', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  const speWarns = [];
  inferSpeeds(b, {acts: [
    {side: 'opp', mon: 0, type: 'move', move: 'quickattack', flags: {}},
    {side: 'me', mon: 0, type: 'move', move: 'earthquake', flags: {}},
  ]}, {speWarns});
  assert.deepEqual(speWarns, []);
  assert.equal(b.opp[0].speOk, null);
});

test('(c) 行動順が不明 (noOrder) のターンは警告しない', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  addAct(b, act('opp', 'scald'));
  addAct(b, act('me', 'earthquake'));
  finishTurn(b, null, {noOrder: true});
  assert.equal(b.turns[0].speWarn, undefined);
  assert.equal(b.opp[0].speOk, null, '順序不明では推定自体をしない');
});

test('推定の上限より速い先行は「推定と矛盾 (faster)」の警告が立つ', () => {
  const b = battle(FAST_GAR(), [B('garchomp')]);
  b.opp[0].speOk = {plain: mask(c => speFromCombo('garchomp', c) <= 120), scarf: NONE};
  const speWarns = [];
  inferSpeeds(b, {acts: [
    {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', flags: {}},
    {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', flags: {}},
  ]}, {speWarns});
  assert.deepEqual(speWarns, [{mon: 0, kind: 'faster'}]);
  assert.ok(b.opp[0].speOk.plain.includes('1'), '矛盾する観測では推定を更新しない');
});

test('推定の下限より遅い相手に先行すると「推定より遅い (slower)」の警告が立つ', () => {
  const b = battle(B('garchomp'), [B('garchomp')]); // 自分は無振り (素早さ 122)
  b.opp[0].speOk = {plain: mask(c => speFromCombo('garchomp', c) >= 150), scarf: NONE};
  const speWarns = [];
  inferSpeeds(b, {acts: [
    {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', flags: {}},
    {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', flags: {}},
  ]}, {speWarns});
  assert.deepEqual(speWarns, [{mon: 0, kind: 'slower'}]);
});

test('スカーフ濃厚が既に出ている相手には警告を重ねない', () => {
  const b = battle(FAST_GAR(), [B('milotic')]);
  b.opp[0].speOk = {plain: NONE, scarf: mask(c => Math.floor(speFromCombo('milotic', c) * 1.5) >= 169)};
  b.opp[0].scarfLikely = true;
  const speWarns = [];
  inferSpeeds(b, {acts: [
    {side: 'opp', mon: 0, type: 'move', move: 'scald', flags: {}},
    {side: 'me', mon: 0, type: 'move', move: 'earthquake', flags: {}},
  ]}, {speWarns});
  assert.deepEqual(speWarns, []);
});
