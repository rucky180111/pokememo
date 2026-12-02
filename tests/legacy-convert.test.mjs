import test from 'node:test';
import assert from 'node:assert/strict';
import {dex} from '../src/engine/dex.js';
import {newBattle, newTeam, newOpp, normalizeBattle, sendOut, condOf} from '../src/engine/battle.js';
import {addAct, addEvent, finishTurn, canReplay, convertLegacyBattle, editAct} from '../src/engine/flow.js';

const B = (species, o = {}) => ({species, ability: dex.species[species].ab[0], nature: 'Serious', sp: [0, 0, 0, 0, 0, 0], item: '', moves: [], ...o});
function battle() {
  const t = newTeam(); t.mons = [B('snorlax')];
  const b = newBattle({team: t});
  b.opp = [B('snorlax'), B('garchomp')].map(o => ({...newOpp(o.species), ...o}));
  normalizeBattle(b); sendOut(b, 'me', 0, 0); sendOut(b, 'opp', 0, 0);
  return b;
}
// 現行形式で記録する (出来事は item/field/status/boost、行動は通常攻撃のみ = 旧形式にもあった種類だけを使う)
function record(b) {
  addEvent(b, {side: 'opp', mon: 0, kind: 'item', item: 'leftovers'}, null);
  addEvent(b, {kind: 'field', side: 'me', key: 'weather', value: 'Sun'}, null);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'bodyslam', hpAfter: 70, sameTurn: true}, null);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'bodyslam', hpAfter: 80, sameTurn: true}, null);
  finishTurn(b, null, {});
  addEvent(b, {side: 'opp', mon: 0, kind: 'status', status: 'par'}, null);
  addEvent(b, {side: 'me', mon: 0, kind: 'boost', stat: 'atk', delta: 1}, null);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'bodyslam', hpAfter: 55, sameTurn: true}, null);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'bodyslam', hpAfter: 60, sameTurn: true}, null);
  finishTurn(b, null, {});
  return b;
}
// 旧形式 (コミット 6281ecb より前) の形にする: b.start がなく、全行動・出来事に入力の控え (in) がなく、
// 出来事の値は表示文 (text) の中にしか残っていない。行動は当時の addAct が付けていた項目だけに絞る。
function oldify(b) {
  delete b.start;
  for (const t of b.turns) {
    delete t.end; delete t.undoEnd;
    t.acts = t.acts.map(a => a.type === 'event'
      ? {side: a.side, mon: a.mon, type: 'event', kind: a.kind, text: a.text, sp: a.sp, auto: a.auto, flags: {}}
      : {side: a.side, mon: a.mon, type: a.type, move: a.move, to: a.to ?? null, mega: !!a.mega, target: a.target || null,
         flags: {...a.flags}, sp: a.sp, vs: a.vs, ...(a.hits ? {hits: a.hits} : {}), ...(a.atkItem ? {atkItem: a.atkItem} : {}),
         ...(a.defItem ? {defItem: a.defItem} : {}), ...(a.hpAfter != null ? {hpAfter: a.hpAfter} : {}), ...(a.toSp ? {toSp: a.toSp} : {}), auto: a.auto});
  }
  return b;
}
const finalOf = b => ({hpMe: condOf(b, 'me', 0).hp, hpOpp: condOf(b, 'opp', 0).hp, status: condOf(b, 'opp', 0).status,
  atk: condOf(b, 'me', 0).boosts.atk, weather: b.state.field.weather, item: b.opp[0].item});

test('旧形式の変換: 変換でき、最終盤面は変わらず、過去を直すと以降が再計算される', () => {
  const b = oldify(record(battle()));
  assert.equal(canReplay(b), false, '旧形式はそのままでは修正できない');
  const before = finalOf(b);
  const r = convertLegacyBattle(b, null);
  assert.deepEqual(r, {ok: true, converted: true});
  assert.equal(canReplay(b), true, '変換後は現行形式と同じく修正できる');
  assert.deepEqual(finalOf(b), before, '変換で最終盤面は変わらない');
  // ターン1の自分の攻撃 (残りHP 70%) を 40% に直すと、ターン2開始時点の相手HPも 40% になる
  const ai = b.turns[0].acts.findIndex(a => a.type === 'move' && a.side === 'me');
  assert.equal(editAct(b, 0, ai, {side: 'me', mon: 0, type: 'move', move: 'bodyslam', hpAfter: 40}, null), true);
  assert.equal(b.turns[1].before.state.mons.opp[0].hp, 40);
});

test('旧形式の変換: 最終盤面が記録と矛盾する場合は変換せず、データは無事', () => {
  const b = oldify(record(battle()));
  condOf(b, 'opp', 0).hp = 33; // 記録からは到達しないHPに書き換えた状態を模す
  const snap = JSON.stringify(b);
  const r = convertLegacyBattle(b, null);
  assert.equal(r.ok, false);
  assert.match(r.reason, /一致しない/);
  assert.equal(JSON.stringify(b), snap, '対戦データは一切変更されない');
  assert.equal(canReplay(b), false);
});

test('旧形式の変換: 開始時の盤面が残っていない場合は理由を返して諦める', () => {
  const b = oldify(record(battle()));
  delete b.turns[0].before; // 6ターンを超えた旧対戦では先頭ターンの before が消えている
  const snap = JSON.stringify(b);
  const r = convertLegacyBattle(b, null);
  assert.equal(r.ok, false);
  assert.match(r.reason, /開始時の盤面が残っていない/);
  assert.equal(JSON.stringify(b), snap);
});

test('旧形式の変換: 表示文から復元できない出来事がある場合は変換しない', () => {
  const b = oldify(record(battle()));
  b.turns[0].acts.push({side: 'opp', mon: 0, type: 'event', kind: 'residual', text: 'たべのこしの回復', sp: 'snorlax', auto: [], flags: {}});
  const snap = JSON.stringify(b);
  const r = convertLegacyBattle(b, null);
  assert.equal(r.ok, false);
  assert.match(r.reason, /復元できない/);
  assert.equal(JSON.stringify(b), snap);
  assert.equal(canReplay(b), false);
});

test('旧形式の変換: 既に修正できる対戦には何もしない', () => {
  const b = record(battle());
  assert.equal(canReplay(b), true);
  const snap = JSON.stringify(b);
  assert.deepEqual(convertLegacyBattle(b, null), {ok: true, converted: false});
  assert.equal(JSON.stringify(b), snap);
});
