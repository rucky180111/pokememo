// 相手の判明技のPP残数: 記録した使用回数から数える (ppLeft は両側共通)。
// 消費ルールは自分の側と同一: 外し・まもられても消費し、行動不能では消費しない。
// プレッシャーの相手に使うと2減る。残数は0でクランプする。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dex} from '../src/engine/dex.js';
import {newBattle, newTeam, newOpp, normalizeBattle, sendOut} from '../src/engine/battle.js';
import {addAct, finishTurn, ppLeft, replay} from '../src/engine/flow.js';

const usage = JSON.parse(fs.readFileSync(new URL('../docs/usage-single.json', import.meta.url)));
const B = (species, o = {}) => ({species, item: '', ability: dex.species[species].ab[0], nature: 'Serious', sp: [0, 0, 0, 0, 0, 0], moves: [], note: '', ...o});

function battle(mine, opp) {
  const team = newTeam();
  team.mons = mine;
  const b = normalizeBattle(Object.assign(newBattle({team}), {start: null}));
  for (const s of opp) b.opp.push(newOpp(s));
  const nb = normalizeBattle(b);
  sendOut(nb, 'me', 0, 0); sendOut(nb, 'opp', 0, 0);
  return nb;
}
// 1ターン: 相手が技を使い、自分はつるぎのまいで受けてターンを閉じる
const turn = (b, move, o = {}) => {
  addAct(b, {side: 'opp', type: 'move', move, ...o}, usage);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage);
  finishTurn(b, usage, {});
};
const mine = () => [B('garchomp', {moves: ['swordsdance', 'earthquake', 'dragonclaw']}), B('hippowdon')];

test('相手の判明技: 使用回数ぶんだけ残りPPが減る', () => {
  const b = battle(mine(), ['garchomp']);
  turn(b, 'dragonclaw', {hpAfter: 88});
  turn(b, 'stoneedge', {hpAfter: 80});
  turn(b, 'dragonclaw', {hpAfter: 68});
  turn(b, 'stoneedge', {hpAfter: 60});
  turn(b, 'dragonclaw', {hpAfter: 48});
  assert.deepEqual(ppLeft(b, 'opp', 0, 'dragonclaw'), {left: 13, max: 16});
  assert.deepEqual(ppLeft(b, 'opp', 0, 'stoneedge'), {left: 6, max: 8});
  // 使っていない技は満タンのまま
  assert.deepEqual(ppLeft(b, 'opp', 0, 'earthquake'), {left: 12, max: 12});
});

test('相手の技: 外し・まもられても消費し、行動不能では消費しない (自分の側と同じ)', () => {
  const b = battle(mine(), ['garchomp']);
  turn(b, 'dragonclaw', {miss: true});
  turn(b, 'dragonclaw', {protect: true});
  turn(b, 'dragonclaw', {cant: true});
  assert.deepEqual(ppLeft(b, 'opp', 0, 'dragonclaw'), {left: 14, max: 16}, '消費は外し+まもるの2回ぶんだけ');
  // 自分の側でも同じ扱い
  const b2 = battle(mine(), ['garchomp']);
  addAct(b2, {side: 'me', type: 'move', move: 'dragonclaw', miss: true}, usage);
  addAct(b2, {side: 'me', type: 'move', move: 'dragonclaw', cant: true}, usage);
  assert.deepEqual(ppLeft(b2, 'me', 0, 'dragonclaw'), {left: 15, max: 16});
});

test('プレッシャー: 相手が自分のプレッシャー持ちに技を使うと2ずつ減る', () => {
  const b = battle([B('weavile', {ability: 'pressure', moves: ['swordsdance']}), B('hippowdon')], ['garchomp']);
  turn(b, 'dragonclaw', {hpAfter: 70});
  turn(b, 'dragonclaw', {hpAfter: 40});
  assert.deepEqual(ppLeft(b, 'opp', 0, 'dragonclaw'), {left: 12, max: 16}, '2回使用で4消費');
});

test('プレッシャー: 相手がプレッシャー持ちだと、自分の技も2ずつ減る (従来どおり)', () => {
  const b = battle(mine(), ['weavile']);
  b.opp[0].ability = 'pressure';
  addAct(b, {side: 'me', type: 'move', move: 'earthquake', hpAfter: 50}, usage);
  assert.deepEqual(ppLeft(b, 'me', 0, 'earthquake'), {left: 10, max: 12});
});

test('PP切れ: 最大まで使うと0になり、それ以上減らない', () => {
  const b = battle(mine(), ['garchomp']);
  for (let i = 0; i < 9; i++) turn(b, 'stoneedge', {hpAfter: 95 - i * 3});
  assert.deepEqual(ppLeft(b, 'opp', 0, 'stoneedge'), {left: 0, max: 8});
});

test('再生 (replay) 後も相手の残りPPは同じ', () => {
  const b = battle(mine(), ['garchomp']);
  turn(b, 'dragonclaw', {hpAfter: 88});
  turn(b, 'dragonclaw', {miss: true});
  turn(b, 'dragonclaw', {cant: true});
  const before = ppLeft(b, 'opp', 0, 'dragonclaw');
  replay(b, usage);
  assert.deepEqual(ppLeft(b, 'opp', 0, 'dragonclaw'), before);
  assert.deepEqual(before, {left: 14, max: 16});
});
