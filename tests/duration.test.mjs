// 天候・フィールド・壁の持続ターンの自動管理:
// - 起こした側の持ち物が判明していれば (自分の持ち物は常に判明) 確認なしで 5/8 ターンに自動終了
// - 相手が起こして持ち物未判明なら、5ターン目だけ「終わったか」を聞き、続いていたら延長アイテムで確定
// - 未確定のまま上限 (8ターン) に達したら自動終了
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dex} from '../src/engine/dex.js';
import {newBattle, newTeam, newOpp, normalizeBattle, sendOut} from '../src/engine/battle.js';
import {addAct, addEvent, finishTurn, expiryCandidates, effectInfo, effectLeft} from '../src/engine/flow.js';

const usage = JSON.parse(fs.readFileSync(new URL('../docs/usage-single.json', import.meta.url)));
const B = (species, o = {}) => ({species, item: '', ability: dex.species[species].ab[0], nature: 'Serious', sp: [0, 0, 0, 0, 0, 0], moves: [], note: '', ...o});

function makeBattle() {
  const team = newTeam('single');
  team.mons = [
    B('hippowdon', {ability: 'sandstream', moves: ['swordsdance', 'reflect']}),
    B('garchomp', {ability: 'roughskin', moves: ['swordsdance']}),
    B('pelipper', {ability: 'drizzle', moves: ['hurricane']}),
  ];
  const b = newBattle({team});
  for (const s of ['tyranitar', 'pincurchin', 'gengar']) b.opp.push(newOpp(s));
  return normalizeBattle(b);
}
// 自分がつるぎのまいをしてターンを閉じる (n回)
const pass = (b, n = 1) => { for (let i = 0; i < n; i++) { addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); finishTurn(b, usage, {}); } };

test('自分の天候 (延長アイテムなし) は確認なしで5ターンに自動終了する', () => {
  const b = makeBattle();
  sendOut(b, 'me', 0, 0); // カバルドン (すなおこし、持ち物なし)
  addEvent(b, {kind: 'send', side: 'opp', to: 2}, usage);
  assert.equal(b.state.field.weather, 'Sand');
  assert.deepEqual(effectLeft(b, 'weather'), {left: 5, known: true});
  pass(b, 4);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 5ターン目
  assert.deepEqual(effectLeft(b, 'weather'), {left: 1, known: true});
  assert.equal(expiryCandidates(b).length, 0, '自分の効果は確認候補に出ない');
  finishTurn(b, usage, {});
  assert.equal(b.state.field.weather, '', '5ターン終了時に自動で消える');
});

test('自分の天候 (さらさらいわ) は確認なしで8ターン続く', () => {
  const b = makeBattle();
  b.my[0].item = 'smoothrock';
  sendOut(b, 'me', 0, 0);
  addEvent(b, {kind: 'send', side: 'opp', to: 2}, usage);
  assert.deepEqual(effectLeft(b, 'weather'), {left: 8, known: true});
  pass(b, 5);
  assert.equal(b.state.field.weather, 'Sand', '5ターンでは終わらない');
  pass(b, 2);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 8ターン目
  assert.equal(expiryCandidates(b).length, 0);
  finishTurn(b, usage, {});
  assert.equal(b.state.field.weather, '', '8ターン終了時に自動で消える');
});

test('相手の天候 (持ち物未判明) は5ターン目に聞き、続いていたらさらさらいわ確定で8ターンまで数える', () => {
  const b = makeBattle();
  b.opp[0].ability = 'sandstream';
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 0}, usage); // バンギラス (すなおこし)
  assert.equal(b.state.field.weather, 'Sand');
  assert.deepEqual(effectLeft(b, 'weather'), {left: 5, known: false});
  pass(b, 4);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 5ターン目
  const ex = expiryCandidates(b);
  assert.equal(ex.length, 1);
  assert.equal(ex[0].key, 'weather');
  finishTurn(b, usage, {expiry: [{key: 'weather', ended: false, n: 5}]});
  assert.equal(b.opp[0].item, 'smoothrock', '持ち物がさらさらいわで確定');
  assert.equal(b.state.field.weather, 'Sand');
  assert.deepEqual(effectLeft(b, 'weather'), {left: 3, known: true}, '確定後は8ターン基準で数え直す');
  pass(b, 2);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 8ターン目
  assert.equal(expiryCandidates(b).length, 0, '確定後はもう聞かない');
  finishTurn(b, usage, {});
  assert.equal(b.state.field.weather, '', '8ターン終了時に自動で消える');
});

test('相手の天候 (持ち物未判明) が5ターンで消えたらそのまま終了する', () => {
  const b = makeBattle();
  b.opp[0].ability = 'sandstream';
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 0}, usage);
  pass(b, 4);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage);
  assert.equal(expiryCandidates(b).length, 1);
  finishTurn(b, usage, {expiry: [{key: 'weather', ended: true, n: 5}]});
  assert.equal(b.state.field.weather, '');
  assert.equal(b.opp[0].item, '', '消えた場合は持ち物を確定しない');
});

test('相手の持ち物が判明済み (延長でない) なら確認なしで5ターンに自動終了する', () => {
  const b = makeBattle();
  b.opp[0].ability = 'sandstream';
  b.opp[0].item = 'leftovers';
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 0}, usage);
  assert.deepEqual(effectLeft(b, 'weather'), {left: 5, known: true});
  pass(b, 4);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage);
  assert.equal(expiryCandidates(b).length, 0, '判明済みなら聞かない');
  finishTurn(b, usage, {});
  assert.equal(b.state.field.weather, '');
});

test('相手の持ち物が判明済み (さらさらいわ) なら確認なしで8ターン続く', () => {
  const b = makeBattle();
  b.opp[0].ability = 'sandstream';
  b.opp[0].item = 'smoothrock';
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 0}, usage);
  assert.deepEqual(effectLeft(b, 'weather'), {left: 8, known: true});
  pass(b, 5);
  assert.equal(b.state.field.weather, 'Sand');
  pass(b, 3);
  assert.equal(b.state.field.weather, '', '8ターン終了時に自動で消える');
});

test('天候が途中で上書きされたら、前の天候の確認は出ない', () => {
  const b = makeBattle();
  b.opp[0].ability = 'sandstream';
  sendOut(b, 'me', 0, 0); // 自分カバルドン…ではなく相手バンギラスの砂が残る想定にするため先に相手を出す
  addEvent(b, {kind: 'send', side: 'opp', to: 0}, usage);
  // ↑ 自分もすなおこしだが、同時登場の処理で後に発動した側 (相手) の砂が残る。by は相手。
  assert.equal(b.state.field.weather, 'Sand');
  pass(b, 2); // 2ターン経過
  // 3ターン目: ペリッパーに交代してあめに上書き (自分の持ち物なし = 5ターン確定)
  addAct(b, {side: 'me', mon: 0, type: 'switch', to: 2}, usage);
  assert.equal(b.state.field.weather, 'Rain');
  finishTurn(b, usage, {});
  pass(b, 1); // 4ターン目
  addAct(b, {side: 'me', type: 'move', move: 'hurricane'}, usage); // 5ターン目 (砂なら期限だった)
  assert.equal(expiryCandidates(b).length, 0, '上書きされた砂の確認は出ない');
  finishTurn(b, usage, {});
  pass(b, 2); // 6・7ターン目 (あめは3ターン目から5ターン = 7ターン目で終了)
  assert.equal(b.state.field.weather, '', 'あめは自分の持続 (5ターン) で自動終了');
});

test('自分のリフレクター (ひかりのねんどなし) は確認なしで5ターンに自動終了する', () => {
  const b = makeBattle();
  sendOut(b, 'me', 0, 0);
  addEvent(b, {kind: 'send', side: 'opp', to: 2}, usage);
  addAct(b, {side: 'me', type: 'move', move: 'reflect'}, usage);
  assert.equal(b.state.sides.me.reflect, true);
  finishTurn(b, usage, {});
  pass(b, 3);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 5ターン目
  assert.equal(expiryCandidates(b).length, 0);
  finishTurn(b, usage, {});
  assert.equal(b.state.sides.me.reflect, false);
});

test('相手のリフレクター (持ち物未判明) は5ターン目に聞き、続いていたらひかりのねんど確定', () => {
  const b = makeBattle();
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 2}, usage); // ゲンガー
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage);
  addAct(b, {side: 'opp', mon: 2, type: 'move', move: 'reflect'}, usage);
  assert.equal(b.state.sides.opp.reflect, true);
  finishTurn(b, usage, {});
  pass(b, 3);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 5ターン目
  const ex = expiryCandidates(b);
  assert.equal(ex.length, 1);
  assert.equal(ex[0].key, 'opp.reflect');
  finishTurn(b, usage, {expiry: [{key: 'opp.reflect', ended: false, n: 5}]});
  assert.equal(b.opp[2].item, 'lightclay', '持ち物がひかりのねんどで確定');
  assert.equal(b.state.sides.opp.reflect, true);
  pass(b, 3); // 6〜8ターン目
  assert.equal(b.state.sides.opp.reflect, false, '8ターン終了時に自動で消える');
});

test('相手のフィールド (持ち物未判明) は5ターン目に聞き、続いていたらグランドコート確定', () => {
  const b = makeBattle();
  b.opp[1].ability = 'electricsurge';
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 1}, usage); // バチンウニ (エレキメイカー)
  assert.equal(b.state.field.terrain, 'Electric');
  pass(b, 4);
  addAct(b, {side: 'me', type: 'move', move: 'swordsdance'}, usage); // 5ターン目
  const ex = expiryCandidates(b);
  assert.equal(ex.length, 1);
  assert.equal(ex[0].key, 'terrain');
  finishTurn(b, usage, {expiry: [{key: 'terrain', ended: false, n: 5}]});
  assert.equal(b.opp[1].item, 'terrainextender', '持ち物がグランドコートで確定');
  assert.equal(b.state.field.terrain, 'Electric');
  pass(b, 3);
  assert.equal(b.state.field.terrain, '', '8ターン終了時に自動で消える');
});

test('じゅうりょくは5ターンで自動終了する', () => {
  const b = makeBattle();
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 2}, usage);
  addEvent(b, {kind: 'field', side: 'me', key: 'gravity', value: true}, usage);
  assert.equal(b.state.field.gravity, true);
  pass(b, 5);
  assert.equal(b.state.field.gravity, false);
});

test('effectInfo: 未確定のまま5ターンを過ぎたら上限8ターンで数える', () => {
  const b = makeBattle();
  b.opp[0].ability = 'sandstream';
  sendOut(b, 'me', 0, 1);
  addEvent(b, {kind: 'send', side: 'opp', to: 0}, usage);
  pass(b, 5); // 5ターン目の確認に答えなかった (未入力 = 続く扱い)
  assert.equal(b.state.field.weather, 'Sand');
  const info = effectInfo(b, 'weather');
  assert.equal(info.known, false);
  assert.equal(info.limit, 8);
  assert.equal(info.left, 3);
  pass(b, 3); // 8ターン目まで
  assert.equal(b.state.field.weather, '', '上限の8ターンで自動終了する');
});
