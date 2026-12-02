// 盤面パネル内「傾向」タブ用の集計。
// 過去の自分の対戦記録 (実戦のみ。仮想盤面 sim と削除済みは predict.js の realBattles で除外) から、
// いま場にいる1体の「技の使い方」と「交代の仕方」を対面単位でまとめる。
// 行動の数え方は predict.js の matchupActions / myActions と同じ (act.sp / act.vs / flags.cant を使う)。
//
// 集計の定義:
//   行動回数 n = 技を使った回数 + 交代した回数 (行動不能 cant は母数から除外し、件数だけ返す)
//   技の %     = その技の回数 / n
//   交代率     = 交代の合計回数 / n、交代先の % = その交代先の回数 / 交代の合計回数
//   登場回数   = 場に出た回数 (send イベント + 交代で入った回数)
// 対面の絞り込み: 現在の対面 (相手側の場のポケモン) との対面行動が MATCHUP_MIN 回以上あれば
// 対面集計を優先し、少なければ種族全体 (全対面) の集計にフォールバックする。
// 現在の対戦は含めない (呼び出し側で除外するのが原則だが、excludeId を渡せばここでも外す)。
import {matchupActions, myActions, oppSpeciesStats, realBattles, sortCounts, pct} from './predict.js';

export const MATCHUP_MIN = 3;

// その種族が「数えられる行動」をした対戦の数 (matchupActions の battles と同じ数え方)
function actedBattles(past, side, species, foeSpecies) {
  let n = 0;
  for (const b of past) {
    let hit = false;
    for (const t of b.turns || []) {
      for (const a of t.acts || []) {
        if (a.side !== side || a.sp !== species) continue;
        if (foeSpecies && !(a.vs || []).includes(foeSpecies)) continue;
        if (a.type === 'switch' || (a.type === 'move' && a.move && !a.flags?.cant)) { hit = true; break; }
      }
      if (hit) break;
    }
    if (hit) n++;
  }
  return n;
}

// 場に出た回数 (先発・交代・とんぼがえり等の send イベントと、交代で入った回数)
function entryCount(past, side, species) {
  let n = 0;
  for (const b of past) for (const t of b.turns || []) for (const a of t.acts || []) {
    if (a.side !== side) continue;
    if (a.type === 'event' && a.kind === 'send' && a.sp === species) n++;
    else if (a.type === 'switch' && a.toSp === species) n++;
  }
  return n;
}

/**
 * パネル1体ぶんの傾向。
 * battles: 過去の対戦の配列 (現在の対戦は除いて渡す。excludeId でも外せる)
 * {side: 'me'|'opp', species: 対象の種族, foeSpecies: 現在の対面の相手の種族 (なければ null), format, excludeId}
 */
export function panelTendency(battles, {side, species, foeSpecies = null, format, excludeId = null} = {}) {
  const filter = {format};
  const past = realBattles((battles || []).filter(b => b.id !== excludeId), filter);
  const out = {
    side, species, scope: 'species', foeSpecies: null,
    battles: 0, actions: 0, cant: 0,
    moves: [], switchTotal: 0, switchPct: 0, switches: [],
    seenBattles: 0, pickedBattles: 0, leadBattles: null, entries: 0,
    hasData: false,
  };
  if (!species) return out;

  // 登場まわり: 相手は既存の種族集計を流用、自分は選出リストから数える
  if (side === 'opp') {
    const st = oppSpeciesStats(past, species, filter);
    out.seenBattles = st.seen;
    out.pickedBattles = st.picked;
    out.leadBattles = st.lead;
  } else {
    for (const b of past) {
      const idxs = b.my.map((m, i) => (m?.species === species ? i : -1)).filter(i => i >= 0);
      if (idxs.length) out.seenBattles++;
      if (idxs.some(i => (b.pick?.me || []).includes(i))) out.pickedBattles++;
    }
  }
  out.entries = entryCount(past, side, species);

  // 行動: 対面で絞った集計と、種族全体の集計
  const actionsOf = foe => (side === 'opp' ? matchupActions(past, species, foe, filter) : myActions(past, species, foe, filter));
  const general = actionsOf(null);
  const scoped = foeSpecies ? actionsOf(foeSpecies) : null;
  const useMatchup = !!scoped && scoped.n >= MATCHUP_MIN;
  const chosen = useMatchup ? scoped : general;
  out.scope = useMatchup ? 'matchup' : 'species';
  out.foeSpecies = useMatchup ? foeSpecies : null;
  out.actions = chosen.n;
  out.cant = chosen.cant || 0;
  out.battles = actedBattles(past, side, species, useMatchup ? foeSpecies : null);
  out.moves = sortCounts(chosen.moves).map(([id, n]) => ({id, n, pct: pct(n, chosen.n)}));
  out.switchTotal = Object.values(chosen.switches).reduce((s, v) => s + v, 0);
  out.switchPct = pct(out.switchTotal, chosen.n);
  out.switches = sortCounts(chosen.switches).map(([sp, n]) => ({species: sp, n, pct: pct(n, out.switchTotal)}));
  out.hasData = chosen.n > 0;
  return out;
}
