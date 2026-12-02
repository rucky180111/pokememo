// 選出画面用: 「選んだ3体で相手6体を見れるか」のカバー表と、自分メガ×相手メガの相性マトリクス。
// 計算は attackTable (ダメージ全体表と同じ基盤・想定) に任せ、ここでは選出単位の集計と判定だけを足す。
// 相手の型が未判明な間は ctx.views の想定 (使用率ベース) がそのまま前提になる。
import {dex, megaFormeFor, selectionSpeciesId} from './dex.js';
import {currentAbility, finalSpeed} from './calc.js';
import {attackTable} from './board.js';
import {koVsCurrentHp} from './team-damage.js';

// damage-overview と同じ手つき: cond の forme だけ差し替えた計算用コンテキスト (記録は変えない)
export function withFormes(ctx, formes) {
  if (!ctx || !formes || !Object.keys(formes).length) return ctx;
  const c = {...ctx, cond: (s, i) => {
    const base = ctx.cond(s, i);
    const f = formes[`${s}${i}`];
    return base && f !== undefined ? {...base, forme: f} : base;
  }};
  c.ability = (s, i) => { const bd = c.build(s, i); return bd ? currentAbility(bd, c.cond(s, i)) : ''; };
  return c;
}

// attackTable の対象行から最良の一撃を取り出す (フルHP前提の確定数つき)。攻撃技が無い/計算不能なら null
function bestHit(table, defIdx) {
  const t = table?.targets?.find(x => x.idx === defIdx);
  if (!t?.best?.ok || t.best.status) return null;
  return {move: t.best.moveId, minPct: t.best.minPct, maxPct: t.best.maxPct, ko: koVsCurrentHp(t.best, 100)};
}

/**
 * 選出カバー表: picks (自分の選出 index 配列) に対する、相手全員分の行。
 * 各行: {opp, species, offense: {move, byMon, minPct, maxPct, ko} | null, defense: {move, byMon, minPct, maxPct, ko} | null,
 *        offWeak, defWeak, verdict: 'good'|'mid'|'bad'}
 *   offense = 選出の中でその相手への最大打点 (技・使う個体つき)
 *   defense = その相手の代表技 (判明+使用率推定) を、選出の中で最も受けられる個体が受けたときの被ダメ (概算)
 *   offWeak = 有効打が乏しい (最良でも最大50%未満 = 3発以上かかる)
 *   defWeak = 最も受けられる選出でも確定1発で落とされる
 */
export function selectionCoverage(ctx, picks) {
  const b = ctx?.b;
  if (!b || !Array.isArray(picks) || !picks.length) return [];
  const myTables = picks.map(mi => attackTable(ctx, 'me', mi));
  const oppTables = b.opp.map((_, oi) => attackTable(ctx, 'opp', oi));
  return b.opp.map((o, oi) => {
    const sid = selectionSpeciesId(o.species);
    if (!dex.species[sid]) return null;
    let offense = null;
    picks.forEach((mi, k) => {
      const hit = bestHit(myTables[k], oi);
      // 全技が無効・0%なら「打点なし」として扱う (best は無効技でも 0% で返るため)
      if (hit && hit.maxPct > 0 && (!offense || hit.maxPct > offense.maxPct)) offense = {...hit, byMon: mi};
    });
    let defense = null;
    picks.forEach(mi => {
      const hit = bestHit(oppTables[oi], mi);
      if (hit && (!defense || hit.maxPct < defense.maxPct)) defense = {...hit, byMon: mi};
    });
    const offWeak = !offense || offense.maxPct < 50;
    const defWeak = !!defense && defense.ko?.kind === 'sure';
    const verdict = offWeak || defWeak ? 'bad' : offense.ko && offense.ko.hits <= 2 && (!defense || defense.maxPct < 50) ? 'good' : 'mid';
    return {opp: oi, species: sid, offense, defense, offWeak, defWeak, verdict};
  }).filter(Boolean);
}

// 自分のメガ候補: 持ち物 (メガストーン) が確定している個体だけ
export function myMegaCandidates(b) {
  return (b?.my || []).map((m, idx) => ({side: 'me', idx, forme: megaFormeFor(selectionSpeciesId(m.species), m.item)})).filter(x => x.forme);
}

// 相手のメガ候補: 持ち物が判明していればそのストーンの姿だけ、不明なら種族の全メガ姿を候補にする
export function oppMegaCandidates(b) {
  return (b?.opp || []).flatMap((o, idx) => {
    const sid = selectionSpeciesId(o.species);
    const megas = dex.species[sid]?.megas || [];
    if (!megas.length) return [];
    if (o.item) {
      const f = megaFormeFor(sid, o.item);
      return f ? [{side: 'opp', idx, forme: f}] : [];
    }
    return megas.map(forme => ({side: 'opp', idx, forme}));
  });
}

/**
 * メガ相性マトリクス: 自分メガ候補 × 相手メガ候補の全組み合わせ。
 * 各セル: {me: {idx, forme}, opp: {idx, forme}, myHit, oppHit, mySpe, oppSpe,
 *         speed: 'fast'|'slow'|'tie', verdict: 'good'|'mid'|'bad'}
 *   myHit / oppHit = その組み合わせでの最良技の与ダメ/被ダメ (フルHP前提の確定数つき)
 *   素早さはメガ後の姿で比較 (相手は想定配分)。どちらかの候補が無ければ cells は空。
 */
export function megaMatchups(ctx) {
  const b = ctx?.b;
  if (!b) return {mine: [], theirs: [], cells: []};
  const mine = myMegaCandidates(b), theirs = oppMegaCandidates(b);
  if (!mine.length || !theirs.length) return {mine, theirs, cells: []};
  const cells = [];
  for (const me of mine) for (const opp of theirs) {
    const pctx = withFormes(ctx, {[`me${me.idx}`]: me.forme, [`opp${opp.idx}`]: opp.forme});
    const myHit0 = bestHit(attackTable(pctx, 'me', me.idx), opp.idx);
    const oppHit0 = bestHit(attackTable(pctx, 'opp', opp.idx), me.idx);
    const myHit = myHit0 && myHit0.maxPct > 0 ? myHit0 : null;
    const oppHit = oppHit0 && oppHit0.maxPct > 0 ? oppHit0 : null;
    const speOpts = {format: b.format, field: b.state.field};
    const mySpe = finalSpeed({build: pctx.build('me', me.idx), cond: pctx.cond('me', me.idx)}, {...speOpts, side: b.state.sides.me});
    const oppSpe = finalSpeed({build: pctx.build('opp', opp.idx), cond: pctx.cond('opp', opp.idx)}, {...speOpts, side: b.state.sides.opp});
    const speed = mySpe > oppSpe ? 'fast' : mySpe < oppSpe ? 'slow' : 'tie';
    const myHits = myHit?.ko?.hits ?? Infinity, theirHits = oppHit?.ko?.hits ?? Infinity;
    const verdict = myHits < theirHits || (myHits === theirHits && speed === 'fast') ? 'good'
      : theirHits < myHits || (myHits === theirHits && speed === 'slow') ? 'bad' : 'mid';
    cells.push({me, opp, myHit, oppHit, mySpe, oppSpe, speed, verdict});
  }
  return {mine, theirs, cells};
}
