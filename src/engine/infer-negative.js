// 「起きなかったこと」から、相手の持ち物・特性の候補を否定する。
// 否定は、その現象が起きたはずの場面で結果 (HPなど) が実際に記録・観測できている場合に限る。
// HP不明で記録された行動からは否定しない (誤った確定を絶対に避ける)。
// 否定の根拠は opp.deniedFacts に {kind, id, turn, reason} で残し、「判明」タブに出す。
// 候補からの除外は opp.itemNot / opp.abilityNot (特性は従来からある仕組み) に積む。
import {dex, speciesName, itemName, abilityName, moveName, statsOf, typeEffect, TYPE_JA} from './dex.js';
import {currentSpecies, makesContact, typesOf} from './calc.js';
import {buildOf, condOf, defaultAbilityResolver} from './battle.js';
import {speFromCombo, SPE_COMBOS} from './assume.js';
import {estimateStats, inferenceChips} from './estimate.js';

const ST_JA = {par: 'まひ', psn: 'どく', tox: 'もうどく', brn: 'やけど', slp: 'ねむり', frz: 'こおり'};

/** 否定を記録する。すでに判明している内容と矛盾する否定は積まない。戻り値: 新しく積んだら true */
export function denyFact(b, oppIdx, kind, id, turn, reason, log) {
  const o = b.opp?.[oppIdx];
  if (!o || !id) return false;
  if (kind === 'item' && o.item === id) return false;
  if (kind === 'ability' && o.ability === id) return false;
  const key = kind === 'item' ? 'itemNot' : 'abilityNot';
  o[key] ||= [];
  if (!o[key].includes(id)) o[key].push(id);
  o.deniedFacts ||= [];
  if (o.deniedFacts.some(d => d.kind === kind && d.id === id)) return false;
  o.deniedFacts.push({kind, id, turn, reason});
  if (log) log.push(`相手の${speciesName(o.species)}: ${kind === 'item' ? itemName(id) : abilityName(id)}ではない (${reason})`);
  return true;
}

// ---- infer-hp-effects.js と同じ観測の読み方 (行動後の実測HP) ----
const same = (a, b) => a?.side === b?.side && a?.mon === b?.mon;
function observation(input, t, actor, target) {
  const h = input.observedHp?.find(x => same(x, t));
  if (h && Number.isFinite(h.hpAfter)) return h.hpAfter;
  if (same(t, actor) && Number.isFinite(input.atkHpAfter)) return input.atkHpAfter;
  if (same(t, target) && !input.hpUnknown && Number.isFinite(input.hpAfter)) return input.hpAfter;
  return null;
}
function realHP(b, t, pct, max) {
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return [];
  if (t.side === 'me') return [Math.round(pct * max / 100)];
  if (Math.abs(pct - Math.round(pct)) < 1e-9) pct = Math.round(pct);
  if (!Number.isInteger(pct)) return []; // 推定値の小数%を表示の実測と混ぜない
  const disp = (h) => (h <= 0 ? 0 : Math.max(1, Math.floor(h * 100 / max)));
  const out = [];
  for (let h = 0; h <= max; h++) if (disp(h) === pct) out.push(h);
  return out;
}
// 最大HPの候補 (自分は確定値、相手は HP の能力Pt 0..32 のうち絞り込みに残っているもの)
function maxCandidates(b, t) {
  const bd = buildOf(b, t.side, t.mon), c = condOf(b, t.side, t.mon);
  if (!bd || !c) return [];
  const sid = currentSpecies(bd, c);
  if (t.side === 'me') return [statsOf(sid, bd.sp, bd.nature)[0]];
  const mask = b.opp[t.mon]?.statOk?.hp;
  const out = new Set();
  for (let sp = 0; sp <= 32; sp++) {
    if (mask && mask[sp] !== '1') continue;
    out.add(statsOf(sid, [sp, 0, 0, 0, 0, 0], 'Serious')[0]);
  }
  return [...out];
}
// そのポケモンの持ち物が未判明で、いまも有効に働きうるか (before 時点)
function itemWorkable(b, t) {
  const bd = buildOf(b, t.side, t.mon), c = condOf(b, t.side, t.mon);
  if (!bd || !c) return false;
  if (t.side === 'opp' && bd.item) return false;
  if (c.itemGone || c.tricked) return false;
  if (b.state.field.magicRoom) return false;
  if (defaultAbilityResolver(b, t.side, t.mon) === 'klutz') return false;
  return true;
}
// 特性が未判明のまま、その特性である可能性が残っているか (判明していたら true の側に倒す)
function abilityMayBe(b, t, ids) {
  const known = defaultAbilityResolver(b, t.side, t.mon);
  if (known) return ids.includes(known);
  const bd = buildOf(b, t.side, t.mon), c = condOf(b, t.side, t.mon);
  const abs = dex.species[currentSpecies(bd, c)]?.ab || [];
  return abs.some(x => ids.includes(x));
}

// ---- 攻撃した側の「固定割合のHP変化」だけで説明がつくかの判定 ----
const FIXED_FRAC = {lifeorb: 10, helmet: 6, roughskin: 8, aftermath: 4};
const HALF_RECOIL = new Set(['steelbeam', 'mindblown', 'chloroblast']);
// fx (記録された起きた効果) + extra (テストする候補1つ) で、観測した行動後HPを説明できるか
function consistent(b, before, actor, prePct, postPct, fx, extraAmount) {
  for (const max of maxCandidates(before, actor)) {
    const starts = realHP(before, actor, prePct, max), ends = realHP(before, actor, postPct, max);
    if (!starts.length || !ends.length) continue;
    const amounts = [];
    let ok = true;
    for (const k of fx) {
      if (FIXED_FRAC[k]) amounts.push(-Math.max(1, Math.floor(max / FIXED_FRAC[k])));
      else if (k === 'recoil') amounts.push(-Math.round(max / 2)); // HALF_RECOIL の技だけがここに来る
      else { ok = false; break; }
    }
    if (!ok) continue;
    if (extraAmount) amounts.push(extraAmount(max));
    // 回復とダメージが混ざると順序で幅が出るので、両順を試して幅で判定する
    const heal = amounts.filter(n => n > 0), hurt = amounts.filter(n => n < 0);
    const sim = (h, steps) => { let x = h; for (const n of steps) { x = Math.max(0, Math.min(max, x + n)); if (!x) break; } return x; };
    for (const h of starts) {
      const e1 = sim(h, [...heal, ...hurt]), e2 = sim(h, [...hurt, ...heal]);
      const lo = Math.min(e1, e2), hi = Math.max(e1, e2);
      if (ends.some(e => e >= lo && e <= hi)) return true;
    }
  }
  return false;
}

// 入力ウィザードで「攻撃した側のHPの変化」を聞かれ、候補にあったのに起きなかった効果。
// 聞かれた候補の控え (input.selfAsked) が記録にある場合だけ使う。
function selfAskedDenials(b, before, a, input, actor, target, turn, log) {
  const asked = input.selfAsked;
  if (!Array.isArray(asked) || !asked.length) return;
  const had = new Set([...(input.selfFx || []), ...(a.selfFx || [])]);
  if (actor.side === 'opp' && asked.includes('lifeorb') && !had.has('lifeorb') && itemWorkable(before, actor))
    denyFact(b, actor.mon, 'item', 'lifeorb', turn, `${turn}ターン目: ${moveName(a.move)}のあと、攻撃側のHPに自傷がなかった`, log);
  if (target.side === 'opp' && asked.includes('helmet') && !had.has('helmet') && itemWorkable(before, target))
    denyFact(b, target.mon, 'item', 'rockyhelmet', turn, `${turn}ターン目: ${moveName(a.move)}を受けたあと、攻撃側に反動がなかった`, log);
  if (target.side === 'opp' && asked.includes('roughskin') && !had.has('roughskin') && !b.opp[target.mon].ability) {
    const tc = condOf(before, target.side, target.mon);
    const abs = dex.species[currentSpecies(buildOf(before, target.side, target.mon), tc)]?.ab || [];
    for (const ab of ['roughskin', 'ironbarbs']) if (abs.includes(ab))
      denyFact(b, target.mon, 'ability', ab, turn, `${turn}ターン目: ${moveName(a.move)}を受けたあと、攻撃側に反動がなかった`, log);
  }
}

// 攻撃した側の行動後HPが観測できているとき、固定割合の効果が「起きなかった」ことを割り出す
function selfHpDenials(b, before, a, input, actor, target, turn, log) {
  const ac = condOf(before, actor.side, actor.mon);
  if (!ac || ac.fainted || ac.hpUnknown || ac.transformed || ac.tricked) return;
  if (condOf(b, actor.side, actor.mon)?.fainted) return; // 倒れた側のHPは 0 で固定され、効果の有無を切り分けられない
  const post = observation(input, actor, actor, target);
  if (post == null) return;
  const fx = a.selfFx || [];
  // 固定割合以外の効果 (吸収・反動など、与えたダメージ依存) が混ざる行動は切り分けに使わない
  if (fx.some(k => !(k in FIXED_FRAC) && !(k === 'recoil' && HALF_RECOIL.has(a.move)))) return;
  if (!consistent(b, before, actor, ac.hp, post, fx, null)) return; // 記録された効果だけでも説明がつかないなら何も言わない
  const mv = dex.moves[a.move];
  const sheer = abilityMayBe(before, actor, ['sheerforce']) && (mv.sec?.length || 0) > 0;
  const noGuard = !abilityMayBe(before, actor, ['magicguard']);
  const multi = (a.hits || input.hits || 1) > 1 || !!mv.mh;
  // いのちのたま: ダメージ技を当てた相手が自傷 (最大HPの1/10) を受けなかった
  if (actor.side === 'opp' && !fx.includes('lifeorb') && !sheer && noGuard && itemWorkable(before, actor)) {
    if (!consistent(b, before, actor, ac.hp, post, fx, max => -Math.max(1, Math.floor(max / 10))))
      denyFact(b, actor.mon, 'item', 'lifeorb', turn, `${turn}ターン目: ${moveName(a.move)}のあとのHPに自傷 (1/10) がなかった`, log);
  }
  // かいがらのすず: 与えたダメージが実数で分かる (受けたのが自分) ときだけ、回復 (ダメージの1/8) がなかったことを割り出せる
  if (actor.side === 'opp' && target.side === 'me' && !fx.includes('shellbell') && !sheer && itemWorkable(before, actor)) {
    const tc = condOf(before, 'me', target.mon), tb = buildOf(before, 'me', target.mon);
    const afterPct = a.hitHpAfter ?? a.hpAfter;
    if (tc && tb && afterPct != null) {
      const maxMe = statsOf(currentSpecies(tb, tc), tb.sp, tb.nature)[0];
      const dmg = Math.round(((tc.hp - afterPct) / 100) * maxMe);
      if (dmg >= 8 && !consistent(b, before, actor, ac.hp, post, fx, () => Math.max(1, Math.floor(dmg / 8))))
        denyFact(b, actor.mon, 'item', 'shellbell', turn, `${turn}ターン目: ${moveName(a.move)}のあと、かいがらのすずの回復がなかった`, log);
    }
  }
  // 接触技を受けた相手の ゴツゴツメット / さめはだ・てつのトゲ / ゆうばく
  if (target.side === 'opp' && !multi && noGuard && makesContact(a.move, buildOf(before, actor.side, actor.mon), ac)) {
    const tc = condOf(before, target.side, target.mon);
    const tSid = currentSpecies(buildOf(before, target.side, target.mon), tc);
    const tAbs = dex.species[tSid]?.ab || [];
    if (!fx.includes('helmet') && itemWorkable(before, target)) {
      if (!consistent(b, before, actor, ac.hp, post, fx, max => -Math.max(1, Math.floor(max / 6))))
        denyFact(b, target.mon, 'item', 'rockyhelmet', turn, `${turn}ターン目: ${moveName(a.move)}を受けたあと、攻撃側にゴツゴツメットの反動がなかった`, log);
    }
    if (!b.opp[target.mon].ability && !fx.includes('roughskin')) {
      if (!consistent(b, before, actor, ac.hp, post, fx, max => -Math.max(1, Math.floor(max / 8))))
        for (const ab of ['roughskin', 'ironbarbs']) if (tAbs.includes(ab))
          denyFact(b, target.mon, 'ability', ab, turn, `${turn}ターン目: ${moveName(a.move)}を受けたあと、攻撃側に特性の反動がなかった`, log);
    }
    // ゆうばく: 接触技で倒れたのに、攻撃側が 1/4 の反動を受けなかった
    if (!b.opp[target.mon].ability && !fx.includes('aftermath') && tAbs.includes('aftermath')
      && condOf(b, target.side, target.mon)?.fainted && a.hpAfter === 0) {
      if (!consistent(b, before, actor, ac.hp, post, fx, max => -Math.max(1, Math.floor(max / 4))))
        denyFact(b, target.mon, 'ability', 'aftermath', turn, `${turn}ターン目: 接触技で倒れたあと、攻撃側にゆうばくの反動がなかった`, log);
    }
  }
}

// 満タンから1発で倒れた → きあいのタスキでも がんじょうでもない (どちらも満タンなら必ず1残る)
function sashSturdyDenial(b, before, a, target, turn, log) {
  if (target.side !== 'opp' || a.hpAfter !== 0 || a.disguiseHit) return;
  const tc = condOf(before, target.side, target.mon);
  if (!tc || tc.hpUnknown || tc.hp !== 100) return; // 満タンが観測できている場合だけ
  if (!condOf(b, target.side, target.mon)?.fainted) return;
  if ((a.hits || 1) > 1 || dex.moves[a.move]?.mh) return; // 連続技は途中の1発で発動して倒れることがある
  if (itemWorkable(before, target))
    denyFact(b, target.mon, 'item', 'focussash', turn, `${turn}ターン目: 満タンから1発で倒れた`, log);
  if (!b.opp[target.mon].ability) {
    const sid = currentSpecies(buildOf(before, target.side, target.mon), tc);
    if ((dex.species[sid]?.ab || []).includes('sturdy'))
      denyFact(b, target.mon, 'ability', 'sturdy', turn, `${turn}ターン目: 満タンから1発で倒れた`, log);
  }
}

// HPが半分を跨いで減ったのに回復しなかった → オボンのみ / オレンのみ ではない。
// 発動した実は記録される (defItem) という、このアプリの記録の前提に乗る。
function berryCrossingDenial(b, before, a, input, actor, target, turn, log) {
  if (target.side !== 'opp' || input.defItem || a.hpAfter == null || a.hpAfter <= 0 || a.hpAfter > 49) return;
  if (a.hpBeforeHit == null || a.hpBeforeHit < 51) return; // この1発で半分を跨いだことが観測できている場合だけ
  if (!itemWorkable(before, target)) return;
  if (abilityMayBe(before, actor, ['unnerve'])) return; // きんちょうかん: 相手はきのみを食べられない
  for (const id of ['sitrusberry', 'oranberry'])
    denyFact(b, target.mon, 'item', id, turn, `${turn}ターン目: HPが半分以下になったのに、きのみで回復しなかった`, log);
}

const TYPE_BERRY = {Fire: 'occaberry', Water: 'passhoberry', Electric: 'wacanberry', Grass: 'rindoberry', Ice: 'yacheberry', Fighting: 'chopleberry',
  Poison: 'kebiaberry', Ground: 'shucaberry', Flying: 'cobaberry', Psychic: 'payapaberry', Bug: 'tangaberry', Rock: 'chartiberry',
  Ghost: 'kasibberry', Dragon: 'habanberry', Dark: 'colburberry', Steel: 'babiriberry', Fairy: 'roseliberry'};
// 弱点技 (またはノーマル技) を受けて発動しなかった → そのタイプの半減実 / チイラのみ ではない
function typeBerryDenial(b, before, a, input, actor, target, turn, log) {
  if (target.side !== 'opp' || input.defItem || a.hpAfter == null || a.hpAfter <= 0) return;
  if (a.hpBeforeHit == null || a.hpAfter >= a.hpBeforeHit) return; // ダメージを受けたことが観測できている場合だけ
  if (!itemWorkable(before, target)) return;
  if (abilityMayBe(before, actor, ['unnerve'])) return;
  const mv = dex.moves[a.move];
  let ty = mv.t;
  const aab = defaultAbilityResolver(before, actor.side, actor.mon);
  if (!aab) {
    // 攻撃側の特性が未判明で、技のタイプを変える特性がありうるならタイプ判定を信用しない
    const abs = dex.species[currentSpecies(buildOf(before, actor.side, actor.mon), condOf(before, actor.side, actor.mon))]?.ab || [];
    if (abs.some(x => ['aerilate', 'pixilate', 'refrigerate', 'dragonize', 'liquidvoice'].includes(x))) return;
  } else if (mv.fl?.includes('sound') && aab === 'liquidvoice') ty = 'Water';
  else if (ty === 'Normal') ty = {aerilate: 'Flying', pixilate: 'Fairy', refrigerate: 'Ice', dragonize: 'Dragon'}[aab] || ty;
  if (ty === 'Normal') {
    denyFact(b, target.mon, 'item', 'chilanberry', turn, `${turn}ターン目: ノーマルの技を受けたがチイラのみが発動しなかった`, log);
    return;
  }
  const eff = typeEffect(ty, typesOf(buildOf(before, target.side, target.mon), condOf(before, target.side, target.mon)) || []);
  if (eff > 1 && TYPE_BERRY[ty])
    denyFact(b, target.mon, 'item', TYPE_BERRY[ty], turn, `${turn}ターン目: ${TYPE_JA[ty] || ty}の弱点技を受けたが半減実が発動しなかった`, log);
}

const CURE_BERRY = {lumberry: ['psn', 'tox', 'par', 'brn', 'slp', 'frz'], cheriberry: ['par'], chestoberry: ['slp'], pechaberry: ['psn', 'tox'], rawstberry: ['brn'], aspearberry: ['frz']};
// 状態異常になったのに治らなかった → 治す実 (ラムのみ等) ではない
function statusBerryDenial(b, before, a, actor, target, turn, log) {
  const recip = a.bounced ? actor : target;
  if (recip.side !== 'opp') return;
  const inflicted = new Set();
  if (a.inflict) inflicted.add(a.inflict);
  for (const e of a.secFx || []) if (e.st) inflicted.add(e.st);
  if (!inflicted.size) return;
  const c = condOf(b, recip.side, recip.mon);
  if (!c?.status || !inflicted.has(c.status)) return; // いまもその状態異常が残っている
  if (!itemWorkable(before, recip)) return;
  const foe = recip === actor ? target : actor;
  if (abilityMayBe(before, foe, ['unnerve'])) return;
  for (const [item, sts] of Object.entries(CURE_BERRY)) if (sts.includes(c.status))
    denyFact(b, recip.mon, 'item', item, turn, `${turn}ターン目: ${ST_JA[c.status] || c.status}になっても治らなかった`, log);
}

/**
 * 1つの行動の記録から「起きなかったこと」を割り出す。
 * b: 行動を適用したあとの盤面 / beforeState: 行動直前の state / a: 記録された行動 / input: その入力
 */
export function inferNegatives(b, beforeState, a, input, log) {
  if (a.type !== 'move' || !a.target) return;
  const actor = {side: a.side, mon: a.mon}, target = a.target;
  if (target.side === actor.side) return;
  const before = {...b, state: beforeState};
  const turn = b.turns.at(-1)?.n ?? 1;
  selfAskedDenials(b, before, a, input, actor, target, turn, log);
  statusBerryDenial(b, before, a, actor, target, turn, log); // 状態異常は変化技でも起こる (a.inflict が付いた場合だけ動く)
  if (a.flags.miss || a.flags.cant || a.flags.protect || a.effectFailed || a.moveImmune) return;
  const mv = dex.moves[a.move];
  if (!mv || mv.c === 'Z') return;
  sashSturdyDenial(b, before, a, target, turn, log);
  berryCrossingDenial(b, before, a, input, actor, target, turn, log);
  typeBerryDenial(b, before, a, input, actor, target, turn, log);
  selfHpDenials(b, before, a, input, actor, target, turn, log);
}

/**
 * 「判明」タブ用: そのポケモンについてソフトが導出したことの一覧。
 * 既存の推定 (inferenceChips / estimateStats / oppView の候補) を要約するだけで、別の推定はしない。
 * 戻り値: {confirmed: [{text, reason}], denied: [{text, reason}], progress: [string]}
 */
export function knownFacts(opp, view, speciesId, cond) {
  const confirmed = [], denied = [], progress = [];
  if (!opp || !dex.species[speciesId]) return {confirmed, denied, progress};
  if (opp.item) confirmed.push({text: `持ち物は「${itemName(opp.item)}」${cond?.itemGone ? ' (消費・喪失済み)' : ''}`, reason: ''});
  if (opp.ability) confirmed.push({text: `特性は「${abilityName(opp.ability)}」`, reason: ''});
  else if (view?.abilities?.length === 1) confirmed.push({text: `特性は「${abilityName(view.abilities[0][0])}」`, reason: '候補が1つだけ'});
  if (opp.megaSeen) confirmed.push({text: 'メガシンカする', reason: '対戦中に確認'});
  const chipKeys = new Set();
  for (const chip of inferenceChips(opp, speciesId)) {
    chipKeys.add(chip.key);
    const reason = chip.key === 'spe' || chip.key === 'scarf' ? '行動順の観測から' : 'ダメージの観測から';
    confirmed.push({text: chip.text, reason});
  }
  for (const d of opp.deniedFacts || []) {
    if (d.kind === 'item' && opp.item === d.id) continue;
    if (d.kind === 'ability' && opp.ability === d.id) continue;
    denied.push({text: `「${d.kind === 'item' ? itemName(d.id) : abilityName(d.id)}」ではない`, reason: d.reason || ''});
  }
  // 絞り込みの途中経過 (数値の詳細はステータスタブと重なるので、結論レベルの要約に留める)
  if (opp.speOk) {
    const range = mask => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < SPE_COMBOS; i++) if (mask?.[i] === '1') { const v = speFromCombo(speciesId, i); lo = Math.min(lo, v); hi = Math.max(hi, v); }
      return Number.isFinite(lo) ? [lo, hi] : null;
    };
    const plain = range(opp.speOk.plain), scarf = range(opp.speOk.scarf);
    const full = range('1'.repeat(SPE_COMBOS));
    const narrowed = r => r && full && (r[0] > full[0] || r[1] < full[1]);
    if (narrowed(plain)) progress.push(`素早さは実数値 ${plain[0] === plain[1] ? plain[0] : `${plain[0]}〜${plain[1]}`} まで絞り込み済み${narrowed(scarf) ? ` (スカーフなら ${scarf[0] === scarf[1] ? scarf[0] : `${scarf[0]}〜${scarf[1]}`})` : ''}`);
    else if (narrowed(scarf)) progress.push(`素早さはスカーフ前提で実数値 ${scarf[0] === scarf[1] ? scarf[0] : `${scarf[0]}〜${scarf[1]}`} まで絞り込み済み`);
  }
  if (opp.statOk) {
    const {rows, remain} = estimateStats(opp, speciesId);
    const LABEL = {hp: 'HP', atk: 'こうげき', def: 'ぼうぎょ', spa: 'とくこう', spd: 'とくぼう', spe: 'すばやさ'};
    for (const r of rows) {
      if (r.key === 'spe' || !r.known || chipKeys.has(r.key)) continue;
      progress.push(`${LABEL[r.key]}の配分は観測で絞り込み済み`);
    }
    if (rows.some(r => r.known)) progress.push(`能力Ptは残り最大 ${remain} Pt が未確定`);
  }
  if (!opp.item && view?.items?.length)
    progress.push(`持ち物の候補は残り ${view.items.length} 種類${view.items.length <= 6 ? ` (${view.items.map(([id]) => itemName(id)).join('・')})` : ''}`);
  if (!opp.ability && (view?.abilities?.length || 0) > 1)
    progress.push(`特性の候補は残り ${view.abilities.length} 種類 (${view.abilities.map(([id]) => abilityName(id)).join('・')})`);
  return {confirmed, denied, progress};
}
