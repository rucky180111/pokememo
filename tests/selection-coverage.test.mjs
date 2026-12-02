import test from 'node:test';
import assert from 'node:assert/strict';
import {newTeam, newBuild, newBattle, newOpp, normalizeBattle} from '../src/engine/battle.js';
import {boardContext} from '../src/engine/board.js';
import {selectionCoverage, megaMatchups, myMegaCandidates, oppMegaCandidates} from '../src/engine/selection-coverage.js';

function setup({my, opp, picks}) {
  const team = newTeam();
  team.mons = my;
  const b = newBattle({team});
  b.opp = opp;
  normalizeBattle(b);
  b.pick.me = picks;
  return b;
}

test('カバー表: 相手全員分の行が返り、打点は選出の中の最大', () => {
  const b = setup({
    my: [{...newBuild('garchomp'), moves: ['earthquake', 'dragonclaw']}, {...newBuild('rotomwash'), moves: ['voltswitch', 'hydropump']}],
    opp: [newOpp('umbreon'), newOpp('lucario'), newOpp('charizard')],
    picks: [0, 1],
  });
  const rows = selectionCoverage(boardContext(b), b.pick.me);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => r.opp), [0, 1, 2]);
  const luc = rows.find(r => r.species === 'lucario');
  assert.equal(luc.offense.byMon, 0); // ガブリアスのじしんが最大打点
  assert.equal(luc.offense.move, 'earthquake');
  assert.ok(luc.offense.maxPct > 50);
  assert.equal(luc.offWeak, false);
  const zard = rows.find(r => r.species === 'charizard');
  assert.equal(zard.offense.byMon, 1); // 地面は無効なのでロトムの技が打点になる
  assert.equal(zard.offense.move, 'hydropump');
});

test('カバー表: 有効打が無い相手は警告になる', () => {
  const b = setup({
    my: [{...newBuild('snorlax'), moves: ['bodyslam']}],
    opp: [newOpp('gengar')],
    picks: [0],
  });
  const rows = selectionCoverage(boardContext(b), b.pick.me);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].offense, null); // ノーマル技はゴーストに当たらない
  assert.equal(rows[0].offWeak, true);
  assert.equal(rows[0].verdict, 'bad');
});

test('カバー表: 最も受けられる選出でも確定1発なら受けの警告になる', () => {
  const foe = newOpp('garchomp');
  foe.moves = ['earthquake']; // 判明技として代表技に使う
  const b = setup({
    my: [{...newBuild('pikachu'), moves: ['thunderbolt']}],
    opp: [foe],
    picks: [0],
  });
  const rows = selectionCoverage(boardContext(b), b.pick.me);
  assert.equal(rows[0].defense.byMon, 0);
  assert.equal(rows[0].defense.move, 'earthquake');
  assert.equal(rows[0].defense.ko.kind, 'sure'); // ピカチュウはじしん確定1発
  assert.equal(rows[0].defWeak, true);
  assert.equal(rows[0].verdict, 'bad');
});

test('メガ候補: 自分はストーン持ちだけ、相手は持ち物不明なら全メガ姿', () => {
  const b = setup({
    my: [{...newBuild('garchomp'), item: 'garchompite', moves: ['earthquake']}, {...newBuild('rotomwash'), moves: ['voltswitch']}],
    opp: [newOpp('charizard'), newOpp('umbreon')],
    picks: [0, 1],
  });
  const mine = myMegaCandidates(b);
  assert.deepEqual(mine.map(x => [x.idx, x.forme]), [[0, 'garchompmega']]);
  const theirs = oppMegaCandidates(b);
  assert.deepEqual(theirs.map(x => x.forme), ['charizardmegax', 'charizardmegay']); // アンブレオンはメガなし
});

test('メガマトリクス: 組み合わせごとの確定数と素早さ関係が返る', () => {
  const b = setup({
    my: [{...newBuild('garchomp'), item: 'garchompite', moves: ['earthquake', 'dragonclaw']}],
    opp: [newOpp('charizard')],
    picks: [0],
  });
  const {mine, theirs, cells} = megaMatchups(boardContext(b));
  assert.equal(mine.length, 1);
  assert.equal(theirs.length, 2);
  assert.equal(cells.length, 2);
  const vsX = cells.find(c => c.opp.forme === 'charizardmegax');
  assert.equal(vsX.myHit.move, 'earthquake'); // 炎・ドラゴンに地面が刺さる
  assert.ok(vsX.myHit.maxPct > 0);
  assert.ok(Number.isFinite(vsX.mySpe) && Number.isFinite(vsX.oppSpe));
  assert.ok(['fast', 'slow', 'tie'].includes(vsX.speed));
  assert.ok(['good', 'mid', 'bad'].includes(vsX.verdict));
});

test('メガマトリクス: 候補がいない側があると表は作らない', () => {
  const b = setup({
    my: [{...newBuild('rotomwash'), moves: ['voltswitch']}], // ストーンなし
    opp: [newOpp('charizard')],
    picks: [0],
  });
  const r = megaMatchups(boardContext(b));
  assert.equal(r.mine.length, 0);
  assert.equal(r.cells.length, 0);
  // 相手の持ち物が判明していてストーンでなければ、相手も候補なし
  const b2 = setup({
    my: [{...newBuild('garchomp'), item: 'garchompite', moves: ['earthquake']}],
    opp: [{...newOpp('charizard'), item: 'leftovers'}],
    picks: [0],
  });
  const r2 = megaMatchups(boardContext(b2));
  assert.equal(r2.theirs.length, 0);
  assert.equal(r2.cells.length, 0);
});
