// 実際に受けた/与えたダメージから、相手の能力ポイントと性格補正を絞り込む。
// 結果は「性格補正×SP」の可否 (99通り) や「HPのSP × 防御側の補正×SP」の可否 (33×99通り) として相手に保存する。
import {dex, statValue, natureMod, STAT_KEYS} from './dex.js';
import {attackTable} from './board.js';
import {currentAbility} from './calc.js';
import {spreadDomains,supportedMasks} from './spread-domains.js';
import {SPE_COMBOS, comboMod, comboSP, comboOf, parseSpread} from './assume.js';

const ALL = n => '1'.repeat(n);
const and = (a, b) => { let o = ''; for (let i = 0; i < a.length; i++) o += a[i] === '1' && b[i] === '1' ? '1' : '0'; return o; };
// その能力だけに補正がかかる性格 (ほかの能力は今回の計算に関係しないものを選ぶ)
const NATURE_FOR = {
  atk: {up: 'Adamant', down: 'Modest'}, spa: {up: 'Modest', down: 'Adamant'},
  def: {up: 'Bold', down: 'Hasty'}, spd: {up: 'Calm', down: 'Naive'},
};
export const natureOf = (stat, mod) => (mod > 1 ? NATURE_FOR[stat].up : mod < 1 ? NATURE_FOR[stat].down : 'Serious');
export const TYPE_ITEM = {Normal: 'silkscarf', Fire: 'charcoal', Water: 'mysticwater', Electric: 'magnet', Grass: 'miracleseed', Ice: 'nevermeltice', Fighting: 'blackbelt', Poison: 'poisonbarb',
  Ground: 'softsand', Flying: 'sharpbeak', Psychic: 'twistedspoon', Bug: 'silverpowder', Rock: 'hardstone', Ghost: 'spelltag', Dragon: 'dragonfang', Dark: 'blackglasses', Steel: 'metalcoat', Fairy: 'fairyfeather'};
const VISIBLE_DEF_ITEM = id => /berry$/.test(id || '') || id === 'focussash' || id === 'focusband';

/**
 * 相手の未判明の持ち物・特性について、ありうる候補を並べる。
 * どれか1つでも観測に合えば「ありうる」と扱うので、決めつけで正しい配分を捨てることがない。
 * role: 'atk' (相手が攻撃) / 'def' (相手が受ける)
 */
function hypotheses(base, speciesId, moveId, role, opts) {
  const mv = dex.moves[moveId];
  let items = [base.item || ''];
  if (opts.itemUnknown) {
    if (role === 'atk') items = ['', base.item, 'lifeorb', mv.c === 'P' ? 'muscleband' : 'wiseglasses', TYPE_ITEM[mv.t], 'expertbelt', mv.t === 'Normal' ? 'normalgem' : null].filter(x => !(opts.itemNot || []).includes(x));
    // 受ける側の実やタスキは発動すれば画面に出るので、報告がなければ「発動する持ち物ではない」
    else {
      items = ['', VISIBLE_DEF_ITEM(base.item) ? null : base.item];
      // 持ち物の有無で威力が変わる技: 「何か持っている」場合も候補に入れる (ポルターガイストは持ち物がないと失敗)
      if (moveId === 'knockoff' || moveId === 'poltergeist') items.push('leftovers');
      if (moveId === 'poltergeist') items = items.filter(Boolean);
    }
    items = [...new Set(items.filter(x => x === '' || (x && dex.items[x])))];
  }
  let abilities = [base.ability || ''];
  const s = dex.species[speciesId];
  if (opts.abilityUnknown && s && !s.mega && s.ab.length > 1) abilities = s.ab.slice();
  const out = [];
  for (const item of items) for (const ability of abilities) out.push({item, ability});
  return out;
}

const withBuild = (ctx, oppIdx, alt) => {
  const c = {...ctx, build: (side, i) => (side === 'opp' && i === oppIdx ? alt : ctx.build(side, i))};
  // 特性も差し替えた型から引く (元の ctx.ability は差し替え前の型を見てしまう)
  c.ability = (side, i) => { const bd = c.build(side, i); return bd ? currentAbility(bd, c.cond(side, i)) : ''; };
  return c;
};

// 技がどの能力で計算されるか (特殊な参照をする技は対象外)
// 威力がその場の条件 (行動順・連続使用・残りHP・相手の素早さ など) で変わる技は、逆算に使わない
const UNSUPPORTED = new Set(['gyroball', 'electroball', 'payback', 'avalanche', 'boltbeak', 'fishiousrend', 'assurance', 'furycutter', 'echoedvoice', 'rollout', 'iceball',
  'stompingtantrum', 'retaliate', 'ragefist', 'revenge', 'lashout', 'temperflare', 'present', 'magnitude', 'reversal', 'flail', 'eruption', 'waterspout', 'dragonenergy',
  'wringout', 'crushgrip', 'hardpress', 'triplekick', 'tripleaxel', 'populationbomb', 'beatup', 'pursuit', 'spitup', 'trumpcard', 'return', 'frustration', 'naturalgift', 'fling',
  'punishment', 'lastrespects', 'terrainpulse', 'risingvoltage', 'expandingforce', 'mistyexplosion', 'psyblade', 'hydrosteam', 'electrodrift', 'collisioncourse',
  'bide', 'metronome', 'naturepower', 'sleeptalk', 'copycat', 'mefirst', 'mirrormove', 'struggle', 'futuresight', 'doomdesire', 'selfdestruct', 'explosion','foulplay', 'photongeyser', 'shellsidearm', 'seismictoss', 'nightshade', 'superfang', 'ruination', 'naturesmadness', 'endeavor', 'finalgambit', 'counter', 'mirrorcoat', 'metalburst', 'comeuppance', 'dragonrage', 'sonicboom', 'fissure', 'horndrill', 'guillotine', 'sheercold']);
export function inferable(moveId) {
  const mv = dex.moves[moveId];
  return !!mv && mv.c !== 'Z' && !UNSUPPORTED.has(moveId);
}

/**
 * 相手の攻撃で自分が受けたダメージ (HPの実数) から、相手の攻撃/特攻を絞り込む。
 * 戻り値: {stat, mask, count, range: [実数値の下限, 上限]} / 絞り込めないとき null
 */
export function inferFromTaken(ctx, oppIdx, myIdx, moveId, damage, opts = {}) {
  if (!inferable(moveId) || !(damage > 0)) return null;
  const stat = moveId === 'bodypress' ? 'def' : dex.moves[moveId].c === 'P' ? 'atk' : 'spa';
  const si = STAT_KEYS.indexOf(stat);
  const base = ctx.build('opp', oppIdx);
  const tol = opts.tol || 0;
  // 持ち物が未判明なら「推定の持ち物」「持ち物の補正なし」のどちらかで説明がつけば候補に残す
  const cond0 = ctx.cond('opp', oppIdx);
  const hyps = hypotheses(base, cond0.forme && dex.species[cond0.forme] ? cond0.forme : base.species, moveId, 'atk', opts);
  let mask = '';
  for (let c = 0; c < SPE_COMBOS; c++) {
    const mod = comboMod(c), sp = comboSP(c);
    const spArr = [0, 0, 0, 0, 0, 0]; spArr[si] = sp;
    let ok = false;
    for (const hy of hyps) {
      const alt = {...base, ...hy, nature: natureOf(stat, mod), sp: spArr};
      const r = attackTable(withBuild(ctx, oppIdx, alt), 'opp', oppIdx, {...opts, only: {def: myIdx, move: moveId}})?.targets[0]?.results[moveId];
      if (r?.ok && (opts.atLeast ? r.max + tol >= damage : r.rolls?.length && (r.hits || 1) === 1 ? r.rolls.some(v => Math.abs(v-damage) <= tol) : damage + tol >= r.min && damage - tol <= r.max)) { ok = true; break; }
    }
    mask += ok ? '1' : '0';
  }
  const result = {...summarize(ctx, oppIdx, stat, mask), sid: cond0.forme || base.species, atLeast: !!opts.atLeast};
  // ボディプレスで判明する防御は、最大HPの候補とは独立。既存のHP×防御形式へ展開。
  return stat === 'def' ? {...result, mask: mask.repeat(33), count: result.count * 33} : result;
}

function summarize(ctx, oppIdx, stat, mask) {
  const cond = ctx.cond('opp', oppIdx);
  const sid = cond.forme && dex.species[cond.forme] ? cond.forme : ctx.build('opp', oppIdx).species;
  const b = dex.species[sid].bs[STAT_KEYS.indexOf(stat)];
  let lo = Infinity, hi = -Infinity, spLo = 33, spHi = -1, count = 0;
  for (let c = 0; c < SPE_COMBOS; c++) if (mask[c] === '1') { const v = statValue(b, comboSP(c), comboMod(c), false); lo = Math.min(lo, v); hi = Math.max(hi, v); spLo = Math.min(spLo, comboSP(c)); spHi = Math.max(spHi, comboSP(c)); count++; }
  return {stat, mask, count, range: count ? [lo, hi] : null, spRange: count ? [spLo, spHi] : null};
}

/**
 * 自分の攻撃で相手のHPが before% → after% になったことから、相手のHPと防御/特防を絞り込む。
 * 相手のHPは割合でしか見えないので ±tol% の幅で判定する。
 * 戻り値: {stat, mask (33×99), count, hpRange, defRange}
 */
export function inferFromDealt(ctx, myIdx, oppIdx, moveId, before, after, opts = {}) {
  if (!inferable(moveId)) return null;
  if (!opts.damageByHP && !opts.atLeast && (!(before > after) || after <= 0)) return null;
  const tol = opts.tol ?? 1;
  const stat = dex.moves[moveId].c === 'P' || ['psyshock', 'psystrike', 'secretsword'].includes(moveId) ? 'def' : 'spd';
  const si = STAT_KEYS.indexOf(stat);
  const base = ctx.build('opp', oppIdx);
  const cond = ctx.cond('opp', oppIdx);
  const sid = cond.forme && dex.species[cond.forme] ? cond.forme : base.species;
  const bs = dex.species[sid].bs;
  const byVal = new Map();
  const hyps = hypotheses(base, sid, moveId, 'def', opts);
  const rolls = c => {
    const mod = comboMod(c), sp = comboSP(c);
    const val = statValue(bs[si], sp, mod, false);
    if (!byVal.has(val)) {
      const spArr = [0, 0, 0, 0, 0, 0]; spArr[si] = sp;
      const ranges = [];
      for (const hy of hyps) {
        const alt = {...base, ...hy, nature: natureOf(stat, mod), sp: spArr};
        const r = attackTable(withBuild(ctx, oppIdx, alt), 'me', myIdx, {...opts, only: {def: oppIdx, move: moveId}})?.targets[0]?.results[moveId];
        if (r?.ok) ranges.push({min:r.min,max:r.max,rolls:(r.hits || 1) === 1 ? r.rolls : null});
      }
      byVal.set(val, ranges);
    }
    return byVal.get(val);
  };
  const lost = before - after;
  let mask = '', count = 0, hLo = 99, hHi = -1, dLo = Infinity, dHi = -Infinity;
  for (let h = 0; h <= 32; h++) {
    const maxHP = statValue(bs[0], h, 1, true);
    for (let c = 0; c < SPE_COMBOS; c++) {
      const r = rolls(c);
      // atLeast: 「少なくとも lost% は入った」(きあいのタスキで耐えた = 本来は倒れていた)
      let bounds = opts.damageByHP?.[h];
      if (opts.displayHP && !opts.damageByHP && Number.isInteger(before) && Number.isInteger(after)) {
        const interval = q => q >= 100 ? [maxHP,maxHP] : q <= 0 ? [0,0] : [q===1 ? 1 : Math.max(1,Math.ceil(q*maxHP/100)),Math.min(maxHP-1,Math.ceil((q+1)*maxHP/100)-1)];
        const pre=interval(before),post=interval(after);
        bounds=[Math.max(1,pre[0]-post[1]),pre[1]-post[0]];
      }
      const ok = r.some(x => {
        let low=bounds ? bounds[0] : (lost-tol)*maxHP/100;
        let high=opts.atLeast ? Infinity : bounds ? bounds[1] : (lost+tol)*maxHP/100;
        if (opts.damageByHP && !bounds) return false;
        if (opts.damageRange) {low=Math.max(low,opts.damageRange[0]);if(!opts.atLeast)high=Math.min(high,opts.damageRange[1]);}
        return x.rolls?.length ? x.rolls.some(v=>v>=low-1e-9&&v<=high+1e-9) : x.max>=low&&x.min<=high;
      });
      mask += ok ? '1' : '0';
      if (ok) { count++; hLo = Math.min(hLo, h); hHi = Math.max(hHi, h); const v = statValue(bs[si], comboSP(c), comboMod(c), false); dLo = Math.min(dLo, v); dHi = Math.max(dHi, v); }
    }
  }
  return {stat, mask, count, sid, atLeast: !!opts.atLeast, hpRange: count ? [hLo, hHi] : null, defRange: count ? [dLo, dHi] : null};
}

// 配分 (性格 + SP) が、これまでの絞り込みと矛盾しないか
export function spreadFits(opp, nature, sp) {
  const k = opp.statOk || {};
  if (k.hp && k.hp[sp[0]] !== '1') return false;
  for (const stat of ['atk', 'spa']) {
    if (k[stat] && k[stat][comboOf(natureMod(nature, stat), sp[STAT_KEYS.indexOf(stat)])] !== '1') return false;
  }
  for (const stat of ['def', 'spd']) {
    if (k[stat] && k[stat][sp[0] * SPE_COMBOS + comboOf(natureMod(nature, stat), sp[STAT_KEYS.indexOf(stat)])] !== '1') return false;
  }
  return true;
}

/**
 * 絞り込み結果を相手に保存し、いまの想定配分が矛盾するなら合う配分へ切り替える。
 * view: 保存前の oppView。戻り値: 日本語の説明
 */
export function applyInference(opp, view, res) {
  if (!res) return '';
  if (!res.count) return `この条件では説明がつきません (急所・持ち物・ランク・天候などの設定を確認してください)。絞り込みは保存していません。`;
  opp.statOk ||= {};
  const prev = opp.statOk[res.stat];
  const merged = prev ? and(prev, res.mask) : res.mask;
  if (!merged.includes('1')) return `これまでの絞り込みと矛盾します。保存していません (相手の情報から絞り込みをリセットできます)。`;
  const save = mask => {
    const proposed={...opp,statOk:{...opp.statOk,[res.stat]:mask}};
    if(!spreadDomains(proposed).length)return '性格・HPとの組み合わせ・能力Pt合計66と矛盾するため、保存していません';
    const support=supportedMasks(proposed);
    opp.statOk[res.stat]=mask;
    for(const key of Object.keys(opp.statOk)) if(support[key])opp.statOk[key]=support[key];
    return applyMsg(mergedSummary(opp,res,opp.statOk[res.stat]));
  };
  // HP の絞り込みがあれば、ぼうぎょ/とくぼうの組み合わせにも反映する
  if ((res.stat === 'def' || res.stat === 'spd') && opp.statOk.hp) {
    let out = '';
    for (let h = 0; h <= 32; h++) out += opp.statOk.hp[h] === '1' ? merged.slice(h * SPE_COMBOS, (h + 1) * SPE_COMBOS) : '0'.repeat(SPE_COMBOS);
    if (!out.includes('1')) return 'HPの絞り込みと矛盾するため、保存していません';
    return save(out);
  }
  return save(merged);
}
function mergedSummary(opp,res,mask) {
  const sid=res.sid || opp.species,base=dex.species[sid]?.bs[STAT_KEYS.indexOf(res.stat)];
  if(base==null)return res;
  let lo=Infinity,hi=-Infinity,hLo=33,hHi=-1,spLo=33,spHi=-1;
  for(let i=0;i<mask.length;i++) if(mask[i]==='1') {
    const c=i%99,v=statValue(base,comboSP(c),comboMod(c),false);
    lo=Math.min(lo,v);hi=Math.max(hi,v);spLo=Math.min(spLo,comboSP(c));spHi=Math.max(spHi,comboSP(c));hLo=Math.min(hLo,Math.floor(i/99));hHi=Math.max(hHi,Math.floor(i/99));
  }
  return mask.length>99 ? {...res,hpRange:[hLo,hHi],defRange:[lo,hi],range:res.range ? [lo,hi] : undefined} : {...res,range:[lo,hi],spRange:[spLo,spHi]};
}
function applyMsg(res) {
  const names = {atk: 'こうげき', spa: 'とくこう', def: 'ぼうぎょ', spd: 'とくぼう'};
  const msg = res.range ? `${names[res.stat]}の実数値は ${res.range[0] === res.range[1] ? `${res.range[0]}（確定）` : `${res.range[0]}〜${res.range[1]}`}` : `HPの能力ポイント ${res.hpRange[0]}〜${res.hpRange[1]}・${names[res.stat]}の実数値 ${res.defRange[0]}〜${res.defRange[1]}`;
  const minimum = res.spRange?.[0] > 0 ? `（能力Ptは最低${res.spRange[0]}）` : '';
  return `${msg}${minimum}。${res.atLeast ? 'ひんし・タスキ時はダメージの下限で判定。' : ''}`;
}
export {parseSpread, ALL};

// 回復量など、通常のダメージ式を使わずに観測できた実数値から絞り込む。
export function applyStatConstraint(opp, speciesId, stat, accepts) {
  const base = dex.species[speciesId]?.bs[STAT_KEYS.indexOf(stat)];
  if (base == null) return '';
  let mask = '', lo = Infinity, hi = -Infinity, spLo = 33, spHi = -1, count = 0;
  for (let c = 0; c < SPE_COMBOS; c++) {
    const sp = comboSP(c), value = statValue(base, sp, comboMod(c), false);
    const ok = accepts(value) && (!opp.statOk?.[stat] || opp.statOk[stat][c] === '1');
    mask += ok ? '1' : '0';
    if (ok) { count++; lo = Math.min(lo, value); hi = Math.max(hi, value); spLo = Math.min(spLo, sp); spHi = Math.max(spHi, sp); }
  }
  if (count === SPE_COMBOS) return '';
  return applyInference(opp, null, {stat, mask, count, range: count ? [lo, hi] : null, spRange: count ? [spLo, spHi] : null});
}

/**
 * HP の能力ポイントの絞り込みを足す (やどりぎのタネの回復量などから分かる)。
 * okSP(sp) が true の SP だけを残す。ぼうぎょ/とくぼうの絞り込み (HP×補正×SP) にも反映する。
 * 戻り値: 説明の文 (矛盾したら保存しない)
 */
export function applyHpConstraint(opp, okSP) {
  opp.statOk ||= {};
  let row = '';
  for (let h = 0; h <= 32; h++) row += okSP(h) ? '1' : '0';
  let merged = opp.statOk.hp ? and(opp.statOk.hp, row) : row;
  for (const st of ['def', 'spd']) if (opp.statOk[st]) {
    let compatible = '';
    for (let h = 0; h <= 32; h++) compatible += opp.statOk[st].slice(h * SPE_COMBOS, (h + 1) * SPE_COMBOS).includes('1') ? '1' : '0';
    merged = and(merged, compatible);
  }
  if (!merged.includes('1')) return 'HPの能力ポイントがこれまでの絞り込みと矛盾するため、保存していません';
  opp.statOk.hp = merged;
  for (const st of ['def', 'spd']) {
    const m = opp.statOk[st];
    if (!m) continue;
    let out = '';
    for (let h = 0; h <= 32; h++) out += merged[h] === '1' ? m.slice(h * SPE_COMBOS, (h + 1) * SPE_COMBOS) : '0'.repeat(SPE_COMBOS);
    if (out.includes('1')) opp.statOk[st] = out;
  }
  const lo = merged.indexOf('1'), hi = merged.lastIndexOf('1');
  return `HPの能力ポイントは ${lo === hi ? lo : `${lo}〜${hi}`}`;
}
