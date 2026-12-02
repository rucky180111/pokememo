// 受けの最悪ケース警告。
// 通常の被ダメージ予測 (damageRange) は、相手の持ち物を「使用率の推定値」に固定して計算する。
// ここでは持ち物が未判明の相手について、推定で否定されていない範囲の最悪ケース
//   = 残りの能力Ptをすべて攻撃 (その技が使う能力) に振り切り、火力アップ持ち物を持つ
// を別途計算し、それで自分のポケモンが落ちるのに通常予測では落ちない技だけを警告する。
// 持ち物が判明済み・失われている相手、配分や持ち物が確定していて最悪ケースが
// 通常予測と変わらない相手には出さない (通常の予測表示に任せる)。
import {dex, statsOf} from './dex.js';
import {currentAbility, currentSpecies} from './calc.js';
import {attackTable} from './board.js';
import {damageRange} from './damage-range.js';
import {scenarioBuild} from './estimate.js';
import {TYPE_ITEM} from './infer-dmg.js';

/**
 * その技のダメージを伸ばしうる持ち物の候補 (ダメージ推定の仮説 infer-dmg.hypotheses と同じ顔ぶれ)。
 * チャンピオンズには こだわりハチマキ/こだわりメガネ が存在しない (あるのはスカーフのみ) ので、
 * 火力アップ候補には入らない。ノーマルジュエルは使い捨てなので、その技をまだ使っていないときだけ候補。
 */
export function boostingItemCandidates(moveId, used = false) {
  const mv = dex.moves[moveId];
  if (!mv || mv.c === 'Z') return [];
  const list = ['lifeorb', mv.c === 'P' ? 'muscleband' : 'wiseglasses', TYPE_ITEM[mv.t], 'expertbelt'];
  if (mv.t === 'Normal' && !used) list.push('normalgem');
  return [...new Set(list.filter(id => id && dex.items[id]))];
}

/**
 * 場にいる自分のポケモン myIdx への最悪ケース警告。
 * 戻り値: [{oppIdx, move, item, stat: 'atk'|'spa', max, maxPct}] (危険な順に最大2件)
 */
export function worstCaseWarnings(ctx, myIdx) {
  const {b} = ctx;
  const st = b.state;
  if (!st?.sides?.me?.active?.includes(myIdx)) return [];
  const myBuild = ctx.build('me', myIdx);
  const myCond = ctx.cond('me', myIdx);
  if (!myBuild || !myCond || myCond.fainted) return [];
  const myMaxHp = statsOf(currentSpecies(myBuild, myCond), myBuild.sp, myBuild.nature)[0];
  const curHp = (myMaxHp * (myCond.hp ?? 100)) / 100;
  if (!(curHp > 0)) return [];
  // 満タンから1発で倒れないことが分かっている受け手 (がんじょう / 未消費のタスキ) には警告しない
  if (curHp >= myMaxHp && (currentAbility(myBuild, myCond) === 'sturdy' || (myBuild.item === 'focussash' && !myCond.itemGone))) return [];

  const out = [];
  for (const oi of st.sides.opp.active) {
    if (oi == null) continue;
    const o = b.opp[oi];
    const view = ctx.views[oi];
    const base = ctx.build('opp', oi);
    const oCond = ctx.cond('opp', oi);
    if (!o || !view || !base || !oCond || oCond.fainted) continue;
    if (o.item || oCond.itemGone) continue; // 持ち物が判明済み・失われているなら通常予測に任せる
    if (oCond.forme && dex.species[oCond.forme]?.mega) continue; // メガ済み = 持ち物はストーンで確定
    const sid = currentSpecies(base, oCond);
    // 同じ持ち物は1つのパーティに1つだけ: ほかの相手で判明した持ち物は候補から外す
    const takenItems = new Set(b.opp.filter((x, j) => j !== oi && x.item).map(x => x.item));
    const usedMoves = new Set();
    for (const t of b.turns || []) for (const a of t.acts || []) {
      if (a.side === 'opp' && a.mon === oi && a.type === 'move' && a.move) usedMoves.add(a.move);
    }
    for (const m of view.moves) {
      if (!m.known) continue; // 判明済みの技だけが対象
      const mv = dex.moves[m.id];
      if (!mv || mv.c === 'Z') continue;
      const normal = damageRange(ctx, 'opp', oi, myIdx, m.id);
      // 想定配分で計算する技 (威力変動・固定ダメージ等) は「振り切り+持ち物」の話にならないので対象外
      if (!normal?.ok || normal.status || normal.rangeMode !== 'candidates') continue;
      if (normal.max >= curHp) continue; // 通常表示で既に落ちると出ている (重複させない)
      let best = null;
      for (const item of boostingItemCandidates(m.id, usedMoves.has(m.id))) {
        if (takenItems.has(item)) continue;
        if ((o.itemNot || []).includes(item)) continue; // 観測で否定された持ち物は最悪ケースにも入れない
        const alt = scenarioBuild(o, {...base, item}, sid, 'powMax', mv.c);
        const c2 = {...ctx, build: (sd, i) => (sd === 'opp' && i === oi ? alt : ctx.build(sd, i))};
        c2.ability = (sd, i) => { const bd = c2.build(sd, i); return bd ? currentAbility(bd, c2.cond(sd, i)) : ''; };
        const r = attackTable(c2, 'opp', oi, {only: {def: myIdx, move: m.id}})?.targets[0]?.results[m.id];
        if (r?.ok && !r.status && (!best || r.max > best.max)) best = {item, max: r.max};
      }
      if (best && best.max >= curHp) {
        out.push({oppIdx: oi, move: m.id, item: best.item, stat: mv.c === 'P' ? 'atk' : 'spa', max: best.max, maxPct: (best.max / myMaxHp) * 100});
      }
    }
  }
  return out.sort((a, z) => z.max - a.max).slice(0, 2);
}
