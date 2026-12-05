// 時系列での入力: 行動を1つずつ追加していく。追加のたびに盤面・判明情報・能力の絞り込みへ反映する。
import {dex, speciesName, moveName, statsOf, itemName, abilityName, TYPE_JA, typeEffect, isConsumableItem} from './dex.js';
import {currentSpecies, typesOf, currentAbility, finalSpeed, disguiseIntact, defaultHits, calcDamage, makesContact, grounded} from './calc.js';
import moveEffects from '../generated/move-effects.json' with {type: 'json'};
import {inferHpEffects} from './infer-hp-effects.js';
import {inferNegatives, denyFact} from './infer-negative.js';

export const ENTRY_ABILITIES = new Set(['drizzle','drought','sandstream','snowwarning','electricsurge','grassysurge','mistysurge','psychicsurge','intimidate','download','screencleaner','imposter','trace','hospitality','curiousmedicine']);
export const FORCE_MOVES = new Set(['dragontail', 'circlethrow', 'roar', 'whirlwind']);
export const STATUS_MOVE = {willowisp:'brn', thunderwave:'par', glare:'par', stunspore:'par', nuzzle:'par', toxic:'tox', poisonpowder:'psn', toxicthread:'psn', spore:'slp', sleeppowder:'slp', hypnosis:'slp', sing:'slp', darkvoid:'slp', lovelykiss:'slp', grasswhistle:'slp'};
function inflictStatus(b, target, src, st, move, log) {
  const c = condOf(b, target.side, target.mon), bd = buildOf(b, target.side, target.mon);
  if (!c || c.fainted || c.status) return false;
  const types = typesOf(bd, c), ab = defaultAbilityResolver(b, target.side, target.mon);
  const bypass = ['moldbreaker','teravolt','turboblaze'].includes(defaultAbilityResolver(b, src.side, src.mon));
  const has = ids => !bypass && ids.includes(ab);
  const onGround = grounded({build:{...bd,item:activeItem(b,target.side,target.mon)},cond:c}, {field:b.state.field});
  const blocked = has(['purifyingsalt','comatose']) || (st === 'slp' && sleepBlocked(b,target.side,target.mon,bypass ? () => '' : defaultAbilityResolver)) ||
    (st === 'brn' && (types.includes('Fire') || has(['waterveil','waterbubble']))) ||
    (st === 'par' && (types.includes('Electric') || has(['limber']) || (move === 'thunderwave' && types.includes('Ground')))) ||
    (['psn','tox'].includes(st) && ((types.includes('Poison') || types.includes('Steel')) && defaultAbilityResolver(b,src.side,src.mon) !== 'corrosion' || has(['immunity','pastelveil']))) ||
    (st === 'frz' && (types.includes('Ice') || has(['magmaarmor']))) ||
    (b.state.field.terrain === 'Misty' && onGround) ||
    (['spore','sleeppowder','poisonpowder','stunspore'].includes(move) && (types.includes('Grass') || has(['overcoat']) || activeItem(b,target.side,target.mon) === 'safetygoggles'));
  if (blocked) { log.push(`${moveName(move)}: 状態異常は無効`); return false; }
  c.status = st; c.toxicCounter = 1; c.statusKey = ''; c.statusCant = 0;
  log.push(`${target.side === 'me' ? '自分' : '相手'}の${speciesName(bd.species)}は${STATUS_JA[st]}になった`);
  syncStatus(b,target,src,st,log);
  return true;
}
// シンクロ: どく・まひ・やけどにされると、相手も同じ状態異常に (判明している特性のみ)
function syncStatus(b, holder, src, st, log) {
  if (!['psn', 'tox', 'par', 'brn'].includes(st) || defaultAbilityResolver(b, holder.side, holder.mon) !== 'synchronize') return;
  const sc = condOf(b, src.side, src.mon);
  if (!sc || sc.fainted || sc.status) return;
  sc.status = st; sc.toxicCounter = 1;
  log.push(`シンクロ: ${src.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, src.side, src.mon).species)}も${STATUS_JA[st]}になった`);
}
const ABILITY_MOVES = {worryseed: 'insomnia', simplebeam: 'simple', entrainment: null, skillswap: null, gastroacid: ''};
// 状態異常を治すきのみ: 持っていると分かっていれば、状態異常になった時点で自動で食べる
const CURE_BERRY = {lumberry: ['psn', 'tox', 'par', 'brn', 'slp', 'frz'], cheriberry: ['par'], chestoberry: ['slp'], pechaberry: ['psn', 'tox'], rawstberry: ['brn'], aspearberry: ['frz']};
function autoCureBerries(b, log) {
  for (const side of ['me', 'opp']) for (const i of b.state.sides[side].active) {
    const c = i != null ? condOf(b, side, i) : null, bd = i != null ? buildOf(b, side, i) : null;
    if (!c || c.fainted || !c.status || activeItem(b, side, i) !== bd.item || !CURE_BERRY[bd.item]?.includes(c.status)) continue;
    if (b.state.sides[other(side)].active.some(j => j != null && !condOf(b, other(side), j)?.fainted && defaultAbilityResolver(b, other(side), j) === 'unnerve')) continue;
    log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(bd.species)}は${itemName(bd.item)}で${STATUS_JA[c.status]}が治った`);
    c.status = ''; c.statusKey = ''; c.itemGone = true;
    berryEffects(b, side, i, bd.item, log, {cure: false});
  }
}
function berryEffects(b, side, mon, item, log, {cure = true, restoreHP = true, repeat = false} = {}) {
  if (!/berry$/.test(item)) return;
  const c = condOf(b, side, mon), ab = defaultAbilityResolver(b, side, mon);
  if (cure && CURE_BERRY[item]?.includes(c.status)) { c.status = ''; c.statusKey = ''; log.push(`${itemName(item)}で状態異常が治った`); }
  const mx = maxHPOf(b, side, mon), ripen = ab === 'ripen' ? 2 : 1;
  const amount = item === 'sitrusberry' ? (side === 'me' ? Math.max(1, Math.floor(mx / 4)) : mx / 4) * ripen : item === 'oranberry' ? 10 * ripen : 0;
  if (amount && restoreHP) healHP(b, side, mon, amount, {log, label: itemName(item)});
  if (ab === 'cheekpouch' && restoreHP) healHP(b, side, mon, mx / 3, {log, label: 'ほおぶくろ'});
  if (ab === 'cudchew' && !repeat) c.cudChew = {item, turn: turnNumber(b) + 1};
}
const STATUS_RESIDUAL = new Set(['hydration', 'shedskin', 'harvest']);
// 追加効果が起きない理由 (りんぷん・おんみつマント・ちからずく)。なければ ''
function secBlocked(b, side, mon, tgt, res) {
  const tb = buildOf(b, tgt.side, tgt.mon), tc = condOf(b, tgt.side, tgt.mon);
  if (res(b, tgt.side, tgt.mon) === 'shielddust') return 'りんぷん';
  if (!tc.itemGone && tb.item === 'covertcloak') return 'おんみつマント';
  if (res(b, side, mon) === 'sheerforce') return 'ちからずく';
  return '';
}
const failed0 = a => a.flags.miss || a.flags.protect || a.flags.cant;
export const EJECT_JA = {ejectbutton: 'だっしゅつボタン', redcard: 'レッドカード', ejectpack: 'だっしゅつパック', emergencyexit: 'ききかいひ', wimpout: 'にげごし'};
// 変化技で自分のHPが変わる割合 (+回復 / −消費)
const SELF_HP = {recover: 1 / 2, roost: 1 / 2, slackoff: 1 / 2, softboiled: 1 / 2, milkdrink: 1 / 2, healorder: 1 / 2, junglehealing: 1 / 4,
  bellydrum: -1 / 2, filletaway: -1 / 2, clangoroussoul: -33 / 100, substitute: -1 / 4, shedtail: -1 / 2, curse: -1 / 2};
const MOVE_COST_BOOSTS = {filletaway: {atk: 2, spa: 2, spe: 2}, clangoroussoul: {atk: 1, def: 1, spa: 1, spd: 1, spe: 1}};
export const SELF_KO = new Set(['explosion', 'selfdestruct', 'mistyexplosion', 'memento', 'finalgambit', 'healingwish', 'lunardance']);
// 眠らない (ふみん・やるき・スイートベール・きよめのしお・ぜったいねむり、エレキ/ミストフィールドで接地)
const NO_SLEEP = new Set(['insomnia', 'vitalspirit', 'sweetveil', 'purifyingsalt', 'comatose']);
function sleepBlocked(b, side, i, res) {
  const ab = res(b, side, i);
  if (NO_SLEEP.has(ab)) return true;
  const t = b.state.field.terrain;
  if (t === 'Electric' || t === 'Misty') {
    const bd = buildOf(b, side, i), c = condOf(b, side, i);
    if (grounded({build: {...bd, item: activeItem(b, side, i)}, cond: {...c, abilityChanged: ab}}, {field: b.state.field})) return true;
  }
  return false;
}
// マジックミラーではね返る変化技
const BOUNCE = new Set(['stealthrock', 'spikes', 'toxicspikes', 'stickyweb', 'yawn', 'taunt', 'encore', 'thunderwave', 'willowisp', 'toxic', 'glare', 'spore', 'sleeppowder', 'stunspore', 'hypnosis', 'leechseed', 'partingshot', 'charm', 'faketears', 'scaryface', 'screech', 'roar', 'whirlwind', 'trick', 'switcheroo', 'soak', 'magicpowder', 'trickortreat', 'forestscurse', 'nobleroar', 'tickle', 'stringshot', 'cottonspore', 'disable', 'torment', 'embargo', 'healblock', 'confuseray', 'swagger', 'sweetkiss', 'teeterdance', 'gastroacid', 'worryseed', 'simplebeam', 'entrainment', 'skillswap', 'poisonpowder', 'lovelykiss', 'sing', 'grasswhistle', 'darkvoid', 'yawn', 'defog', 'memento', 'babydolleyes', 'playnice', 'venomdrench', 'tearfullook', 'captivate', 'meanlook', 'block', 'spiderweb']);
import {clone, other, buildOf, condOf, sendOut, megaEvolve, applyMoveEffects, applyBoosts, setHP, turnNumber, UNDO_DEPTH, defaultAbilityResolver, applyEntryAbility, setWeather, setTerrain, setSideFlag, setFieldFlag, WEATHER_JA, TERRAIN_JA, WEATHER_ABILITY, TERRAIN_ABILITY, STAT_JA_FULL, maxHPOf, activeItem, healHP, unknownHP, PIVOT_MOVES} from './battle.js';
import {boardContext} from './board.js';
import {inferFromTaken, inferFromDealt, applyInference, inferable, applyHpConstraint} from './infer-dmg.js';
import {inferSpeeds} from './infer.js';

export const openTurn = b => { const t = b.turns[b.turns.length - 1]; return t && t.open ? t : null; };

function ensureTurn(b) {
  let t = openTurn(b);
  if (!t) {
    // あとから入力を直せるよう、最初のターンの前の状態を残しておく (全ターンをここから再生する)
    if (!b.turns.length && !b.start) b.start = clone({state: b.state, pick: b.pick, opp: b.opp});
    t = {n: b.turns.length + 1, acts: [], orderKnown: true, note: '', auto: [], open: true, before: clone({state: b.state, pick: b.pick, opp: b.opp})};
    b.turns.push(t);
    for (let i = 0; i < b.turns.length - UNDO_DEPTH; i++) { delete b.turns[i].before; delete b.turns[i].undoEnd; }
  }
  return t;
}

// ターンを締める: 行動順から素早さを絞り込み、ターン終了時の特性を処理する
export function endTurn(b, usage, opts = {}) {
  const t = openTurn(b);
  if (!t) return [];
  const log = [];
  const res = boardContext(b, usage).strictAbility;
  delete t.speWarn; // 推定し直すたびに付け替える (順序不明・未完了などで推定しないターンは警告なし)
  // 技が1つだけのターンでも、倒れて動けなかった相手との比較がありうるので推定を試みる
  if (!opts.noOrder && !opts.incomplete && !t.noOrder && t.before && t.acts.some(a => a.type === 'move' && a.move)) {
    try {
      const sim = clone(b);
      sim.state = clone(t.before.state); sim.pick = clone(t.before.pick);
      sim.opp.forEach((o, i) => { if (t.before.opp[i]) { o.item = o.item || ''; } });
      const before = sim.opp.map(o => JSON.stringify(o.speOk || null));
      const speWarns = [];
      log.push(...inferSpeeds(sim, {acts: t.acts}, {resolveAbility: res, speWarns}));
      if (speWarns.length) t.speWarn = speWarns;
      sim.opp.forEach((o, i) => { if (JSON.stringify(o.speOk || null) !== before[i] && b.opp[i]) { b.opp[i].speOk = o.speOk; b.opp[i].scarfLikely = o.scarfLikely; } });
    } catch { /* 絞り込めなくても記録は続ける */ }
  }
  // ターン終了時の処理の順番 (先に処理されたほうが速い) から素早さを絞り込む
  if (opts.resFirst === 'me' || opts.resFirst === 'opp') {
    try {
      const fm = (sd) => b.state.sides[sd].active.find(i => i != null && !condOf(b, sd, i)?.fainted);
      const first = opts.resFirst, second = other(first);
      if (fm(first) != null && fm(second) != null) {
        const sim = clone(b);
        const acts = [{type: 'move', side: first, mon: fm(first), move: 'bodyslam', flags: {}}, {type: 'move', side: second, mon: fm(second), move: 'bodyslam', flags: {}}];
        const before = sim.opp.map(o => JSON.stringify(o.speOk || null));
        log.push(...inferSpeeds(sim, {acts}, {resolveAbility: res, residual: true}).map(x => `ターン終了時の処理の順番から ${x}`));
        sim.opp.forEach((o, i) => { if (JSON.stringify(o.speOk || null) !== before[i] && b.opp[i]) { b.opp[i].speOk = o.speOk; b.opp[i].scarfLikely = o.scarfLikely; } });
      }
    } catch { /* 絞り込めなくても続ける */ }
  }
  const entered = new Set(t.acts.filter(a => a.toSp).map(a => `${a.side}${a.to}`));
  for (const side of ['me', 'opp']) for (const i of b.state.sides[side].active) {
    if (i == null || condOf(b, side, i).fainted || entered.has(`${side}${i}`)) continue;
    if (res(b, side, i) === 'speedboost') applyBoosts(b, side, i, {spe: 1}, {log, resolveAbility: () => ''});
    // はらぺこスイッチ (モルペコ): ターンの終わりに まんぷく ⇔ はらぺこ (オーラぐるまのタイプが変わる)
    if (res(b, side, i) === 'hungerswitch' && /^morpeko/.test(buildOf(b, side, i).species)) { const c = condOf(b, side, i); c.forme = c.forme === 'morpekohangry' ? null : 'morpekohangry'; log.push(`モルペコは${c.forme ? 'はらぺこ' : 'まんぷく'}もようになった`); }
  }
  // ムラッケ: どれかが2段階上がり、別のどれかが1段階下がる (どれかは入力)
  for (const m of opts.moody || []) {
    const c = condOf(b, m.side, m.mon);
    if (!c || c.fainted) continue;
    const d = {};
    if (m.up) d[m.up] = 2;
    if (m.down) d[m.down] = (d[m.down] || 0) - 1;
    if (Object.keys(d).length) applyBoosts(b, m.side, m.mon, d, {log, resolveAbility: () => ''});
  }
  // みずあめボム (3ターン素早さ-1)・たこがため (防御・特防-1)・ほろびのうた・ねがいごと/しめつけの後始末
  for (const side of ['me', 'opp']) {
    const sd = b.state.sides[side];
    if (sd.wish && sd.wish.turn <= t.n) sd.wish = null;
    for (const i of sd.active) {
      const c = i != null ? condOf(b, side, i) : null;
      if (!c || c.fainted) continue;
      if (c.cudChew && c.cudChew.turn <= t.n && defaultAbilityResolver(b, side, i) === 'cudchew') {
        const item = c.cudChew.item; delete c.cudChew;
        log.push(`はんすう: ${itemName(item)}の効果がもう一度発動`);
        berryEffects(b, side, i, item, log, {repeat: true});
      }
      if (c.syrup && c.syrup >= t.n) applyBoosts(b, side, i, {spe: -1}, {log, fromOpp: true, resolveAbility: res});
      if (c.octolock && b.state.sides[c.octolock.side].active.includes(c.octolock.mon)) applyBoosts(b, side, i, {def: -1, spd: -1}, {log, fromOpp: true, resolveAbility: res});
      if (c.bound && t.n - c.bound.turn >= 4) c.bound = null;
      if (c.perish != null) { c.perish--; if (c.perish <= 0) { setHP(b, side, i, 0); log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, side, i).species)}はほろびのうたで倒れた`); } else log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, side, i).species)} ほろびカウント ${c.perish}`); }
    }
  }
  // あくび: 次のターンの終わりに眠る (交代すれば消える。状態異常なら眠らない)
  for (const side of ['me', 'opp']) for (const i of b.state.sides[side].active) {
    const c = i != null ? condOf(b, side, i) : null;
    if (!c || c.fainted || !c.drowsy) continue;
    if (c.drowsy < t.n) {
      c.drowsy = 0;
      if (!c.status && !sleepBlocked(b, side, i, res)) { c.status = 'slp'; log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, side, i).species)}はあくびで眠った`); }
    }
  }
  // おいかぜ (4ターン) とトリックルーム (5ターン) は延長できないので自動で終了させる
  for (const side of ['me', 'opp']) {
    const sd = b.state.sides[side];
    if (sd.tailwind && sd.since?.tailwind != null && t.n - sd.since.tailwind + 1 >= 4) { setSideFlag(b, side, 'tailwind', false); log.push(`${side === 'me' ? '自分' : '相手'}のおいかぜが終了 (4ターン)`); }
  }
  if (b.state.field.trickRoom && b.state.field.since?.trickRoom != null && t.n - b.state.field.since.trickRoom + 1 >= 5) { setFieldFlag(b, 'trickRoom', false); log.push('トリックルームが終了 (5ターン)'); }
  if (b.state.field.gravity && b.state.field.since?.gravity != null && t.n - b.state.field.since.gravity + 1 >= 5) { setFieldFlag(b, 'gravity', false); log.push('じゅうりょくが終了 (5ターン)'); }
  for (const [k, l] of [['magicRoom', 'マジックルーム'], ['wonderRoom', 'ワンダールーム']]) if (b.state.field[k] && b.state.field.since?.[k] != null && t.n - b.state.field.since[k] + 1 >= 5) { setFieldFlag(b, k, false); log.push(`${l}が終了 (5ターン)`); }
  // やどりぎのタネで吸い取った量 (自分の回復量) から、相手の最大HP → HPの能力ポイントが分かる
  for (const h of opts.hpFacts || []) {
    const o = b.opp[h.opp];
    if (o && h.steps) { const m = inferHpFromDisplay(b, h.opp, h.d0, h.d1, h.steps); if (m) log.push(m); continue; }
    if (!o || !(h.drain > 0)) continue;
    const base = dex.species[currentSpecies(o, condOf(b, 'opp', h.opp))]?.bs[0];
    if (base == null) continue;
    log.push(`相手の${speciesName(o.species)}: やどりぎのタネの回復量 ${h.drain} から ${applyHpConstraint(o, sp => Math.floor(statsOf(currentSpecies(o, condOf(b, 'opp', h.opp)), [sp, 0, 0, 0, 0, 0], 'Serious')[0] / 8) === h.drain)}`);
  }
  // ターン終了時のHP観測から「起きなかった回復」を割り出す / 攻撃を受けても交代しなかった相手の持ち物を割り出す
  inferResidualDenials(b, t, opts.negFacts || opts.hpFacts, res, log);
  inferEjectDenials(b, t, log);
  // 5ターン目の天候・フィールド・壁: 終わったかどうか → 延長する持ち物の判定
  for (const x of opts.expiry || []) log.push(...applyExpiry(b, x));
  // 持続が確定している効果 (起こした側の持ち物が判明済み。自分の持ち物は常に判明) と、
  // 未確定でも上限の8ターンに達した効果は、確認なしで自動的に終わらせる
  for (const key of ['weather', 'terrain']) {
    const info = effectInfo(b, key, t.n);
    if (!info || info.age < info.endAt) continue;
    const label = key === 'weather' ? `天候 (${WEATHER_JA[b.state.field.weather]})` : TERRAIN_JA[b.state.field.terrain];
    if (key === 'weather') setWeather(b, ''); else setTerrain(b, '');
    log.push(`${label}が終了 (${info.endAt}ターン)`);
  }
  for (const side of ['me', 'opp']) for (const k of Object.keys(SCREEN_JA)) {
    const info = effectInfo(b, `${side}.${k}`, t.n);
    if (!info || info.age < info.endAt) continue;
    setSideFlag(b, side, k, false);
    log.push(`${side === 'me' ? '自分' : '相手'}の${SCREEN_JA[k]}が終了 (${info.endAt}ターン)`);
  }
  autoCureBerries(b, log);
  for (const sd of ['me', 'opp']) for (const c of b.state.mons[sd]) if (c) c.hazard = false;
  t.open = false;
  if (opts.incomplete) {
    t.incomplete = true;
    for (const side of ['me', 'opp']) for (const i of b.state.sides[side].active) {
      if (i != null && !condOf(b, side, i).fainted && !opts.confirmedHP?.includes(`${side}${i}`)) condOf(b, side, i).hpUnknown = true;
    }
  } else delete t.incomplete;
  t.end = {incomplete: !!opts.incomplete, confirmedHP: opts.confirmedHP?.length ? opts.confirmedHP : undefined, noOrder: !!(opts.noOrder || opts.incomplete || t.noOrder), resFirst: opts.resFirst || undefined, hpFacts: opts.hpFacts?.length ? opts.hpFacts : undefined, negFacts: opts.negFacts?.length ? opts.negFacts : undefined, expiry: opts.expiry?.length ? opts.expiry : undefined, moody: opts.moody?.length ? opts.moody : undefined};
  t.auto.push(...log);
  b.updatedAt = Date.now();
  return log;
}

// ダメージからの逆算が当てにならない状況 (理由の文を返す)
function unsafeForInference(b, t, side, mon, tgt, move, res, crit) {
  const ac = condOf(b, side, mon), tc = condOf(b, tgt.side, tgt.mon);
  if (ac?.tricked || tc?.tricked) return '持ち物が入れ替わっている';
  if (ac?.transformed || tc?.transformed) return 'へんしんしている';
  if (tc?.glaive) return 'きょけんとつげきの直後で受けるダメージが2倍になっている';
  if (t.acts.some(x => x.type === 'move' && x.move === 'roost' && x.side === tgt.side && x.mon === tgt.mon && !x.flags?.miss && !x.flags?.cant)) return 'はねやすめでタイプが変わっている';
  if (crit && dex.moves[move]?.mh) return '連続技の急所は1発ごとに決まる';
  const ab = buildOf(b, side, mon);
  const sp = dex.species[currentSpecies(ab, ac)];
  const known = res(b, side, mon);
  const abs = known ? [known] : (sp?.ab || []);
  if (abs.includes('analytic')) return 'アナライズの補正が行動順で変わる';
  if (dex.moves[move]?.t === 'Electric' && (abs.includes('electromorphosis') || abs.includes('windpower') || (ab.moves || []).includes('charge'))) return 'じゅうでん状態かどうかで威力が変わる';
  return '';
}

/**
 * 行動を1つ追加する。
 * input: {side, mon?, type: 'move'|'switch', move, to, mega, crit, miss, protect, target?: {side, mon}, hpAfter?: 対象の残りHP(%)}
 * 戻り値: 反映内容のログ
 */
export function addAct(b, input, usage) {
  const side = input.side;
  const mon = input.mon ?? b.state.sides[side].active.find(i => i != null && !condOf(b, side, i)?.fainted);
  if (mon == null) return ['場にポケモンがいません'];
  if (input.type !== 'switch' && condOf(b, side, mon)?.fainted) return ['ひんしのポケモンは行動できません'];
  // 同じポケモンが同じターンに2回目の行動 → 前のターンを締めて次のターンへ
  let t = openTurn(b);
  if (t && !input.sameTurn && t.acts.some(a => a.type !== 'event' && a.side === side && (a.mon === mon || a.to === mon))) { endTurn(b, usage); t = null; }
  t = ensureTurn(b);
  const log = [];
  let ctx = boardContext(b, usage);
  const res = ctx.strictAbility;
  const build = buildOf(b, side, mon);
  const a = {side, mon, type: input.type, move: input.move || '', to: input.to ?? null, mega: !!input.mega, target: input.target || null,
    flags: {crit: !!input.crit, miss: !!input.miss, protect: !!input.protect, cant: !!input.cant},
    sp: build.species, vs: b.state.sides[other(side)].active.filter(i => i != null).map(i => buildOf(b, other(side), i)?.species).filter(Boolean)};
  const slot = b.state.sides[side].active.indexOf(mon);
  let evidenceBefore;
  if (a.type === 'switch') {
    if (a.to == null || slot < 0) return ['交代先がありません'];
    a.toSp = buildOf(b, side, a.to)?.species;
    condOf(b, side, mon).glaive = false;
    sendOut(b, side, slot, a.to, {log, resolveAbility: res});
  } else {
    if (a.mega) { megaEvolve(b, side, mon, input.megaForme || null, {log, resolveAbility: res}); ctx = boardContext(b, usage); }
    evidenceBefore = clone(b.state);
    // へんしん中に使った技は相手からコピーした技なので、判明した技には入れない
    if (side === 'opp' && !condOf(b, side, mon)?.transformed && dex.moves[a.move] && !build.moves.includes(a.move) && build.moves.length < 4) build.moves.push(a.move);
    const foe = other(side);
    const mvd = dex.moves[a.move];
    const noTarget = ['self', 'allies', 'allySide', 'all'].includes(mvd?.tg);
    const ally = mvd?.tg === 'adjacentAlly' ? b.state.sides[side].active.find(i => i != null && i !== mon && !condOf(b, side, i)?.fainted) : null;
    const tgt = noTarget ? null : a.target || (mvd?.tg === 'adjacentAlly' ? (ally != null ? {side, mon: ally} : null) : (() => { const f = b.state.sides[foe].active.filter(i => i != null && !condOf(b, foe, i)?.fainted); return f.length === 1 ? {side: foe, mon: f[0]} : null; })());
    let failed = a.flags.miss || a.flags.protect || a.flags.cant;
    // みちづれは次に技を出すまで
    if (!a.flags.cant) condOf(b, side, mon).destinyBond = false;
    // ねむり・こおり: 行動できなかった回数を数える。技を出せた = 目を覚ました / 溶けた (ねごと・いびきは眠ったまま)
    {
      const uc = condOf(b, side, mon);
      if (uc.status === 'slp' || uc.status === 'frz') {
        if (!String(uc.statusKey || '').startsWith(uc.status)) { uc.statusKey = uc.status; uc.statusCant = 0; }
        if (a.flags.cant) uc.statusCant = (uc.statusCant || 0) + 1;
        else if (!(uc.status === 'slp' && (a.move === 'sleeptalk' || a.move === 'snore'))) {
          log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}は${uc.status === 'slp' ? '目を覚ました' : 'こおりが溶けた'}`);
          uc.status = ''; uc.statusKey = ''; uc.statusCant = 0;
        }
      }
    }
    // バトルスイッチ (ギルガルド): 攻撃技でブレード、キングシールドでシールドに
    {
      const uc = condOf(b, side, mon);
      if (/^aegislash/.test(build.species) && res(b, side, mon) === 'stancechange' && mvd && !a.flags.cant && !uc.transformed) {
        const to = mvd.c !== 'Z' ? 'aegislashblade' : a.move === 'kingsshield' ? null : undefined;
        if (to !== undefined && (uc.forme || null) !== to) { uc.forme = to; log.push(`${side === 'me' ? '自分' : '相手'}のギルガルドのバトルスイッチ: ${to ? 'ブレード' : 'シールド'}フォルムに`); }
      }
    }
    // へんげんじざい・リベロ: 技を出す前にその技のタイプになる (場に出ている間に1回だけ)
    {
      const uc = condOf(b, side, mon), uab = res(b, side, mon);
      if (mvd && !a.flags.cant && (uab === 'protean' || uab === 'libero') && !uc.proteanUsed && a.move !== 'struggle') {
        uc.proteanUsed = true;
        if (!(typesOf(build, uc).length === 1 && typesOf(build, uc)[0] === mvd.t)) { uc.types = [mvd.t]; log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}の${abilityName(uab)}: ${TYPE_JA[mvd.t] || mvd.t}タイプになった`); }
      }
    }
    // おうごんのからだ: 相手からの変化技を受けない / マジックミラー: はね返す
    let bounced = false;
    if (!failed && tgt && tgt.side !== side && mvd?.c === 'Z') {
      const tab = res(b, tgt.side, tgt.mon);
      if (tab === 'goodasgold' && (!mvd.tg || mvd.tg === 'allAdjacentFoes' || mvd.tg === 'any')) { failed = true; log.push(`${speciesName(buildOf(b, tgt.side, tgt.mon).species)}のおうごんのからだ: ${moveName(a.move)}は効かない`); }
      else if (tab === 'magicbounce' && (moveEffects[a.move]?.reflectable || BOUNCE.has(a.move))) { bounced = true; a.bounced = true; log.push(`${speciesName(buildOf(b, tgt.side, tgt.mon).species)}のマジックミラー: ${moveName(a.move)}をはね返した`); }
    }
    // HPを消費する技・回復封じは、能力変化などを適用する前に成否を確定する。
    if (!failed && (mvd?.c === 'Z' || (a.move === 'pollenpuff' && tgt?.side === side))) {
      const uc = condOf(b, side, mon), cost = {bellydrum: 1 / 2, filletaway: 1 / 2, clangoroussoul: 33 / 100, substitute: 1 / 4, shedtail: 1 / 2}[a.move];
      const mx = maxHPOf(b, side, mon), hp = Math.round(uc.hp * mx / 100);
      const full = a.move === 'bellydrum' ? uc.boosts.atk >= 6 : ['filletaway', 'clangoroussoul'].includes(a.move) && Object.keys(MOVE_COST_BOOSTS[a.move]).every(k => uc.boosts[k] >= 6);
      if (cost && (hp <= Math.floor(mx * cost) || full)) { failed = true; log.push(`${moveName(a.move)}: HP不足または能力が上限のため失敗`); }
      if ((moveEffects[a.move]?.healing || a.move === 'pollenpuff') && (uc.healBlock || 0) >= t.n) { failed = true; log.push(`${moveName(a.move)}: かいふくふうじで失敗`); }
    }
    // 無効化・吸収は被弾の追加効果より先。未判明の相手特性では自動発動しない。
    if (!failed && !bounced && tgt && mvd && tgt.mon != null && !(tgt.side === side && tgt.mon === mon)) {
      const tab = defaultAbilityResolver(b, tgt.side, tgt.mon), uab = defaultAbilityResolver(b, side, mon);
      const bypass = ['moldbreaker', 'teravolt', 'turboblaze'].includes(uab) || (uab === 'myceliummight' && mvd.c === 'Z') || ['sunsteelstrike', 'moongeistbeam', 'photongeyser'].includes(a.move);
      let ty = mvd.t;
      if (mvd.fl?.includes('sound') && uab === 'liquidvoice') ty = 'Water';
      else if (ty === 'Normal') ty = {aerilate: 'Flying', pixilate: 'Fairy', refrigerate: 'Ice', dragonize: 'Dragon'}[uab] || ty;
      const absorbType = {waterabsorb: 'Water', dryskin: 'Water', voltabsorb: 'Electric', eartheater: 'Ground', lightningrod: 'Electric', motordrive: 'Electric', sapsipper: 'Grass', flashfire: 'Fire', wellbakedbody: 'Fire'}[tab];
      if (!bypass && absorbType === ty) {
        failed = true;
        log.push(`${speciesName(buildOf(b, tgt.side, tgt.mon).species)}の${abilityName(tab)}: ${moveName(a.move)}を無効化`);
        if (['waterabsorb', 'dryskin', 'voltabsorb', 'eartheater'].includes(tab)) healHP(b, tgt.side, tgt.mon, maxHPOf(b, tgt.side, tgt.mon) / 4, {log, label: abilityName(tab)});
        const boosts = {lightningrod: {spa: 1}, motordrive: {spe: 1}, sapsipper: {atk: 1}, wellbakedbody: {def: 2}}[tab];
        if (boosts) applyBoosts(b, tgt.side, tgt.mon, boosts, {log, resolveAbility: defaultAbilityResolver});
        if (tab === 'flashfire') condOf(b, tgt.side, tgt.mon).abilityOn = true;
      }
    }
    if (!failed && mvd?.tg === 'adjacentAlly' && !tgt) { failed = true; log.push(`${moveName(a.move)}: 対象の味方がいないため失敗`); }
    // タイプ・判明済み特性・持ち物による無効を、追加効果より先に判定する。
    // 推測した特性や持ち物で実際の盤面を書き換えない。
    if (!failed && tgt && mvd?.c !== 'Z' && mvd) {
      const actual = (sd, i) => ({build: {...ctx.build(sd, i), item: buildOf(b, sd, i).item || ''},
        cond: {...ctx.cond(sd, i), abilityChanged: defaultAbilityResolver(b, sd, i)}});
      const r = calcDamage(actual(side, mon), actual(tgt.side, tgt.mon), a.move, {format: b.format, field: b.state.field});
      if (r.ok && r.immune) { failed = true; a.moveImmune = true; log.push(`${moveName(a.move)}は効かない`); }
    }
    // 持ち物の発動: 攻撃側 (いのちのたま等) と受ける側 (タスキ・オボン・半減実など)
    const atkItem = input.atkItem?.item, defItem = tgt ? input.defItem?.item : null;
    // 受ける側の特性の発動 (頑丈で耐えた等)。相手なら特性を確定する (接触特性 contactAbility と同じ扱い)
    const defAbility = tgt ? input.defAbility : null;
    if (atkItem && side === 'opp') build.item = atkItem;
    if (defItem && tgt.side === 'opp') buildOf(b, 'opp', tgt.mon).item = defItem;
    if (defAbility && tgt.side === 'opp' && !buildOf(b, 'opp', tgt.mon).ability) buildOf(b, 'opp', tgt.mon).ability = defAbility;
    if (atkItem || defItem || defAbility) ctx = boardContext(b, usage);
    // きあいのタスキ・がんじょう・こらえる等で「本来は倒れるダメージを耐えた」
    const sash = defItem === 'focussash' || !!input.endured || defAbility === 'sturdy';
    // ほおぶくろ: きのみを食べると さらに最大HPの1/3回復
    const cheek = defItem && /berry$/.test(defItem) && tgt && defaultAbilityResolver(b, tgt.side, tgt.mon) === 'cheekpouch' ? 100 / 3 : 0;
    // じゅくせい: きのみの効果が2倍 (オボン 1/2)
    const ripen = defItem && /berry$/.test(defItem) && tgt && defaultAbilityResolver(b, tgt.side, tgt.mon) === 'ripen' ? 2 : 1;
    const heal = defItem === 'sitrusberry' ? 25 * ripen + cheek : defItem === 'oranberry' ? null : cheek;
    let hp = input.hpAfter;
    // ばけのかわ: ダメージを受けず HP が 1/8 減るだけ。推定には使わない
    const disguiseHit = !failed && tgt && mvd && mvd.c !== 'Z' && disguiseIntact(buildOf(b, tgt.side, tgt.mon), condOf(b, tgt.side, tgt.mon)) && !['sunsteelstrike','moongeistbeam','photongeyser'].includes(a.move) && !['moldbreaker', 'teravolt', 'turboblaze', 'myceliummight'].includes(res(b, side, mon));
    if (disguiseHit) {
      a.disguiseHit = true;
      const tc0 = condOf(b, tgt.side, tgt.mon);
      tc0.disguiseBroken = true;
      if (hp == null || !Number.isFinite(hp) || hp > tc0.hp) {
        const max = tgt.side === 'me' ? maxHPOf(b,tgt.side,tgt.mon) : null;
        hp = Math.max(0, tc0.hp - (max ? Math.max(1,Math.floor(max / 8)) / max * 100 : 12.5));
      }
      log.push('ばけのかわがはがれた (HP -1/8)。このダメージからの推定はしません');
    }
    if (sash && !failed && tgt) hp = tgt.side === 'me' ? 100 / statsOf(currentSpecies(buildOf(b, 'me', tgt.mon), condOf(b, 'me', tgt.mon)), buildOf(b, 'me', tgt.mon).sp, buildOf(b, 'me', tgt.mon).nature)[0] : 1;
    if (defAbility === 'sturdy' && !failed && tgt) log.push(`${tgt.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, tgt.side, tgt.mon).species)}は頑丈で耐えた`);
    if (input.hits) a.hits = input.hits;
    if (atkItem) a.atkItem = atkItem;
    if (defItem) a.defItem = defItem;
    if (defAbility) a.defAbility = defAbility;
    // 入れたHPが「たべのこし等でターン終了時に回復したあと」の値なら、回復分を引いて攻撃直後のHPに戻す
    // (回復はターン終了の処理で改めて足すので、HPの流れが正しくなる)
    if (!failed && tgt && hp != null && Number.isFinite(hp) && hp > 0 && input.healedBy?.length) {
      let sub = 0;
      for (const key of input.healedBy) {
        const fr = residualFrac(b, tgt.side, tgt.mon, key);
        if (fr <= 0) continue;
        if (tgt.side === 'me') { const tb0 = buildOf(b, 'me', tgt.mon); const mx = statsOf(currentSpecies(tb0, condOf(b, 'me', tgt.mon)), tb0.sp, tb0.nature)[0]; sub += (Math.max(1, Math.floor(mx * fr)) / mx) * 100; }
        else sub += fr * 100;
        if (tgt.side === 'opp' && RESIDUAL_ITEM[key] && !buildOf(b, 'opp', tgt.mon).item) buildOf(b, 'opp', tgt.mon).item = RESIDUAL_ITEM[key];
      }
      hp = Math.max(0.1, hp - sub);
      a.healedBy = [...input.healedBy];
      log.push(`入力したHPから${input.healedBy.map(k => RESIDUAL_JA[k].replace(/で回復$/, '')).join('・')}の回復分を引いて計算`);
    }
    if (!failed && tgt && hp != null && Number.isFinite(hp)) {
      a.hpAfter = Math.max(0, Math.min(100, hp));
      const tc = condOf(b, tgt.side, tgt.mon);
      const before = tc.hp;
      // ひんし時は残りHPが削り切られたので、実ダメージの下限だけが分かる。
      const knockedOut = a.hpAfter === 0;
      // 回復実が発動していたら、回復前のHPに戻してからダメージを逆算する
      let healPct = heal;
      if (heal && tgt.side === 'me') { const mx = maxHPOf(b, 'me', tgt.mon); healPct = ((defItem === 'sitrusberry' ? Math.floor(mx / 4) * ripen : 0) + (cheek ? Math.floor(mx / 3) : 0)) / mx * 100; }
      const hitAfter = heal && !knockedOut ? Math.max(0.1, a.hpAfter - healPct) : a.hpAfter;
      if (heal && !knockedOut) a.hitHpAfter = hitAfter;
      if (heal === null) log.push('オレンのみの回復量は割合に直せないため、このダメージからの推定は見送り');
      const unsafe = disguiseHit ? 'ばけのかわ' : input.pierce ? 'まもるを貫いた (1/4) ' : tgt.side !== side ? unsafeForInference(b, t, side, mon, tgt, a.move, res, a.flags.crit) : '';
      if (unsafe && tgt.side !== side && inferable(a.move)) log.push(`${unsafe}ため、このダメージからの推定は見送り`);
      if (!unsafe && !tc.hpUnknown && tgt.side !== side && inferable(a.move) && heal !== null && (sash || before > hitAfter)) {
        try {
          const oppIdx = side === 'opp' ? mon : tgt.mon, myIdx = side === 'opp' ? tgt.mon : mon;
          // 逆算は「いま盤面にある姿」で行う (メガシンカの想定は使わない)
          const ictx = {...ctx, cond: (sd, i) => b.state.mons[sd][i]};
          ictx.ability = (sd, i) => { const bd = ictx.build(sd, i); return bd ? currentAbility(bd, ictx.cond(sd, i)) : ''; };
          // きあいのタスキで耐えた = 満タンから倒れるだけのダメージが入っていた (下限だけ分かる)
          const os = dex.species[b.opp[oppIdx].species];
          const iopt = {crit: a.flags.crit, itemUnknown: !b.opp[oppIdx].item, itemNot: b.opp[oppIdx].itemNot || [], abilityUnknown: !b.opp[oppIdx].ability && os.ab.length > 1, atLeast: sash || knockedOut, ...(heal && !knockedOut && side === 'me' ? {tol: 2} : {}),
            hits: input.hits ? {[a.move]: input.hits} : undefined, displayHP: side === 'me' && !heal};
          if (side === 'me' && input.postResidual && !heal && Number.isInteger(before)) iopt.damageByHP = damageBeforeResidual(b, tgt.mon, before, input.postResidual);
          let r;
          if (side === 'opp') {
            const tb = buildOf(b, 'me', myIdx);
            const maxHP = statsOf(currentSpecies(tb, tc), tb.sp, tb.nature)[0];
            r = inferFromTaken(ictx, oppIdx, myIdx, a.move, sash ? maxHP : ((before - hitAfter) / 100) * maxHP, {...iopt, tol: input.exact ? 0.5 : maxHP * 0.006 + 0.5});
          } else r = inferFromDealt(ictx, myIdx, oppIdx, a.move, sash ? 100 : before, sash ? 0 : hitAfter, iopt);
          if (r) log.push(`相手の${speciesName(b.opp[oppIdx].species)}: ${applyInference(b.opp[oppIdx], ctx.views[oppIdx], r)}`);
          else log.push('この技はダメージからの推定に対応していません');
        } catch { /* 絞り込めなくても記録は続ける */ }
      }
      a.target = tgt;
    }
    if (tgt && !a.target && tgt.side !== side) a.target = tgt;
    condOf(b, side, mon).glaive = !failed && a.move === 'glaiverush';
    // やどりぎのタネ: くさタイプ以外に当たると、交代するまで毎ターン 1/8 減る
    if (!failed && tgt && a.move === 'leechseed' && !typesOf(buildOf(b, tgt.side, tgt.mon), condOf(b, tgt.side, tgt.mon)).includes('Grass')) condOf(b, tgt.side, tgt.mon).seeded = true;
    // しおづけ: 当たった相手は交代するまで毎ターン 1/16 (みず・はがねは 1/8) 減る (チャンピオンズでは本家の半分)
    if (!failed && tgt && a.move === 'saltcure' && !condOf(b, tgt.side, tgt.mon).fainted && !secBlocked(b, side, mon, tgt, res)) condOf(b, tgt.side, tgt.mon).salted = true;
    // サイコノイズ: 当たった相手は2ターンの間 回復できない (たべのこし等も発動しない)
    //   追加効果なので りんぷん・おんみつマント・ちからずく では起きない。あくタイプ・ぼうおんには当たらない
    if (!failed && tgt && a.move === 'psychicnoise' && !condOf(b, tgt.side, tgt.mon).fainted) {
      const pb = buildOf(b, tgt.side, tgt.mon), pc = condOf(b, tgt.side, tgt.mon), pab = res(b, tgt.side, tgt.mon);
      const blockedBy = typeEffect('Psychic', typesOf(pb, pc)) === 0 ? 'あくタイプ' : pab === 'soundproof' ? 'ぼうおん' : pab === 'shielddust' ? 'りんぷん'
        : secBlocked(b, side, mon, tgt, res);
      if (blockedBy) log.push(`${blockedBy}のため かいふくふうじにならない`);
      else { pc.healBlock = t.n + 1; log.push(`${tgt.side === 'me' ? '自分' : '相手'}の${speciesName(pb.species)}は2ターン回復できない (このターンと次のターン)`); }
    }
    // あくび: 状態異常がなく、まだ眠気がなければ眠気をつける
    if (!failed && a.move === 'yawn') {
      const yt = bounced ? {side, mon} : tgt;
      const yc = yt ? condOf(b, yt.side, yt.mon) : null;
      if (yc && !yc.fainted && !yc.status && !yc.drowsy && !sleepBlocked(b, yt.side, yt.mon, res)) { yc.drowsy = t.n; log.push(`${yt.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, yt.side, yt.mon).species)}はねむけをさそわれた`); }
    }
    if (!failed && bounced) applyMoveEffects(b, {...a, side: tgt.side, mon: tgt.mon, target: {side, mon}}, {log, resolveAbility: res, build: ctx.build});
    else if (!failed) applyMoveEffects(b, {...a, target: tgt}, {log, resolveAbility: res, build: ctx.build});
    // 特性を変える技: なやみのタネ・シンプルビーム・なかまづくり・スキルスワップ・いえき
    if (!failed && tgt && !bounced && Object.hasOwn(ABILITY_MOVES, a.move)) {
      const tc4 = condOf(b, tgt.side, tgt.mon), uc4 = condOf(b, side, mon);
      const tName = `${tgt.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, tgt.side, tgt.mon).species)}`;
      const mine = res(b, side, mon), theirs = res(b, tgt.side, tgt.mon);
      if (a.move === 'skillswap') { if (mine && theirs) { uc4.abilityChanged = theirs; tc4.abilityChanged = mine; log.push(`特性を入れ替えた (${abilityName(mine)} ⇔ ${abilityName(theirs)})`); } }
      else {
        const na = a.move === 'entrainment' ? mine : ABILITY_MOVES[a.move];
        if (na != null) { tc4.abilityChanged = na; log.push(`${tName}の特性が${na ? abilityName(na) : '消された'}`); }
      }
    }
    if (!failed && tgt && (a.move === 'trick' || a.move === 'switcheroo')) {
      // 持ち物が入れ替わると、以後の持ち物は確定できない
      condOf(b, side, mon).tricked = true; condOf(b, tgt.side, tgt.mon).tricked = true;
      log.push('持ち物が入れ替わったため、この2体は以後の推定 (ダメージ・行動順) の対象から外します');
    }
    // 確率で起きる追加効果のうち、実際に起きたもの (ダメージのあとに確認した結果)
    if (!failed && tgt && input.secFx?.length) {
      a.secFx = input.secFx;
      const tc3 = condOf(b, tgt.side, tgt.mon);
      for (const e of input.secFx) {
        if (e.bo && !tc3.fainted) applyBoosts(b, tgt.side, tgt.mon, e.bo, {log, fromOpp: true, resolveAbility: res});
        if (e.sb) applyBoosts(b, side, mon, e.sb, {log, resolveAbility: res});
        if (e.st && !tc3.fainted && !tc3.status) { tc3.status = e.st; tc3.toxicCounter = 1; log.push(`${tgt.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, tgt.side, tgt.mon).species)}は${STATUS_JA[e.st]}になった`); syncStatus(b, tgt, {side, mon}, e.st, log); }
        if (e.vo === 'flinch') { log.push('ひるんだ'); if (defaultAbilityResolver(b, tgt.side, tgt.mon) === 'steadfast') applyBoosts(b, tgt.side, tgt.mon, {spe: 1}, {log, resolveAbility: () => ''}); }
        if (e.vo === 'confusion') log.push('こんらんした');
      }
    }
    const hpBeforeHit = tgt && !condOf(b, tgt.side, tgt.mon).hpUnknown ? condOf(b, tgt.side, tgt.mon).hp : null;
    if (a.hpAfter != null && tgt) {
      setHP(b, tgt.side, tgt.mon, a.hpAfter);
      delete condOf(b, tgt.side, tgt.mon).hpUnknown;
    } else if (input.hpUnknown && !failed && tgt) condOf(b, tgt.side, tgt.mon).hpUnknown = true;
    // 技の結果を覚えておく (じだんだ・やけっぱち・ふんどのこぶし・ゆきなだれ・ダメおし・カウンター等の威力/ダメージ計算に使う)
    if (mvd && mvd.c !== 'Z' && tgt) {
      const immune = !!a.moveImmune;
      if (immune) a.moveImmune = true;
      if (!failed && !immune && hpBeforeHit != null && a.hpAfter != null) {
        a.dmgPct = Math.max(0, hpBeforeHit - a.hpAfter);
      }
      if (!failed && !immune && tgt.side !== side && (a.hpAfter != null || input.hpUnknown)) { const tcx = condOf(b, tgt.side, tgt.mon); tcx.timesAttacked = (tcx.timesAttacked || 0) + (input.hits || defaultHits(a.move, res(b, side, mon))); }
      if (!a.flags.cant) condOf(b, side, mon).lastResult = {n: t.n, failed: !!(failed || immune)};
      const tcd = condOf(b, tgt.side, tgt.mon);
      if (!failed && !immune && tcd.fainted && hpBeforeHit > 0 && tgt.side !== side) {
        // とどめばり: 倒すとこうげき+3 / みちづれ: 倒した側も倒れる
        if (a.move === 'fellstinger') applyBoosts(b, side, mon, {atk: 3}, {log, resolveAbility: res});
        if (tcd.destinyBond) { setHP(b, side, mon, 0); log.push(`みちづれ: ${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}も倒れた`); }
      }
    } else if (mvd && !a.flags.cant) condOf(b, side, mon).lastResult = {n: t.n, failed: !!failed};
    // 被弾時の特性は「判明している特性」だけで反映する (使用率からの推測で能力ランクを動かさない)
    a.hpBeforeHit = hpBeforeHit;
    if (!failed && tgt && tgt.side !== side) onHitEffects(b, {side, mon, move: a.move, hits: input.hits, crit: a.flags.crit, tgt, before: hpBeforeHit, defItem, action: a}, defaultAbilityResolver, log);
    // 攻撃した側のHPの変化 (いのちのたま・反動・ゴツゴツメット・さめはだ・吸収)
    const selfFx = !failed && !a.moveImmune && tgt && tgt.side !== side ? [...new Set([...(input.selfFx || []),...fixedHitEffects(b,side,mon,tgt,a.move)])] : [];
    if (selfFx.length) attackerHpEffects(b, {side, mon, tgt, move: a.move, fx: selfFx, hpAfter: input.atkHpAfter ?? input.observedHp?.find(h => h.side === side && h.mon === mon)?.hpAfter, tgtBefore: hpBeforeHit, a}, log);
    // 追加効果・変化技で相手が状態異常になった
    const inflict = input.inflict ?? STATUS_MOVE[a.move];
    if (!failed && tgt && inflict) {
      const recipient = bounced ? {side,mon} : tgt, source = bounced ? tgt : {side,mon};
      if (inflictStatus(b,recipient,source,inflict,a.move,log)) a.inflict = inflict;
    }
    if (!failed && defItem && input.defItem.consumed !== false && tgt) {
      condOf(b, tgt.side, tgt.mon).itemGone = true;
      berryEffects(b, tgt.side, tgt.mon, defItem, log, {restoreHP: false});
    }
    if (atkItem && input.atkItem.consumed) condOf(b, side, mon).itemGone = true;
    if (failed) a.effectFailed = true;
    if (a.to != null && !failed) {
      const s2 = b.state.sides[side].active.indexOf(mon);
      if (s2 >= 0) {
        a.toSp = buildOf(b, side, a.to)?.species;
        // バトンタッチはランク変化を引き継ぐ
        const passed = a.move === 'batonpass' ? {...condOf(b, side, mon).boosts} : null;
        sendOut(b, side, s2, a.to, {log, resolveAbility: res});
        if (passed && Object.values(passed).some(Boolean)) { condOf(b, side, a.to).boosts = passed; log.push('バトンタッチ: ランク変化を引き継ぎ'); }
      }
    }
  }
  // とびひざげり等の失敗ダメージ、てっていこうせんの外れ・まもる時のHP消費。
  if (a.type === 'move' && !a.flags.cant && (a.effectFailed || a.moveImmune) && defaultAbilityResolver(b, side, mon) !== 'magicguard') {
    const crash = ['highjumpkick', 'jumpkick', 'axekick', 'supercellslam'].includes(a.move);
    if (crash || (a.effectFailed && HALF_RECOIL.has(a.move))) {
      const mx = maxHPOf(b, side, mon), damage = crash ? Math.max(1, Math.floor(mx / 2)) : Math.round(mx / 2);
      setHP(b, side, mon, (Math.round(condOf(b, side, mon).hp * mx / 100) - damage) / mx * 100);
      log.push(`${moveName(a.move)}の失敗ダメージ: HP -${damage}`);
    }
  }
  // ニードルガード (接触で1/8)・トーチカ (接触でどく)・キングシールド (接触でこうげき-1): まもられた技が接触技なら
  if (a.type === 'move' && a.flags.protect && makesContact(a.move, {...build, item: activeItem(b, side, mon)}, condOf(b, side, mon))) {
    const pt = a.target || (() => { const f = b.state.sides[other(side)].active.filter(i => i != null); return f.length ? {side: other(side), mon: f[0]} : null; })();
    const pm = pt ? [...t.acts].reverse().find(x => x.type === 'move' && x.side === pt.side && x.mon === pt.mon && !x.flags?.cant)?.move : null;
    const uc = condOf(b, side, mon), who = `${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}`;
    if (pm === 'spikyshield' && res(b, side, mon) !== 'magicguard') { setHP(b, side, mon, uc.hp - 12.5); log.push(`ニードルガード: ${who}はダメージを受けた`); }
    if (pm === 'banefulbunker' && !uc.status && !typesOf(build, uc).some(x => x === 'Poison' || x === 'Steel')) { uc.status = 'psn'; log.push(`トーチカ: ${who}はどくになった`); }
    if (pm === 'kingsshield') applyBoosts(b, side, mon, {atk: -1}, {log, fromOpp: true, resolveAbility: res});
  }
  // PP: プレッシャーの相手に使うと 2 減る
  if (a.type === 'move' && dex.moves[a.move] && !a.flags.cant) {
    const ft = a.target || (() => { const f = b.state.sides[other(side)].active.filter(i => i != null); return f.length ? {side: other(side), mon: f[0]} : null; })();
    a.pp = ft && ft.side !== side && defaultAbilityResolver(b, ft.side, ft.mon) === 'pressure' ? 2 : 1;
  }
  // 自分のHPが変わる変化技 (回復技・はらだいこ・みがわり等)。失敗・行動できずのときは何もしない
  if (a.type === 'move' && dex.moves[a.move]?.c === 'Z' && !a.effectFailed && !(a.flags.cant || a.flags.miss || a.flags.protect)) {
    const uc = condOf(b, side, mon);
    const w = b.state.field.weather;
    const who = `${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}`;
    const dataHeal = moveEffects[a.move]?.heal;
    let d = SELF_HP[a.move] ?? (dataHeal && dex.moves[a.move]?.tg === 'self' ? dataHeal[0] / dataHeal[1] : undefined);
    if (a.move === 'moonlight' || a.move === 'morningsun' || a.move === 'synthesis') d = w === 'Sun' ? 2 / 3 : w ? 1 / 4 : 1 / 2;
    if (a.move === 'shoreup') d = w === 'Sand' ? 2 / 3 : 1 / 2;
    if (a.move === 'curse' && !typesOf(build, uc).includes('Ghost')) d = 0;
    const hb = (uc?.healBlock || 0) >= t.n;
    if (hb && (d > 0 || a.move === 'rest')) { log.push(`${who}はかいふくふうじで${moveName(a.move)}が使えない`); d = 0; }
    if (uc && !uc.fainted && d) {
      const before = uc.hp;
      if (d < 0 && uc.hp <= -d * 100 && a.move !== 'curse') log.push(`${who}の${moveName(a.move)}: HPが足りないので失敗`);
      else {
        const mx = maxHPOf(b, side, mon), h = Math.round(uc.hp * mx / 100) + Math.sign(d) * Math.max(1, Math.floor(mx * Math.abs(d)));
        setHP(b, side, mon, h / mx * 100);
        if (side === 'opp' && uc.hp !== before) uc.hpUnknown = true;
        if (uc.hp !== before) log.push(`${who}: HP ${Math.round(before)}% → ${Math.round(uc.hp)}%`);
      }
    }
    // ねむる: HP全快して2ターン眠る
    if (a.move === 'rest' && !hb && uc && !uc.fainted && uc.hp < 100 && !sleepBlocked(b, side, mon, res)) { setHP(b, side, mon, 100); uc.status = 'slp'; uc.statusKey = 'slpRest'; uc.statusCant = 0; uc.toxicCounter = 1; log.push(`${who}はねむって全回復`); }
  }
  // さいきのいのり: ひんしの控えを1体、HP半分で復活させる
  if (a.type === 'move' && a.move === 'revivalblessing' && input.revive != null && !(a.flags.cant || a.flags.miss)) {
    const rc = condOf(b, side, input.revive);
    if (rc && rc.fainted && !b.state.sides[side].active.includes(input.revive)) {
      rc.fainted = false; rc.hp = 50; rc.status = ''; rc.toxicCounter = 1;
      a.revive = input.revive;
      log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, side, input.revive).species)}が復活した (HP半分)`);
    }
  }
  // だいばくはつ・じばく・おきみやげ・いのちがけ・いやしのねがい等: 使ったポケモンは倒れる (外れても・守られても)
  if (a.type === 'move' && SELF_KO.has(a.move) && !a.flags.cant) {
    const uc = condOf(b, side, mon);
    if (uc && !uc.fainted) { setHP(b, side, mon, 0); log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}は倒れた (${moveName(a.move)})`); }
  }
  // ドラゴンテール・ともえなげ・ほえる・ふきとばし: 相手を控えと入れ替える
  if (a.type === 'move' && FORCE_MOVES.has(a.move) && input.forceTo != null && !(a.flags.miss || a.flags.protect || a.flags.cant)) {
    const ft = a.target || input.target;
    const fside = ft?.side || other(side);
    const fmon = ft?.mon ?? b.state.sides[fside].active.find(i => i != null);
    const fslot = b.state.sides[fside].active.indexOf(fmon);
    if (fslot >= 0 && !condOf(b, fside, fmon)?.fainted && input.forceTo !== fmon) {
      a.forceTo = input.forceTo;
      log.push(`${fside === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, fside, input.forceTo).species)}が引きずり出された`);
      sendOut(b, fside, fslot, input.forceTo, {log, resolveAbility: res});
    }
  }
  // だっしゅつボタン・ききかいひ・にげごし (当たった側が交代) / レッドカード (攻撃した側が交代させられる)
  if (a.type === 'move' && input.eject && input.eject.to != null && !failed0(a)) {
    const e = input.eject;
    const tg = a.target || (() => { const f = b.state.sides[other(side)].active.filter(i => i != null && !condOf(b, other(side), i)?.fainted); return f.length ? {side: other(side), mon: f[0]} : null; })();
    const who = e.who === 'atk' ? {side, mon} : tg;
    const holder = e.who === 'atk' ? tg : who;
    const wslot = who ? b.state.sides[who.side].active.indexOf(who.mon) : -1;
    if (who && wslot >= 0 && !condOf(b, who.side, who.mon)?.fainted && e.to !== who.mon && !condOf(b, who.side, e.to)?.fainted) {
      if (e.reason === 'ejectbutton' || e.reason === 'redcard' || e.reason === 'ejectpack') {
        const hb = buildOf(b, holder.side, holder.mon);
        if (holder.side === 'opp' && !hb.item) hb.item = e.reason;
        condOf(b, holder.side, holder.mon).itemGone = true;
      }
      a.eject = {...e, side: who.side};
      if ((e.reason === 'emergencyexit' || e.reason === 'wimpout') && who.side === 'opp' && !buildOf(b, 'opp', who.mon).ability) buildOf(b, 'opp', who.mon).ability = e.reason;
      log.push(`${EJECT_JA[e.reason] || '交代'}: ${who.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, who.side, e.to).species)}が出てきた`);
      sendOut(b, who.side, wslot, e.to, {log, resolveAbility: res});
    }
  }
  // せいでんき・ほのおのからだ・どくのトゲ・ほうし (接触で攻撃した側が状態異常に。どれかは入力)
  if (a.type === 'move' && input.contactStatus && !failed0(a)) {
    const uc = condOf(b, side, mon);
    const tg = a.target || {side: other(side), mon: b.state.sides[other(side)].active.find(i => i != null)};
    if (input.contactAbility && tg?.side === 'opp' && tg.mon != null && !buildOf(b, 'opp', tg.mon).ability) buildOf(b, 'opp', tg.mon).ability = input.contactAbility;
    if (uc && !uc.fainted && !uc.status) { uc.status = input.contactStatus; uc.toxicCounter = 1; log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(build.species)}は${STATUS_JA[input.contactStatus]}になった (相手の特性)`); }
  }
  autoCureBerries(b, log);
  if (input.selfHpUnknown) condOf(b, side, mon).hpUnknown = true;
  // 行動後に観測したHPをそのまま採用する。回復量・反動を重ねて足し引きしない。
  for (const h of input.observedHp || []) {
    if (!['me', 'opp'].includes(h.side) || !condOf(b, h.side, h.mon) || !Number.isFinite(h.hpAfter)) continue;
    setHP(b, h.side, h.mon, h.hpAfter);
    delete condOf(b, h.side, h.mon).hpUnknown;
    const pending = log.indexOf(`${speciesName(buildOf(b, h.side, h.mon).species)}の行動後HPは未確認`);
    if (pending >= 0) log.splice(pending, 1);
    log.push(`${speciesName(buildOf(b, h.side, h.mon).species)}: 行動後HP ${Math.round(h.hpAfter)}%`);
  }
  if (evidenceBefore) inferHpEffects(b, evidenceBefore, a, input, usage, log);
  if (evidenceBefore) inferNegatives(b, evidenceBefore, a, input, log);
  if (input.hpUnknown) a.hpUnknown = true;
  a.auto = log;
  a.in = inputCopy(input);
  t.acts.push(a);
  b.updatedAt = Date.now();
  return log;
}

const STATUS_JA = {'': '状態異常が回復', brn: 'やけど', par: 'まひ', psn: 'どく', tox: 'もうどく', slp: 'ねむり', frz: 'こおり'};
const FLAG_JA = {reflect: 'リフレクター', lightScreen: 'ひかりのかべ', auroraVeil: 'オーロラベール', tailwind: 'おいかぜ', sr: 'ステルスロック', trickRoom: 'トリックルーム', gravity: 'じゅうりょく'};

/**
 * 行動以外の出来事を追加する (持ち物の発動・HPの変化・状態異常・ランク・場の変化など)。
 * ev: {side, mon?, kind, ...}
 *   kind 'item': {item, consumed, hpAfter?}  持ち物が判明/発動。オボンのみは hpAfter 省略で +25%
 *   kind 'hp': {hpAfter}   kind 'status': {status}   kind 'boost': {stat, delta}
 *   kind 'ability': {ability}   kind 'mega'   kind 'faint'
 *   kind 'field': {key: 'weather'|'terrain'|'trickRoom'|'gravity', value}
 *   kind 'side': {key: 'reflect'|..., value}  kind 'spikes': {value}
 */
// 行動・ターン終了を挟まない手動変更を集約。ランクをリセットしうる出来事は境界にする。
function recordBoosts(b, ev) {
  const t = ensureTurn(b);
  let previous = -1;
  for (let i = t.acts.length - 1; i >= 0; i--) {
    const a = t.acts[i];
    if (a.type !== 'event' || ['send', 'mega', 'ability', 'faint', 'hazard', 'residual'].includes(a.kind) || (a.kind === 'hp' && a.in?.hpAfter <= 0)) break;
    if (a.kind === 'boosts') { if (Array.isArray(a.in?.changes)) previous = i; break; }
  }
  const merging = previous >= 0;
  const changes = merging ? clone(t.acts[previous].in.changes) : [];
  const edits = ev.changes || [ev];
  for (const edit of edits) {
    const side = edit.side;
    if (side !== 'me' && side !== 'opp') continue;
    const mon = edit.mon ?? b.state.sides[side].active.find(i => i != null);
    const cond = mon != null ? condOf(b, side, mon) : null;
    if (!cond) continue;
    let entry = changes.find(x => x.side === side && x.mon === mon);
    if (!entry) { entry = {side, mon, before: clone(cond.boosts), set: clone(cond.boosts)}; changes.push(entry); }
    const values = ev.kind === 'boost' ? {[edit.stat]: (cond.boosts[edit.stat] || 0) + Number(edit.delta || 0)} : edit.set || {};
    for (const k of Object.keys(STAT_JA_FULL)) if (values[k] != null) {
      const value = Math.max(-6, Math.min(6, Number(values[k]) || 0));
      cond.boosts[k] = value;
      entry.set[k] = value;
    }
  }
  const net = changes.filter(x => Object.keys(STAT_JA_FULL).some(k => (x.before[k] || 0) !== (x.set[k] || 0)));
  if (merging) t.acts.splice(previous, 1);
  if (!net.length) {
    if (!t.acts.length) b.turns.pop();
    b.updatedAt = Date.now();
    return ['能力変更を取り消しました'];
  }
  const text = net.map(x => {
    const diffs = Object.keys(STAT_JA_FULL).filter(k => (x.before[k] || 0) !== (x.set[k] || 0)).map(k => {
      const value = x.set[k] || 0, delta = value - (x.before[k] || 0);
      return `${STAT_JA_FULL[k]} ${delta > 0 ? '+' : ''}${delta} (→${value > 0 ? '+' : ''}${value})`;
    });
    return `${x.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, x.side, x.mon).species)}: ${diffs.join('、')}`;
  }).join(' / ');
  const entry = {side: net.length === 1 ? net[0].side : null, mon: net.length === 1 ? net[0].mon : null,
    type: 'event', kind: 'boosts', text, sp: null, auto: [], flags: {}, in: inputCopy({kind: 'boosts', changes: net})};
  // 追加入力したグループを最後に置き、「1つ戻す」でもまとめて取り消せるようにする。
  t.acts.push(entry);
  b.updatedAt = Date.now();
  return [text];
}

export function addEvent(b, ev, usage) {
  if (ev.kind === 'boosts' || ev.kind === 'boost') return recordBoosts(b, ev);
  const t = ensureTurn(b);
  const side = ev.side;
  const mon = ev.mon ?? b.state.sides[side].active.find(i => i != null);
  const build = mon != null ? buildOf(b, side, mon) : null;
  const cond = mon != null ? condOf(b, side, mon) : null;
  const who = build ? speciesName(build.species) : '';
  const res = boardContext(b, usage).strictAbility;
  const log = [];
  let text = '';
  const needMon = ['item', 'hp', 'status', 'boost', 'boosts', 'ability', 'mega', 'faint', 'residual', 'hazard'].includes(ev.kind);
  if (needMon && !cond) return ['場にポケモンがいません'];
  if (ev.kind === 'item') {
    if (side === 'opp' && ev.item != null) build.item = ev.item;
    if (ev.consumed) cond.itemGone = true;
    let hp = ev.hpAfter;
    if (ev.consumed && /berry$/.test(ev.item || '')) {
      berryEffects(b, side, mon, ev.item, log, {restoreHP: hp == null});
      if (hp == null) hp = cond.hp;
    }
    if (hp != null) setHP(b, side, mon, hp);
    if (Number.isFinite(ev.hpAfter)) delete cond.hpUnknown;
    text = `${itemName(ev.item) || '持ち物'} ${ev.consumed ? '発動・消費' : '判明'}${hp != null ? ` → HP ${Math.round(hp)}%` : ''}`;
  } else if (ev.kind === 'hp') { setHP(b, side, mon, ev.hpAfter); delete condOf(b, side, mon).hpUnknown; text = `HP → ${Math.round(ev.hpAfter)}%${ev.note ? ` (${ev.note})` : ''}`; }
  else if (ev.kind === 'faint') { setHP(b, side, mon, 0); text = 'ひんし'; }
  else if (ev.kind === 'residual' && STATUS_RESIDUAL.has(ev.key)) {
    if (ev.key === 'harvest') cond.itemGone = false; else { cond.status = ''; cond.statusKey = ''; }
    if (side === 'opp' && !build.ability) build.ability = ev.key;
    text = RESIDUAL_JA[ev.key];
  }
  else if (ev.kind === 'residual' && residualNeedsHP(b, side, mon, ev.key)) {
    unknownHP(b, side, mon, log);
    text = `${RESIDUAL_JA[ev.key]}: ターン終了後HPを確認`;
  }
  else if (ev.kind === 'residual') {
    const r = residualDelta(b, side, mon, ev.key);
    if (!r) return [];
    const was = cond.hp;
    setHP(b, side, mon, cond.hp + r.pct);
    if (side === 'opp') cond.hpUnknown = true;
    if (ev.key === 'tox') cond.toxicCounter = Math.min(15, (cond.toxicCounter || 1) + 1);
    if (side === 'opp' && RESIDUAL_ITEM[ev.key] && !build.item) build.item = RESIDUAL_ITEM[ev.key];
    text = `${RESIDUAL_JA[ev.key]} ${r.pct > 0 ? '+' : ''}${side === 'me' ? `${r.hp}` : `${Math.round(r.pct * 10) / 10}%`}${cond.fainted && was > 0 ? ' → ひんし' : ''}`;
  } else if (ev.kind === 'hazard') {
    cond.hazard = false;
    if (ev.none) {
      text = '設置技のダメージを受けなかった';
      if (side === 'opp' && !build.item && (b.state.sides.opp.sr || hazardDamage(b, side, mon)?.pct)) { build.item = 'heavydutyboots'; text += ' (あつぞこブーツ)'; }
    } else {
      const d = hazardDamage(b, side, mon);
      const hp = ev.hpAfter ?? (d ? Math.max(0, cond.hp - d.pct) : cond.hp);
      // 相手: 表示の % (切り捨て) から最大HPを絞り込む
      if (side === 'opp' && !cond.hpUnknown && ev.hpAfter != null && d && Number.isInteger(cond.hp)) {
        const msg = inferHpFromDisplay(b, mon, cond.hp, Math.round(ev.hpAfter), [{k: 'hazard', frac: d.pct / 100}]);
        if (msg) log.push(msg);
      }
      setHP(b, side, mon, hp);
      if (Number.isFinite(ev.hpAfter)) delete cond.hpUnknown;
      else if (side === 'opp' && d) cond.hpUnknown = true;
      text = `設置技のダメージ → HP ${side === 'me' ? `${Math.round((hp * maxHPOf(b, side, mon)) / 100)}` : `${Math.round(hp)}%`}`;
    }
  } else if (ev.kind === 'send') {
    const slot = ev.slot ?? b.state.sides[side].active.findIndex(x => x == null || condOf(b, side, x)?.fainted);
    if (slot < 0 || ev.to == null) return ['出す場所がありません'];
    // 同時に場に出たか (対戦の最初・同じタイミングの死に出し): まだ誰も行動していないターンで、
    // 相手側も最初から場にいる / このターンに出てきた
    const others = t.acts.filter(x => x.type !== 'event');
    const simul = !others.length && (b.turns.length === 1 || t.acts.some(x => x.kind === 'send' && x.side === other(side)));
    sendOut(b, side, slot, ev.to, {log, resolveAbility: res});
    if (simul) log.push(...simultaneousEntry(b, usage, side, ev.to, res));
    text = '場に出た';
    t.acts.push({side, mon: ev.to, type: 'event', kind: 'send', text, sp: buildOf(b, side, ev.to).species, auto: log, flags: {}, in: inputCopy({...ev, slot})});
    b.updatedAt = Date.now();
    return [text, ...log];
  }
  else if (ev.kind === 'status') {
    const status = ev.status || '';
    if (!Object.hasOwn(STATUS_JA, status)) return [];
    if (cond.status !== status || !status) {
      cond.statusKey = ''; cond.statusCant = 0; cond.toxicCounter = 1;
    }
    cond.status = status; text = STATUS_JA[status];
  }
  else if (ev.kind === 'ability') {
    if (side === 'opp') build.ability = ev.ability;
    text = ev.ability ? `特性 ${abilityName(ev.ability)} ${ev.activate ? '発動' : '判明'}` : '特性を不明に戻す';
    if (ev.activate && b.state.sides[side].active.includes(mon) && !cond.fainted) {
      if (HIT_ABILITIES.has(ev.ability)) {
        const hit = ev.hitKey ? t.acts.find(a => a.in?.hitKey === ev.hitKey) : hitAbilityAction(b, side, mon);
        if (hit && hit.hitAbility !== ev.ability) {
          hit.in ||= legacyInput(hit);
          hit.in.hitKey ||= `${Date.now()}-${Math.random()}`;
          ev = {...ev, hitKey: hit.in.hitKey};
          onHitEffects(b, {side: hit.side, mon: hit.mon, move: hit.move, hits: hit.in.hits, crit: hit.flags?.crit, tgt: {side, mon}, before: hit.hpBeforeHit, onlyAbility: true, action: hit}, defaultAbilityResolver, log);
        }
      } else applyEntryAbility(b, side, mon, {log, resolveAbility: defaultAbilityResolver});
    }
  }
  else if (ev.kind === 'mega') { megaEvolve(b, side, mon, ev.forme || null, {log, resolveAbility: res}); text = 'メガシンカ'; }
  else if (ev.kind === 'field') {
    if (ev.key === 'weather') { setWeather(b, ev.value); text = ev.value ? `天候: ${WEATHER_JA[ev.value]}` : '天候が元に戻った'; }
    else if (ev.key === 'terrain') { setTerrain(b, ev.value); text = ev.value ? TERRAIN_JA[ev.value] : 'フィールドが消えた'; }
    else { setFieldFlag(b, ev.key, !!ev.value); text = `${FLAG_JA[ev.key]} ${ev.value ? '発動' : '終了'}`; }
  } else if (ev.kind === 'side') { setSideFlag(b, side, ev.key, !!ev.value); text = `${FLAG_JA[ev.key]} ${ev.value ? '' : '終了'}`.trim(); }
  else if (ev.kind === 'spikes') { b.state.sides[side].spikes = Math.max(0, Math.min(3, ev.value)); text = `まきびし ${b.state.sides[side].spikes}層`; }
  else return [];
  if (ev.kind !== 'item') autoCureBerries(b, log);
  t.acts.push({side, mon: needMon ? mon : null, type: 'event', kind: ev.kind, text, sp: needMon ? build.species : null, auto: log, flags: {}, in: inputCopy({...ev, mon: needMon ? mon : ev.mon})});
  b.updatedAt = Date.now();
  return [text, ...log];
}

// 時系列に出す1行
export function actLine(b, a) {
  if (a.type === 'event') return a.text;
  if (a.type === 'switch') return `交代 ${speciesName(a.toSp)}`;
  const f = a.flags || {};
  const tags = [a.mega && 'メガ', f.crit && '急所', f.miss && '外れ', f.protect && 'まもる', f.cant && '行動不能'].filter(Boolean).join('・');
  const items = [a.atkItem && `${itemName(a.atkItem)}`, a.defItem && `相手側 ${itemName(a.defItem)} 発動`, a.defAbility === 'sturdy' ? '頑丈で耐えた' : a.defAbility && `${abilityName(a.defAbility)} 発動`].filter(Boolean).join('・');
  if (a.type === 'move' && !a.move) return f.cant ? '行動できず' : '(技不明)';
  return `${moveName(a.move)}${a.hpUnknown ? ' HP?' : ''}${a.inflict ? ` ${STATUS_JA[a.inflict]}` : ''}${a.secFx?.length ? ' 追加効果' : ''}${a.hpAfter != null ? ` ${dispOf(a.hpAfter)}%` : ''}${tags ? ` ${tags}` : ''}${items ? ` (${items})` : ''}${a.toSp ? ` → ${speciesName(a.toSp)}` : ''}`;
}
export {turnNumber, defaultAbilityResolver};

// 入力の控え (再生用)。sameTurn は再生時に付け直す
function inputCopy(input) {
  const c = clone(input || {});
  delete c.sameTurn;
  return c;
}

// 古い記録 (入力の控えがない行動) から入力を組み立てる
function legacyInput(a) {
  if (a.type === 'event') return null;
  const f = a.flags || {};
  return {side: a.side, mon: a.mon, type: a.type, move: a.move, to: a.to, mega: a.mega, crit: f.crit, miss: f.miss, protect: f.protect, cant: f.cant,
    target: a.target, hpAfter: a.hpAfter, hits: a.hits, defItem: a.defItem ? {item: a.defItem} : null, atkItem: a.atkItem ? {item: a.atkItem} : null,
    ...(a.defAbility ? {defAbility: a.defAbility, endured: true} : {})};
}

// 入力をあとから直せるか (最初の状態が残っていて、すべての出来事に入力の控えがある)
export function canReplay(b) {
  if (!(b.start || b.turns[0]?.before)) return false;
  return b.turns.every(t => t.acts.every(a => a.in || a.type !== 'event'));
}

// ---- 旧形式 (入力の控えが付く前の版で記録した対戦) の再生可能化 ----
// 旧形式の出来事は入力の控えを持たず、種類ごとの値 (持ち物・HP・状態など) は
// 表示文 (text) の中にしか残っていない。表示文は addEvent が決まった形で作り、
// 持ち物・特性の日本語名は図鑑内で一意なので、復元できるものは逆引きで組み立てる。
// 復元できない出来事が1つでもあれば変換しない (呼び出し側が理由を返す)。
let jaMaps = null;
function jaNameMaps() {
  if (jaMaps) return jaMaps;
  const rev = obj => { const m = new Map(); for (const [k, v] of Object.entries(obj)) if (v && !m.has(v)) m.set(v, k); return m; };
  const byJa = (data, nameFn) => { const m = new Map(); for (const id of Object.keys(data)) { const j = nameFn(id); if (j && !m.has(j)) m.set(j, id); } return m; };
  jaMaps = {
    item: byJa(dex.items, itemName),
    ability: byJa(dex.abilities, abilityName),
    status: rev(STATUS_JA), stat: rev(STAT_JA_FULL), flag: rev(FLAG_JA),
    weather: rev(WEATHER_JA), terrain: rev(TERRAIN_JA),
  };
  return jaMaps;
}

function legacyEventInput(a) {
  const M = jaNameMaps();
  const base = {side: a.side, mon: a.mon, kind: a.kind};
  const text = a.text || '';
  switch (a.kind) {
    case 'faint':
      return text === 'ひんし' ? base : null;
    case 'hp': {
      const m = text.match(/^HP → (-?[\d.]+)%(?: \((.+)\))?$/);
      return m ? {...base, hpAfter: Number(m[1]), ...(m[2] ? {note: m[2]} : {})} : null;
    }
    case 'status': {
      const status = M.status.get(text);
      return status != null ? {...base, status} : null;
    }
    case 'boost': {
      const m = text.match(/^(.+?) ([+-]\d+) \(→[+-]?\d+\)$/);
      const stat = m && M.stat.get(m[1]);
      return stat ? {...base, stat, delta: Number(m[2])} : null;
    }
    case 'boosts': {
      // 集約形式 (本来は控えが必ず付くので旧形式には現れないが、単体対象なら表示文から戻せる)
      if (a.side == null || a.mon == null || text.includes(' / ')) return null;
      const body = text.slice(text.indexOf(': ') + 2);
      const set = {};
      for (const m of body.matchAll(/(.+?) [+-]\d+ \(→([+-]?\d+)\)/g)) {
        const stat = M.stat.get(m[1]);
        if (!stat) return null;
        set[stat] = Number(m[2]);
      }
      return Object.keys(set).length ? {...base, changes: [{side: a.side, mon: a.mon, set}]} : null;
    }
    case 'item': {
      const m = text.match(/^(.*?) (発動・消費|判明)(?: → HP (-?[\d.]+)%)?$/);
      if (!m) return null;
      // 持ち物が特定できなかった記録は表示が「持ち物」になる。その場合は何も確定させない出来事として復元する
      const item = m[1] === '持ち物' ? null : M.item.get(m[1]);
      if (item === undefined) return null;
      return {...base, item, consumed: m[2] === '発動・消費', ...(m[3] != null ? {hpAfter: Number(m[3])} : {})};
    }
    case 'ability': {
      if (text === '特性を不明に戻す') return {...base, ability: ''};
      const m = text.match(/^特性 (.+?) (判明|発動)$/);
      const ability = m && M.ability.get(m[1]);
      return ability ? {...base, ability, ...(m[2] === '発動' ? {activate: true} : {})} : null;
    }
    case 'mega':
      return text === 'メガシンカ' ? {...base, forme: null} : null;
    case 'field': {
      if (text === '天候が元に戻った') return {...base, key: 'weather', value: ''};
      if (text === 'フィールドが消えた') return {...base, key: 'terrain', value: ''};
      let m = text.match(/^天候: (.+)$/);
      if (m) { const v = M.weather.get(m[1]); return v ? {...base, key: 'weather', value: v} : null; }
      if (M.terrain.has(text)) return {...base, key: 'terrain', value: M.terrain.get(text)};
      m = text.match(/^(.+?) (発動|終了)$/);
      const key = m && M.flag.get(m[1]);
      // 場のフラグとして扱うのはトリックルーム・じゅうりょくのみ (壁などは side 側)
      return (key === 'trickRoom' || key === 'gravity') ? {...base, key, value: m[2] === '発動'} : null;
    }
    case 'side': {
      const m = text.match(/^(.+?)( 終了)?$/);
      const key = m && M.flag.get(m[1]);
      if (!key || key === 'trickRoom' || key === 'gravity') return null;
      return {...base, key, value: !m[2]};
    }
    case 'spikes': {
      const m = text.match(/^まきびし (\d+)層$/);
      return m ? {...base, value: Number(m[1])} : null;
    }
    default:
      // residual / hazard / send / boosts など、表示文だけでは値を復元できない種類は変換対象にしない
      return null;
  }
}

// 変換の検証に使う「最終盤面」の写し。推定 (statOk/speOk など) は再生で作り直すものなので含めない。
function legacyBoardSnapshot(b) {
  const sort = v => Array.isArray(v) ? v.map(sort) : (v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v);
  return JSON.stringify(sort({
    state: b.state, pick: b.pick, result: b.result ?? null, my: b.my,
    opp: b.opp.map(o => ({species: o.species, item: o.item || '', ability: o.ability || '', moves: o.moves || []})),
  }));
}

/**
 * 旧形式の対戦を、現行形式と同じく「過去を直すと以降が再計算される」状態へ変換する。
 * 手順: 不足している入力の控えを復元 → 写しで再生 → 最終盤面が変換前と一致するか検証 →
 * 一致したときだけ本体へ控えを付け、正式に再生する。一致しない・復元できない場合は
 * 本体を一切変更せず、理由を返す。既に修正できる対戦には何もしない。
 * 戻り値: {ok, converted, reason?}
 */
export function convertLegacyBattle(b, usage) {
  if (canReplay(b)) return {ok: true, converted: false};
  if (!b.turns?.length) return {ok: false, converted: false, reason: '記録がありません'};
  const start = b.start || b.turns[0]?.before;
  if (!start) return {ok: false, converted: false, reason: '対戦開始時の盤面が残っていないため、変換できません'};
  const fills = [];
  for (const t of b.turns) for (const a of t.acts) {
    if (a.in) continue;
    const inp = a.type === 'event' ? legacyEventInput(a) : legacyInput(a);
    if (!inp) return {ok: false, converted: false, reason: `「${a.text || actLine(b, a)}」の記録は内容を復元できないため、変換できません`};
    fills.push([a, inp]);
  }
  const before = legacyBoardSnapshot(b);
  const c = clone(b);
  if (!c.start) c.start = clone(start);
  let fi = 0;
  for (const t of c.turns) for (const a of t.acts) if (!a.in) a.in = inputCopy(fills[fi++][1]);
  if (fi !== fills.length || !replay(c, usage)) return {ok: false, converted: false, reason: '再計算できませんでした'};
  if (legacyBoardSnapshot(c) !== before) return {ok: false, converted: false, reason: '再計算した結果が現在の盤面と一致しないため、変換しませんでした'};
  for (const [a, inp] of fills) a.in = inputCopy(inp);
  if (!b.start) b.start = clone(start);
  replay(b, usage);
  return {ok: true, converted: true};
}

// ログから判明した情報を、そのログを消した後に手入力情報として復活させない。
function revealsFrom(a) {
  const input=a.in || {}, out=[];
  const add=(kind,side,mon)=>{if(side==='opp' && mon!=null) out.push(`${kind}:${mon}`);};
  if(a.type==='event') {
    if(['item','ability'].includes(a.kind)) add(a.kind,a.side,a.mon);
    if(a.kind==='residual') {
      if(RESIDUAL_ITEM[input.key]) add('item',a.side,a.mon);
      if(STATUS_RESIDUAL.has(input.key)) add('ability',a.side,a.mon);
    }
    if(a.kind==='hazard' && input.none) add('item',a.side,a.mon);
  } else {
    const target=a.target || input.target;
    const item = x => typeof x === 'string' ? !!x : !!x?.item;
    if(item(input.atkItem) || input.mega) add('item',a.side,a.mon);
    if(item(input.defItem) && target) add('item',target.side,target.mon);
    if(input.selfFx?.some(k=>['lifeorb','shellbell'].includes(k))) add('item',a.side,a.mon);
    if(input.selfFx?.includes('helmet') && target) add('item',target.side,target.mon);
    if(input.selfFx?.includes('roughskin') && target) add('ability',target.side,target.mon);
    if(input.contactAbility && target) add('ability',target.side,target.mon);
    if(input.defAbility && target) add('ability',target.side,target.mon);
    if(['emergencyexit','wimpout'].includes(a.eject?.reason)) add('ability',a.eject.side,a.side===a.eject.side ? a.mon : target?.mon);
  }
  return out;
}

/**
 * 最初の状態から全ターンを入れ直す。行動を直した・消したときに使う。
 * 相手の判明情報のうち、行動から分かったもの (技・持ち物・能力の絞り込み) は作り直し、
 * 手で入れた情報 (行動に出てこない技・持ち物・特性) は残す。
 */
export function replay(b, usage, opts = {}) {
  const old = b.turns;
  // 変更していない前半は再生せず、変更ターンの直前から再計算する。
  const partial = opts.checkpoint && Number.isInteger(opts.fromTurn) && opts.fromTurn >= 0 && opts.fromTurn <= old.length;
  const fromTurn = partial ? opts.fromTurn : 0;
  const start = partial ? opts.checkpoint : b.start || old[0]?.before;
  if (!start) return false;
  const fromActs = new Set();
  for (const t of old) for (const a of t.acts) if (a.side === 'opp' && a.type === 'move') fromActs.add(a.move);
  for (const m of opts.fromActs || []) fromActs.add(m);
  const prev = clone(b.opp);
  const forget = new Set(opts.forget || []);
  const knownItems = new Map();
  // 以前の版でログなしに選択した常設の持ち物も、確認済み情報として再計算する。
  b.opp.forEach((o,i)=>{if(o.item && !isConsumableItem(o.item) && !b.state.mons.opp[i]?.tricked && !forget.has(`item:${i}`))knownItems.set(i,o.item);});
  for(const t of old) for(const a of t.acts) if(a.type==='event' && a.side==='opp' && a.kind==='item' && a.in?.retroItem) knownItems.set(a.mon,a.in.item || '');
  if (!b.start) b.start = clone(start);
  b.state = clone(start.state);
  b.pick = clone(start.pick);
  b.opp.forEach((o, i) => {
    const s0 = start.opp?.[i];
    if (!s0 || s0.species !== o.species) return;
    // 否定 (itemNot / abilityNot / deniedFacts) は記録から導き直す。導出でない手動の否定だけは引き継ぐ
    const derived = o.deniedFacts || [];
    const keepAbNot = (o.abilityNot || []).filter(id => !derived.some(d => d.kind === 'ability' && d.id === id));
    const keepItNot = (o.itemNot || []).filter(id => !derived.some(d => d.kind === 'item' && d.id === id));
    // 特性は対戦を通して変わらないので、分かっていれば最初から入れて再生する (登場時の特性の処理が正しくなる)
    Object.assign(o, {item: knownItems.has(i) ? knownItems.get(i) : s0.item || '', ability: !forget.has(`ability:${i}`) && prev[i]?.species === o.species && prev[i].ability ? prev[i].ability : s0.ability || '', moves: [...(s0.moves || [])], statOk: s0.statOk ?? null, speOk: s0.speOk ?? null, scarfLikely: !!s0.scarfLikely, megaSeen: !!s0.megaSeen,
      abilityNot: [...new Set([...(s0.abilityNot || []), ...keepAbNot])], itemNot: [...new Set([...(s0.itemNot || []), ...keepItNot])], deniedFacts: clone(s0.deniedFacts || [])});
  });
  b.turns = old.slice(0, fromTurn);
  for (const t of old.slice(fromTurn)) {
    let endSnapshot;
    const endingEvents = new Set(endEvents(t));
    for (const a of t.acts) {
      if (!endSnapshot && endingEvents.has(a)) endSnapshot = captureEndUndo(b, ensureTurn(b));
      const inp = a.in || legacyInput(a);
      if (!inp) continue;
      if (a.type === 'event') addEvent(b, inp, usage);
      else {
        addAct(b, {...inp, sameTurn: true}, usage);
        if (a.endCorrection && JSON.stringify(inp) === JSON.stringify(a.endCorrection.applied)) openTurn(b).acts.at(-1).endCorrection = clone(a.endCorrection);
      }
    }
    const nt = ensureTurn(b);
    nt.note = t.note || '';
    if (t.noOrder) nt.noOrder = true;
    if (!t.open) {
      endSnapshot ||= captureEndUndo(b, nt);
      endTurn(b, usage, t.end || {});
      // 終了後HPから逆算された行動は、元入力へ戻してから再計算する必要がある。
      if (!nt.acts.some(a => a.endCorrection)) nt.undoEnd = {...endSnapshot, guard: endUndoGuard(b, nt)};
    }
  }
  // イリュージョンで分かった「選出の最後」を、選出の並びの最後に入れる
  if (b.illusionLast != null && b.opp[b.illusionLast]) {
    b.pick.opp = [...b.pick.opp.filter(i => i !== b.illusionLast), b.illusionLast];
  }
  b.opp.forEach((o, i) => {
    const p = prev[i];
    if (!p || p.species !== o.species) return;
    if (!o.item && p.item && !p.megaSeen && !forget.has(`item:${i}`) && !knownItems.has(i)) o.item = p.item;
    if (!o.ability && p.ability && !forget.has(`ability:${i}`)) o.ability = p.ability;
    for (const m of p.moves || []) if (!fromActs.has(m) && !o.moves.includes(m) && o.moves.length < 4) o.moves.push(m);
    o.assume = p.assume; o.note = p.note;
  });
  b.updatedAt = Date.now();
  return true;
}

/** 複数の記録をまとめて削除し、残った記録から一度だけ再計算する。 */
export function deleteActs(b, selections, usage) {
  if (!selections?.length || !canReplay(b)) return false;
  const keys = new Set();
  const fromActs = [];
  const forget = [];
  const fromTurn = Math.min(...selections.map(s => s.ti));
  let checkpoint = b.turns[fromTurn]?.before;
  for (const {ti, ai} of selections) {
    if (!Number.isInteger(ti) || !Number.isInteger(ai) || !b.turns[ti]?.acts[ai]) return false;
    keys.add(`${ti}:${ai}`);
  }
  b.turns = b.turns.filter((t, ti) => {
    const affected = t.acts.some((_, ai) => keys.has(`${ti}:${ai}`));
    t.acts = t.acts.filter((a, ai) => {
      if (!keys.has(`${ti}:${ai}`)) return true;
      if (a.side === 'opp' && a.type === 'move') fromActs.push(a.move);
      if(a.in?.retroItem || a.in?.retroAbility) checkpoint=undefined;
      forget.push(...revealsFrom(a));
      return false;
    });
    // このターンの観測HPから導いた制約は、削除前の盤面に依存する。
    if (affected && t.end) {
      delete t.end.hpFacts;
      delete t.end.negFacts;
      delete t.end.confirmedHP;
    }
    return t.acts.length > 0 || !t.open;
  });
  return replay(b, usage, {fromActs, fromTurn, checkpoint, forget});
}

/** ti ターン目の ai 番目の行動を input に置き換える (null で削除)。 */
export function editAct(b, ti, ai, input, usage) {
  if (input == null) return deleteActs(b, [{ti, ai}], usage);
  const t = b.turns[ti];
  if (!t || !t.acts[ai] || !canReplay(b)) return false;
  const was = t.acts[ai];
  const fromActs = was.side === 'opp' && was.type === 'move' ? [was.move] : [];
  t.acts[ai] = {...t.acts[ai], in: inputCopy(input)};
  return replay(b, usage, {fromActs, fromTurn: ti, checkpoint: (was.in?.retroItem || was.in?.retroAbility) ? undefined : t.before, forget: revealsFrom(was)});
}

/**
 * 同じターン内の行動を1つ隣へ動かす (delta: -1 で前へ、+1 で後へ)。入れ替えたら replay で再計算する。
 * 戻り値: {ok: true} / {ok: false, reason}。順序に依存する補正が付いた記録は壊さないよう拒否する:
 * - 出来事 (event) の記録は、行動との前後関係が意味を持つため対象外
 * - 終了後HPから逆算した補正 (endCorrection) が付いた行動は、補正の前提が崩れるため対象外
 * - ターン終了時のHP観測 (t.end.hpFacts) があるターンは、観測の並びが推定に効くためターンごと対象外
 */
export function moveAct(b, ti, ai, delta, usage) {
  if (!canReplay(b)) return {ok: false, reason: 'この対戦は以前の形式で記録されているため、並び替えできません'};
  const t = b.turns[ti];
  if (!t || !Number.isInteger(ai) || !t.acts[ai] || ![ -1, 1].includes(delta)) return {ok: false, reason: '対象の記録が見つかりません'};
  const aj = ai + delta;
  if (!t.acts[aj]) return {ok: false, reason: 'これ以上動かせません'};
  const a = t.acts[ai], c = t.acts[aj];
  if (a.type === 'event' || c.type === 'event') return {ok: false, reason: '出来事の記録とは並び替えできません'};
  if (a.endCorrection || c.endCorrection) return {ok: false, reason: 'ターン終了後のHP補正が付いた記録は並び替えできません'};
  if (t.end?.hpFacts?.length || t.end?.negFacts?.length) return {ok: false, reason: 'ターン終了時のHP観測があるため、このターンは並び替えできません'};
  [t.acts[ai], t.acts[aj]] = [c, a];
  const checkpoint = (a.in?.retroItem || a.in?.retroAbility || c.in?.retroItem || c.in?.retroAbility) ? undefined : t.before;
  if (!replay(b, usage, {fromTurn: ti, checkpoint})) {
    [t.acts[ai], t.acts[aj]] = [a, c];
    return {ok: false, reason: '再計算できませんでした'};
  }
  return {ok: true};
}

/**
 * ターンの「行動順が不明」(noOrder) を付け外しする。保存形式は既存の t.noOrder / t.end.noOrder と同じ。
 * 終了済みターンは replay で入れ直し、素早さ推定 (speOk) を再計算する。入力中ターンは印だけ付ける。
 */
export function setTurnNoOrder(b, ti, value, usage) {
  const t = b.turns[ti];
  if (!t || !canReplay(b)) return false;
  if (value) { t.noOrder = true; if (t.end) t.end.noOrder = true; }
  else { delete t.noOrder; if (t.end) t.end.noOrder = false; }
  if (t.open) { b.updatedAt = Date.now(); return true; }
  return replay(b, usage, {fromTurn: ti, checkpoint: t.before});
}

/** 後から確認した状態異常を、指定した行動の前後に記録して再計算する。 */
export function recordStatusAt(b, {side, mon, status}, at, usage) {
  if (!['me','opp'].includes(side) || !Number.isInteger(mon) || !condOf(b,side,mon) || !Object.hasOwn(STATUS_JA,status)) return false;
  const ev = {kind:'status',side,mon,status};
  if (!at) {
    if (condOf(b,side,mon).fainted) return false;
    addEvent(b,ev,usage); return true;
  }
  const {ti, ai, when} = at;
  if (!canReplay(b) || !Number.isInteger(ti) || !Number.isInteger(ai) || !b.turns[ti]?.acts[ai] || !['before','after'].includes(when)) return false;
  b.turns[ti].acts.splice(ai + (when === 'after' ? 1 : 0), 0, {type:'event',kind:'status',side,mon,in:ev});
  for (const t of b.turns.slice(ti)) if (t.end) { delete t.end.hpFacts; delete t.end.negFacts; delete t.end.confirmedHP; }
  return replay(b,usage);
}

/** 見逃した行動後HPだけを補正する。別のポケモンの値や予測値は取り込まない。 */
export function correctActHP(b, ti, ai, observations, usage) {
  const a = b.turns[ti]?.acts[ai];
  if (!a?.in || a.type !== 'move' || !canReplay(b) || !observations?.length) return false;
  const target = a.target || a.in.target;
  const input = clone(a.in);
  for (const h of observations) {
    const actor = h.side === a.side && h.mon === a.mon;
    const receiver = target && h.side === target.side && h.mon === target.mon;
    if ((!actor && !receiver) || !Number.isFinite(h.hpAfter) || h.hpAfter < 0 || h.hpAfter > 100) return false;
    if (receiver) {
      input.hpAfter = h.hpAfter;
      delete input.hpUnknown; delete input.endHp; delete input.healedBy; delete input.postResidual;
    }
    if (actor) { input.atkHpAfter = h.hpAfter; delete input.selfHpUnknown; }
    input.observedHp = [...(input.observedHp || []).filter(x => x.side !== h.side || x.mon !== h.mon), {...h}];
  }
  return editAct(b, ti, ai, input, usage);
}

/**
 * イリュージョン (ゾロアーク) の正体が分かった: いま場にいる相手 (化けていた姿) を、最後に場に出たところから
 * ゾロアーク (zIdx) に置き換えて、全体を入れ直す。化けていた間のダメージなどはゾロアークの記録になる。
 * 戻り値: 置き換えた行動の数 (入れ直せないときは -1)
 */
export function revealIllusion(b, usage, zIdx) {
  if (!canReplay(b)) return -1;
  const x = b.state.sides.opp.active.find(i => i != null && !condOf(b, 'opp', i)?.fainted);
  if (x == null || x === zIdx || !b.opp[zIdx]) return -1;
  // x が最後に場に出た行動を探す (なければ初手)
  let from = null;
  b.turns.forEach((t, ti) => t.acts.forEach((a, ai) => {
    const inp = a.in || {};
    const enters = a.side === 'opp' && ((a.type === 'switch' && (inp.to ?? a.to) === x) || (a.kind === 'send' && inp.to === x) || (a.type === 'move' && (inp.to ?? a.to) === x));
    if (enters) from = {ti, ai};
  }));
  let n = 0;
  const swap = v => (v === x ? zIdx : v);
  const rewrite = (a, entering) => {
    if (!a.in) return;
    const inp = a.in;
    if (entering) { inp.to = zIdx; n++; return; }
    if (a.side === 'opp' && inp.mon === x) { inp.mon = zIdx; n++; }
    if (a.side === 'opp' && a.type !== 'event' && inp.mon == null && a.mon === x) { inp.mon = zIdx; n++; }
    for (const change of inp.changes || []) if (change.side === 'opp' && change.mon === x) { change.mon = zIdx; n++; }
    for (const h of inp.observedHp || []) if (h.side === 'opp' && h.mon === x) { h.mon = zIdx; n++; }
    if (inp.target?.side === 'opp' && inp.target.mon === x) { inp.target = {...inp.target, mon: zIdx}; n++; }
  };
  if (!from) {
    // 初手から化けていた: 最初の盤面の先頭を入れ替える
    const st = b.start || b.turns[0]?.before;
    if (!st) return -1;
    st.state.sides.opp.active = st.state.sides.opp.active.map(swap);
    st.pick.opp = [...new Set(st.pick.opp.map(swap))];
    b.turns.forEach(t => t.acts.forEach(a => rewrite(a, false)));
  } else {
    b.turns.forEach((t, ti) => t.acts.forEach((a, ai) => {
      if (ti < from.ti || (ti === from.ti && ai < from.ai)) return;
      rewrite(a, ti === from.ti && ai === from.ai);
    }));
  }
  // 化けていた姿のポケモンの技・推定は、ゾロアークの行動から来たものなので消す
  b.opp[x].moves = [];
  b.opp[x].statOk = null; b.opp[x].speOk = null;
  if (b.start?.opp?.[x]) { b.start.opp[x].moves = []; b.start.opp[x].statOk = null; b.start.opp[x].speOk = null; }
  // イリュージョンは「選出の最後のポケモン」に化けるので、化けられていたポケモンは選出の最後 (確定)
  b.illusionLast = x;
  replay(b, usage, {fromActs: []});
  b.opp[zIdx].illusionSeen = true;
  return n;
}

// 終了処理の直前を直近6ターンだけ保持する。行動数に応じた履歴は増やさない。
function captureEndUndo(b, t) {
  return clone({state:b.state, pick:b.pick, opp:b.opp, result:b.result, acts:t.acts, auto:t.auto, noOrder:t.noOrder, incomplete:t.incomplete});
}
// チェックポイントを、訂正前の古い盤面に誤って使わないための変更検出。
// 盤面・推定・入力・型が一致する場合だけ高速復元する（暗号用途ではない）。
function endUndoGuard(b, t) {
  const text = JSON.stringify([b.state,b.pick,b.my,b.opp,b.result,t.acts.map(a=>[a.type,a.in]),t.end]);
  let a = 2166136261, c = 5381;
  for (let i=0;i<text.length;i++) { const n=text.charCodeAt(i); a=Math.imul(a^n,16777619); c=Math.imul(c,33)^n; }
  return `${text.length}:${a>>>0}:${c>>>0}`;
}
function legacyEndEvent(a) {
  return a.type === 'event' && (a.kind === 'residual' || a.kind === 'hp' && (a.in?.note === 'ターン終了後に確認' || /の直後に確認$/.test(a.in?.note || '')));
}
function endEvents(t) {
  const marked = t.acts.filter(a=>a.in?.turnEnd);
  if (marked.length) return marked;
  let i=t.acts.length;
  while(i>0 && legacyEndEvent(t.acts[i-1])) i--;
  return t.acts.slice(i);
}

/** 閉じたターンを、定数処理・回復・終了時の推定もまとめて終了直前へ戻す。 */
export function reopenLastTurn(b, usage) {
  const ti=b.turns.length-1, t=b.turns[ti];
  if (!t || t.open && !endEvents(t).includes(t.acts.at(-1))) return false;
  if (t.undoEnd?.guard === endUndoGuard(b,t)) {
    const snap=t.undoEnd;
    b.state=clone(snap.state); b.pick=clone(snap.pick); b.opp=clone(snap.opp); b.result=snap.result;
    t.acts=clone(snap.acts); t.auto=clone(snap.auto || []);
    for (const key of ['noOrder','incomplete']) { if (snap[key] == null) delete t[key]; else t[key]=snap[key]; }
    t.open=true; delete t.end; delete t.undoEnd; delete t.speWarn; b.updatedAt=Date.now(); b.undoRevision=(b.undoRevision||0)+1;
    return true;
  }
  if (!canReplay(b)) return false;
  const generated=new Set(endEvents(t));
  t.acts=t.acts.filter(a=>!generated.has(a));
  for (const a of t.acts) if (a.endCorrection) {
    if (JSON.stringify(a.in) === JSON.stringify(a.endCorrection.applied)) a.in=clone(a.endCorrection.original);
    delete a.endCorrection;
  }
  t.open=true; t.auto=[];
  delete t.end; delete t.undoEnd; delete t.incomplete; delete t.speWarn;
  const ok=replay(b,usage,{fromTurn:ti,checkpoint:t.before,forget:[...generated].flatMap(revealsFrom)});
  if(ok) b.undoRevision=(b.undoRevision||0)+1;
  return ok;
}

/** 次の「1つ戻す」が取り消す操作。表示と処理で同じ単位を使う。 */
export function undoPlan(b) {
  let ti=b.turns.length-1;
  while(ti>=0 && b.turns[ti].open && !b.turns[ti].acts.length) ti--;
  if(ti<0) return null;
  const t=b.turns[ti];
  if(!t.open || endEvents(t).includes(t.acts.at(-1))) return {kind:'end',ti,turn:t.n,count:endEvents(t).length,label:`ターン${t.n}の終了処理（定数ダメージ・回復などを一括）`};
  const ai=t.acts.length-1,a=t.acts[ai];
  const who=a.mon != null && buildOf(b,a.side,a.mon) ? `${a.side==='me'?'自分':'相手'}の${speciesName(a.sp || buildOf(b,a.side,a.mon).species)}：` : '';
  return {kind:'act',ti,ai,turn:t.n,label:`ターン${t.n} ${who}${actLine(b,a)}`};
}
export function undoLast(b, usage) {
  const plan=undoPlan(b);
  if(!plan) return null;
  // 空の入力中ターンは独立した操作として数えない。
  const lastAction=plan.kind==='act' ? b.turns[plan.ti].acts[plan.ai] : null;
  const trailing=b.turns.splice(plan.ti+1);
  const ok=plan.kind==='end' ? reopenLastTurn(b,usage) : deleteActs(b,[{ti:plan.ti,ai:plan.ai}],usage);
  if(!ok) { b.turns.push(...trailing); return null; }
  if(lastAction && (lastAction.type!=='event' || ['send','faint','mega'].includes(lastAction.kind))) b.undoRevision=(b.undoRevision||0)+1;
  const t=openTurn(b);
  return {...plan,position:t ? `ターン${t.n}・入力中（${t.acts.filter(a=>a.type==='move'||a.type==='switch').length}行動記録済み）` : b.turns.length ? `ターン${b.turns.at(-1).n}・終了後` : '最初の行動を入力する前'};
}

// ---- ターン終了時の処理 (たべのこし・定数ダメージなど) ----
const RESIDUAL_JA = {sand: 'すなあらしのダメージ', grassy: 'グラスフィールドで回復', leftovers: 'たべのこしで回復', blacksludge: 'くろいヘドロ', psn: 'どくのダメージ', tox: 'もうどくのダメージ',
  brn: 'やけどのダメージ', leechseed: 'やどりぎのタネ', saltcure: 'しおづけのダメージ', bind: 'しめつけ系のダメージ', aquaring: 'アクアリングで回復', ingrain: 'ねをはるで回復', wish: 'ねがいごとで回復', hydration: 'うるおいボディで状態異常が治った', shedskin: 'だっぴで状態異常が治った', harvest: 'しゅうかくできのみが戻った', leechheal: 'やどりぎのタネで回復', poisonheal: 'ポイズンヒールで回復', raindish: 'あめうけざらで回復', dryskin: 'かんそうはだ', solarpower: 'サンパワーのダメージ', icebody: 'アイスボディで回復'};
const RESIDUAL_ITEM = {leftovers: 'leftovers', blacksludge: 'blacksludge'};
export {RESIDUAL_JA};

function residualFrac(b, side, mon, key) {
  const build = buildOf(b, side, mon), cond = condOf(b, side, mon);
  const types = typesOf(build, cond) || [];
  const w = b.state.field.weather;
  switch (key) {
    case 'sand': return -1 / 16;
    case 'grassy': case 'leftovers': case 'raindish': case 'icebody': return 1 / 16;
    case 'blacksludge': return types.includes('Poison') ? 1 / 16 : -1 / 8;
    case 'psn': return -1 / 8;
    case 'tox': return -Math.min(15, cond.toxicCounter || 1) / 16;
    case 'brn': return -1 / 16;
    case 'leechseed': return -1 / 8;
    case 'saltcure': return types.some(x => x === 'Water' || x === 'Steel') ? -1 / 8 : -1 / 16;
    case 'bind': return cond.bound?.band ? -1 / 6 : -1 / 8;
    case 'aquaring': case 'ingrain': return ((!cond.itemGone && build.item === 'bigroot') ? 1.3 : 1) / 16;
    case 'wish': { const w0 = b.state.sides[side].wish; if (!w0) return 0; const fb = buildOf(b, side, w0.from), fc = condOf(b, side, w0.from); const fmax = statsOf(currentSpecies(fb, fc), side === 'me' ? fb.sp : [16, 0, 0, 0, 0, 0], side === 'me' ? fb.nature : 'Serious')[0]; return Math.floor(fmax / 2) / maxHPOf(b, side, mon); }
    case 'poisonheal': return 1 / 8;
    case 'dryskin': return w === 'Rain' ? 1 / 8 : -1 / 8;
    case 'solarpower': return -1 / 8;
    default: return 0;
  }
}

// 1回分の変化量 {pct: HP割合の変化, hp: 自分なら実数の変化}。満タンで回復しないときは null
function residualNeedsHP(b, side, mon, key) {
  return key === 'leechheal' || (key === 'wish' && b.state.sides[side].wish?.from !== mon);
}
function residualDelta(b, side, mon, key, hpNow) {
  const cond = condOf(b, side, mon), build = buildOf(b, side, mon);
  const cur = hpNow ?? cond?.hp;
  if (!cond || cond.fainted || cur <= 0) return null;
  if (residualNeedsHP(b, side, mon, key)) return null;
  const f = residualFrac(b, side, mon, key);
  if (!f || (f > 0 && cur >= 100)) return null;
  if (side === 'me') {
    const max = statsOf(currentSpecies(build, cond), build.sp, build.nature)[0];
    const now = Math.round((cur * max) / 100);
    // もうどくは「最大HPの1/16 (切り捨て) × 段階」
    let d = key === 'tox' ? -Math.max(1, Math.floor(max / 16)) * Math.min(15, cond.toxicCounter || 1) : Math.max(1, Math.floor(max * Math.abs(f))) * Math.sign(f);
    d = Math.max(-now, Math.min(max - now, d));
    return {pct: (d / max) * 100, hp: d};
  }
  return {pct: Math.max(-cur, Math.min(100 - cur, f * 100))};
}

/**
 * いまの盤面で、ターン終了時に起きそうな処理の候補。
 * checked: 確実に起きる (持ち物・特性・状態が判明している) もの。false は「起きたら選ぶ」候補。
 */
export function residualCandidates(b, usage) {
  const ctx = boardContext(b, usage);
  const out = [];
  const w = b.state.field.weather, terrain = b.state.field.terrain;
  for (const side of ['me', 'opp']) {
    for (const mon of b.state.sides[side].active) {
      if (mon == null) continue;
      const build = buildOf(b, side, mon), cond = condOf(b, side, mon);
      if (!build || !cond || cond.fainted) continue;
      const types = typesOf(build, cond) || [];
      const known = ctx.strictAbility(b, side, mon);
      const abs = known ? [known] : side === 'opp' ? (dex.species[currentSpecies(build, cond)]?.ab || []).filter(a => !(b.opp[mon].abilityNot || []).includes(a)) : [];
      const sure = ab => known === ab;
      const maybe = ab => abs.includes(ab);
      if (maybe('magicguard') && sure('magicguard')) { /* 定数ダメージを受けない */ }
      const itemKnown = side === 'me' || !!build.item || sure('klutz');
      const item = activeItem(b, side, mon);
      const itemRates = side === 'opp' && !build.item ? Object.fromEntries(ctx.views[mon]?.items || []) : {};
      const already = new Set((openTurn(b)?.acts || []).filter(x => x.target?.side === side && x.target?.mon === mon).flatMap(x => x.healedBy || []));
      // 処理は順番に起きる (例: すなあらしで減ってから たべのこしで回復) ので、確実なものはHPを進めながら候補を作る
      // HPを「わからない」で飛ばした攻撃を受けていたら、満タンでない前提で候補を出す
      const unknownHit = (openTurn(b)?.acts || []).some(x => x.hpUnknown && x.target?.side === side && x.target?.mon === mon);
      let simHp = unknownHit || cond.hpUnknown ? 50 : cond.hp;
      const blocked = (cond.healBlock || 0) >= (openTurn(b)?.n ?? turnNumber(b));
      const push = (key, checked) => {
        if (residualNeedsHP(b, side, mon, key)) {
          if (!blocked && (simHp < 100 || cond.hpUnknown)) out.push({side, mon, key, label: `${RESIDUAL_JA[key]} (HP入力)`, pct: 0, hp: 0, checked, manualHP: true});
          return;
        }
        const r = residualDelta(b, side, mon, key, simHp);
        if (!r || (blocked && r.pct > 0)) return;
        const ch = checked || already.has(key);
        out.push({side, mon, key, label: RESIDUAL_JA[key], pct: r.pct, hp: r.hp, checked: ch, unknown: unknownHit});
        if (ch) simHp = Math.max(0, Math.min(100, simHp + r.pct));
      };
      const noIndirect = sure('magicguard');
      if (w === 'Sand' && !noIndirect && !types.some(t => ['Rock', 'Ground', 'Steel'].includes(t)) && item !== 'safetygoggles' && !['sandveil', 'sandrush', 'sandforce', 'overcoat'].some(sure))
        push('sand', !['sandveil', 'sandrush', 'sandforce', 'overcoat', 'magicguard'].some(maybe));
      if (terrain === 'Grassy' && grounded({build: {...build, item}, cond: {...cond, abilityChanged: known}}, {field: b.state.field})) push('grassy', b.state.field.gravity || (!maybe('levitate') && !maybe('eelevate')));
      if (cond.tricked) {
        // トリック等のあとは元の持ち物・消費済みの印から回復を決めつけない。
        // 観測した回復は選べるよう、持ち物による処理を未選択で提示する。
        push('leftovers', false); push('blacksludge', false);
      } else if (!cond.itemGone) {
        if (itemKnown) { if (item === 'leftovers') push('leftovers', true); if (item === 'blacksludge') push('blacksludge', true); }
        else {
          if ((itemRates.leftovers || 0) > 0) push('leftovers', false);
          if ((itemRates.blacksludge || 0) > 0) push('blacksludge', false);
        }
      }
      if ((cond.status === 'psn' || cond.status === 'tox') && maybe('poisonheal')) push('poisonheal', sure('poisonheal'));
      if (cond.status === 'psn' && !noIndirect && !sure('poisonheal')) push('psn', !maybe('poisonheal') && !maybe('magicguard'));
      if (cond.status === 'tox' && !noIndirect && !sure('poisonheal')) push('tox', !maybe('poisonheal') && !maybe('magicguard'));
      if (cond.status === 'brn' && !noIndirect) push('brn', !maybe('magicguard'));
      if (cond.seeded && !noIndirect) push('leechseed', !maybe('magicguard'));
      if (cond.salted && !noIndirect) push('saltcure', !maybe('magicguard'));
      { const tn = openTurn(b)?.n ?? turnNumber(b); if (cond.bound && !noIndirect && tn - cond.bound.turn <= 4) push('bind', tn - cond.bound.turn < 4 && !maybe('magicguard')); }
      if (cond.aquaRing) push('aquaring', true);
      if (cond.ingrain) push('ingrain', true);
      { const tn = openTurn(b)?.n ?? turnNumber(b); if (b.state.sides[side].wish?.turn === tn) push('wish', true); }
      { const fs = other(side); if (b.state.sides[fs].active.some(i => i != null && condOf(b, fs, i)?.seeded && !condOf(b, fs, i)?.fainted)) push('leechheal', true); }
      if (w === 'Rain' && maybe('raindish')) push('raindish', sure('raindish'));
      if ((w === 'Rain' || w === 'Sun') && maybe('dryskin')) push('dryskin', sure('dryskin'));
      if (w === 'Sun' && maybe('solarpower')) push('solarpower', sure('solarpower'));
      if (w === 'Snow' && maybe('icebody')) push('icebody', sure('icebody'));
      // HPが変わらないもの: うるおいボディ (あめで状態異常が治る)・だっぴ (30%)・しゅうかく (きのみが戻る)
      const other1 = (key, checked) => out.push({side, mon, key, label: RESIDUAL_JA[key], pct: 0, hp: 0, checked: checked || already.has(key), unknown: false});
      if (cond.status && w === 'Rain' && maybe('hydration')) other1('hydration', sure('hydration'));
      if (cond.status && maybe('shedskin')) other1('shedskin', false);
      if (cond.itemGone && maybe('harvest') && /berry$/.test(build.item || '')) other1('harvest', sure('harvest') && w === 'Sun');
    }
  }
  return out;
}

/** ターンを締める: 選んだターン終了時の処理を記録してから endTurn */
/**
 * ターンを締める。
 * residual: 選んだターン終了時の処理 / finalHp: {'me0': 割合} ターン終了後のHP (分かったもの)
 * resFirst: 先に処理されたのはどちらか / expiry: [{key, ended, n}] 5ターン目のものが終わったか
 */
export function finishTurn(b, usage, {residual = [], noOrder = false, incomplete = false, finalHp = {}, resFirst, expiry = [], moody = [], result} = {}) {
  let t = ensureTurn(b);
  const undoSnapshot = captureEndUndo(b,t);
  finalHp = {...Object.fromEntries(t.acts.filter(a => a.in?.endHp).map(a => [`${a.in.endHp.side}${a.in.endHp.mon}`, a.in.endHp.hpAfter])), ...finalHp};
  const log = [];
  // 「わからない」で飛ばした攻撃のHPを、ターン終了後のHPから逆算して入れ直す
  let changed = false;
  for (const [k, val] of Object.entries(finalHp)) {
    if (val == null || !Number.isFinite(val)) continue;
    const side = k.startsWith('me') ? 'me' : 'opp', mon = Number(k.replace(/^(me|opp)/, ''));
    if (residual.some(r => r.side === side && r.mon === mon && residualNeedsHP(b, side, mon, r.key))) continue;
    const act = [...t.acts].reverse().find(a => a.type === 'move' && a.in?.hpUnknown && a.target?.side === side && a.target?.mon === mon);
    if (!act || val <= 0) continue;
    // 回復が頭打ちになった場合は攻撃直後のHPを一意に復元できない。
    if (val >= 100 && residual.some(r => r.side === side && r.mon === mon && residualFrac(b, side, mon, r.key) > 0)) continue;
    let h = val, ambiguous = false;
    for (const r of [...residual].reverse()) if (r.side === side && r.mon === mon) {
      const f = residualFrac(b, side, mon, r.key);
      if ((f > 0 && h >= 100 - 1e-9) || (f < 0 && h <= 0)) { ambiguous = true; break; }
      // 後のHPで変化量をクリップしない。残HP10でも、直前に29減った可能性がある。
      const mx = maxHPOf(b, side, mon), c = condOf(b, side, mon);
      const delta = r.key === 'tox' ? -Math.max(1, Math.floor(mx / 16)) * Math.min(15, c.toxicCounter || 1) : Math.max(1, Math.floor(mx * Math.abs(f))) * Math.sign(f);
      h -= side === 'me' ? delta / mx * 100 : f * 100;
    }
    if (ambiguous || h <= 0 || h > 100 + 1e-9) continue;
    const original = inputCopy(act.in);
    act.in = {...act.in, hpAfter: Math.max(0.1, Math.min(100, h)), exact: side === 'me', ...(side === 'opp' ? {postResidual: {after: val, steps: residual.filter(r => r.side === side && r.mon === mon).map(r => stepOf(b, side, mon, r.key))}} : {})};
    delete act.in.hpUnknown;
    act.endCorrection = {original,applied:inputCopy(act.in)};
    changed = true;
  }
  if (changed && canReplay(b)) { replay(b, usage); t = ensureTurn(b); }
  // やどりぎのタネの回復量 (自分が回復した実数) を控える
  const hpFacts = [];
  const leech = residual.find(r => r.side === 'me' && r.key === 'leechheal');
  if (leech && finalHp[`me${leech.mon}`] != null && !condOf(b, 'me', leech.mon)?.hpUnknown && activeItem(b, 'me', leech.mon) !== 'bigroot') {
    const bd = buildOf(b, 'me', leech.mon), c = condOf(b, 'me', leech.mon);
    const max = statsOf(currentSpecies(bd, c), bd.sp, bd.nature)[0];
    let hpReal = Math.round((c.hp * max) / 100);
    for (const r of residual) if (r.side === 'me' && r.mon === leech.mon && r.key !== 'leechheal') { const d = residualDelta(b, 'me', leech.mon, r.key, (hpReal / max) * 100); if (d) hpReal += d.hp; }
    const fin = Math.round((finalHp[`me${leech.mon}`] * max) / 100);
    const drain = fin - hpReal;
    const seeded = b.state.sides.opp.active.find(i => i != null && condOf(b, 'opp', i)?.seeded);
    if (drain > 0 && fin < max && seeded != null) hpFacts.push({opp: seeded, drain});
  }
  // 相手: ターン終了時の処理の前後の表示 (%) から最大HPを絞り込む
  // negFacts は「起きなかった回復」の否定用で、処理が何も選ばれなかった (steps が空の) 場合も含める
  const negFacts = [];
  for (const [k, val] of Object.entries(finalHp)) {
    if (!k.startsWith('opp') || val == null) continue;
    const mon = Number(k.slice(3));
    const c = condOf(b, 'opp', mon);
    const steps = residual.filter(r => r.side === 'opp' && r.mon === mon).map(r => stepOf(b, 'opp', mon, r.key));
    if (!c || c.fainted || c.hpUnknown || steps.some(x => !x) || !Number.isInteger(c.hp)) continue;
    negFacts.push({opp: mon, d0: c.hp, d1: Math.round(val), steps});
    if (!steps.length) continue;
    hpFacts.push({opp: mon, d0: c.hp, d1: Math.round(val), steps});
  }
  for (const r of residual) {
    const c = condOf(b, r.side, r.mon), step = stepOf(b, r.side, r.mon, r.key);
    const measured = r.side === 'opp' && Number.isInteger(r.hpAfter) && r.hpAfter >= 0 && r.hpAfter <= 100;
    if (measured && c && !c.hpUnknown && Number.isInteger(c.hp) && step) hpFacts.push({opp: r.mon, d0: c.hp, d1: r.hpAfter, steps: [step]});
    log.push(...addEvent(b, {kind: 'residual', side: r.side, mon: r.mon, key: r.key, turnEnd: true}, usage));
    if (measured && c) log.push(...addEvent(b, {kind: 'hp', side: r.side, mon: r.mon, hpAfter: r.hpAfter, note: `${RESIDUAL_JA[r.key]}の直後に確認`, turnEnd: true}, usage));
  }
  // 入力されたターン終了後のHPと計算が合わなければ、入力のほうに合わせる
  for (const [k, val] of Object.entries(finalHp)) {
    if (val == null || !Number.isFinite(val)) continue;
    const side = k.startsWith('me') ? 'me' : 'opp', mon = Number(k.replace(/^(me|opp)/, ''));
    const c = condOf(b, side, mon);
    // 相手は表示 (整数%) をそのまま正とする (次の推定で表示の値が要るため)
    if (c && !c.fainted && (c.hpUnknown || (side === 'me' ? Math.abs(c.hp - val) > 0.7 : Math.abs(c.hp - val) > 1e-6))) log.push(...addEvent(b, {kind: 'hp', side, mon, hpAfter: val, note: 'ターン終了後に確認', turnEnd: true}, usage));
  }
  const confirmedHP = Object.entries(finalHp).filter(([, value]) => Number.isFinite(value)).map(([key]) => key);
  log.push(...endTurn(b, usage, {noOrder, incomplete, confirmedHP, resFirst, hpFacts, negFacts, expiry, moody}));
  if (b.kind !== 'sim' && ['win','lose','draw'].includes(result)) b.result=result;
  t.undoEnd = {...undoSnapshot,guard:endUndoGuard(b,t)};
  return log;
}

/**
 * 両者が同時に場に出たとき、特性は素早さの速い順に発動する。
 * 天候・フィールドは「後に発動した = 遅いほう」が残るので、先に出した側が遅ければ上書きし直す。
 * 相手の素早さは推定の型で比べる (同速は不確定として記録だけ残す)。
 */
function simultaneousEntry(b, usage, side, mon, res) {
  const log = [];
  const os = other(side);
  const om = b.state.sides[os].active.find(i => i != null && !condOf(b, os, i)?.fainted);
  if (om == null) return log;
  const abThis = res(b, side, mon), abOther = res(b, os, om);
  const kinds = [[WEATHER_ABILITY, setWeather, WEATHER_JA, '天候'], [TERRAIN_ABILITY, setTerrain, TERRAIN_JA, 'フィールド']];
  if (!kinds.some(([map]) => map[abThis] && map[abOther] && map[abThis] !== map[abOther])) return log;
  const ctx = boardContext(b, usage);
  const spd = (sd, i) => finalSpeed({build: ctx.build(sd, i), cond: condOf(b, sd, i)}, {format: b.format, field: b.state.field, side: b.state.sides[sd]});
  const sThis = spd(side, mon), sOther = spd(os, om);
  for (const [map, setter, ja, label] of kinds) {
    if (!map[abThis] || !map[abOther] || map[abThis] === map[abOther]) continue;
    if (sThis === sOther) { log.push(`同時に場に出た: 素早さが同じ見込みのため、${label}はどちらが残るか不確定 (違っていたら「変化を手動記録」で直してください)`); continue; }
    // いま出した側のほうが速い → 先に発動して、遅い側 (先に出してあった側) の特性で上書きされる
    if (sThis > sOther) {
      setter(b, map[abOther], {side: os, mon: om});
      log.push(`同時に場に出た: 遅い${os === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, os, om).species)}の${abilityName(abOther)}があとから発動し、${label}は${ja[map[abOther]]}`);
    } else log.push(`同時に場に出た: 遅い${side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, side, mon).species)}の${abilityName(abThis)}があとから発動し、${label}は${ja[map[abThis]]}`);
  }
  return log;
}

// 攻撃を受けたときに必ず起きる特性・持ち物の効果 (ランク変化・天候・フィールド)
const HIT_ITEM_BOOST = {weaknesspolicy: {atk: 2, spa: 2}, cellbattery: {atk: 1}, absorbbulb: {spa: 1}, luminousmoss: {spd: 1}, snowball: {atk: 1}, keeberry: {def: 1}, marangaberry: {spd: 1}};
export const HIT_ABILITIES = new Set(['stamina','weakarmor','justified','steamengine','watercompaction','rattled','thermalexchange','angerpoint','berserk','seedsower','sandspit','gooey','tanglinghair','toxicdebris','cottondown']);

// 間に交代を挟んだ技や、前のターンの技にはさかのぼらない。
export function hitAbilityAction(b, side, mon) {
  const acts = openTurn(b)?.acts || [];
  for (let i = acts.length - 1; i >= 0; i--) {
    const a = acts[i];
    if ((a.type === 'switch' || a.kind === 'send') && a.side === side) return null;
    if (a.type !== 'move' || a.target?.side !== side || a.target?.mon !== mon) continue;
    if (a.flags?.miss || a.flags?.cant || a.flags?.protect || a.moveImmune || a.disguiseHit || dex.moves[a.move]?.c === 'Z') return null;
    if (a.dmgPct === 0 && !a.hpUnknown) return null;
    const ab = defaultAbilityResolver(b, side, mon), mv = dex.moves[a.move];
    if (a.auto?.some(line => line.includes(`の${abilityName(ab)}:`))) return null;
    const types = {justified: ['Dark'], steamengine: ['Fire','Water'], watercompaction: ['Water'], rattled: ['Bug','Ghost','Dark'], thermalexchange: ['Fire']};
    if ((['weakarmor','toxicdebris'].includes(ab) && mv?.c !== 'P') || (types[ab] && !types[ab].includes(mv?.t)) || (ab === 'angerpoint' && !a.flags?.crit) || (ab === 'berserk' && !(a.hpBeforeHit > 50 && condOf(b,side,mon).hp <= 50))) return null;
    if (['gooey','tanglinghair'].includes(ab) && !makesContact(a.move, {...buildOf(b,a.side,a.mon), item: activeItem(b,a.side,a.mon)}, condOf(b,a.side,a.mon))) return null;
    return a;
  }
  return null;
}

function onHitEffects(b, {side, mon, move, hits, crit, tgt, before, defItem, onlyAbility, action}, res, log) {
  const mv = dex.moves[move];
  if (!mv || mv.c === 'Z') return;
  const tc = condOf(b, tgt.side, tgt.mon);
  if (!onlyAbility && before != null && before <= tc.hp && !tc.hpUnknown) return;
  const contact = makesContact(move, {...buildOf(b, side, mon), item: activeItem(b, side, mon)}, condOf(b, side, mon));
  const who = `${tgt.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, tgt.side, tgt.mon).species)}`;
  const boost = (d, why) => { if (action && why.startsWith(`${who}の`)) action.hitAbility = res(b, tgt.side, tgt.mon); const l = []; applyBoosts(b, tgt.side, tgt.mon, d, {log: l, resolveAbility: res}); if (l.length) log.push(`${why}: ${l.join('、')}`); };
  if (defItem && HIT_ITEM_BOOST[defItem] && !tc.fainted) boost(HIT_ITEM_BOOST[defItem], itemName(defItem));
  if (tc.fainted) {
    if (onlyAbility) return;
    if (condOf(b, side, mon).fainted) return;
    // 倒したとき: じしんかじょう等
    const ab = res(b, side, mon);
    let ko = {moxie: {atk: 1}, chillingneigh: {atk: 1}, grimneigh: {spa: 1}}[ab];
    // ビーストブースト・エレベーション(メガシビルドン): いちばん高い能力が上がる (相手は種族値で判断)
    if (ab === 'beastboost' || ab === 'eelevate') {
      const ab2 = buildOf(b, side, mon), ac = condOf(b, side, mon);
      const sid = currentSpecies(ab2, ac);
      const st = side === 'me' ? statsOf(sid, ab2.sp, ab2.nature) : dex.species[sid].bs;
      const keys = ['atk', 'def', 'spa', 'spd', 'spe'];
      let best = 0; for (let k = 1; k < 5; k++) if (st[k + 1] > st[best + 1]) best = k;
      ko = {[keys[best]]: 1};
    }
    if (ko) { const l = []; applyBoosts(b, side, mon, ko, {log: l, resolveAbility: () => ''}); if (l.length) log.push(`${abilityName(ab)}: ${l.join('、')}`); }
    return;
  }
  // マジシャン (攻撃側) / わるいてぐせ (接触された側): 持ち物がないとき相手の持ち物を奪う
  //   奪った持ち物は以後の推定から外す (持ち物が入れ替わった扱い)
  const steal = (thief, victim, why) => {
    const thb = buildOf(b, thief.side, thief.mon), thc = condOf(b, thief.side, thief.mon);
    const vb = buildOf(b, victim.side, victim.mon), vc = condOf(b, victim.side, victim.mon);
    const thiefEmpty = thc.itemGone || (thief.side === 'me' && !thb.item);
    const vHas = !vc.itemGone && (victim.side === 'me' ? !!vb.item : true);
    if (!thiefEmpty || !vHas || dex.items[vb.item]?.ms) return;
    vc.itemGone = true; thc.tricked = true; vc.tricked = true;
    log.push(`${why}: ${victim.side === 'me' ? '自分' : '相手'}の${speciesName(vb.species)}の${vb.item ? itemName(vb.item) : '持ち物'}を奪った`);
  };
  if (!onlyAbility && res(b, side, mon) === 'magician' && mv.c !== 'Z') steal({side, mon}, tgt, 'マジシャン');
  const ab = res(b, tgt.side, tgt.mon);
  if (!ab) return;
  const abilityLogStart = log.length;
  const name = `${who}の${abilityName(ab)}`;
  if (ab === 'pickpocket' && contact) steal(tgt, {side, mon}, name);
  const t = mv.t;
  if (ab === 'stamina') boost({def: hits || defaultHits(move, res(b, side, mon))}, name);
  else if (ab === 'weakarmor' && mv.c === 'P') boost({def: -(hits || defaultHits(move, res(b, side, mon))), spe: 2 * (hits || defaultHits(move, res(b, side, mon)))}, name);
  else if (ab === 'justified' && t === 'Dark') boost({atk: 1}, name);
  else if (ab === 'steamengine' && (t === 'Fire' || t === 'Water')) boost({spe: 6}, name);
  else if (ab === 'watercompaction' && t === 'Water') boost({def: 2}, name);
  else if (ab === 'rattled' && ['Bug', 'Ghost', 'Dark'].includes(t)) boost({spe: 1}, name);
  else if (ab === 'thermalexchange' && t === 'Fire') boost({atk: 1}, name);
  else if (ab === 'angerpoint' && crit) boost({atk: 12}, name);
  else if (ab === 'berserk' && before > 50 && tc.hp <= 50) boost({spa: 1}, name);
  else if (ab === 'seedsower' && setTerrain(b, 'Grassy')) log.push(`${name}: グラスフィールドに`);
  else if (ab === 'sandspit' && setWeather(b, 'Sand')) log.push(`${name}: 天候がすなあらしに`);
  else if ((ab === 'gooey' || ab === 'tanglinghair') && contact) { const l = []; applyBoosts(b, side, mon, {spe: -1}, {log: l, fromOpp: true, resolveAbility: res}); if (l.length) log.push(`${name}: ${l.join('、')}`); }
  // 技を吸収する特性: ひらいしん/そうしょく/でんきエンジン は能力が上がる
  else if (ab === 'lightningrod' && t === 'Electric') boost({spa: 1}, name);
  else if (ab === 'motordrive' && t === 'Electric') boost({spe: 1}, name);
  else if (ab === 'sapsipper' && t === 'Grass') boost({atk: 1}, name);
  else if (ab === 'flashfire' && t === 'Fire') { tc.abilityOn = true; log.push(`${name}: ほのお技の威力が上がる`); }
  else if (ab === 'toxicdebris' && mv.c === 'P') { const sd = b.state.sides[side]; if ((sd.tspikes || 0) < 2) { sd.tspikes = (sd.tspikes || 0) + 1; log.push(`${name}: どくびしが撒かれた (${sd.tspikes}層)`); } }
  else if (ab === 'spicyspray') {
    // スパイシースプレー (メガスコヴィラン): 攻撃してきた相手をやけどにする
    const ac = condOf(b, side, mon), aT = typesOf(buildOf(b, side, mon), ac);
    if (ac && !ac.fainted && !ac.status && !aT.includes('Fire')) { ac.status = 'brn'; log.push(`${name}: やけどにした`); }
  }
  else if ((ab === 'mummy' || ab === 'wanderingspirit') && contact && !condOf(b, side, mon).fainted) {
    // ミイラ: 触れた相手の特性をミイラに / さまようたましい: 特性を入れ替える
    const ac = condOf(b, side, mon), mine = res(b, side, mon);
    if (ab === 'mummy') { ac.abilityChanged = 'mummy'; log.push(`${name}: 攻撃した側の特性がミイラになった`); }
    else if (mine) { ac.abilityChanged = 'wanderingspirit'; tc.abilityChanged = mine; log.push(`${name}: 特性を入れ替えた (${abilityName(mine)})`); }
  }
  else if (ab === 'cottondown') { const l = []; applyBoosts(b, side, mon, {spe: -1}, {log: l, fromOpp: true, resolveAbility: res}); if (l.length) log.push(`${name}: ${l.join('、')}`); }
  if (action && log.length > abilityLogStart) action.hitAbility = ab;
}

// ---- 天候・フィールド・壁の持続ターン (5ターン、延長アイテムで8ターン) ----
const EXTENDER = {weather: {Rain: 'damprock', Sun: 'heatrock', Sand: 'smoothrock', Snow: 'icyrock'}, terrain: 'terrainextender', screen: 'lightclay'};
const SCREEN_JA = {reflect: 'リフレクター', lightScreen: 'ひかりのかべ', auroraVeil: 'オーロラベール'};

/**
 * 効果1件の持続情報。key は 'weather' | 'terrain' | '<side>.reflect' 等。
 * {age: 何ターン目か, dur: 確定した持続 (5|8) / 未確定なら null, limit: 終了するターン数, left: あと何ターン, known}
 * 持続が確定するのは「起こしたポケモンの持ち物が判明している」とき (自分の持ち物は常に判明)。
 * 未確定なのは、相手が起こして持ち物が未判明のときと、起こした記録がない (手動で付けた等) ときだけ。
 * その場合はまず5ターンで数え、過ぎたら上限の8ターンで数える。効果がなければ null。
 */
export function effectInfo(b, key, now = turnNumber(b)) {
  const f = b.state.field;
  let active = false, since, by, ext;
  if (key === 'weather') { active = !!f.weather; since = f.since?.weather; by = f.by?.weather; ext = EXTENDER.weather[f.weather]; }
  else if (key === 'terrain') { active = !!f.terrain; since = f.since?.terrain; by = f.by?.terrain; ext = EXTENDER.terrain; }
  else {
    const [side, k] = key.split('.');
    if (!SCREEN_JA[k]) return null; // 対象は壁だけ (おいかぜ等は対象外)
    const sd = b.state.sides[side];
    active = !!sd?.[k]; since = sd?.since?.[k]; by = sd?.by?.[k]; ext = EXTENDER.screen;
  }
  if (!active || since == null) return null;
  const age = now - since + 1;
  let dur = null;
  if (by) {
    const bd = buildOf(b, by.side, by.mon);
    if (bd && (by.side !== 'opp' || bd.item)) dur = bd.item === ext ? 8 : 5;
  }
  const limit = dur ?? (age > 5 ? 8 : 5);
  // 自動終了するのは、確定した持続に達したときか、未確定でも上限の8ターンに達したときだけ
  // (未確定の5ターン目は「終わったか」の確認待ちなので消さない)
  return {age, dur, limit, endAt: dur ?? 8, left: Math.max(0, limit - age + 1), known: dur != null};
}

/** 盤面表示用: あと何ターン続くか {left, known}。対象の効果がなければ null */
export function effectLeft(b, key) {
  const info = effectInfo(b, key);
  return info ? {left: info.left, known: info.known} : null;
}

/**
 * ターン終了時に「終わったか」を聞く候補。
 * 持続が確定している効果は自動で終わるので聞かない。聞くのは未確定のまま5ターン目を迎えたものだけ。
 */
export function expiryCandidates(b) {
  const t = openTurn(b);
  if (!t) return [];
  const out = [];
  const f = b.state.field;
  const who = by => (by ? `${by.side === 'me' ? '自分' : '相手'}の${speciesName(buildOf(b, by.side, by.mon)?.species)}` : '');
  const keys = [['weather', `天候 (${WEATHER_JA[f.weather]})`], ['terrain', TERRAIN_JA[f.terrain]]];
  for (const [key, label] of keys) {
    const info = effectInfo(b, key, t.n);
    if (info && !info.known && info.age === 5) out.push({key, label, n: 5, by: key === 'weather' ? f.by?.weather : f.by?.terrain, byName: who(key === 'weather' ? f.by?.weather : f.by?.terrain)});
  }
  for (const side of ['me', 'opp']) for (const k of Object.keys(SCREEN_JA)) {
    const info = effectInfo(b, `${side}.${k}`, t.n);
    if (info && !info.known && info.age === 5) out.push({key: `${side}.${k}`, label: `${side === 'me' ? '自分' : '相手'}の${SCREEN_JA[k]}`, n: 5, by: b.state.sides[side].by?.[k], byName: who(b.state.sides[side].by?.[k])});
  }
  return out;
}

function applyExpiry(b, x) {
  const log = [];
  const f = b.state.field;
  let by, item, label;
  if (x.key === 'weather') { by = f.by?.weather; item = EXTENDER.weather[f.weather]; label = `天候 (${WEATHER_JA[f.weather] || ''})`; if (x.ended) setWeather(b, ''); }
  else if (x.key === 'terrain') { by = f.by?.terrain; item = EXTENDER.terrain; label = TERRAIN_JA[f.terrain] || 'フィールド'; if (x.ended) setTerrain(b, ''); }
  else {
    const [side, k] = x.key.split('.');
    by = b.state.sides[side].by?.[k]; item = EXTENDER.screen; label = SCREEN_JA[k];
    if (x.ended) setSideFlag(b, side, k, false);
  }
  if (x.ended) { log.push(`${label}が終わった`); return log; }
  // 5ターンで終わらなかった → 起こしたポケモンは延長する持ち物を持っている
  log.push(`${label}が5ターンで終わらなかった`);
  if (by && x.n === 5 && item) {
    const bd = buildOf(b, by.side, by.mon);
    if (by.side === 'opp' && bd && !bd.item) { bd.item = item; log.push(`相手の${speciesName(bd.species)}の持ち物は${itemName(item)}`); }
  }
  return log;
}

/** 場に出たときの設置技のダメージ {pct, hp(自分の実数), parts: ['ステルスロック', ...]} / 受けないなら null */
export function hazardDamage(b, side, mon) {
  const sd = b.state.sides[side];
  const bd = buildOf(b, side, mon), c = condOf(b, side, mon);
  if (!bd || !c || c.fainted) return null;
  const types = typesOf(bd, c) || [];
  const ab = defaultAbilityResolver(b, side, mon);
  const item = activeItem(b, side, mon);
  if (ab === 'magicguard' || item === 'heavydutyboots') return null;
  let frac = 0;
  const fractions = [];
  const parts = [];
  if (sd.sr) {
    let eff = 1;
    for (const ty of types) eff *= {Fire: 2, Ice: 2, Flying: 2, Bug: 2, Fighting: 0.5, Ground: 0.5, Steel: 0.5}[ty] || 1;
    frac += eff / 8; fractions.push(eff / 8); parts.push('ステルスロック');
  }
  if (sd.spikes && grounded({build: {...bd, item}, cond: {...c, abilityChanged: ab}}, {field: b.state.field})) { const f = [0, 1 / 8, 1 / 6, 1 / 4][Math.min(3, sd.spikes)]; frac += f; fractions.push(f); parts.push(`まきびし${sd.spikes}`); }
  if (!frac) return null;
  if (side === 'me') { const max = maxHPOf(b, side, mon); const d = fractions.reduce((sum, f) => sum + Math.max(1, Math.floor(max * f)), 0); return {pct: (d / max) * 100, hp: d, parts}; }
  return {pct: frac * 100, parts};
}

/** 後から判明した通常の特性を、ダメージ・被弾効果・推定にも反映する。
 * 登場時特性は現在の場で発動。過去への二重発動を避ける。
 */
export function confirmAbility(b, {side='opp',mon,ability}, usage) {
  const c = condOf(b,side,mon);
  if (!c || ability && !dex.abilities[ability]) return false;
  const retroAbility = side === 'opp' && !ENTRY_ABILITIES.has(ability) && !c.abilityChanged && !c.transformed;
  const activate = !!ability && !(ENTRY_ABILITIES.has(ability) && defaultAbilityResolver(b,side,mon) === ability);
  addEvent(b,{kind:'ability',side,mon,ability,activate,retroAbility},usage);
  if (retroAbility && canReplay(b)) replay(b,usage);
  return true;
}

/** 技の後で分かった持ち物を記録し、その持ち物で過去のダメージ・推定を再計算する。 */
export function confirmItem(b, {side='opp',mon,item}, usage) {
  if (item && !dex.items[item] || !condOf(b,side,mon)) return false;
  const c=condOf(b,side,mon);
  const retroItem=side==='opp' && !c.tricked && !c.itemGone && !isConsumableItem(item);
  addEvent(b,{kind:'item',side,mon,item,retroItem},usage);
  if (canReplay(b)) replay(b,usage);
  return true;
}

function fixedHitEffects(b, side, mon, tgt, move) {
  const mv=dex.moves[move];
  if(!mv || mv.c==='Z') return [];
  const ability=defaultAbilityResolver(b,side,mon), out=[];
  if(ability==='magicguard') return out;
  if(activeItem(b,side,mon)==='lifeorb' && !(ability==='sheerforce' && mv.sec?.length)) out.push('lifeorb');
  if(makesContact(move,{...buildOf(b,side,mon),item:activeItem(b,side,mon)},condOf(b,side,mon))) {
    if(activeItem(b,tgt.side,tgt.mon)==='rockyhelmet') out.push('helmet');
    if(['roughskin','ironbarbs'].includes(defaultAbilityResolver(b,tgt.side,tgt.mon))) out.push('roughskin');
  }
  return out;
}

// ---- 相手のHP表示 (整数%・切り捨て) からHPの実数値を絞り込む ----
// ゲームの表示は「HP割合の小数点以下切り捨て」。ただし 0% より大きく 1% 未満は 1% と表示される。
export const dispPct = (hp, max) => (hp <= 0 ? 0 : Math.max(1, Math.floor((100 * hp) / max)));
export const dispOf = pct => (pct <= 0 ? 0 : pct < 1 ? 1 : Math.floor(pct + 1e-9));

// 最大HP max のとき、1回の処理で HP がどう変わるか (ダメージは切り捨てで最低1、回復も切り捨てで最低1)
function stepHp(step, h, max) {
  const dmg = n => Math.max(1, Math.floor(n));
  switch (step.k) {
    case 'sand': case 'brn': return h - dmg(max / 16);
    case 'psn': case 'leechseed': case 'solarpower': return h - dmg(max / 8);
    case 'tox': return h - Math.max(1, Math.floor(max / 16)) * (step.n || 1);
    case 'leftovers': case 'grassy': case 'raindish': case 'icebody': return Math.min(max, h + dmg(max / 16));
    case 'poisonheal': return Math.min(max, h + dmg(max / 8));
    case 'blacksludge': return step.poison ? Math.min(max, h + dmg(max / 16)) : h - dmg(max / 8);
    case 'dryskin': return step.rain ? Math.min(max, h + dmg(max / 8)) : h - dmg(max / 8);
    case 'leechheal': return Math.min(max, h + (step.amount || 0));
    case 'hazard': return h - dmg(max * step.frac);
    case 'frac': return h - dmg(max * step.f);
    case 'fixed': return Math.min(max, h + step.amount);
    case 'halfround': return h - Math.round(max / 2);
    default: return h;
  }
}

// 回復込みの表示を、最大HPの各候補で実数のダメージ範囲へ戻す。
// 相手の回復量を仮定した最大HPで決めず、切り捨て・表示幅を含めて逆算する。
function damageBeforeResidual(b, mon, before, {after, steps}) {
  if (!Number.isInteger(after) || !steps?.length || steps.some(s => !s)) return undefined;
  const sid = currentSpecies(b.opp[mon], condOf(b, 'opp', mon));
  return Array.from({length: 33}, (_, sp) => {
    const max = statsOf(sid, [sp, 0, 0, 0, 0, 0], 'Serious')[0];
    const lo = before === 100 ? max : before === 1 ? 1 : Math.ceil(before * max / 100);
    const hi = before === 100 ? max : Math.min(max, Math.ceil((before + 1) * max / 100) - 1);
    let low = Infinity, high = -Infinity;
    for (let hp = 1; hp <= hi; hp++) {
      let result = hp;
      for (const step of steps) result = Math.max(0, stepHp(step, result, max));
      if (dispPct(result, max) === after) { low = Math.min(low, Math.max(0, lo - hp)); high = Math.max(high, hi - hp); }
    }
    return Number.isFinite(low) ? [low, high] : null;
  });
}

/**
 * 表示が d0% → d1% になったこと (間の処理は steps) から、相手のHPの能力ポイントを絞り込む。
 * d0 は表示どおりの整数 (満タンは100 = HPが最大値ちょうど) であること。
 */
export function inferHpFromDisplay(b, oppIdx, d0, d1, steps) {
  const o = b.opp[oppIdx];
  if (!o || !steps.length || !Number.isInteger(d0) || !Number.isInteger(d1)) return '';
  const sid = currentSpecies(o, condOf(b, 'opp', oppIdx));
  const ok = sp => {
    const max = statsOf(sid, [sp, 0, 0, 0, 0, 0], 'Serious')[0];
    // 1% 表示は 0%より大きく2%未満 (1%未満も1%と表示される)
    const lo = d0 === 100 ? max : d0 === 1 ? 1 : Math.max(1, Math.ceil((d0 * max) / 100));
    const hi = d0 === 100 ? max : Math.min(max, Math.ceil(((d0 + 1) * max) / 100) - 1);
    for (let h = lo; h <= hi; h++) {
      if (dispPct(h, max) !== d0) continue;
      let h2 = h;
      for (const st of steps) h2 = Math.max(0, stepHp(st, h2, max));
      if (dispPct(h2, max) === d1) return true;
    }
    return false;
  };
  // どのHPでも説明がつく (情報がない) ときは何もしない
  let n = 0;
  for (let sp = 0; sp <= 32; sp++) if (ok(sp)) n++;
  if (n === 33) return '';
  if (n === 0) return `相手の${speciesName(o.species)}: HPの表示 ${d0}% → ${d1}% に合うHPがありません (入力を確認してください)`;
  return `相手の${speciesName(o.species)}: HPの表示 ${d0}% → ${d1}% から ${applyHpConstraint(o, ok)}`;
}

/**
 * ターン終了時のHP観測 (hpFacts) から、起きなかった回復を割り出す。
 * 選ばれた処理だけで表示の変化を説明できて、たべのこし等の回復を足すと説明できなくなる場合だけ否定する。
 */
function inferResidualDenials(b, t, hpFacts, res, log) {
  for (const h of hpFacts || []) {
    if (!h.steps) continue;
    const mon = h.opp, o = b.opp[mon], c = condOf(b, 'opp', mon);
    if (!o || !c || c.fainted || c.tricked || c.hpUnknown) continue;
    const sid = currentSpecies(o, c);
    const possible = steps => {
      for (let sp = 0; sp <= 32; sp++) {
        if (o.statOk?.hp && o.statOk.hp[sp] !== '1') continue;
        const max = statsOf(sid, [sp, 0, 0, 0, 0, 0], 'Serious')[0];
        const lo = h.d0 === 100 ? max : h.d0 === 1 ? 1 : Math.max(1, Math.ceil(h.d0 * max / 100));
        const hi = h.d0 === 100 ? max : Math.min(max, Math.ceil((h.d0 + 1) * max / 100) - 1);
        for (let hp = lo; hp <= hi; hp++) {
          let h2 = hp;
          for (const st of steps) h2 = Math.max(0, stepHp(st, h2, max));
          if (dispPct(h2, max) === h.d1) return true;
        }
      }
      return false;
    };
    if (!possible(h.steps)) continue; // 選ばれた処理だけでも説明がつかないなら、観測の切り分けに使わない
    const keys = new Set(h.steps.map(s => s.k));
    const healBlocked = (c.healBlock || 0) >= t.n;
    const w = b.state.field.weather;
    if (!o.item && !c.itemGone && !b.state.field.magicRoom && res(b, 'opp', mon) !== 'klutz'
      && !keys.has('leftovers') && h.d0 < 100 && !healBlocked && !possible([...h.steps, {k: 'leftovers'}]))
      denyFact(b, mon, 'item', 'leftovers', t.n, `${t.n}ターン目の終わり: HPが回復しなかった`, log);
    if (!o.ability && !healBlocked && h.d0 < 100) {
      const abs = dex.species[sid]?.ab || [];
      if (w === 'Rain' && abs.includes('raindish') && !keys.has('raindish') && !possible([...h.steps, {k: 'raindish'}]))
        denyFact(b, mon, 'ability', 'raindish', t.n, `${t.n}ターン目の終わり: あめでもHPが回復しなかった`, log);
      if (w === 'Snow' && abs.includes('icebody') && !keys.has('icebody') && !possible([...h.steps, {k: 'icebody'}]))
        denyFact(b, mon, 'ability', 'icebody', t.n, `${t.n}ターン目の終わり: ゆきでもHPが回復しなかった`, log);
    }
  }
}

/**
 * ダメージを受けて倒れず、そのまま場に残った相手は、だっしゅつボタンでもレッドカードでもない。
 * そのターン中にどちらかが交代していたら、持ち物による交代と区別できないので割り出さない。
 */
function inferEjectDenials(b, t, log) {
  if (b.format === 'double') return;
  for (let i = 0; i < t.acts.length; i++) {
    const a = t.acts[i];
    if (a.type !== 'move' || !a.target || a.target.side !== 'opp' || a.eject || a.forceTo != null) continue;
    if (a.flags?.miss || a.flags?.protect || a.flags?.cant || a.moveImmune) continue;
    if (a.hpAfter == null || a.hpAfter <= 0 || a.hpBeforeHit == null || a.hpAfter >= a.hpBeforeHit) continue;
    const mon = a.target.mon, o = b.opp[mon], c = condOf(b, 'opp', mon);
    if (!o || o.item || !c || c.itemGone || c.tricked || c.fainted) continue;
    // ちからずく + 追加効果のある技では、どちらも発動しない
    if (defaultAbilityResolver(b, a.side, a.mon) === 'sheerforce' && dex.moves[a.move]?.sec?.length) continue;
    const later = t.acts.slice(i + 1);
    const switchedOut = (side, m) => later.some(x => x.side === side && x.mon === m && (x.type === 'switch' || (x.type === 'event' && x.kind === 'send')));
    // だっしゅつボタン: 持っている側に交代先が残っていて、そのターン場に残った
    if (!switchedOut('opp', mon) && b.pick.opp.some(j => j !== mon && !condOf(b, 'opp', j)?.fainted))
      denyFact(b, mon, 'item', 'ejectbutton', t.n, `${t.n}ターン目: 攻撃を受けても交代しなかった`, log);
    // レッドカード: 攻撃した側に交代先が残っていて、そのターン交代させられなかった (交代技は元々交代するので区別しない)
    const attackerDown = later.some(x => x.target?.side === a.side && x.target?.mon === a.mon && x.hpAfter === 0);
    if (!PIVOT_MOVES.has(a.move) && !attackerDown && !switchedOut(a.side, a.mon) && (b.pick[a.side] || []).some(j => j !== a.mon && !condOf(b, a.side, j)?.fainted))
      denyFact(b, mon, 'item', 'redcard', t.n, `${t.n}ターン目: 攻撃した相手が交代させられなかった`, log);
  }
}

// 処理の種類 → HP計算の手順 (盤面の状態から必要な値を添える)
function stepOf(b, side, mon, key) {
  const bd = buildOf(b, side, mon), c = condOf(b, side, mon);
  const types = typesOf(bd, c) || [];
  const st = {k: key};
  if (key === 'tox') st.n = Math.min(15, c.toxicCounter || 1);
  if (key === 'blacksludge') st.poison = types.includes('Poison');
  if (key === 'dryskin') st.rain = b.state.field.weather === 'Rain';
  if (key === 'saltcure') return {k: 'frac', f: types.some(x => x === 'Water' || x === 'Steel') ? 1 / 8 : 1 / 16};
  if (key === 'bind') return {k: 'frac', f: c.bound?.band ? 1 / 6 : 1 / 8};
  if (key === 'aquaring' || key === 'ingrain' || key === 'wish' || STATUS_RESIDUAL.has(key)) return null; // 表示からの最大HPの推定には使わない
  if (key === 'leechheal') {
    const fs = other(side), fm = b.state.sides[fs].active.find(i => i != null && condOf(b, fs, i)?.seeded);
    if (fs === 'me' && fm != null) st.amount = Math.max(1, Math.floor(maxHPOf(b, 'me', fm) / 8));
    else return null; // 吸い取った量が分からない
  }
  return st;
}

// ---- 攻撃した側のHPの変化 ----
// 反動 (与えたダメージ × 割合 の四捨五入、最低1) / 吸収 (与えたダメージ × 割合 の四捨五入)
const LEGACY_RECOIL = {bravebird: [33, 100], doubleedge: [33, 100], flareblitz: [33, 100], headsmash: [1, 2], lightofruin: [1, 2], volttackle: [33, 100], wavecrash: [33, 100], wildcharge: [1, 4], woodhammer: [33, 100], takedown: [1, 4], submission: [1, 4], headcharge: [1, 4]};
export const HALF_RECOIL = new Set(['steelbeam', 'mindblown', 'chloroblast']);
const LEGACY_DRAIN = {bitterblade: [1, 2], drainpunch: [1, 2], drainingkiss: [3, 4], gigadrain: [1, 2], hornleech: [1, 2], leechlife: [1, 2], matchagotcha: [1, 2], paraboliccharge: [1, 2]};
export const RECOIL = {...LEGACY_RECOIL, ...Object.fromEntries(Object.entries(moveEffects).filter(([, m]) => m.recoil).map(([id, m]) => [id, m.recoil]))};
export const DRAIN = {...LEGACY_DRAIN, ...Object.fromEntries(Object.entries(moveEffects).filter(([, m]) => m.drain).map(([id, m]) => [id, m.drain]))};
export const SELF_FX_JA = {lifeorb: 'いのちのたまの反動', recoil: '反動ダメージ', drain: '吸収で回復', ooze: 'ヘドロえきでダメージ', helmet: 'ゴツゴツメット', roughskin: 'さめはだ・てつのトゲ', shellbell: 'かいがらのすず', aftermath: 'ゆうばく', innards: 'とびだすなかみ'};

function attackerHpEffects(b, {side, mon, tgt, move, fx, hpAfter, tgtBefore, a}, log) {
  const ab = condOf(b, side, mon), abd = buildOf(b, side, mon);
  const tb = buildOf(b, tgt.side, tgt.mon), tc = condOf(b, tgt.side, tgt.mon);
  // 判明したこと
  if (side === 'opp' && fx.includes('lifeorb') && !abd.item) abd.item = 'lifeorb';
  if (tgt.side === 'opp' && fx.includes('helmet') && !tb.item) tb.item = 'rockyhelmet';
  if (side === 'opp' && fx.includes('shellbell') && !abd.item) abd.item = 'shellbell';
  if (tgt.side === 'opp' && fx.includes('roughskin') && !tb.ability) { const s0 = dex.species[tb.species]?.ab || []; tb.ability = s0.includes('roughskin') ? 'roughskin' : s0.includes('ironbarbs') ? 'ironbarbs' : tb.ability; }
  // 与えたダメージの実数 (受けたのが自分なら正確に分かる)
  //  (受けたのが相手なら、相手の最大HPの見込みで概算する)
  const dealtReal = tgtBefore != null ? Math.max(0, Math.round(((tgtBefore - (a.hitHpAfter ?? tc.hp)) / 100) * maxHPOf(b, tgt.side, tgt.mon))) : null;
  const steps = [];
  // かいふくふうじ中は 吸収・かいがらのすず で回復しない (ヘドロえきのダメージは受ける)
  if ((ab.healBlock || 0) >= (openTurn(b)?.n ?? turnNumber(b))) fx = fx.filter(k => k !== 'drain' && k !== 'shellbell');
  if (defaultAbilityResolver(b, side, mon) === 'magicguard') fx = fx.filter(k => k !== 'ooze');
  // おおきなねっこ: 吸収量1.3倍
  const root = activeItem(b, side, mon) === 'bigroot' ? 5324 / 4096 : 1;
  if (fx.includes('drain') && DRAIN[move]) steps.push(dealtReal != null ? {k: 'fixed', amount: Math.round(((dealtReal * DRAIN[move][0]) / DRAIN[move][1]) * root)} : null);
  // ヘドロえき: 吸収するはずの分だけダメージ
  if (fx.includes('ooze') && DRAIN[move]) steps.push(dealtReal != null ? {k: 'fixed', amount: -Math.max(1, Math.round((dealtReal * DRAIN[move][0]) / DRAIN[move][1] * root))} : null);
  // かいがらのすず: 与えたダメージの1/8回復
  if (fx.includes('shellbell')) steps.push(dealtReal != null ? {k: 'fixed', amount: Math.max(1, Math.floor(dealtReal / 8))} : null);
  // ゆうばく: 接触技で倒すと最大HPの1/4 / とびだすなかみ: 倒した相手の残りHPぶん
  if (fx.includes('aftermath')) steps.push({k: 'frac', f: 1 / 4});
  if (fx.includes('innards')) steps.push(dealtReal != null ? {k: 'fixed', amount: -Math.max(1, dealtReal)} : null);
  if (fx.includes('helmet')) steps.push({k: 'frac', f: 1 / 6});
  if (fx.includes('roughskin')) steps.push({k: 'frac', f: 1 / 8});
  if (fx.includes('recoil')) steps.push(HALF_RECOIL.has(move) ? {k: 'halfround'} : RECOIL[move] && dealtReal != null ? {k: 'fixed', amount: -Math.max(1, Math.round((dealtReal * RECOIL[move][0]) / RECOIL[move][1]))} : null);
  if (fx.includes('lifeorb')) steps.push({k: 'frac', f: 1 / 10});
  const before = ab.hp;
  if (hpAfter != null) {
    setHP(b, side, mon, hpAfter);
    delete condOf(b, side, mon).hpUnknown;
  } else {
    // ダメージ依存の変化は観測値で記録する。未入力なら以前のHPを保ち、未確認にする。
    const variable = fx.some(k => ['drain', 'ooze', 'shellbell', 'innards'].includes(k) || (k === 'recoil' && !HALF_RECOIL.has(move)));
    if (variable) {
      unknownHP(b, side, mon, log);
      a.selfFx = fx;
      return;
    }
    const max = maxHPOf(b, side, mon);
    let h = Math.round((before / 100) * max);
    for (const st of steps) if (st) h = Math.max(0, stepHp(st, h, max));
    setHP(b, side, mon, (h / max) * 100);
    if (side === 'opp' && ab.hp !== before) ab.hpUnknown = true;
  }
  a.selfFx = fx;
  log.push(`${side === 'me' ? '自分' : '相手'}の${speciesName(abd.species)}: ${fx.map(k => SELF_FX_JA[k]).join('・')}`);
}

/** 技の残りPP (記録した使用回数から) */
export function ppLeft(b, side, mon, move) {
  const max = dex.moves[move]?.pp;
  if (!max) return null;
  let used = 0;
  for (const t of b.turns) for (const a of t.acts) if (a.type === 'move' && a.side === side && a.mon === mon && a.move === move && !a.flags?.cant) used += a.pp || 1;
  return {left: Math.max(0, max - used), max};
}

/** このターン、その側は行動済みか (行動した・倒された・倒れて交代で出てきた) */
export function sideDone(b, side) {
  const t = openTurn(b);
  if (!t) return false;
  if (t.acts.some(a => a.type !== 'event' && a.side === side)) return true;
  // 行動のあとに倒れて出てきた (ターン途中の交代) なら、このターンはもう動かない
  const firstAct = t.acts.findIndex(a => a.type !== 'event');
  if (firstAct >= 0 && t.acts.some((a, i) => i > firstAct && a.type === 'event' && a.kind === 'send' && a.side === side)) return true;
  // ドラゴンテール等で引きずり出された・だっしゅつボタン等で出てきたポケモンは、このターンは動かない
  if (t.acts.some(a => (a.forceTo != null && a.side !== side) || a.eject?.side === side)) return true;
  const act = b.state.sides[side].active.filter(i => i != null);
  return !act.length || act.every(i => condOf(b, side, i)?.fainted);
}
