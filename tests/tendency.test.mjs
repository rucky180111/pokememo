import test from 'node:test';
import assert from 'node:assert/strict';
import {dex} from '../src/engine/dex.js';
import {newBattle, newTeam, newOpp, normalizeBattle, sendOut, commitTurn} from '../src/engine/battle.js';
import {panelTendency, MATCHUP_MIN} from '../src/engine/tendency.js';

const B = (species, o = {}) => ({species, item: '', ability: dex.species[species].ab[0], nature: 'Serious', sp: [0, 0, 0, 0, 0, 0], moves: [], note: '', ...o});

function makeBattle() {
  const team = newTeam('single');
  team.mons = [
    B('garchomp', {moves: ['earthquake', 'dragonclaw']}),
    B('charizard', {moves: ['flamethrower']}),
    B('rotomwash', {moves: ['voltswitch']}),
  ];
  const b = newBattle({team});
  for (const s of ['salamence', 'tyranitar', 'gengar', 'scizor']) b.opp.push(newOpp(s));
  return normalizeBattle(b);
}

// 記録済みの対戦を1件作る。acts は保存形式そのまま ({side, sp, vs, type, move, toSp, kind})
function recorded(turnsActs, {pickOpp = [0], pickMe = [0]} = {}) {
  const b = makeBattle();
  b.pick.opp = pickOpp;
  b.pick.me = pickMe;
  b.turns = turnsActs.map((acts, i) => ({n: i + 1, acts}));
  return b;
}

const send = (side, sp) => ({side, sp, type: 'event', kind: 'send', flags: {}});
const mv = (side, sp, move, vs, extra = {}) => ({side, sp, type: 'move', move, vs: [vs], flags: {}, ...extra});
const sw = (side, sp, toSp, vs) => ({side, sp, type: 'switch', toSp, vs: [vs], flags: {}});

// 相手ボーマンダ: ガブリアス対面で りゅうのまい×2・ドラゴンクロー×1・交代→ハッサム×1 (行動4回)
// 別の対戦ではリザードン対面で かえんほうしゃ×2 (対面集計と全体集計がずれる形)
function pastBattles() {
  return [
    recorded([
      [send('opp', 'salamence'), mv('opp', 'salamence', 'dragondance', 'garchomp')],
      [mv('opp', 'salamence', 'dragondance', 'garchomp'), mv('opp', 'salamence', 'dragonclaw', 'garchomp')],
      [sw('opp', 'salamence', 'scizor', 'garchomp')],
    ]),
    recorded([
      [send('opp', 'salamence'), mv('opp', 'salamence', 'flamethrower', 'charizard')],
      [mv('opp', 'salamence', 'flamethrower', 'charizard')],
    ], {pickMe: [1]}),
  ];
}

test('傾向: 対面の行動が十分あれば対面集計を優先する', () => {
  const t = panelTendency(pastBattles(), {side: 'opp', species: 'salamence', foeSpecies: 'garchomp', format: 'single'});
  assert.equal(t.scope, 'matchup');
  assert.equal(t.foeSpecies, 'garchomp');
  assert.equal(t.actions, 4);
  assert.equal(t.battles, 1);
  // 技の % の母数は行動回数 (技+交代)
  assert.deepEqual(t.moves.map(m => [m.id, m.n, m.pct]), [['dragondance', 2, 50], ['dragonclaw', 1, 25]]);
  // 交代率も母数は行動回数、交代先の % の母数は交代回数
  assert.equal(t.switchTotal, 1);
  assert.equal(t.switchPct, 25);
  assert.deepEqual(t.switches, [{species: 'scizor', n: 1, pct: 100}]);
  assert.equal(t.hasData, true);
});

test('傾向: 対面の行動が少ないと種族全体にフォールバックする', () => {
  const list = pastBattles();
  // リザードン対面は2行動 (< MATCHUP_MIN) なので全体 (6行動) を出す
  const t = panelTendency(list, {side: 'opp', species: 'salamence', foeSpecies: 'charizard', format: 'single'});
  assert.equal(t.scope, 'species');
  assert.equal(t.foeSpecies, null);
  assert.equal(t.actions, 6);
  assert.equal(t.battles, 2);
  const dd = t.moves.find(m => m.id === 'dragondance');
  assert.equal(dd.n, 2);
  assert.equal(dd.pct, 33.3);
});

test('傾向: 登場回数と選出・初手は記録から数える', () => {
  const t = panelTendency(pastBattles(), {side: 'opp', species: 'salamence', foeSpecies: 'garchomp', format: 'single'});
  assert.equal(t.seenBattles, 2);   // 見せ合いにいた対戦
  assert.equal(t.pickedBattles, 2); // 選出された対戦
  assert.equal(t.leadBattles, 2);   // 初手 (選出の先頭) だった対戦
  assert.equal(t.entries, 2);       // send イベント×2
  // ハッサムは交代で1回入っただけ
  const s = panelTendency(pastBattles(), {side: 'opp', species: 'scizor', foeSpecies: 'garchomp', format: 'single'});
  assert.equal(s.entries, 1);
  assert.equal(s.pickedBattles, 0); // 選出リストには入っていない (交代で出ただけ) でも登場は数える
});

test('傾向: 行動不能は母数から外し、件数だけ返す', () => {
  const list = [recorded([
    [send('opp', 'salamence'),
     mv('opp', 'salamence', 'dragondance', 'garchomp'),
     mv('opp', 'salamence', 'dragonclaw', 'garchomp', {flags: {cant: true}}),
     mv('opp', 'salamence', 'dragonclaw', 'garchomp'),
     mv('opp', 'salamence', 'outrage', 'garchomp')],
  ])];
  const t = panelTendency(list, {side: 'opp', species: 'salamence', foeSpecies: 'garchomp', format: 'single'});
  assert.equal(t.actions, 3);
  assert.equal(t.cant, 1);
});

test('傾向: 自分側も対称に集計できる', () => {
  const list = [recorded([
    [send('me', 'garchomp'), mv('me', 'garchomp', 'earthquake', 'salamence')],
    [mv('me', 'garchomp', 'earthquake', 'salamence'), sw('me', 'garchomp', 'rotomwash', 'salamence')],
    [mv('me', 'garchomp', 'dragonclaw', 'salamence')],
  ])];
  const t = panelTendency(list, {side: 'me', species: 'garchomp', foeSpecies: 'salamence', format: 'single'});
  assert.equal(t.scope, 'matchup');
  assert.equal(t.actions, 4);
  assert.deepEqual(t.moves.map(m => [m.id, m.n]), [['earthquake', 2], ['dragonclaw', 1]]);
  assert.equal(t.switchPct, 25);
  assert.equal(t.pickedBattles, 1);
  assert.equal(t.entries, 1);
  assert.equal(t.leadBattles, null); // 初手率は相手側だけ
});

test('傾向: 記録がない種族は hasData=false で、sim・削除済み・現在の対戦は数えない', () => {
  const list = pastBattles();
  const none = panelTendency(list, {side: 'opp', species: 'gengar', foeSpecies: 'garchomp', format: 'single'});
  assert.equal(none.hasData, false);
  assert.equal(none.actions, 0);
  assert.equal(none.entries, 0);

  const cur = recorded([[mv('opp', 'salamence', 'dragondance', 'garchomp'), mv('opp', 'salamence', 'dragondance', 'garchomp'), mv('opp', 'salamence', 'dragondance', 'garchomp')]]);
  cur.id = 'current';
  const sim = recorded([[mv('opp', 'salamence', 'outrage', 'garchomp')]]);
  sim.kind = 'sim';
  const del = recorded([[mv('opp', 'salamence', 'outrage', 'garchomp')]]);
  del.deleted = true;
  const dbl = recorded([[mv('opp', 'salamence', 'outrage', 'garchomp')]]);
  dbl.format = 'double';
  const t = panelTendency([...list, cur, sim, del, dbl], {side: 'opp', species: 'salamence', foeSpecies: 'garchomp', format: 'single', excludeId: 'current'});
  assert.equal(t.actions, 4, '現在の対戦・sim・削除済み・別フォーマットは含めない');
});

test('傾向: エンジンが記録した対戦 (commitTurn) でも対面で絞れる', () => {
  const list = [];
  for (let k = 0; k < 2; k++) {
    const b = makeBattle();
    sendOut(b, 'me', 0, 0);
    sendOut(b, 'opp', 0, 0);
    commitTurn(b, {acts: [
      {side: 'me', mon: 0, type: 'move', move: 'earthquake', flags: {}},
      {side: 'opp', mon: 0, type: 'move', move: 'dragondance', flags: {}},
    ]});
    commitTurn(b, {acts: [
      {side: 'opp', mon: 0, type: 'switch', to: 3},
    ]});
    list.push(b);
  }
  const t = panelTendency(list, {side: 'opp', species: 'salamence', foeSpecies: 'garchomp', format: 'single'});
  assert.ok(t.actions >= MATCHUP_MIN);
  assert.equal(t.scope, 'matchup');
  assert.equal(t.moves.find(m => m.id === 'dragondance')?.n, 2);
  assert.equal(t.switches[0]?.species, 'scizor');
});
