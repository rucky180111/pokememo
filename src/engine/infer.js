// 行動順の観測から、相手の素早さ (性格補正×SP、スカーフの有無) を絞り込む。
import {dex, speciesName} from './dex.js';
import {finalSpeed, movePriority, currentSpecies, grounded} from './calc.js';
import {effSpeed, SPE_COMBOS, speFromCombo} from './assume.js';
import {clone, buildOf, condOf, megaEvolve, sendOut, commitTurn, SPEED_CHANGING, defaultAbilityResolver} from './battle.js';

const SPEED_ABILITIES = new Set(['chlorophyll', 'swiftswim', 'sandrush', 'slushrush', 'surgesurfer', 'unburden', 'quickfeet']);
const ORDER_ABILITIES = new Set(['quickdraw', 'stall', 'prankster', 'galewings', 'triage', 'myceliummight']);
const ALL = '1'.repeat(SPE_COMBOS);
const NONE = '0'.repeat(SPE_COMBOS);

function rangeText(speciesId, mask) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < SPE_COMBOS; i++) if (mask[i] === '1') { const v = speFromCombo(speciesId, i); lo = Math.min(lo, v); hi = Math.max(hi, v); }
  return Number.isFinite(lo) ? (lo === hi ? `${lo}` : `${lo}〜${hi}`) : null;
}

/**
 * 倒れて動けなかったターンの比較を疑似行動として足す。
 * 攻撃側の技で対象が倒れ (hpAfter 0)、対象がそのターン技を出せていない
 * (記録がない、または行動不能として記録されている) 場合、攻撃側が先に動いた
 * ことが確定するので、対象の疑似行動を攻撃の直後に置いて通常の比較に乗せる。
 * 優先度は疑似行動を通常技 (優先度0) にすることで、攻撃側の優先度が0でない
 * 場合は既存の優先度チェックで自然に外れる。
 * 対象が交代で出てきたポケモン (ターン開始時に場にいない) の場合は対象外。
 */
function withFaintComparisons(b, acts) {
  const out = [];
  acts.forEach((a, idx) => {
    out.push(a);
    if (a.type !== 'move' || !a.move || !dex.moves[a.move] || dex.moves[a.move].c === 'Z') return;
    if (a.flags?.miss || a.flags?.protect || a.flags?.cant) return;
    if (a.hpAfter !== 0 || !a.target || a.target.side === a.side) return;
    const vSide = a.target.side, vMon = a.target.mon;
    if (!b.state.sides[vSide].active.includes(vMon) || condOf(b, vSide, vMon)?.fainted) return;
    // 対象が技を出せていたら通常の比較で足りる。交代していたら対象は場にいなかった
    if (acts.some(x => x.side === vSide && x.mon === vMon && ((x.type === 'move' && x.move && !x.flags?.cant) || x.type === 'switch'))) return;
    // 行動不能が攻撃より前に記録されている場合は、眠り・まひ等で順序が分からない
    if (acts.slice(0, idx).some(x => x.side === vSide && x.mon === vMon && x.type === 'move' && x.flags?.cant)) return;
    out.push({side: vSide, mon: vMon, type: 'move', move: 'bodyslam', flags: {}, faintInfer: true});
  });
  return out;
}

/**
 * draft.acts の並び (= 実際の行動順) から相手の素早さを絞り込み、b.opp[i].speOk を更新する。
 * 戻り値: ログ (日本語)
 */
export function inferSpeeds(b, draft, opts = {}) {
  const log = [];
  const rawActs = (draft.acts || []).filter(a => a.type !== 'event');
  const acts = opts.residual ? rawActs : withFaintComparisons(b, rawActs);
  const res = opts.resolveAbility || defaultAbilityResolver;
  // 行動順が決まる時点の盤面: 交代とメガシンカを済ませた状態
  const sim = clone(b);
  for (const a of draft.acts || []) {
    if (a.type === 'event' && a.kind === 'send' && a.in) { sendOut(sim, a.side, a.in.slot, a.in.to, {resolveAbility: res}); continue; }
    if (a.type === 'switch' && a.to != null) {
      const slot = sim.state.sides[a.side].active.indexOf(a.mon);
      if (slot >= 0) sendOut(sim, a.side, slot, a.to, {resolveAbility: res});
    }
  }
  for (const a of acts) if (a.type === 'move' && a.mega) megaEvolve(sim, a.side, a.mon, null, {resolveAbility: res});

  const field = sim.state.field;
  const movers = acts.map((a, idx) => ({a, idx})).filter(x => x.a.type === 'move' && x.a.move && dex.moves[x.a.move] && !x.a.flags?.cant);
  const speedChangeBefore = idx => acts.some((a, j) => j < idx && a.type === 'move' && SPEED_CHANGING.has(a.move) && !a.flags?.cant && !a.flags?.miss);

  for (const o of movers.filter(x => x.a.side === 'opp')) {
    const oi = o.a.mon;
    const ob = buildOf(sim, 'opp', oi), oc = condOf(sim, 'opp', oi);
    const target = buildOf(b, 'opp', oi);
    if (!ob || !oc || !target) continue;
    if (oc.tricked || oc.transformed) continue;
    if (sim.state.sides.me.active.some(x => x != null && condOf(sim, 'me', x)?.transformed)) continue;
    const sid = currentSpecies(ob, oc);
    const s = dex.species[sid];
    const abilityKnown = !!ob.ability || s.ab.length === 1 || !!s.mega;
    const possible = abilityKnown ? [res(sim, 'opp', oi)] : s.ab;
    if (!abilityKnown && possible.some(x => SPEED_ABILITIES.has(x) || (!opts.residual && ORDER_ABILITIES.has(x)))) continue;
    if (!opts.residual && possible.some(x => x === 'quickdraw' || x === 'stall')) continue;
    const oAb = abilityKnown ? possible[0] : '';
    if (oAb === 'myceliummight' && dex.moves[o.a.move]?.c === 'Z') continue;
    const itemKnown = !!ob.item || oc.itemGone;
    if (!itemKnown && field.terrain === 'Grassy' && o.a.move === 'grassyglide') continue;
    const scarfBranches = s.mega ? [false] : itemKnown ? [!oc.itemGone && ob.item === 'choicescarf'] : [false, true];
    if (!opts.residual && itemKnown && !oc.itemGone && ob.item === 'quickclaw') continue;

    const priorScarfLikely = !!target.scarfLikely;
    let warnChecked = false;
    let plain = target.speOk?.plain ?? ALL, scarf = target.speOk?.scarf ?? ALL;
    // 持ち物がなくなった (はたきおとす等): それまで「スカーフあり/なし」で分けていた候補を1本にまとめる
    if (oc.itemGone && target.speOk && !target.speOk.merged) {
      if (ob.item === 'choicescarf') plain = scarf;
      else if (!ob.item) plain = [...plain].map((ch, i) => (ch === '1' || scarf[i] === '1' ? '1' : '0')).join('');
      scarf = NONE;
    }
    if (!scarfBranches.includes(true)) scarf = NONE;
    if (!scarfBranches.includes(false)) plain = NONE;
    let used = false;
    let faintKind = '', normalUsed = false; // 倒れたターンの比較だけならログの根拠を明示する

    for (const m of movers.filter(x => x.a.side === 'me')) {
      const mb = buildOf(sim, 'me', m.a.mon), mc = condOf(sim, 'me', m.a.mon);
      if (!mb || !mc) continue;
      if (mc.tricked) continue;
      const first = Math.min(m.idx, o.idx);
      if (speedChangeBefore(first)) continue;
      const myAb = res(sim, 'me', m.a.mon);
      if (myAb === 'myceliummight' && dex.moves[m.a.move]?.c === 'Z') continue;
      if (!opts.residual && (myAb === 'quickdraw' || myAb === 'stall' || (!mc.itemGone && mb.item === 'quickclaw'))) continue;
      const grassy = field.terrain === 'Grassy';
      const pm = movePriority(m.a.move, myAb, {hpFull: mc.hp >= 100, grassyTerrain: grassy && grounded({build: mb, cond: mc}, {field})});
      const po = movePriority(o.a.move, oAb, {hpFull: oc.hp >= 100, grassyTerrain: grassy && grounded({build: ob, cond: oc}, {field})});
      if (!opts.residual && pm !== po) continue;
      const my = finalSpeed({build: mb, cond: mc}, {format: sim.format, field, side: sim.state.sides.me});
      const oppFirst = o.idx < m.idx;
      const tr = !opts.residual && !!field.trickRoom;
      const consistent = e => (oppFirst !== tr ? e >= my : e <= my);
      const filt = (mask, isScarf) => {
        let out = '';
        const calcBuild = {...ob, ability: oAb || ob.ability};
        for (let i = 0; i < SPE_COMBOS; i++) {
          if (mask[i] !== '1') { out += '0'; continue; }
          const e = effSpeed(calcBuild, oc, speFromCombo(sid, i), {scarf: isScarf, field, side: sim.state.sides.opp, format: sim.format});
          out += consistent(e) ? '1' : '0';
        }
        return out;
      };
      const nextPlain = filt(plain, false), nextScarf = filt(scarf, true);
      // 想定外の行動順の検出: このターンで最初に効いた比較だけを、絞り込み前の候補で判定する。
      // opts.speWarns (配列) が渡されたときだけ {mon, kind} を積む。推定そのものの更新は従来どおり。
      if (!warnChecked) {
        warnChecked = true;
        if (opts.speWarns) {
          const canPlain = nextPlain.includes('1'), canScarf = nextScarf.includes('1');
          const effFirst = oppFirst !== tr; // トリックルーム込みで「実質的に先手」を取ったか
          if (effFirst && !canPlain && canScarf && !tr && !priorScarfLikely && ob.item !== 'choicescarf')
            opts.speWarns.push({mon: oi, kind: 'scarf'});
          else if (!canPlain && !canScarf)
            opts.speWarns.push({mon: oi, kind: effFirst ? 'faster' : 'slower'});
        }
      }
      plain = nextPlain;
      scarf = nextScarf;
      used = true;
      if (o.a.faintInfer) faintKind = 'taken'; // 自分の技で倒れて動けなかった
      else if (m.a.faintInfer) faintKind = 'dealt'; // 相手が先に動いて倒した
      else normalUsed = true;
    }
    if (!used) continue;
    const name = speciesName(ob.species);
    if (!plain.includes('1') && !scarf.includes('1')) {
      log.push(`相手の${name}: 行動順がこれまでの情報と矛盾するため、素早さの絞り込みは見送り`);
      continue;
    }
    target.speOk = oc.itemGone ? {plain, scarf, merged: true} : {plain, scarf};
    const rp = rangeText(sid, plain), rs = rangeText(sid, scarf);
    const faintNote = faintKind && !normalUsed
      ? (faintKind === 'dealt' ? '先に動いて倒したため' : '倒れて動けなかったため') : '';
    if (!rp && rs) {
      target.scarfLikely = true;
      log.push(`相手の${name}: ${faintNote ? `${faintNote}、` : ''}こだわりスカーフでないと説明がつかない行動順 (スカーフ時の実数値 ${rs})`);
    } else if (rp) {
      log.push(faintNote
        ? `相手の${name}: ${faintNote}素早さ実数値 ${rp}${rs && !itemKnown ? ` (スカーフなら ${rs})` : ''}`
        : `相手の${name}の素早さ: 実数値 ${rp}${rs && !itemKnown ? ` (スカーフなら ${rs})` : ''}`);
    }
  }
  return log;
}

// 行動順の推定つきでターンを確定する
export function commitTurnInfer(b, draft, opts = {}) {
  // 取り消しで素早さの絞り込みも戻せるよう、推定の前にスナップショットを取る
  const before = clone({state: b.state, pick: b.pick, opp: b.opp});
  let pre = [];
  if (draft.orderKnown) {
    try { pre = inferSpeeds(b, draft, opts); } catch (e) { pre = [`素早さの推定に失敗: ${e.message}`]; }
  }
  commitTurn(b, draft, {...opts, before});
  const t = b.turns[b.turns.length - 1];
  t.auto = [...pre, ...t.auto];
  return t.auto;
}
