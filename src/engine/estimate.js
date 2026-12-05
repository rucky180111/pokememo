// 相手の能力ポイントの推定: 絞り込めた範囲と、まだ分からない残りポイントを使った最良/最悪ケース
import {dex, statValue, STAT_KEYS, SP_TOTAL, natureMod} from './dex.js';
import {SPE_COMBOS, comboMod, comboSP} from './assume.js';
import {spreadDomains,supportedMasks} from './spread-domains.js';

// 能力ごとに許される「補正×SP」の集合を取り出す (絞り込みが無ければ null)
function allowed(opp, stat) {
  const k = opp.statOk || {};
  if (stat === 'atk' || stat === 'spa') return k[stat] || null;
  if (stat === 'def' || stat === 'spd') {
    const m = k[stat];
    if (!m) return null;
    let out = '';
    for (let c = 0; c < SPE_COMBOS; c++) { let ok = false; for (let h = 0; h <= 32 && !ok; h++) ok = m[h * SPE_COMBOS + c] === '1'; out += ok ? '1' : '0'; }
    return out;
  }
  if (stat === 'spe') {
    if(k.spe)return k.spe;
    const p = opp.speOk?.plain, s = opp.speOk?.scarf;
    if (p && s) return [...p].map((v, i) => v === '1' || s[i] === '1' ? '1' : '0').join('');
    return p || s || null;
  }
  return null;
}
function hpAllowed(opp) {
  const k = opp.statOk || {};
  let lo = 0, hi = 32, known = false;
  if (k.hp) { known = true; lo = k.hp.indexOf('1'); hi = k.hp.lastIndexOf('1'); if (lo < 0) { lo = 0; hi = 32; known = false; } }
  for (const stat of ['def', 'spd']) {
    const m = k[stat];
    if (!m) continue;
    known = true;
    let l = 33, h2 = -1;
    for (let h = 0; h <= 32; h++) if (m.slice(h * SPE_COMBOS, (h + 1) * SPE_COMBOS).includes('1')) { l = Math.min(l, h); h2 = Math.max(h2, h); }
    if (h2 >= 0) { lo = Math.max(lo, l); hi = Math.min(hi, h2); }
  }
  if (lo > hi) { lo = 0; hi = 32; known = false; }
  return {lo, hi, known};
}

/**
 * 耐久 (HP と ぼうぎょ/とくぼう) の「いちばん効率のいい振り方」。
 * 与えたダメージからは HP と防御側の組み合わせが何通りも残るので、
 * 観測に合う組み合わせのうち、使う能力ポイントの合計が最小のものを想定する。
 * 戻り値: {h, def: {mod, sp} | null, spd: {mod, sp} | null, alt: {def: {補正: sp}, spd: {...}}} / 観測がなければ null
 */
export function efficientBulk(opp) {
  const k = opp.statOk || {};
  if (!k.def && !k.spd) return null;
  // minSp[stat][h][modIndex] = その HP と補正で観測に合う最小の SP (なければ -1)
  const table = stat => {
    const m = k[stat];
    if (!m) return null;
    const out = [];
    for (let h = 0; h <= 32; h++) {
      const row = [-1, -1, -1];
      for (let c = 0; c < SPE_COMBOS; c++) if (m[h * SPE_COMBOS + c] === '1') { const mi = Math.floor(c / 33); if (row[mi] < 0) row[mi] = comboSP(c); }
      out.push(row);
    }
    return out;
  };
  const D = table('def'), S = table('spd');
  const MODS = [0.9, 1, 1.1];
  const opts = (t, h) => (t ? [0, 1, 2].filter(i => t[h][i] >= 0).map(i => ({mi: i, sp: t[h][i]})) : [{mi: 1, sp: 0, none: true}]);
  let best = null;
  for (let h = 0; h <= 32; h++) {
    if (k.hp && k.hp[h] !== '1') continue;
    for (const d of opts(D, h)) for (const s2 of opts(S, h)) {
      if (d.mi === s2.mi && d.mi !== 1 && !d.none && !s2.none) continue; // 1つの性格で両方に同じ向きの補正はかからない
      // 補正なしで説明がつくならそちらを優先 (同点のとき)
      const cost = h + d.sp + s2.sp + (d.mi !== 1 ? 0.25 : 0) + (s2.mi !== 1 ? 0.25 : 0);
      if (!best || cost < best.cost) best = {cost, h, d, s: s2};
    }
  }
  if (!best) return null;
  const alt = (t) => (t ? Object.fromEntries([0, 1, 2].filter(i => t[best.h][i] >= 0).map(i => [MODS[i], t[best.h][i]])) : null);
  return {h: best.h, def: D ? {mod: MODS[best.d.mi], sp: best.d.sp} : null, spd: S ? {mod: MODS[best.s.mi], sp: best.s.sp} : null, alt: {def: alt(D), spd: alt(S)}};
}

/**
 * 6能力それぞれの推定。
 * 戻り値: [{key, base, spLo, spHi, valLo, valHi, modLo, modHi, known}] と remain (未確定の残りポイント)
 */
export function estimateStats(opp, speciesId) {
  const supported=(opp.statOk || opp.speOk) ? supportedMasks(opp) : null;
  const source=opp;
  if(supported) opp={...opp,statOk:{...opp.statOk,hp:supported.hp,...Object.fromEntries(['atk','def','spa','spd','spe'].map(k=>[k,supported[k]]))}};
  const s = dex.species[speciesId];
  const rows = STAT_KEYS.map((key, i) => {
    const base = s.bs[i];
    if (key === 'hp') {
      const h = hpAllowed(opp);
      return {key, base, spLo: h.lo, spHi: h.hi, valLo: statValue(base, h.lo, 1, true), valHi: statValue(base, h.hi, 1, true), modLo: 1, modHi: 1, known: h.known};
    }
    const m = allowed(opp, key);
    let spLo = 33, spHi = -1, valLo = Infinity, valHi = -Infinity, modLo = 2, modHi = 0;
    const byMod = {};
    for (let c = 0; c < SPE_COMBOS; c++) {
      if (m && m[c] !== '1') continue;
      const sp = comboSP(c), mod = comboMod(c), v = statValue(base, sp, mod, false);
      const e = (byMod[mod] ||= [33, -1]); e[0] = Math.min(e[0], sp); e[1] = Math.max(e[1], sp);
      spLo = Math.min(spLo, sp); spHi = Math.max(spHi, sp); valLo = Math.min(valLo, v); valHi = Math.max(valHi, v); modLo = Math.min(modLo, mod); modHi = Math.max(modHi, mod);
    }
    if (spHi < 0) return {key, base, spLo: 0, spHi: 32, valLo: statValue(base, 0, 0.9, false), valHi: statValue(base, 32, 1.1, false), modLo: 0.9, modHi: 1.1, known: false};
    return {key, base, spLo, spHi, valLo, valHi, modLo, modHi, known: !!m, byMod: m ? byMod : null};
  });
  if(supported) for(const r of rows) {
    const full=r.key==='hp' ? r.spLo===0&&r.spHi===32 : r.spLo===0&&r.spHi===32&&r.modLo===0.9&&r.modHi===1.1;
    r.known=!!source.statOk?.[r.key] || r.key==='hp'&&!!(source.statOk?.def||source.statOk?.spd) || r.key==='spe'&&!!source.speOk || !full;
  }
  const used = supported ? Math.min(...spreadDomains(source).map(b=>b.cost)) : rows.reduce((a, r) => a + r.spLo, 0);
  const remain = Math.max(0, SP_TOTAL - used);

  return {rows, remain, used};
}

/**
 * 計算用の配分を作る。
 * kind: 'bulkMin' | 'bulkMax' (cat: 'P' 物理を受ける / 'S' 特殊を受ける), 'powMin' | 'powMax' (cat: 'P' / 'S')
 * 無振り側は「確定している最小値」、全振り側は「残りポイントをそこへ全部回した場合」。
 */
export function scenarioBuild(opp, baseBuild, speciesId, kind, cat) {
  const stat=kind.startsWith('bulk') ? (cat==='P'?'def':'spd') : (cat==='P'?'atk':'spa');
  const si=STAT_KEYS.indexOf(stat),max=kind.endsWith('Max');
  let best=null;
  for(const b of spreadDomains(opp)) for(const value of b.choices[si-1]) {
    const sp=b.mins.slice();sp[si]=value;
    const raw=statValue(dex.species[speciesId].bs[si],value,natureMod(b.nature,stat),false);
    const score=kind.startsWith('bulk') ? statValue(dex.species[speciesId].bs[0],b.h,1,true)*raw : raw;
    // 観測がない火力の下限は、従来どおり補正なしを想定する。
    if(!max && kind.startsWith('pow') && !opp.statOk?.[stat] && natureMod(b.nature,stat)!==1)continue;
    if(!best || (max ? score>best.score : score<best.score) || score===best.score&&b.nature===baseBuild.nature)best={score,sp,nature:b.nature};
  }
  return best ? {...baseBuild,sp:best.sp,nature:best.nature} : baseBuild;
}

/**
 * 計算に使う相手の配分を、観測結果に合わせて能力ごとに補正する。
 * 観測のない能力は元の値のまま。観測のある能力は、許される範囲のうち元の値にいちばん近いところへ寄せる。
 * (使用率の型を丸ごと選び直すことはしない)
 */
export function fitBuild(opp, build, speciesId) {
  if (!opp.statOk && !opp.speOk) return build;
  const blocks=spreadDomains(opp,build.item || '',true);
  if(!blocks.length)return build;
  let best=null;
  for(const b of blocks) {
    const sp=b.mins.slice();let left=SP_TOTAL-b.cost;
    for(let i=1;i<6;i++) {
      const values=b.choices[i-1].filter(v=>v-sp[i]<=left);
      const value=values.reduce((a,v)=>Math.abs(v-(build.sp[i]||0))<Math.abs(a-(build.sp[i]||0))?v:a,values[0]);
      left-=value-sp[i];sp[i]=value;
    }
    const score=sp.reduce((sum,v,i)=>sum+Math.abs(v-(build.sp[i]||0)),0)+(b.nature===build.nature?0:8);
    if(!best || score<best.score)best={sp,nature:b.nature,score};
  }
  return {...build,sp:best.sp,nature:best.nature};
}

/**
 * 素早さ推定のスカーフ分岐ごとの範囲 (表示用)。
 * speOk は plain (スカーフなし) / scarf の2マスクを持つが、estimateStats は合算して出すため、
 * 「先手を取られたのに範囲が狭まって見えない」問題がある。分岐ごとに実数値・Pt範囲を返す。
 * 能力Pt合計などの制約で実際にありえない配分は supportedMasks との積で除く (表の合算範囲と矛盾させない)。
 * 戻り値: {plain, scarf, full, merged} (各範囲は {valLo, valHi, spLo, spHi}、候補がなければ null)。speOk がなければ null。
 */
export function speedBranches(opp, speciesId) {
  if (!opp?.speOk || !dex.species[speciesId]) return null;
  const base = dex.species[speciesId].bs[5];
  const supported = supportedMasks(opp)?.spe || null;
  const range = (mask, intersect = true) => {
    if (!mask) return null;
    let valLo = Infinity, valHi = -Infinity, spLo = 33, spHi = -1;
    for (let c = 0; c < SPE_COMBOS; c++) {
      if (mask[c] !== '1' || (intersect && supported && supported[c] !== '1')) continue;
      const sp = comboSP(c), v = statValue(base, sp, comboMod(c), false);
      valLo = Math.min(valLo, v); valHi = Math.max(valHi, v); spLo = Math.min(spLo, sp); spHi = Math.max(spHi, sp);
    }
    return spHi < 0 ? null : {valLo, valHi, spLo, spHi};
  };
  return {plain: range(opp.speOk.plain), scarf: range(opp.speOk.scarf), full: range('1'.repeat(SPE_COMBOS), false), merged: !!opp.speOk.merged};
}

const CHIP_LABEL = {atk: 'A', spa: 'C', def: 'B', spd: 'D', spe: 'S'};

/**
 * 推定の「結論」を短いチップ文にする (技を選ぶ画面で対面相手に出す用)。
 * estimateStats の範囲から、候補が十分に絞れた能力だけを言葉にする。絞れていない能力は出さない。
 * 文言の決め方 (上から順に最初に当たったもの):
 * - 性格上昇 (+1.1倍) かつ Pt32 で固定 → 「A特化確定」 (素早さは「最速確定」)
 * - 性格上昇で固定し Pt が最低でも半分 (16) 以上 → 「A特化濃厚」 (素早さは「最速濃厚」)
 * - Pt0 で固定 → 「A無振り確定」
 * - Pt32 で固定 (性格は未確定) → 「A全振り確定」
 * - Pt が1点に固定 → 「A Pt{n}確定」
 * - Pt が最低でも半分 (16) 以上 → 「A厚め」 (HP は「H振り濃厚」、Pt32 固定は「H全振り確定」)
 * - 行動順からスカーフでないと説明がつかない (scarfLikely) → 「スカーフ濃厚」
 * - 先手を取られてスカーフなし分岐の下限が上がり、スカーフ分岐も生きている → 「S{下限}以上 or スカーフ」
 * 戻り値: [{key, text}] (key は能力キー、スカーフは 'scarf')
 */
export function inferenceChips(opp, speciesId) {
  if (!opp || (!opp.statOk && !opp.speOk && !opp.scarfLikely)) return [];
  if (!dex.species[speciesId]) return [];
  const {rows} = estimateStats(opp, speciesId);
  const out = [];
  for (const r of rows) {
    if (!r.known) continue;
    if (r.key === 'hp') {
      if (r.spLo === 32) out.push({key: 'hp', text: 'H全振り確定'});
      else if (r.spHi === 0) out.push({key: 'hp', text: 'H無振り確定'});
      else if (r.spLo === r.spHi) out.push({key: 'hp', text: `H Pt${r.spLo}確定`});
      else if (r.spLo >= 16) out.push({key: 'hp', text: 'H振り濃厚'});
      continue;
    }
    const l = CHIP_LABEL[r.key];
    if (r.modLo === 1.1 && r.spLo === 32) out.push({key: r.key, text: r.key === 'spe' ? '最速確定' : `${l}特化確定`});
    else if (r.modLo === 1.1 && r.spLo >= 16) out.push({key: r.key, text: r.key === 'spe' ? '最速濃厚' : `${l}特化濃厚`});
    else if (r.spHi === 0) out.push({key: r.key, text: `${l}無振り確定`});
    else if (r.spLo === 32) out.push({key: r.key, text: `${l}全振り確定`});
    else if (r.spLo === r.spHi) out.push({key: r.key, text: `${l} Pt${r.spLo}確定`});
    else if (r.spLo >= 16) out.push({key: r.key, text: `${l}厚め`});
  }
  // 先手を取られて plain 分岐の下限が上がっているのに scarf 分岐も生きている場合、
  // 合算範囲では絞り込みが見えないので分岐の結論をチップにする (素早さチップがあれば置き換える)
  const br = !opp.item ? speedBranches(opp, speciesId) : null;
  if (br?.plain && br.scarf && br.plain.valLo > br.full.valLo) {
    const chip = {key: 'spe', text: `S${br.plain.valLo}以上 or スカーフ`};
    const i = out.findIndex(c => c.key === 'spe');
    if (i >= 0) out[i] = chip; else out.push(chip);
  }
  if (opp.scarfLikely) out.push({key: 'scarf', text: 'スカーフ濃厚'});
  return out;
}

/** 観測を満たし、H+B / H+Dの消費Ptが最少になる配分例。
 * 同点は全能力の消費Pt、耐久の性格補正数の順で選ぶ。確定配分ではない。
 */
export function bulkPatterns(opp) {
  const axes = [...(opp.statOk?.def ? [[2, '物理・省Pt']] : []), ...(opp.statOk?.spd ? [[4, '特殊・省Pt']] : [])];
  if (!axes.length) return [];
  const blocks = spreadDomains(opp);
  const result = [];
  for (const [axis, label] of axes) {
    let best = null;
    for (const b of blocks) {
      const sp = b.mins.slice();
      const cost = sp[0] + sp[axis];
      const total = sp.reduce((sum, v) => sum + v, 0);
      const neutral = ['def', 'spd'].reduce((n, key) => n + (natureMod(b.nature, key) === 1 ? 0 : 1), 0);
      if (!best || cost < best.cost || cost === best.cost && (total < best.total || total === best.total && neutral < best.neutral))
        best = {sp, nature: b.nature, cost, total, neutral, labels: [label]};
    }
    if (best) result.push(best);
  }
  return result;
}
