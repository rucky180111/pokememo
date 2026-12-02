// 「起きなかったこと」からの否定証拠 (engine/infer-negative.js と flow.js の組み込み)。
// 否定は、起きたはずの現象の結果が実際に記録・観測できている場合に限る。
// HP不明の行動からは否定しないことを、各否定で対で確認する。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dex} from '../src/engine/dex.js';
import {newTeam, newBuild, newBattle, newOpp, normalizeBattle, sendOut, setHP, condOf} from '../src/engine/battle.js';
import {addAct, finishTurn, replay} from '../src/engine/flow.js';
import {oppView} from '../src/engine/assume.js';
import {knownFacts, denyFact} from '../src/engine/infer-negative.js';
import {boardContext} from '../src/engine/board.js';
import {worstCaseWarnings} from '../src/engine/worst-case.js';

const usage = JSON.parse(fs.readFileSync(new URL('../docs/usage-single.json', import.meta.url)));

function battle(mine, opps) {
  const team = newTeam();
  team.mons = [{...newBuild(mine.species), nature: mine.nature || 'Serious', sp: mine.sp || [0, 0, 0, 0, 0, 0], ability: mine.ability || '', item: mine.item || '', moves: mine.moves || []}];
  if (mine.bench) team.mons.push({...newBuild(mine.bench)});
  const b = newBattle({team});
  b.opp = opps.map(s => newOpp(s));
  normalizeBattle(b);
  sendOut(b, 'me', 0, 0);
  sendOut(b, 'opp', 0, 0);
  return b;
}
const denied = (b, kind, id, mon = 0) => (b.opp[mon].deniedFacts || []).some(d => d.kind === kind && d.id === id);

test('いのちのたま: 攻撃後のHPが観測できて自傷がなければ否定する', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, atkHpAfter: 100, sameTurn: true}, usage);
  assert.ok(b.opp[0].itemNot.includes('lifeorb'));
  assert.ok(denied(b, 'item', 'lifeorb'));
  const f = b.opp[0].deniedFacts.find(d => d.id === 'lifeorb');
  assert.equal(f.turn, 1);
  assert.match(f.reason, /自傷/);
});

test('いのちのたま: 攻撃後のHPが不明なら否定しない', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, sameTurn: true}, usage);
  assert.ok(!b.opp[0].itemNot?.includes('lifeorb'));
});

test('いのちのたま: 自傷と矛盾しないHP (90%) では否定しない', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, atkHpAfter: 90, sameTurn: true}, usage);
  assert.ok(!b.opp[0].itemNot?.includes('lifeorb'));
});

test('いのちのたま: 自傷が記録されたら持ち物が確定し、否定はしない', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, selfFx: ['lifeorb'], atkHpAfter: 90, sameTurn: true}, usage);
  assert.equal(b.opp[0].item, 'lifeorb');
  assert.ok(!b.opp[0].itemNot?.includes('lifeorb'));
});

test('いのちのたま: selfAsked の控えがあれば、HP未入力でも「起きなかった」を否定に使う', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, selfAsked: ['lifeorb'], sameTurn: true}, usage);
  assert.ok(b.opp[0].itemNot.includes('lifeorb'));
  assert.ok(denied(b, 'item', 'lifeorb'));
});

test('ゴツゴツメット/さめはだ: 接触技のあと攻撃側のHPが変わらなければ否定する', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['garchomp']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 70, atkHpAfter: 100, sameTurn: true}, usage);
  assert.ok(b.opp[0].itemNot.includes('rockyhelmet'));
  assert.ok(b.opp[0].abilityNot.includes('roughskin'));
  assert.ok(denied(b, 'item', 'rockyhelmet'));
  assert.ok(denied(b, 'ability', 'roughskin'));
});

test('ゴツゴツメット/さめはだ: 攻撃側のHPが不明なら否定しない', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['garchomp']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 70, sameTurn: true}, usage);
  assert.ok(!b.opp[0].itemNot?.includes('rockyhelmet'));
  assert.ok(!b.opp[0].abilityNot?.includes('roughskin'));
});

test('ゆうばく: 接触技で倒したあと攻撃側が無傷なら否定する', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garbodor']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'bodyslam', hpAfter: 0, atkHpAfter: 100, sameTurn: true}, usage);
  assert.ok(condOf(b, 'opp', 0).fainted);
  assert.ok(b.opp[0].abilityNot.includes('aftermath'));
  assert.ok(denied(b, 'ability', 'aftermath'));
});

test('きあいのタスキ: 満タンから1発で倒れたら否定する。満タンでなければ否定しない', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['gengar']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'earthquake', hpAfter: 0, sameTurn: true}, usage);
  assert.ok(b.opp[0].itemNot.includes('focussash'));
  assert.ok(denied(b, 'item', 'focussash'));

  const b2 = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['gengar']);
  setHP(b2, 'opp', 0, 80);
  addAct(b2, {side: 'me', mon: 0, type: 'move', move: 'earthquake', hpAfter: 0, sameTurn: true}, usage);
  assert.ok(!b2.opp[0].itemNot?.includes('focussash'));
});

test('オボン/オレン: HPが半分を跨いで減ったのに回復しなかったら否定する', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  setHP(b, 'opp', 0, 60);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 40, sameTurn: true}, usage);
  assert.ok(b.opp[0].itemNot.includes('sitrusberry'));
  assert.ok(b.opp[0].itemNot.includes('oranberry'));
});

test('オボン/オレン: もともと半分以下だった場合と、実の発動が記録された場合は否定しない', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  setHP(b, 'opp', 0, 45);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 30, sameTurn: true}, usage);
  assert.ok(!b.opp[0].itemNot?.includes('sitrusberry'));

  const b2 = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  setHP(b2, 'opp', 0, 60);
  addAct(b2, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 45, defItem: {item: 'sitrusberry', consumed: true}, sameTurn: true}, usage);
  assert.ok(!b2.opp[0].itemNot?.includes('sitrusberry'));
});

test('半減実: 弱点技を受けて発動しなかったら、そのタイプの実を否定する', () => {
  const b = battle({species: 'rotomwash', ability: 'levitate'}, ['milotic']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'thunderbolt', hpAfter: 70, sameTurn: true}, usage);
  assert.ok(b.opp[0].itemNot.includes('wacanberry'));
  assert.ok(denied(b, 'item', 'wacanberry'));

  const b2 = battle({species: 'rotomwash', ability: 'levitate'}, ['milotic']);
  addAct(b2, {side: 'me', mon: 0, type: 'move', move: 'icebeam', hpAfter: 70, sameTurn: true}, usage);
  assert.ok(!b2.opp[0].itemNot?.includes('yacheberry'));
  assert.ok(!b2.opp[0].itemNot?.includes('wacanberry'));
});

test('治す実: まひになっても治らなかったら、キーのみとラムのみを否定する', () => {
  const b = battle({species: 'rotomwash', ability: 'levitate'}, ['milotic']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'thunderwave', inflict: 'par', sameTurn: true}, usage);
  assert.equal(condOf(b, 'opp', 0).status, 'par');
  assert.ok(b.opp[0].itemNot.includes('cheriberry'));
  assert.ok(b.opp[0].itemNot.includes('lumberry'));
});

test('たべのこし: ターン終了時のHPが観測できて回復がなければ否定する', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  setHP(b, 'opp', 0, 50);
  finishTurn(b, usage, {residual: [], finalHp: {opp0: 50}});
  assert.ok(b.opp[0].itemNot.includes('leftovers'));
  assert.ok(denied(b, 'item', 'leftovers'));
});

test('たべのこし: 終了時HPが説明できない変化 (回復分だけ増えた) なら否定しない', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  setHP(b, 'opp', 0, 50);
  finishTurn(b, usage, {residual: [], finalHp: {opp0: 56}});
  assert.ok(!b.opp[0].itemNot?.includes('leftovers'));
});

test('たべのこし: 回復が選ばれて記録されたら否定しない', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  setHP(b, 'opp', 0, 50);
  finishTurn(b, usage, {residual: [{side: 'opp', mon: 0, key: 'leftovers'}], finalHp: {opp0: 56}});
  assert.ok(!b.opp[0].itemNot?.includes('leftovers'));
  assert.equal(b.opp[0].item, 'leftovers');
});

test('あめうけざら: あめのターン終了時に回復がなければ否定する', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['pelipper']);
  b.state.field.weather = 'Rain';
  setHP(b, 'opp', 0, 50);
  finishTurn(b, usage, {residual: [], finalHp: {opp0: 50}});
  assert.ok(b.opp[0].abilityNot.includes('raindish'));
  assert.ok(denied(b, 'ability', 'raindish'));
});

test('だっしゅつボタン/レッドカード: 攻撃を受けて倒れず場に残ったら否定する', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin', bench: 'snorlax'}, ['milotic', 'gengar']);
  b.pick.opp = [0, 1];
  b.pick.me = [0, 1];
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 60, sameTurn: true}, usage);
  finishTurn(b, usage, {});
  assert.ok(b.opp[0].itemNot.includes('ejectbutton'));
  assert.ok(b.opp[0].itemNot.includes('redcard'));
});

test('だっしゅつボタン: 相手がそのターンに交代していたら区別できないので否定しない (レッドカードは攻撃側が残ったので否定できる)', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin', bench: 'snorlax'}, ['milotic', 'gengar']);
  b.pick.opp = [0, 1];
  b.pick.me = [0, 1];
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 60, sameTurn: true}, usage);
  addAct(b, {side: 'opp', mon: 0, type: 'switch', to: 1, sameTurn: true}, usage);
  finishTurn(b, usage, {});
  assert.ok(!b.opp[0].itemNot?.includes('ejectbutton'));
  assert.ok(b.opp[0].itemNot?.includes('redcard'));
});

test('だっしゅつボタン/レッドカード: どちらの側にも控えがいなければ否定しない', () => {
  const b = battle({species: 'garchomp', nature: 'Jolly', sp: [2, 32, 0, 0, 0, 32], ability: 'roughskin'}, ['milotic']);
  addAct(b, {side: 'me', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 60, sameTurn: true}, usage);
  finishTurn(b, usage, {});
  assert.ok(!b.opp[0].itemNot?.includes('ejectbutton'));
  assert.ok(!b.opp[0].itemNot?.includes('redcard'));
});

test('否定は oppView の持ち物候補から外れ、最悪ケース警告の候補にも入らない', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, atkHpAfter: 100, sameTurn: true}, usage);
  const view = oppView(b.opp[0], usage);
  assert.ok(!(view.items || []).some(([id]) => id === 'lifeorb'));
  assert.notEqual(view.build.item, 'lifeorb');
});

test('否定は再生 (replay) しても残り、重複しない', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  addAct(b, {side: 'opp', mon: 0, type: 'move', move: 'dragonclaw', hpAfter: 80, atkHpAfter: 100, sameTurn: true}, usage);
  assert.ok(denied(b, 'item', 'lifeorb'));
  assert.ok(replay(b, usage));
  assert.ok(b.opp[0].itemNot.includes('lifeorb'));
  assert.equal(b.opp[0].deniedFacts.filter(d => d.id === 'lifeorb').length, 1);
});

test('knownFacts: 確定・否定・途中経過が分かれて返る。何もなければ空', () => {
  const b = battle({species: 'snorlax', ability: 'thickfat'}, ['garchomp']);
  const empty = knownFacts(b.opp[0], null, 'garchomp', condOf(b, 'opp', 0));
  assert.deepEqual(empty, {confirmed: [], denied: [], progress: []});

  denyFact(b, 0, 'item', 'lifeorb', 2, '2ターン目: 自傷がなかった', null);
  const view = oppView(b.opp[0], usage);
  const facts = knownFacts(b.opp[0], view, 'garchomp', condOf(b, 'opp', 0));
  assert.ok(facts.denied.some(f => f.text.includes('いのちのたま') && f.reason.includes('自傷')));
  assert.ok(facts.progress.some(f => f.includes('持ち物の候補')));
  b.opp[0].item = 'leftovers';
  const facts2 = knownFacts(b.opp[0], oppView(b.opp[0], usage), 'garchomp', condOf(b, 'opp', 0));
  assert.ok(facts2.confirmed.some(f => f.text.includes('たべのこし')));
});
