// 対戦の盤面 (入力もここで完結する)
//   自分の枠 / 中央の操作カラム (ターン数・天候・フィールド・ターン終了) / 相手の枠。
//   枠の中: 名前・持ち物・特性・HP・ステータス/技・ダメ計/傾向のタブ・場の状態、右上に交代。
//   技を押す → 残りHPを入力して記録。見逃したHPは不明のまま記録できる。
//   先に記録したほうが先に動いた扱い。両方が動いたら中央カラムのターン終了。
//   分かっていること (自分の持ち物・特性、判明した相手の持ち物・特性) は聞き直さずに自動で反映する。
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'preact/hooks';
import {dex, speciesName, itemName, abilityName, moveName, statsOf, STAT_JA, STAT_KEYS} from '../engine/dex.js';
import {WEATHERS, TERRAINS, STATUSES, BOOST_KEYS, currentSpecies, currentAbility, typesOf, disguiseIntact, defaultHits} from '../engine/calc.js';
import {condOf, buildOf, other, turnNumber, PIVOT_MOVES, faintedCount, pickCount, defaultAbilityResolver} from '../engine/battle.js';
import {attackTable} from '../engine/board.js';
import {damageRange} from '../engine/damage-range.js';
import {worstCaseWarnings} from '../engine/worst-case.js';
import {ENTRY_ABILITIES, HIT_ABILITIES, hitAbilityAction, confirmAbility, confirmItem, revealIllusion, addAct, addEvent, openTurn, residualCandidates, expiryCandidates, effectLeft, finishTurn, undoPlan, undoLast, correctActHP, canReplay, dispOf, ppLeft, sideDone, FORCE_MOVES, EJECT_JA, RECOIL, HALF_RECOIL, DRAIN} from '../engine/flow.js';
import {speedOutlook} from '../engine/assume.js';
import {inferenceChips} from '../engine/estimate.js';
import {panelTendency} from '../engine/tendency.js';
import {knownFacts} from '../engine/infer-negative.js';
import {finalSpeed} from '../engine/calc.js';
import {Picker, Sheet, Seg, Toggle, TypeChip, Sprite, Confirm, cx, rate} from './common.jsx';
import {OppStatTable} from './arena.jsx';
import {BoostRow} from './boostrow.jsx';
import {HPInput} from './hp-input.jsx';
import {StepRange} from './step-range.jsx';
import {LateStatusInput} from './status-input.jsx';
import {MegaButtons, EditSheet, EventForm, STATUS_MOVE, STATUS_OPTS, consumable} from './turn.jsx';

const SIDE_JA = {me: '自分', opp: '相手'};
const FLAGS = [['reflect', 'リフレクター'], ['lightScreen', 'ひかりのかべ'], ['auroraVeil', 'オーロラベール'], ['tailwind', 'おいかぜ'], ['sr', 'ステルスロック'], ['stickyWeb', 'ねばねばネット']];
const ST_JA = Object.fromEntries(STATUSES);
const living = (b, side) => b.state.sides[side].active.filter(i => i != null && !condOf(b, side, i)?.fainted);
const maxHPOf = (b, mon) => { const bd = b.my[mon]; return statsOf(currentSpecies(bd, condOf(b, 'me', mon)), bd.sp, bd.nature)[0]; };
const nameOf = (b, side, i) => speciesName(currentSpecies(buildOf(b, side, i), condOf(b, side, i)));
// 交代先の候補: 自分は選出した3体 (未選出なら全員)、相手は6体
const benchOf = (b, side) => {
  const sd = b.state.sides[side];
  const list = side === 'me' ? b.my : b.opp;
  const n = pickCount(b.format);
  return list.map((_, i) => i).filter(i => !sd.active.includes(i) && (side === 'opp' || !b.pick.me.length || b.pick.me.includes(i) || b.pick.me.length < n));
};

/** ダメージの予想: 表示は最小 (相手が受ける側なら耐久全振り、攻める側なら最小側の配分) と
 * 最大 (耐久無振り / 最大側の配分) の2つだけ。base は全体範囲で、行としては出さない
 * (古い下書きの scen:'base' の受け皿として計算だけは残す)。 */
function predictAll(ctx, side, mon, tgt, move, crit) {
  if (!tgt || !dex.moves[move]) return null;
  const range = damageRange(ctx, side, mon, tgt.mon, move, {crit});
  return {base: range, min: range?.lowResult || range, max: range?.highResult || range};
}

// 攻撃した側のHPの変化で、確実に起きるもの (分かっている持ち物・特性・技の効果)
function sureSelfFx(battle, side, mon, tgt, move, tgtHpAfter) {
  const m = dex.moves[move];
  if (!m || m.c === 'Z' || !tgt || tgt.side === side) return [];
  const out = [];
  const ab = buildOf(battle, side, mon), ac = condOf(battle, side, mon);
  const tb = buildOf(battle, tgt.side, tgt.mon), tc = condOf(battle, tgt.side, tgt.mon);
  // 特性は「分かっているもの」だけ使う (相手の未判明の特性は推測しない)
  const known = (s0, bd, c) => (s0 === 'me' || bd.ability || dex.species[currentSpecies(bd, c)]?.mega ? currentAbility(bd, c) : '');
  const aab = known(side, ab, ac), tab = known(tgt.side, tb, tc);
  const guard = aab === 'magicguard';
  const sheer = aab === 'sheerforce' && (m.sec?.length || 0) > 0;
  if (!ac.itemGone && ab.item === 'lifeorb' && !guard && !sheer) out.push('lifeorb');
  if (HALF_RECOIL.has(move) ? !guard : RECOIL[move] && !guard && aab !== 'rockhead') out.push('recoil');
  if (DRAIN[move]) out.push(tab === 'liquidooze' ? 'ooze' : 'drain');
  if (!ac.itemGone && ab.item === 'shellbell' && !sheer) out.push('shellbell');
  if (m.fl?.includes('contact') && aab !== 'longreach') {
    if (!tc.itemGone && tb.item === 'rockyhelmet' && !guard) out.push('helmet');
    if ((tab === 'roughskin' || tab === 'ironbarbs') && !guard) out.push('roughskin');
    if (tab === 'aftermath' && tgtHpAfter != null && tgtHpAfter <= 0 && !guard) out.push('aftermath');
  }
  if (tab === 'innardsout' && tgtHpAfter != null && tgtHpAfter <= 0 && !guard) out.push('innards');
  return out;
}

// 場に出たポケモンの設置技のダメージを自動で反映 (計算どおり)
function autoHazards(b, usage) {
  for (const side of ['me', 'opp']) for (const i of b.state.sides[side].active) {
    const c = i != null ? condOf(b, side, i) : null;
    if (c?.hazard && !c.fainted) addEvent(b, {kind: 'hazard', side, mon: i}, usage);
  }
}

// 保存しておいた下書きを、いまの盤面に対して復元してよいか。
// 同じターンで、取り消し等で盤面の前提が変わっておらず、行動する側と対象がまだ場にいる場合だけ。
function draftRestorable(battle, d) {
  if (!d || d.v !== 1 || !d.act) return false;
  if (d.turn !== turnNumber(battle)) return false;
  if ((d.undoRevision || 0) !== (battle.undoRevision || 0)) return false;
  const a = d.act, sd = battle.state.sides[a.side];
  if (!sd) return false;
  const team = a.side === 'me' ? battle.my : battle.opp;
  if (a.kind === 'send') return Number.isInteger(a.to) && !!team[a.to] && !condOf(battle, a.side, a.to)?.fainted;
  if (!sd.active.includes(a.mon)) return false;
  const c = condOf(battle, a.side, a.mon);
  if (!c || c.fainted) return false;
  if (a.kind === 'move') {
    if (!dex.moves[a.move]) return false;
    if (a.tgt && !battle.state.sides[a.tgt.side]?.active.includes(a.tgt.mon)) return false;
  }
  if (a.kind === 'switch' && a.to != null && (!team[a.to] || condOf(battle, a.side, a.to)?.fainted)) return false;
  return true;
}

export function PlayBoard({battle, ctx, mut, usage, toast, setSheet, store, center}) {
  // いま入力中の行動 (1つだけ)
  const [act, setAct] = useState(null);
  // 控えのプレビュー ({side, mon, slot, to})。アイコンを押すとその側のパネルの表示が
  // 控えのポケモンに切り替わるが、対戦データは変えない。「交代確定」を押して初めて記録される。
  const [preview, setPreview] = useState(null);
  // メガシンカの確認中 ({'me0': 'garchompmega'})。数値だけメガの姿で見せ、行動を記録するときに一緒に記録する
  const [megaPrev, setMegaPrev] = useState({});
  const turn = turnNumber(battle);
  useLayoutEffect(() => { setAct(null); setMegaPrev({}); setPreview(null); }, [turn, battle.undoRevision]);
  // プレビュー中のポケモンが場に出た・倒れたらプレビューは意味を失うので閉じる
  useEffect(() => {
    if (!preview) return;
    const c = condOf(battle, preview.side, preview.to);
    if (!c || c.fainted || battle.state.sides[preview.side].active.includes(preview.to)) setPreview(null);
  }, [battle, preview]);
  // 入力途中の下書きを端末内に残す (再読み込みや画面を離れても復元できるように)。
  // 対戦データ本体とは別に、対戦IDをキーにして store 側の別領域へ保存する。
  const actRef = useRef(null);
  actRef.current = act;
  const draftLoaded = useRef(false);
  useEffect(() => {
    draftLoaded.current = false;
    if (!store) { draftLoaded.current = true; return; }
    let alive = true;
    (async () => {
      const d = await store.loadDraft(battle.id);
      if (!alive) return;
      draftLoaded.current = true;
      if (!d) return;
      // 読み込みが終わる前にユーザーが入力を始めていたら、そちらを優先する
      if (draftRestorable(battle, d) && actRef.current == null) {
        setAct(d.act);
        if (d.megaPrev) setMegaPrev(d.megaPrev);
        toast('入力途中の下書きを復元しました');
      } else if (!draftRestorable(battle, d)) {
        store.deleteDraft(battle.id); // 前提が変わった下書きは捨てる
      }
    })();
    return () => { alive = false; };
  }, [battle.id]);
  useEffect(() => {
    if (!store || !draftLoaded.current) return;
    if (act) store.saveDraft(battle.id, {v: 1, turn, undoRevision: battle.undoRevision || 0, act, megaPrev, savedAt: Date.now()});
    else store.deleteDraft(battle.id); // 記録し終えた・取り消した・ターンを飛ばした場合は下書きを消す
  }, [act, megaPrev, battle.id]);
  const prevKeys = Object.keys(megaPrev).filter(k => megaPrev[k]);
  const vctx = useMemo(() => {
    if (!prevKeys.length) return ctx;
    const cond = (s, i) => { const c = ctx.cond(s, i); const fm = megaPrev[`${s}${i}`]; return fm && c && !c.fainted ? {...c, forme: fm} : c; };
    const v = {...ctx, cond};
    v.ability = (s, i) => { const bd = v.build(s, i); return bd ? currentAbility(bd, cond(s, i)) : ''; };
    return v;
  }, [ctx, JSON.stringify(megaPrev)]);
  // 盤面が変わって (メガシンカ済み・交代・ひんし) 確認の意味がなくなったら消す
  useEffect(() => {
    const stale = prevKeys.filter(k => { const side = k.startsWith('opp') ? 'opp' : 'me'; const i = Number(k.slice(side.length)); const c = condOf(battle, side, i); return !c || c.fainted || dex.species[c.forme]?.mega || battle.state.sides[side].megaUsed || !battle.state.sides[side].active.includes(i); });
    if (stale.length) setMegaPrev(m => { const n = {...m}; for (const k of stale) delete n[k]; return n; });
  }, [battle]);
  const commit = (fn, okMsg) => {
    let log = [];
    const mk = act && act.kind === 'move' ? `${act.side}${act.mon}` : null;
    const fm = mk ? megaPrev[mk] : null;
    mut(b => { log = fn(b, fm) || []; autoHazards(b, usage); });
    if (mk && fm) setMegaPrev(m => ({...m, [mk]: null}));
    setAct(null);
    const last = log.filter(Boolean).slice(-1)[0];
    toast(last || okMsg || '記録しました');
  };
  // 技を選んでいるときのダメージ予想 (受ける側のHPバーと技入力の両方で使う)。
  // 予想の対象は「盤面に表示されている受ける側」: その側が控えをプレビュー中なら
  // プレビュー中のポケモン、そうでなければ記録対象 (act.tgt)。記録対象自体は変えない。
  const effTgt = useMemo(() => {
    if (!act?.tgt) return null;
    if (preview && preview.side === act.tgt.side && preview.to !== act.tgt.mon && !condOf(battle, preview.side, preview.to)?.fainted)
      return {side: act.tgt.side, mon: preview.to};
    return act.tgt;
  }, [act?.tgt, preview, battle]);
  const preds = useMemo(() => {
    if (act?.kind !== 'move' || !effTgt || dex.moves[act.move]?.c === 'Z') return null;
    return predictAll(vctx, act.side, act.mon, effTgt, act.move, act.crit);
  }, [vctx, act?.kind, act?.side, act?.mon, act?.move, act?.crit, effTgt?.side, effTgt?.mon]);
  // 表示するシナリオは最小/最大の2つだけ (古い下書きの 'base' は最小に寄せる)
  const pred = preds ? (act.scen === 'max' ? preds.max : preds.min) : null;
  // 傾向タブ用: 過去の対戦 (現在の対戦は除く)。対戦の保存で store の版が進んだときだけ取り直す
  const storeVersion = store?.version;
  const pastBattles = useMemo(() => (store ? store.battles().filter(b => b.id !== battle.id) : []), [store, storeVersion, battle.id]);
  const p = {battle, ctx: vctx, mut, usage, toast, act, setAct, commit, setSheet, pred, preds, preview, setPreview, megaPrev, setMegaPrev, pastBattles};
  const sideMons = side => {
    const a = battle.state.sides[side].active;
    return a.length ? a.map((i, slot) => ({i, slot})) : [{i: null, slot: 0}];
  };
  return (
    <div class="play">
      <div class="play-side me">{sideMons('me').map(({i, slot}) => <Panel key={`me${slot}`} side="me" mon={i} slot={slot} {...p} />)}</div>
      {center ? <div class="play-center">{center}</div> : null}
      <div class="play-side opp">{sideMons('opp').map(({i, slot}) => <Panel key={`opp${slot}`} side="opp" mon={i} slot={slot} {...p} />)}</div>
    </div>
  );
}

export function FieldBar({battle, mut, usage}) {
  const f = battle.state.field;
  const W = Object.fromEntries(WEATHERS), T = Object.fromEntries(TERRAINS);
  const now = turnNumber(battle);
  // 残りターン (持続が未確定のものは延長の可能性を ? で示す)
  const left = k => {
    const e = effectLeft(battle, k);
    return e ? <small class="field-left" title={e.known ? undefined : '起こしたポケモンの持ち物が未判明のため、延長の可能性があります'}>あと{e.left}ターン{e.known ? '' : '?'}</small> : null;
  };
  // 延長できない固定5ターンのもの (トリックルーム・じゅうりょく)
  const fixedLeft = k => (f[k] && f.since?.[k] != null ? <small class="field-left">あと{Math.max(1, 5 - (now - f.since[k]))}ターン</small> : null);
  const change = (key, value) => {
    if (f[key] !== value) mut?.(b => addEvent(b, {kind:'field',side:'me',key,value}, usage));
  };
  // ラベルは小さく、値が主役。なしのときは全体を弱くする
  const editor = (key, label, icon, value) => (
    <div class={cx('field-editor', f[key] && 'on')}>
      <label class={`field-${key} field-select`}>
        <span class="field-label">{label}</span>
        <span class="field-value">{icon && <span aria-hidden="true">{icon} </span>}{value}</span>
        {left(key)}
        <span class="field-caret" aria-hidden="true">▾</span>
        <select aria-label={`${label}を変更`} value={f[key] || ''} disabled={!mut} onChange={e => change(key, e.currentTarget.value)}>
          {(key === 'weather' ? WEATHERS : TERRAINS).map(([id, l]) => <option value={id}>{key === 'terrain' && id ? `${l}フィールド` : l}</option>)}
        </select>
      </label>
      {mut && f[key] && <button class="field-clear" aria-label={`${label}を解除`} onClick={() => change(key, '')}>×</button>}
    </div>
  );
  return (
    <div class="pl-field">
      <span class="tag strong">{now}ターン目</span>
      {editor('weather', '天候', ({Rain:'☔', Sun:'☀', Sand:'◌', Snow:'❄'})[f.weather], W[f.weather || ''])}
      {editor('terrain', 'フィールド', ({Grassy:'🌿', Electric:'⚡', Psychic:'🔮', Misty:'☁'})[f.terrain], f.terrain ? T[f.terrain] : 'なし')}
      {f.trickRoom && <span class="tag accent">トリックルーム{fixedLeft('trickRoom')}</span>}
      {f.gravity && <span class="tag accent">じゅうりょく{fixedLeft('gravity')}</span>}
      {f.magicRoom && <span class="tag accent">マジックルーム</span>}
      {f.wonderRoom && <span class="tag accent">ワンダールーム</span>}
    </div>
  );
}

// ---- 1体ぶんの枠 ----
function Panel({side, mon, slot, battle, ctx, mut, usage, toast, act, setAct, commit, setSheet, pred, preds, preview, setPreview, megaPrev, setMegaPrev, pastBattles}) {
  const actionRef = useRef(null);
  useLayoutEffect(() => {
    if(act?.kind === 'move' && act.side === side && act.mon === mon && actionRef.current) actionRef.current.scrollTop = 0;
  }, [act?.move,act?.side,act?.mon,act?.tgt?.side,act?.tgt?.mon]);
  const sd = battle.state.sides[side];
  const bench = benchOf(battle, side);
  const live = bench.filter(i => !condOf(battle, side, i)?.fainted);
  const empty = mon == null;
  const fainted = !empty && condOf(battle, side, mon)?.fainted;
  // 倒れたあとの交代は「次のターンのはじめ」に出す (ターン終了時のすなあらし・たべのこし等は出てきたポケモンには入らない)
  const t = openTurn(battle);
  const midTurn = !!t && t.acts.some(a => a.type !== 'event');
  const waitEnd = fainted && midTurn && live.length > 0;
  const needSend = (empty || (fainted && !midTurn)) && live.length > 0;
  const done = sideDone(battle, side);
  const mine = act && act.side === side && (act.mon === mon || act.kind === 'send');
  const swapMode = (mine && (act.kind === 'switch' || act.kind === 'send')) || needSend;
  // このパネルが控えをプレビュー中か (プレビューはこのパネルの表示だけを切り替える)
  const pv = preview && preview.side === side && preview.slot === slot ? preview : null;
  // 控えアイコンのタップは「プレビューを開く」に統一する。交代・送り出しの記録は
  // プレビュー内の「交代確定」「場に出す」を押したときだけ起きる。
  // 例外は入力中の行動への交代先指定 (交代技の行き先・強制交代の出てくる先) で、
  // これは行動の一部なのでアイコンがそのまま選択肢になる。
  const pickBench = i => {
    if (condOf(battle, side, i)?.fainted) return;
    if (mine && act.kind === 'move' && PIVOT_MOVES.has(act.move)) { setAct({...act, to: act.to === i ? null : i}); return; }
    if (act?.kind === 'move' && act.side !== side && FORCE_MOVES.has(act.move) && act.tgt?.side === side) { setAct({...act, forceTo: act.forceTo === i ? null : i}); return; }
    if (act?.kind === 'move' && act.side === side) return; // 自分の技の入力中は自分の控えを開かない (交代技は上で処理)
    setPreview({side, mon, slot, to: i});
  };
  // プレビューの確定ボタンで実際に記録できるか: 送り出し待ちなら「場に出す」、
  // 交代できる状態 (未行動・場のポケモンが健在・他方の入力中でない) なら「交代確定」。
  // それ以外 (相手の技の入力中など) は見るだけのプレビューで、予測の対象だけが切り替わる。
  const pvPrimary = !pv || !mut ? null
    : needSend ? 'send'
    : (!fainted && !done && (!act || (act.side === side && act.kind === 'switch'))) ? 'switch' : null;
  const confirmPreview = () => {
    if (!pv || !pvPrimary) return;
    if (pvPrimary === 'send') commit(b => addEvent(b, {kind: 'send', side, to: pv.to}, usage));
    else commit(b => addAct(b, {side, mon, type: 'switch', to: pv.to, sameTurn: true}, usage));
    setPreview(null);
  };
  const targeted = act && act.kind === 'move' && act.tgt && act.tgt.side === side && act.tgt.mon === mon ? {...act, r: pred} : null;
  const benchControls = (
    <div class="pl-bench">
          <button class={cx('pl-swap', (swapMode || (mine && act.kind === 'switch')) && 'on')} disabled={empty || fainted || (done && !needSend)}
            title="交代" onClick={() => (mine && act.kind === 'switch' ? setAct(null) : setAct({side, mon, kind: 'switch', to: null}))}>⇄</button>
          {bench.map(i => {
            const c = condOf(battle, side, i);
            const sel = (mine && act.to === i) || pv?.to === i || (act?.kind === 'move' && act.forceTo === i && act.tgt?.side === side);
            const can = !c?.fainted && (swapMode || (mine && act.kind === 'move' && PIVOT_MOVES.has(act.move)) || (act?.kind === 'move' && act.side !== side && FORCE_MOVES.has(act.move) && act.tgt?.side === side));
            return (
              <button class={cx('pl-bmon', c?.fainted && 'out', sel && 'on', can && 'can', side === 'opp' && !battle.pick.opp.includes(i) && 'unseen')} onClick={() => !c?.fainted && pickBench(i)} title={nameOf(battle, side, i)}>
                <Sprite id={c?.forme || buildOf(battle, side, i).species} size={28} />
                <i class="pl-bhp" style={{width: `${c?.fainted ? 0 : c?.hp ?? 100}%`}} />
              </button>
            );
          })}
        </div>
  );
  const actionArea = extra => <ActionArea {...extra} side={side} mon={mon} slot={slot} battle={battle} ctx={ctx} mut={mut} toast={toast} usage={usage} act={mine ? act : null} setAct={setAct} commit={commit} needSend={needSend} waitEnd={waitEnd} done={done} preds={preds} preview={preview} />;
  // 傾向タブの対面: 相手側で場にいる先頭のポケモンの種族
  const foeSpecies = (() => {
    const fs = other(side);
    for (const i of battle.state.sides[fs].active) if (i != null && !condOf(battle, fs, i)?.fainted) return buildOf(battle, fs, i)?.species || null;
    return null;
  })();
  return (
    <section class={cx('pl', side, fainted && 'fainted', mine && 'acting')}>
      <div class="pl-main">
        {pv ? <PreviewView side={side} to={pv.to} battle={battle} ctx={ctx} mut={mut} usage={usage} setSheet={setSheet}
            benchControls={benchControls} pastBattles={pastBattles} foeSpecies={foeSpecies}
            primary={pvPrimary} onConfirm={confirmPreview} onBack={() => setPreview(null)}
            pred={act?.kind === 'move' && act.tgt?.side === side ? pred : null} />
          : empty ? <><div class="pl-head"><span class="pl-empty">{needSend ? (side === 'me' ? '先発を選択' : '相手の先発を選択') : '場にいません'}</span>{benchControls}</div>{actionArea()}</>
          : <MonView side={side} mon={mon} battle={battle} ctx={ctx} mut={mut} usage={usage} toast={toast} act={act} setAct={setAct} targeted={targeted} done={done} setSheet={setSheet} preds={preds}
            benchControls={benchControls} actionArea={actionArea} actionRef={actionRef} pastBattles={pastBattles} foeSpecies={foeSpecies}
            megaPrev={megaPrev[`${side}${mon}`] || null} setMegaPrev={fm => setMegaPrev(m => ({...m, [`${side}${mon}`]: fm}))} />}
      </div>
    </section>
  );
}

// 控えのプレビュー: アイコンを押すとパネルの表示がそのポケモンに切り替わるが、対戦データは変えない。
// 「交代確定」「場に出す」を押したときだけ親 (Panel) が記録する。表示の並びは場のポケモンにそろえる
// (名前・持ち物・特性・HPバー・ステータス/技・ダメ計/傾向のタブ)。HPバーには、相手の技の入力中なら
// そのポケモンへの予測の帯も重なる。
function PreviewView({side, to, battle, ctx, mut, usage, setSheet, benchControls, pastBattles, foeSpecies, primary, onConfirm, onBack, pred}) {
  const build = ctx.build(side, to);
  const raw = condOf(battle, side, to) || {hp: 100, boosts: {}};
  const sid = currentSpecies(build, raw);
  const s = dex.species[sid];
  const opp = side === 'opp' ? battle.opp[to] : null;
  const view = side === 'opp' ? ctx.views[to] : null;
  const [sec, setSec] = useState('stats');
  const myMax = side === 'me' ? maxHPOf(battle, to) : null;
  const moves = side === 'me' ? (build.moves || []) : (opp.moves || []);
  return (
    <>
      <div class="pl-head"><div class="pl-title">
        <span class="pl-owner">{SIDE_JA[side]}</span><Sprite id={sid} size={32} />
        <button class="pl-name" onClick={() => setSheet({side, idx: to})}>{s.j}</button>
        {raw.transformed && <span class="tag accent">へんしん中</span>}
      </div>{benchControls}<div class="pl-form-controls">
        <span class="types">{typesOf(build, raw).map(t => <TypeChip type={t} small />)}</span>
      </div></div>
      <div class="pl-preview" role="status">
        <div class="pl-preview-head"><b>プレビュー中</b><span>{s.j}（まだ場に出ていません）</span></div>
        <div class="pl-preview-actions">
          {primary === 'send' && <button class="btn primary" onClick={onConfirm}>場に出す</button>}
          {primary === 'switch' && <button class="btn primary" onClick={onConfirm}>交代確定</button>}
          <button class="btn ghost" onClick={onBack}>もどす</button>
        </div>
        {!primary && <small class="muted">いまは交代を記録できません（情報の確認だけできます）</small>}
      </div>
      <div class="pl-info">
        {side === 'opp'
          ? <span class={cx('pl-dd static', !opp.item && 'unk', raw.itemGone && 'gone')}>{opp.item ? itemName(opp.item) : `持ち物 ${itemName(view?.build.item) ? `(${itemName(view.build.item)}?)` : '不明'}`}</span>
          : <span class={cx('pl-dd static', raw.itemGone && 'gone')}>{itemName(build.item) || '持ち物なし'}</span>}
        {side === 'opp'
          ? <span class={cx('pl-dd static', !opp.ability && 'unk')}>{opp.ability ? abilityName(opp.ability) : '特性 不明'}</span>
          : <span class="pl-dd static">{abilityName(currentAbility(build, raw)) || '特性なし'}</span>}
      </div>
      <HpBar side={side} mon={to} battle={battle} raw={raw} max={myMax} targeted={pred ? {r: pred} : null} mut={mut} usage={usage} />
      <div class="pl-tabbar" role="tablist" aria-label="プレビューの表示切り替え">
        {[['stats', 'ステータス'], ['moves', '技・ダメ計'], ['trend', '傾向'], ...(side === 'opp' ? [['facts', '判明']] : [])].map(([k, label]) => (
          <button type="button" role="tab" aria-selected={sec === k} class={cx('pl-tab', sec === k && 'on')} onClick={() => setSec(k)}>{label}</button>
        ))}
      </div>
      <div class={cx('pl-tabpage', 'stats', sec === 'stats' && 'open', sec !== 'stats' && 'closed')}>
        <div class="pl-body">
          <div class="scroll-x">{side === 'opp' ? <OppStatTable battle={battle} idx={to} forme={null} onBoosts={null} /> : <MyStatTable build={build} raw={raw} sid={sid} onBoosts={null} />}</div>
        </div>
      </div>
      <div class={cx('pl-tabpage', 'moves', sec === 'moves' && 'open', sec !== 'moves' && 'closed')}>
        <div class="pl-moves preview-moves">
          {[0, 1, 2, 3].map(k => {
            const m = moves[k];
            if (!m || !dex.moves[m]) return <div class="pl-mv empty">—</div>;
            const pp = ppLeft(battle, side, to, m);
            return <div class="pl-mv"><span class={cx('mv-bar', `t-${dex.moves[m].t}`)} /><span class="mv-nm">{moveName(m)}</span>{pp && <span class="pl-pp num">{pp.left}/{pp.max}</span>}</div>;
          })}
        </div>
        <p class="hint">交代すると、このポケモンで行動を入力できます。</p>
      </div>
      <div class={cx('pl-tabpage', 'trend', sec === 'trend' && 'open', sec !== 'trend' && 'closed')}>
        <TendencyPanel side={side} species={build.species} foeSpecies={foeSpecies} pastBattles={pastBattles} format={battle.format} />
      </div>
      {side === 'opp' && (
        <div class={cx('pl-tabpage', 'facts', sec === 'facts' && 'open', sec !== 'facts' && 'closed')}>
          <FactsPanel opp={opp} view={view} sid={sid} raw={raw} />
        </div>
      )}
      <SideState battle={battle} side={side} raw={raw} isMega={!!dex.species[raw.forme]?.mega} abil={side === 'me' || build.ability ? currentAbility(build, raw) : ''} />
    </>
  );
}

// 判明タブ: そのポケモンについてソフトが導出したことを、根拠つきで一覧にする。
// 中身の要約は engine/infer-negative.js の knownFacts (既存の推定の再利用で、別の推定はしない)。
function FactsPanel({opp, view, sid, raw}) {
  const facts = useMemo(() => knownFacts(opp, view, sid, raw), [opp, view, sid, raw]);
  const empty = !facts.confirmed.length && !facts.denied.length && !facts.progress.length;
  if (empty) return <div class="pl-facts"><p class="hint">まだ何も判明していません。ダメージや行動順、起きた（起きなかった）出来事を記録すると、ここに自動でまとまります。</p></div>;
  const section = (title, rows, render) => rows.length > 0 && (
    <div class="pl-facts-sec" key={title}>
      <h4>{title}</h4>
      <ul>{rows.map((r, i) => <li key={i}>{render(r)}</li>)}</ul>
    </div>
  );
  return (
    <div class="pl-facts">
      {section('確定したこと', facts.confirmed, r => <><span>{r.text}</span>{r.reason && <small class="muted">（{r.reason}）</small>}</>)}
      {section('否定された候補', facts.denied, r => <><span>{r.text}</span>{r.reason && <small class="muted">（{r.reason}）</small>}</>)}
      {section('絞り込みの途中経過', facts.progress, r => <span>{r}</span>)}
    </div>
  );
}

// 観測から絞り込めた相手の型の「結論」だけを短く出す (数値の範囲は能力表が担当。ここは技を選ぶ最中に一目で読む用)
function InferChips({opp, sid}) {
  const chips = useMemo(() => inferenceChips(opp, sid), [opp, sid]);
  if (!chips.length) return null;
  return (
    <div class="pl-infer" aria-label="観測から絞り込んだ相手の型">
      <span class="cap">型の推定</span>
      {chips.map(c => <span class="tag accent" key={c.key}>{c.text}</span>)}
    </div>
  );
}

const SPE_WARN_TEXT = {
  scarf: '⚠ 想定外の先行：スカーフか素早さ投資の可能性',
  faster: '⚠ 行動順が推定と矛盾：相手が推定より速い可能性',
  slower: '⚠ 想定外に先行：相手は推定より遅い可能性',
};

// 直近に閉じたターンで「推定に反する行動順」が起きた相手への警告 (型チップ=現在の結論、こちら=起きた出来事)。
// 警告はそのターン限りで、次のターンが閉じれば消える (結論は型チップと能力表に残る)。
function SpeWarn({battle, mon}) {
  const warn = useMemo(() => {
    const closed = [...battle.turns].reverse().find(t => !t.open);
    return closed?.speWarn?.find(w => w.mon === mon) || null;
  }, [battle.turns, mon]);
  if (!warn) return null;
  return <div class="pl-spewarn" role="alert">{SPE_WARN_TEXT[warn.kind] || '⚠ 想定外の行動順でした'}</div>;
}

// 受けの最悪ケース警告 (自分のパネルに出す)。
// 相手の持ち物が未判明なとき、残りPtを攻撃に振り切り火力アップ持ち物を持っていたら
// 落ちる技を、通常の予測では落ちないものだけ根拠つきで知らせる。判定は engine/worst-case.js。
function WorstCaseWarn({battle, ctx, mon}) {
  const warns = useMemo(() => worstCaseWarnings(ctx, mon), [ctx, mon]);
  if (!warns.length) return null;
  return (
    <>
      {warns.map(w => (
        <div class="pl-spewarn" role="alert" key={`${w.oppIdx}:${w.move}`}>
          ⚠ {nameOf(battle, 'opp', w.oppIdx)}が{w.stat === 'atk' ? '攻撃' : '特攻'}全振り＋{itemName(w.item)}の場合、{moveName(w.move)}で落ちる可能性があります
        </div>
      ))}
    </>
  );
}

// 登場時に発動する特性を持つ相手が場にいて、特性がまだ判明していないときの確認プロンプト。
// 候補が1つだけの特性は resolver が自動で発動させるので対象外 (確認不要)。
// 「発動しなかった／まだ不明」で閉じても、そのターン中だけ。ターンが変わればまた出る
// (未確定のまま対戦が進むほうが見逃しになるため)。特性が確定すれば当然消える。
function EntryAbilityPrompt({battle, mon, raw, species, mut, usage}) {
  const turn = turnNumber(battle);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { setDismissed(false); }, [turn]);
  const opp = battle.opp[mon];
  if (dismissed || !opp || opp.ability || raw.fainted || raw.transformed || raw.abilityChanged != null || !species || species.mega) return null;
  const entries = (species.ab || []).filter(a => ENTRY_ABILITIES.has(a));
  if ((species.ab || []).length <= 1 || !entries.length) return null;
  return (
    <div class="entry-notice" role="alert">
      <b>⚠ 登場時の特性が未確認です</b>
      <span>特性が判明しましたか？</span>
      <div class="chips">
        {entries.map(ability => <button class="chip" onClick={() => mut(b => confirmAbility(b, {side: 'opp', mon, ability}, usage))}>{abilityName(ability)}が発動した</button>)}
        <button class="chip ghost" onClick={() => setDismissed(true)}>発動しなかった／まだ不明</button>
      </div>
    </div>
  );
}

// 傾向タブ: 過去の対戦記録から、そのポケモンの技の使い方と交代の仕方を対面単位で出す。
// 集計の定義は engine/tendency.js。% の母数は「行動回数 (技+交代、行動不能は除く)」、
// 交代先の % の母数は交代回数。対面の記録が少ないときは全対面の傾向に切り替えて、その旨を明記する。
function TendencyPanel({side, species, foeSpecies, pastBattles, format}) {
  const t = useMemo(() => panelTendency(pastBattles || [], {side, species, foeSpecies, format}), [pastBattles, side, species, foeSpecies, format]);
  const bar = (label, n, pctOf, v) => (
    <div class="bar-row" key={label}>
      <span class="bar-lb">{label}</span>
      <span class="bar"><span style={{width: `${Math.min(100, pctOf)}%`}} /></span>
      <span class="num bar-v">{v}</span>
    </div>
  );
  if (!t.hasData && !t.entries && !t.pickedBattles) {
    return (
      <div class="pl-trend">
        <p class="muted">まだ記録がありません。過去の対戦で{speciesName(species)}の行動を記録すると、ここに傾向が出ます。</p>
      </div>
    );
  }
  return (
    <div class="pl-trend">
      <div class="pl-trend-head">
        <span class="cap">過去の対戦記録から</span>
        {t.scope === 'matchup'
          ? <span class="tag accent">対 {speciesName(t.foeSpecies)} の対面</span>
          : <span class="tag">全対面</span>}
      </div>
      <p class="pl-trend-meta num">
        {t.battles}戦・{t.actions}行動 / 選出 {t.pickedBattles}戦{t.leadBattles != null ? `・初手 ${t.leadBattles}回` : ''} / 登場 {t.entries}回
      </p>
      {t.scope === 'species' && foeSpecies && <p class="hint">対 {speciesName(foeSpecies)} の対面記録が少ないため、全対面の傾向を表示しています。</p>}
      {t.hasData ? <>
        <div class="bars">
          <h5>技の傾向 <span class="muted">行動回数に対する割合</span></h5>
          {t.moves.slice(0, 5).map(m => bar(moveName(m.id), m.n, m.pct, `${m.n}回 (${m.pct}%)`))}
          {t.switchTotal > 0 && bar('交代', t.switchTotal, t.switchPct, `${t.switchTotal}回 (${t.switchPct}%)`)}
        </div>
        {t.switchTotal > 0 && (
          <div class="bars">
            <h5>交代先 <span class="muted">交代回数に対する割合</span></h5>
            {t.switches.slice(0, 4).map(s => bar(`→ ${speciesName(s.species)}`, s.n, s.pct, `${s.n}回 (${s.pct}%)`))}
          </div>
        )}
        {t.cant > 0 && <p class="hint">行動不能 {t.cant}回は割合から除外しています。</p>}
      </> : <p class="muted">行動の記録はまだありません（登場 {t.entries}回）。</p>}
    </div>
  );
}

// 発動ボタン: ダメージ技の入力中で、このポケモンが受ける側のときだけ出す。
// 流れは「持ち物・特性を先に選ぶ → セレクタの下の『使用した』『発動した』を押す」。
// 持ち物不明のままタスキが発動した場合は、先に持ち物セレクタできあいのタスキを選ぶ。
// 記録セマンティクス (defItem/defAbility/endured) は従来どおり。
// プレビュー中は PreviewView が別に描画されるので、ここには出てこない (誤認防止)。
function triggerButtons(battle, act, preds, side, mon) {
  if (!act || act.kind !== 'move' || !act.tgt || act.tgt.side !== side || act.tgt.mon !== mon) return null;
  const mv = dex.moves[act.move];
  const damaging = mv && mv.c !== 'Z' && !(act.move === 'pollenpuff' && act.tgt.side === act.side);
  if (!damaging || act.stage !== 'hp') return null;
  const tb = buildOf(battle, side, mon), tc = condOf(battle, side, mon);
  // ばけのかわで防がれる入力では発動しえないので出さない (実際のHPを指定したときは出す)
  const atkAb = currentAbility(buildOf(battle, act.side, act.mon), condOf(battle, act.side, act.mon));
  const disguiseOnly = !preds?.base?.immune && disguiseIntact(tb, tc) &&
    defaultHits(act.move, atkAb) === 1 &&
    !['moldbreaker', 'teravolt', 'turboblaze', 'myceliummight'].includes(atkAb) &&
    !['sunsteelstrike', 'moongeistbeam', 'photongeyser'].includes(act.move);
  if (disguiseOnly && !act.manualDisguiseHp) return null;
  const healBlocked = !!tc && (tc.healBlock || 0) >= turnNumber(battle);
  const item = tb.item && !tc.itemGone && consumable(tb.item) && !(healBlocked && /berry$/.test(tb.item) && tb.item !== 'lumberry')
    ? tb.item : '';
  const tSpecies = dex.species[currentSpecies(tb, tc)];
  const tKnownAb = side === 'me' || tb.ability || tSpecies?.mega ? currentAbility(tb, tc) : tc.abilityChanged || '';
  const sturdy = tKnownAb === 'sturdy';
  return item || sturdy ? {item, sturdy} : null;
}

function MonView({side, mon, battle, ctx, mut, usage, toast, act, setAct, targeted, done, setSheet, megaPrev, setMegaPrev, benchControls, actionArea, actionRef, pastBattles, foeSpecies, preds}) {
  const sd = battle.state.sides[side];
  const build = ctx.build(side, mon);
  const raw0 = condOf(battle, side, mon);
  const raw = megaPrev && !raw0.fainted ? {...raw0, forme: megaPrev} : raw0;
  const sid = currentSpecies(build, raw);
  const s = dex.species[sid];
  const opp = side === 'opp' ? battle.opp[mon] : null;
  const view = side === 'opp' ? ctx.views[mon] : null;
  const [pick, setPick] = useState(null);
  // パネル内はタブ式 (ステータス / 技・ダメ計 / 傾向) で、開くのは1つだけ。全タブともマウントしたまま
  // CSS で畳むので、切り替えても再マウントや再計算は起きず、入力途中の状態も残る。
  // 既定: 行動の入力中・未行動なら技側、行動済み・ひんしならステータス側。ターンが変われば既定に戻る。
  const turn = turnNumber(battle);
  const [secSel, setSecSel] = useState(null);
  useEffect(() => { setSecSel(null); }, [turn]);
  const actingHere = !!(act && act.side === side && act.mon === mon);
  useEffect(() => { if (actingHere) setSecSel('moves'); }, [actingHere]);
  const sec = secSel || (done || raw.fainted ? 'stats' : 'moves');
  const myMax = side === 'me' ? maxHPOf(battle, mon) : null;
  const moves = side === 'me' ? (build.moves || []) : (opp.moves || []);
  const isMega = !!dex.species[raw0.forme]?.mega;
  const selMove = m => {
    if (raw.fainted || done) return;
    // 選択中の技をもう一度押したら選択解除 (取消ボタンは置かない)
    if (act?.kind === 'move' && act.side === side && act.mon === mon && act.move === m) { setAct(null); return; }
    const foes = living(battle, other(side));
    const tgt = foes.length ? {side: other(side), mon: foes[0]} : null;
    const mv = dex.moves[m];
    const ally = living(battle, side).find(i => i !== mon);
    const target = mv?.tg === 'adjacentAlly' ? (ally != null ? {side, mon: ally} : null) : mv?.c === 'Z' && ['self', 'allySide', 'all', 'allies', 'foeSide'].includes(mv.tg) ? (mv.tg === 'foeSide' ? tgt : null) : tgt;
    const sameTarget = act?.kind === 'move' && act.side === side && act.mon === mon && act.tgt?.side === target?.side && act.tgt?.mon === target?.mon && dex.moves[act.move]?.c !== 'Z' && mv?.c !== 'Z';
    setAct({side, mon, kind: 'move', move: m, tgt: target, scen: sameTarget && act.scen === 'max' ? 'max' : 'min', crit: sameTarget ? act.crit : false, stage: mv && mv.c !== 'Z' && target ? 'hp' : 'pick', hp: sameTarget ? act.hp : null, resultHp: sameTarget ? act.resultHp : {}, defItem: sameTarget ? act.defItem : '', defAbility: sameTarget ? act.defAbility || '' : '', secFx: [], inflict: STATUS_MOVE[m] || ''});
  };
  const suggestions = side === 'opp' && !raw.fainted && !done && moves.length < 4 && <div class="pl-suggestions"><span class="muted">未判明の技候補（使用率順）</span><div class="chips">{(view?.moves || []).filter(m => !m.known && !moves.includes(m.id)).slice(0, 6).map(m => <button class="chip" title={`${moveName(m.id)}・使用率 ${Math.round(m.rate * 100)}%`} onClick={() => selMove(m.id)}>{moveName(m.id)} <small>推定</small></button>)}</div></div>;
  const abil = currentAbility(build, raw);
  // 入力中のダメージ技でこのポケモンが受ける側なら、持ち物・特性セレクタの下に
  // 「使用した」「発動した」ボタンを出す (持ち物・特性の選択が先)
  const trig = triggerButtons(battle, act, preds, side, mon);
  const pickTrigItem = item => setAct(a => a && (a.defItem === item ? {...a, defItem: ''} : {...a, defItem: item, defAbility: ''}));
  const pickTrigSturdy = () => setAct(a => a && (a.defAbility === 'sturdy' ? {...a, defAbility: ''} : {...a, defAbility: 'sturdy', defItem: ''}));
  // 押した後に持ち物・特性の選択を変えたら、古い発動指定は取り消す (違う持ち物で記録しない)
  const trigItemNow = buildOf(battle, side, mon).item || '';
  const trigSturdyNow = !!trig?.sturdy;
  useEffect(() => {
    if (!act || act.kind !== 'move' || act.tgt?.side !== side || act.tgt?.mon !== mon) return;
    if (act.defItem && act.defItem !== trigItemNow) setAct(a => a && a.defItem ? {...a, defItem: ''} : a);
    if (act.defAbility === 'sturdy' && !trigSturdyNow && act.stage === 'hp') setAct(a => a && a.defAbility ? {...a, defAbility: ''} : a);
  }, [trigItemNow, trigSturdyNow, act?.defItem, act?.defAbility, act?.kind, act?.stage, act?.tgt?.side, act?.tgt?.mon, side, mon]);
  const setBoosts = set => { let log = []; mut(b => { log = addEvent(b, {kind: 'boosts', side, mon, set}, usage); }); toast(log[0] || '記録しました'); };
  // イリュージョン: 相手のパーティにゾロアークがいれば、化けていた可能性
  const zoro = side === 'opp' ? battle.opp.map((o, i) => ({o, i})).find(x => /^zoroark/.test(x.o.species) && x.i !== mon && !condOf(battle, 'opp', x.i)?.fainted) : null;
  const [askZoro, setAskZoro] = useState(false);
  const reveal = () => { setAskZoro(false); let n = -1; mut(b => { n = revealIllusion(b, usage, zoro.i); }); toast(n >= 0 ? `ゾロアークに付け替えました (${n}件)` : '最初の盤面が残っていないため付け替えできません'); };
  const actualSpecies = dex.species[currentSpecies(build, raw0)];
  return (
    <>
      <div class="pl-head"><div class="pl-title">
        <span class="pl-owner">{SIDE_JA[side]}</span><Sprite id={sid} size={32} />
        <button class="pl-name" onClick={() => setSheet({side, idx: mon})}>{s.j}</button>
        {raw.transformed && <span class="tag accent">へんしん中</span>}
        {zoro && !raw.transformed && <button class="btn ghost sm" onClick={() => setAskZoro(true)} title="イリュージョンの正体がゾロアークだったとき">正体は{speciesName(zoro.o.species)}</button>}
      </div>{benchControls}<div class="pl-form-controls">
        <MegaButtons battle={battle} side={side} mon={mon} mut={mut} usage={usage} preview={megaPrev} setPreview={setMegaPrev} />
        <span class="types">{typesOf(build, raw).map(t => <TypeChip type={t} small />)}</span>
      </div></div>
      {askZoro && <Confirm title="イリュージョンの正体" message={`いま場にいる${speciesName(battle.opp[mon].species)}は、${speciesName(zoro.o.species)}のイリュージョンでしたか？ 化けていた間の記録を${speciesName(zoro.o.species)}に付け替えて入れ直します。${speciesName(battle.opp[mon].species)}は選出の最後のポケモンとして記録します。`} okLabel="付け替える" onOk={reveal} onClose={() => setAskZoro(false)} />}
      <div class="pl-info">
        {side === 'opp'
          ? <button class={cx('pl-dd', !opp.item && 'unk', raw.itemGone && 'gone')} onClick={() => setPick('item')}>{opp.item ? itemName(opp.item) : `持ち物 ${itemName(view?.build.item) ? `(${itemName(view.build.item)}?)` : '不明'}`} ▾</button>
          : <span class={cx('pl-dd static', raw.itemGone && 'gone')}>{itemName(build.item) || '持ち物なし'}</span>}
        {opp?.item && !raw.itemGone && consumable(opp.item) && !trig?.item && <button class="chip sm" onClick={() => { mut(b => { addEvent(b, {kind: 'item', side, mon, item: opp.item, consumed: true}, usage); }); toast(`${itemName(opp.item)}を使った`); }}>使った</button>}
        {side === 'me' && build.item && !raw.itemGone && consumable(build.item) && !trig?.item && <button class="chip sm" onClick={() => { mut(b => { addEvent(b, {kind: 'item', side, mon, item: build.item, consumed: true}, usage); }); toast(`${itemName(build.item)}を使った`); }}>使った</button>}
        {side === 'opp'
          ? <select class={cx('pl-dd',!opp.ability && !actualSpecies.mega && 'unk')} aria-label="相手の特性" value={actualSpecies.mega ? actualSpecies.ab[0] : opp.ability || ''} disabled={!!actualSpecies.mega} title={actualSpecies.mega ? 'メガシンカ後の特性は固定です' : '発動を確認した特性を選択。不明にも戻せます'} onChange={e => { const ability = e.currentTarget.value; mut(b => confirmAbility(b, {side, mon, ability}, usage)); }}>
              {!actualSpecies.mega && <option value="">特性 不明（選択）</option>}
              {[...new Set([...actualSpecies.ab,opp.ability].filter(Boolean))].map(a => <option value={a}>{abilityName(a)}{actualSpecies.mega ? '（メガ・固定）' : ''}</option>)}
            </select>
          : <span class="pl-dd static">{abilityName(abil) || '特性なし'}</span>}
        {HIT_ABILITIES.has(side === 'opp' ? opp.ability : abil) && <button class="chip sm ability-activate" aria-label="特性が発動した" disabled={raw.fainted || !hitAbilityAction(battle, side, mon) || hitAbilityAction(battle, side, mon)?.hitAbility === (side === 'opp' ? opp.ability : abil)} title="このターンの直近の被弾に特性の効果を反映" onClick={() => mut(b => addEvent(b, {kind: 'ability', side, mon, ability: side === 'opp' ? opp.ability : abil, activate: true}, usage))}>発動</button>}
        {raw.types?.length ? <span class="tag accent">タイプ変化</span> : null}
        {raw.disguiseBroken && <span class="tag">ばけのかわ はがれた</span>}
      </div>
      {/* 使用した/発動したの行は高さを常時確保し、ボタンが出ても盤面が伸び縮みしない */}
      <div class="pl-trig-row">
        <span class="pl-trig-slot">{trig?.item && <button class={cx('chip sm trig-chip', act.defItem === trig.item && 'on')} aria-pressed={act.defItem === trig.item} title={`${itemName(trig.item)}をこの技で使用したとして記録`} onClick={() => pickTrigItem(trig.item)}>使用した</button>}</span>
        <span class="pl-trig-slot">{trig?.sturdy && <button class={cx('chip sm trig-chip', act.defAbility === 'sturdy' && 'on')} aria-pressed={act.defAbility === 'sturdy'} title="頑丈が発動して耐えたとして記録" onClick={pickTrigSturdy}>発動した</button>}</span>
      </div>
      {side === 'opp' && <EntryAbilityPrompt battle={battle} mon={mon} raw={raw} species={actualSpecies} mut={mut} usage={usage} />}
      {side === 'opp' && <InferChips opp={opp} sid={currentSpecies(opp, raw)} />}
      {side === 'opp' && <SpeWarn battle={battle} mon={mon} />}
      {side === 'me' && <WorstCaseWarn battle={battle} ctx={ctx} mon={mon} />}

      <HpBar side={side} mon={mon} battle={battle} raw={raw} max={myMax} targeted={targeted} mut={mut} usage={usage} />
      <div class="pl-conditions">
        <select aria-label={`${SIDE_JA[side]}の状態異常`} class="input sm" value={raw.status || ''} onChange={e => mut(b => addEvent(b,{kind:'status',side,mon,status:e.currentTarget.value},usage))}>
          <option value="">状態異常なし</option>{STATUS_OPTS.map(([id,label]) => <option value={id}>{label}</option>)}
        </select>
        <LateStatusInput battle={battle} side={side} mon={mon} mut={mut} usage={usage} toast={toast} />
        {FLAGS.slice(0,3).map(([key,label]) => { const lf = sd[key] ? effectLeft(battle, `${side}.${key}`) : null; return <button class={cx('chip sm',sd[key] && 'on')} aria-pressed={!!sd[key]} aria-label={label} title={label} onClick={() => mut(b => addEvent(b,{kind:'side',side,key,value:!sd[key]},usage))}>{label}{lf ? <small aria-hidden="true"> あと{lf.left}ターン{lf.known ? '' : '?'}</small> : null}</button>; })}
      </div>
      <div class="pl-tabbar" role="tablist" aria-label="パネルの表示切り替え">
        {[['stats', 'ステータス'], ['moves', '技・ダメ計'], ['trend', '傾向'], ...(side === 'opp' ? [['facts', '判明']] : [])].map(([k, label]) => (
          <button type="button" role="tab" aria-selected={sec === k} class={cx('pl-tab', sec === k && 'on')} onClick={() => setSecSel(k)}>{label}</button>
        ))}
      </div>
      <div class={cx('pl-tabpage', 'stats', sec === 'stats' && 'open', sec !== 'stats' && 'closed')}>
          <div class="pl-body">
            <div class="scroll-x">{side === 'opp' ? <OppStatTable battle={battle} idx={mon} forme={megaPrev} onBoosts={raw.fainted ? null : setBoosts} /> : <MyStatTable build={build} raw={raw} sid={sid} onBoosts={raw.fainted ? null : setBoosts} />}</div>
            {side === 'opp' && <details class="pl-speed-detail"><summary>素早さの比較</summary><SpeedBox battle={battle} ctx={ctx} usage={usage} mon={mon} raw={raw} /></details>}
          </div>
      </div>
      <div class={cx('pl-tabpage', 'moves', sec === 'moves' && 'open', sec !== 'moves' && 'closed')}>
          <div class="pl-lower"><div class="pl-lower-top"><div class="pl-move-column">
        <div class="pl-moves">
          {[0, 1, 2, 3].map(k => {
            const m = moves[k];
            if (!m || !dex.moves[m]) return <button class="pl-mv empty" disabled={side === 'me' || raw.fainted || done} onClick={() => setPick('move')}>{side === 'opp' && !done ? '— (技を選ぶ)' : '—'}</button>;
            const pp = ppLeft(battle, side, mon, m);
            const on = act && act.side === side && act.mon === mon && act.kind === 'move' && act.move === m;
            return (
              <button class={cx('pl-mv', on && 'on', pp && pp.left === 0 && 'nopp')} disabled={raw.fainted || done} onClick={() => (on ? setAct(null) : selMove(m))}>
                <span class={cx('mv-bar', `t-${dex.moves[m].t}`)} /><span class="mv-nm">{moveName(m)}</span>
                {pp && <span class="pl-pp num">{pp.left}/{pp.max}</span>}
              </button>
            );
          })}
        </div>

      </div><div class="pl-action-column" ref={actionRef}>{actionArea({suggestions})}</div></div>{actionArea({part: 'bottom'})}</div>
      </div>
      <div class={cx('pl-tabpage', 'trend', sec === 'trend' && 'open', sec !== 'trend' && 'closed')}>
        <TendencyPanel side={side} species={build.species} foeSpecies={foeSpecies} pastBattles={pastBattles} format={battle.format} />
      </div>
      {side === 'opp' && (
        <div class={cx('pl-tabpage', 'facts', sec === 'facts' && 'open', sec !== 'facts' && 'closed')}>
          <FactsPanel opp={opp} view={view} sid={currentSpecies(opp, raw)} raw={raw} />
        </div>
      )}
      <SideState battle={battle} side={side} raw={raw} isMega={isMega} abil={side === 'me' || buildOf(battle, side, mon).ability ? abil : ''} />
      {pick === 'item' && <Picker kind="items" title="相手の持ち物" allowClear clearLabel="不明に戻す" rank={view?.items?.length ? Object.fromEntries(view.items) : null} onClose={() => setPick(null)}
        filter={id => !dex.items[id].ms || !!dex.items[id].ms[opp.species]}
        onPick={id => { mut(b => confirmItem(b,{side,mon,item:id || ''},usage)); setPick(null); toast('持ち物を反映し、関連するダメージと推定を再計算しました'); }} />}
      {pick === 'move' && <Picker kind="moves" title="相手の技" rank={view ? Object.fromEntries(view.moves.filter(m => !m.known).map(m => [m.id, m.rate])) : null} prefer={dex.learn[opp?.species]} preferLabel="覚えない技も表示" onClose={() => setPick(null)}
        onPick={id => { setPick(null); if (id) selMove(id); }} />}
    </>
  );
}

function MyStatTable({build, raw, sid, onBoosts}) {
  const s = dex.species[sid];
  const st = statsOf(sid, build.sp, build.nature);
  return (
    <table class="mp-table">
      <thead><tr><th></th>{STAT_JA.map(l => <th>{l}</th>)}</tr></thead>
      <tbody>
        <tr><th>種族値</th>{s.bs.map(v => <td class="num">{v}</td>)}</tr>
        <tr class="est"><th>能力Pt</th>{build.sp.map(v => <td class="num">{v}</td>)}</tr>
        <BoostRow boosts={raw.boosts} onSave={onBoosts} />
        <tr class="real"><th>実数値</th>
          {STAT_KEYS.map((k, i) => {
            const b = raw.boosts?.[k] || 0;
            if (!b || i === 0) return <td class="num">{st[i]}</td>;
            const v = Math.floor(b > 0 ? (st[i] * (2 + b)) / 2 : (st[i] * 2) / (2 - b));
            return <td class={cx('num', b > 0 ? 'pos' : 'neg')}>{v}<small>({st[i]})</small></td>;
          })}
        </tr>
      </tbody>
    </table>
  );
}

function SpeedBox({battle, ctx, usage, mon, raw}) {
  const o = useMemo(() => {
    const me = living(battle, 'me')[0];
    const spd = {format: battle.format, field: battle.state.field};
    const mine = me != null ? finalSpeed({build: battle.my[me], cond: ctx.cond('me', me)}, {...spd, side: battle.state.sides.me}) : null;
    const out = speedOutlook(battle.opp[mon], ctx.views[mon], raw, usage, mine, {...spd, side: battle.state.sides.opp});
    const rows = [];
    for (const b of out.bench) { rows.push({label: b.label, v: b.eff, ok: b.ok}); if (out.canScarf) rows.push({label: `${b.label}+スカーフ`, v: b.scarfEff, ok: b.okScarf, scarf: true}); }
    if (mine != null) rows.push({label: '自分', v: mine, ok: true, mine: true});
    rows.sort((a, b) => b.v - a.v || (a.mine ? 1 : -1));
    return {rows, mine};
  }, [ctx]);
  return (
    <div class="mp-speed">
      <div class="cap">素早さ{battle.state.field.trickRoom ? ' (トリル中)' : ''}</div>
      <ol>{o.rows.map(r => <li class={cx('num', r.mine && 'mine', !r.ok && 'ruled', r.scarf && 'scarf', !r.mine && o.mine != null && (r.v > o.mine ? 'fast' : r.v < o.mine ? 'slow' : 'tie'))}><span>{r.label}</span><b>{r.v}</b></li>)}</ol>
    </div>
  );
}

// ねむり・こおりの残り (チャンピオンズ: ねむりは2回目の行動で1/3・3回目で必ず起きる、ねむるは3回目、こおりは毎回25%・3回目で必ず溶ける)
function statusNote(c, ab) {
  if (c.status !== 'slp' && c.status !== 'frz') return '';
  const n = String(c.statusKey || '').startsWith(c.status) ? c.statusCant || 0 : 0;
  if (c.status === 'frz') return n >= 2 ? ' (次は必ず溶ける)' : ' (25%で溶ける)';
  // はやおき: 眠りの経過が2倍
  if (ab === 'earlybird') { if (c.statusKey === 'slpRest') return n >= 1 ? ' (次は起きる)' : ' (あと1回眠る)'; return n === 0 ? ' (次は1/3で起きる)' : ' (次は必ず起きる)'; }
  if (c.statusKey === 'slpRest') return n >= 2 ? ' (次は起きる)' : ` (あと${2 - n}回眠る)`;
  return n === 0 ? ' (次は眠ったまま)' : n === 1 ? ' (次は1/3で起きる)' : ' (次は必ず起きる)';
}

function SideState({battle, side, raw, isMega, abil}) {
  const sd = battle.state.sides[side];
  const tags = [];
  if (raw.status) tags.push(<span class="tag bad">{ST_JA[raw.status]}{statusNote(raw, abil)}</span>);
  for (const [k, l] of FLAGS) { if (!sd[k]) continue; const lf = ['reflect', 'lightScreen', 'auroraVeil'].includes(k) ? effectLeft(battle, `${side}.${k}`) : null; tags.push(<span class="tag accent">{l}{lf ? ` あと${lf.left}ターン${lf.known ? '' : '?'}` : ''}</span>); }
  if (sd.spikes > 0) tags.push(<span class="tag accent">まきびし×{sd.spikes}</span>);
  if (sd.tspikes > 0) tags.push(<span class="tag accent">どくびし×{sd.tspikes}</span>);
  if (sd.wish) tags.push(<span class="tag">ねがいごと</span>);
  if (sd.healingWish) tags.push(<span class="tag">いやしのねがい</span>);
  if (raw.bound) tags.push(<span class="tag bad">しめつけ</span>);
  if (raw.syrup) tags.push(<span class="tag bad">みずあめ</span>);
  if (raw.octolock) tags.push(<span class="tag bad">たこがため</span>);
  if (raw.salted) tags.push(<span class="tag bad">しおづけ</span>);
  if (raw.perish != null) tags.push(<span class="tag bad">ほろび {Math.min(3, raw.perish)}</span>);
  if (raw.destinyBond) tags.push(<span class="tag">みちづれ</span>);
  if (raw.aquaRing) tags.push(<span class="tag">アクアリング</span>);
  if (raw.ingrain) tags.push(<span class="tag">ねをはる</span>);
  if (raw.abilityChanged != null) tags.push(<span class="tag accent">特性: {raw.abilityChanged ? abilityName(raw.abilityChanged) : 'なし'}</span>);
  if (raw.seeded) tags.push(<span class="tag">やどりぎ</span>);
  if (raw.drowsy) tags.push(<span class="tag bad" title="次のターンの終わりに眠る (交代で消える)">ねむけ</span>);
  if (raw.status === 'tox') tags.push(<span class="tag muted">もうどく {raw.toxicCounter || 1}/16</span>);
  if ((raw.healBlock || 0) >= turnNumber(battle)) tags.push(<span class="tag bad" title="回復技・たべのこし・吸収・オボンなどで回復できない">かいふくふうじ (〜{raw.healBlock}ターン目)</span>);
  if (isMega) tags.push(<span class="tag accent">メガシンカ済み</span>);
  if (sd.megaUsed && !isMega) tags.push(<span class="tag">メガシンカ使用済み</span>);
  if (!tags.length) return null;
  return (
    <div class="pl-state">
      <span class="cap">状態</span>
      {tags}
    </div>
  );
}

// HPバー: 予想ダメージの帯を重ね、確定後はつまんで実際の値に合わせる
function HpBar({side, mon, battle, raw, max, targeted, mut, usage}) {
  const hp = raw.fainted ? 0 : raw.hp;
  const [fix, setFix] = useState(null); // HPの直接修正
  const color = v => (v > 50 ? 'g' : v > 20 ? 'y' : 'r');
  const label = v => (max ? `${Math.round((max * v) / 100)}/${max}` : `${dispOf(v)}%`);
  const r = targeted?.r;
  if (fix != null) {
    const v = fix;
    return (
      <div class="pl-hp edit">
        <StepRange value={max ? Math.round(max * v / 100) : Math.round(v)} max={max || 100} label="現在のHP" onChange={n => setFix(max ? n / max * 100 : n)} />
        <b class="num">{label(v)}</b>
        <button class="btn sm primary" onClick={() => { mut(b => addEvent(b, {kind: 'hp', side, mon, hpAfter: v}, usage)); setFix(null); }}>直す</button>
        <button class="btn sm ghost" onClick={() => setFix(null)}>取消</button>
      </div>
    );
  }
  const lo = r?.ok && !r.status ? Math.max(0, hp - r.maxPct) : null;
  const hi = r?.ok && !r.status ? Math.max(0, hp - r.minPct) : null;
  return (
    <div class="pl-hp" onClick={() => !targeted && !raw.fainted && setFix(hp)} title="押すとHPを直せます">
      <div class="hpbar">
        <div class={cx('hpfill', color(lo != null ? hi : hp))} style={{width: `${lo != null ? hi : hp}%`}} />
        {lo != null && <div class="hp-pred" style={{left: `${lo}%`, width: `${Math.max(0.6, hp - lo)}%`}} />}
        {lo != null && hi !== lo && <div class="hp-range" style={{left: `${lo}%`, width: `${hi - lo}%`}} />}
      </div>
      <b class="num">{raw.hpUnknown && <span class="tag">HP未確認 </span>}{raw.fainted ? 'ひんし' : lo != null ? `${label(hp)} → ${max ? `${Math.round((max * lo) / 100)}〜${Math.round((max * hi) / 100)}` : `${dispOf(lo)}〜${dispOf(hi)}%`}` : label(hp)}</b>
    </div>
  );
}

// ---- 行動の入力 (技 → HP・結果 → 記録) ----
function ActionArea({side, mon, slot, battle, ctx, mut, toast, usage, act, setAct, commit, needSend, waitEnd, done, preds, preview, suggestions, part = 'main'}) {
  // part='bottom' は技・ダメ計タブ最下部の全幅ストリップ用 (HPバーと記録)。技入力のときだけ中身がある
  // 技未選択でも下段ストリップの場所は確保する (盤面では行高固定。技ボタンの高さを変えないため)
  if (part === 'bottom') return act?.kind === 'move' ? <MoveAction part="bottom" side={side} mon={mon} battle={battle} ctx={ctx} usage={usage} act={act} setAct={setAct} commit={commit} preds={preds} preview={preview} /> : <div class="pl-act pl-act-bottom pl-act-bottom-empty" aria-hidden="true" />;
  if (waitEnd) return <div class="pl-act hint-box">ターン終了後に交代</div>;
  if (needSend && (!act || act.kind !== 'send')) return <div class="pl-act hint-box">次のポケモンを選択</div>;
  if (act?.kind === 'send') {
    return (
      <div class="pl-act">
        <p><b>{nameOf(battle, side, act.to)}</b> を場に出す</p>
        <div class="btnrow"><button class="btn ghost" onClick={() => setAct(null)}>取消</button>
          <button class="btn primary grow" onClick={() => commit(b => addEvent(b, {kind: 'send', side, to: act.to}, usage))}>確定</button></div>
      </div>
    );
  }
  if (act?.kind === 'switch') {
    return (
      <div class="pl-act">
        <p>{act.to == null ? '交代先を上から選んでください' : <><b>{nameOf(battle, side, act.to)}</b> に交代</>}</p>
        <div class="btnrow"><button class="btn ghost" onClick={() => setAct(null)}>取消</button>
          <button class="btn primary grow" disabled={act.to == null} onClick={() => commit(b => addAct(b, {side, mon, type: 'switch', to: act.to, sameTurn: true}, usage))}>確定</button></div>
      </div>
    );
  }
  if (act?.kind === 'move') return <MoveAction part="main" side={side} mon={mon} battle={battle} ctx={ctx} usage={usage} act={act} setAct={setAct} commit={commit} preds={preds} preview={preview} />;
  if (mon == null) return null;
  return done ? <RecentActionHP ctx={ctx} battle={battle} side={side} mon={mon} mut={mut} usage={usage} toast={toast} /> : <div class="pl-act hint-box"><span>技または交代を選んで記録</span><button class="btn sm cant-direct" onClick={() => commit(b => addAct(b, {side, mon, type: 'move', cant: true, sameTurn: true}, usage))}>行動不能（技不明）</button>{suggestions}</div>;
}

function RecentActionHP({ctx, battle, side, mon, mut, usage, toast}) {
  const [editing,setEditing] = useState(null);
  const [editMove,setEditMove] = useState(false);
  const [values,setValues] = useState({});
  const ti = battle.turns.length - 1, turn = battle.turns[ti];
  const ai = turn?.acts.findLastIndex(a => a.type === 'move' && a.side === side && a.move && !a.flags?.miss && !a.flags?.cant && !a.flags?.protect) ?? -1;
  const a = turn?.acts[ai];
  const actor = a?.mon ?? mon;
  const receiver = a?.target || a?.in?.target;
  const hpMove = !!(DRAIN[a?.move] || RECOIL[a?.move] || ['strengthsap','painsplit'].includes(a?.move) || a?.in?.selfFx?.length || a?.selfFx?.length || a?.in?.selfHpUnknown);
  const targets = [...(receiver && (dex.moves[a?.move]?.c !== 'Z' || a?.move === 'painsplit') ? [receiver] : []), ...(hpMove ? [{side,mon:actor}] : [])];
  const variableOwn = !!(DRAIN[a?.move] || RECOIL[a?.move] && !HALF_RECOIL.has(a.move) || ['strengthsap','painsplit'].includes(a?.move));
  const pending = targets.filter(t => {
    if(a?.in?.observedHp?.some(h => h.side === t.side && h.mon === t.mon)) return false;
    if(t.side === side && t.mon === actor) return !Number.isFinite(a?.in?.atkHpAfter) && (a?.in?.selfHpUnknown || variableOwn || condOf(battle,side,actor)?.hpUnknown);
    return a?.in?.hpUnknown || a?.in?.hpAfter == null && !a?.disguiseHit && !a?.in?.endured && !a?.in?.defAbility && a?.in?.defItem?.item !== 'focussash';
  }).length;
  const open = () => {setEditing({ti,ai,input:JSON.stringify(a.in)});setValues({});};
  const save = () => {
    const observations = targets.flatMap(t => values[`${t.side}${t.mon}`] == null ? [] : [{...t,hpAfter:values[`${t.side}${t.mon}`]}]);
    let ok = false;
    mut(b => {if(JSON.stringify(b.turns[editing.ti]?.acts[editing.ai]?.in) === editing.input) ok = correctActHP(b,editing.ti,editing.ai,observations,usage);});
    if(ok){setEditing(null);toast('行動後HPを補正し、その後の盤面と推定を再計算しました');}
    else toast('記録が変わっています。一度閉じて選び直してください');
  };
  const latestAi = turn?.acts.findLastIndex(x => x.type === 'move' && x.side === side) ?? -1;
  return <div class="pl-act hint-box done"><b>行動済み</b>{latestAi >= 0 && canReplay(battle) && <button class="btn sm quick-correct" onClick={() => setEditMove(true)}>直前の技・結果を修正</button>}{editMove && latestAi >= 0 && <EditSheet battle={battle} ctx={ctx} mut={mut} usage={usage} toast={toast} ti={ti} ai={latestAi} onClose={() => setEditMove(false)} />}{a && targets.length > 0 && canReplay(battle) && <>
    <small>{pending ? `HP ${pending}件が未確認` : moveName(a.move)}</small>
    <button class="btn sm quick-correct" onClick={open}>直前のHPを補正</button>
  </>}{editing && <Sheet title={`${moveName(a.move)}の行動後HPを補正`} onClose={() => setEditing(null)}><div class="pad quick-correction">
    <p class="hint">分かったHPだけ入力してください。この行動の直後の値として記録し直します。</p>
    {targets.map(t => <ObservedHP key={`${t.side}${t.mon}`} battle={battle} target={t} value={values[`${t.side}${t.mon}`]} onChange={v => setValues(p => ({...p,[`${t.side}${t.mon}`]:v}))} />)}
    <button class="btn primary" disabled={!Object.values(values).some(v => v != null)} onClick={save}>HPを補正する</button>
  </div></Sheet>}</div>;
}

function ObservedHP({battle, target, value, onChange, when = '行動後HP', compact = false}) {
  const max = target.side === 'me' ? maxHPOf(battle, target.mon) : 100;
  const label = `${SIDE_JA[target.side]} ${nameOf(battle, target.side, target.mon)}の${when}`;
  const number = value == null ? null : Math.round(value * max / 100);
  const change = n => onChange(n == null ? null : target.side === 'me' ? Math.max(0, Math.min(max, n)) / max * 100 : Math.max(0, Math.min(100, n)));
  return <HPInput label={label} visibleLabel={compact ? `${SIDE_JA[target.side]}の残りHP` : label} value={number} current={(condOf(battle,target.side,target.mon)?.hp ?? 100)*max/100} max={max} unit={target.side === 'me' ? `/${max}` : '%'} onChange={change} />;

}

function SwitchChoice({battle, side, mons, value, onChange, label}) {
  const selCond = value != null ? condOf(battle, side, value) : null;
  return <div class="pa-switch"><b>{label}</b><div>{mons.map(i => <button class={cx('btn',value === i && 'on')} aria-pressed={value === i} onClick={() => onChange(value === i ? null : i)}><Sprite id={currentSpecies(buildOf(battle,side,i),condOf(battle,side,i))} size={28} />{nameOf(battle,side,i)}</button>)}</div>
    {value != null && <p class="hint pa-switch-preview">{nameOf(battle, side, value)}・残りHP {selCond?.fainted ? 0 : selCond?.hp ?? 100}%（記録するまで交代は確定しません）</p>}
  </div>;
}

function MoveAction({side, mon, battle, ctx, usage, act, setAct, commit, preds, preview, part = 'main'}) {
  const mv = dex.moves[act.move];
  const tgt = act.tgt;
  const damaging = mv && mv.c !== 'Z' && !(act.move === 'pollenpuff' && tgt?.side === side);
  const foes = living(battle, other(side));
  const targetOptions = mv?.tg === 'adjacentAlly' ? living(battle, side).filter(i => i !== mon).map(mon => ({side, mon}))
    : ['healpulse', 'decorate', 'pollenpuff'].includes(act.move) ? ['me', 'opp'].flatMap(s => living(battle, s).filter(i => s !== side || i !== mon).map(mon => ({side: s, mon})))
    : foes.map(mon => ({side: other(side), mon}));
  const tgtHp = tgt ? (condOf(battle, tgt.side, tgt.mon)?.hp ?? 100) : 100;
  const tgtMax = tgt?.side === 'me' ? maxHPOf(battle, tgt.mon) : null;
  const targetValue = tgtMax ? Math.round(tgtMax * (act.hp ?? tgtHp) / 100) : Math.round(act.hp ?? tgtHp);
  const changeTarget = n => setAct(a => ({...a,hp: Math.max(0,Math.min(tgtMax || 100,n)) / (tgtMax || 100) * 100}));
  const set = patch => setAct(a => ({...a, ...patch}));
  const base = {side, mon, type: 'move', move: act.move, crit: act.crit, sameTurn: true, target: battle.format === 'double' ? tgt : null};
  // 記録対象そのものへの予想 (ばけのかわ判定など内部の判定用)。表示用の preds は
  // プレビュー中の相手で計算されていることがあるので、ここでは記録対象に固定して計算する
  const tgtPreds = useMemo(() => {
    if (!tgt || dex.moves[act.move]?.c === 'Z') return null;
    return predictAll(ctx, side, mon, tgt, act.move, act.crit);
  }, [ctx, side, mon, act.move, act.crit, tgt?.side, tgt?.mon]);
  const disguiseOnly = damaging && tgt && !tgtPreds?.base?.immune && disguiseIntact(buildOf(battle,tgt.side,tgt.mon),condOf(battle,tgt.side,tgt.mon)) &&
    defaultHits(act.move,currentAbility(ctx.build(side,mon),ctx.cond(side,mon))) === 1 &&
    !['moldbreaker','teravolt','turboblaze','myceliummight'].includes(currentAbility(ctx.build(side,mon),ctx.cond(side,mon))) &&
    !['sunsteelstrike','moongeistbeam','photongeyser'].includes(act.move);
  const variableFx = damaging && sureSelfFx(battle, side, mon, tgt, act.move, act.hp).some(k => ['drain', 'ooze', 'shellbell', 'innards'].includes(k) || (k === 'recoil' && !HALF_RECOIL.has(act.move)));
  const reflected = act.move === 'strengthsap' && tgt && defaultAbilityResolver(battle, tgt.side, tgt.mon) === 'magicbounce';
  const hpTargets = act.move === 'painsplit' ? [{side, mon}, ...(tgt ? [tgt] : [])] : act.move === 'strengthsap' ? [reflected ? tgt : {side, mon}] : variableFx ? [{side, mon}] : [];
  const hpKey = t => `${t.side}${t.mon}`;
  const observedHp = hpTargets.filter(t => act.resultHp?.[hpKey(t)] != null).map(t => ({...t, hpAfter: act.resultHp[hpKey(t)]}));
  const record = extra => {
    const observed = extra.miss || extra.cant || extra.protect ? [] : observedHp;
    commit((b, forme) => addAct(b, {...base, ...extra, ...(forme ? {mega: true, megaForme: forme} : {}), ...(observed.length ? {observedHp: observed} : {})}, usage));
  };
  const hpInputs = hpTargets.map(t => <ObservedHP key={hpKey(t)} battle={battle} target={t} compact={hpTargets.length === 1 && t.side === side && t.mon === mon} value={act.resultHp?.[hpKey(t)]} onChange={value => set({resultHp: {...act.resultHp, [hpKey(t)]: value}})} />);
  // ふかしのこぶし・かんつうドリル: 接触技はまもるを貫いて 1/4 のダメージ (チャンピオンズ)
  const pierceable = damaging && tgt && mv.fl?.includes('contact') && ['unseenfist', 'piercingdrill'].includes(currentAbility(buildOf(battle, side, mon), condOf(battle, side, mon)));
  const fail = k => {
    if (k === 'protect' && pierceable) { set({stage: 'hp', pierce: true, hp: null}); return; }
    record({[k]: true});
  };
  // 変化技は結果を記録。攻撃技は選択直後からHPを入力できる。
  const confirm = () => {
    if (!damaging || !tgt) { record({inflict: act.inflict || '', to: PIVOT_MOVES.has(act.move) ? act.to : null, forceTo: FORCE_MOVES.has(act.move) ? act.forceTo : undefined, revive: act.move === 'revivalblessing' ? act.revive : undefined}); return; }
    set({stage: 'hp', hp: null});
  };
  const tb = tgt ? buildOf(battle, tgt.side, tgt.mon) : null, tc = tgt ? condOf(battle, tgt.side, tgt.mon) : null;
  // 発動ボタン (使用した/発動した) は受ける側パネルの持ち物・特性セレクタの下に出す (triggerButtons)。
  // 記録は act.defItem / act.defAbility 経由で save() が従来どおり行う。
  const save = () => {
    const hp = act.hp == null ? null : Math.max(0, Math.min(100, act.hp));
    const extra = {hpAfter: act.afterResidual ? undefined : hp ?? undefined, hpUnknown: act.afterResidual || hp == null || undefined, ...(act.afterResidual && hp != null ? {endHp: {...tgt, hpAfter: hp}} : {}), pierce: act.pierce || undefined, secFx: act.secFx.length ? act.secFx : undefined, inflict: act.inflict || '', selfFx: sureSelfFx(battle, side, mon, tgt, act.move, hp), exact: tgt.side === 'me'};
    const ownHp = observedHp.find(h => h.side === side && h.mon === mon);
    if (ownHp) extra.atkHpAfter = ownHp.hpAfter;
    if ((hp == null || act.afterResidual) && variableFx && !ownHp) extra.selfHpUnknown = true;
    if (act.defItem) extra.defItem = {item: act.defItem, consumed: consumable(act.defItem)};
    if (act.defAbility) extra.defAbility = act.defAbility;
    if (act.defItem === 'focussash' || act.defAbility === 'sturdy') { extra.endured = true; delete extra.hpAfter; delete extra.hpUnknown; }
    if (PIVOT_MOVES.has(act.move)) extra.to = act.to;
    if (FORCE_MOVES.has(act.move)) extra.forceTo = act.forceTo;
    if (act.eject?.to != null) extra.eject = act.eject;
    if (act.cst) { extra.contactStatus = act.cst.st; extra.contactAbility = act.cst.ab; }
    record(extra);
  };
  // 当たったあとの交代 (だっしゅつボタン・ききかいひ・にげごし / レッドカード) と、接触で受ける状態異常
  const tAbs = tgt ? (tgt.side === 'me' || tb.ability ? [currentAbility(tb, tc)] : dex.species[currentSpecies(tb, tc)]?.ab || []) : [];
  // 相手の持ち物が分からないときは、使用率に出てくる持ち物だけ候補にする
  const tItemMaybe = it => tgt && !tc.itemGone && (tb.item === it || (tgt.side === 'opp' && !tb.item && (ctx.views[tgt.mon]?.items || []).some(([id]) => id === it)));
  const ejects = damaging && tgt ? [
    tItemMaybe('ejectbutton') && ['ejectbutton', 'tgt'], tAbs.includes('emergencyexit') && ['emergencyexit', 'tgt'], tAbs.includes('wimpout') && ['wimpout', 'tgt'],
    tItemMaybe('redcard') && ['redcard', 'atk'],
  ].filter(Boolean) : [];
  const ejSide = act.eject ? (act.eject.who === 'atk' ? side : tgt.side) : null;
  const ejBench = ejSide ? benchOf(battle, ejSide).filter(i => !condOf(battle, ejSide, i)?.fainted) : [];
  const CONTACT_ST = {static: [['par', 'まひ']], flamebody: [['brn', 'やけど']], poisonpoint: [['psn', 'どく']], effectspore: [['psn', 'どく'], ['par', 'まひ'], ['slp', 'ねむり']]};
  const cst = damaging && tgt && mv.fl?.includes('contact') && !condOf(battle, side, mon).status ? tAbs.flatMap(ab => (CONTACT_ST[ab] || []).map(([st, l]) => ({ab, st, l}))) : [];
  const fbench = FORCE_MOVES.has(act.move) && tgt ? benchOf(battle, tgt.side).filter(i => !condOf(battle, tgt.side, i)?.fainted) : [];
  // とんぼがえり等で交代先、ドラゴンテール等で出てきたポケモンが必要なら、選ぶまで記録しない
  const pivotBench = PIVOT_MOVES.has(act.move) ? benchOf(battle, side).filter(i => !condOf(battle, side, i)?.fainted) : [];
  const willFaint = act.hp === 0;
  const dead = act.move === 'revivalblessing' ? benchOf(battle, side).filter(i => condOf(battle, side, i)?.fainted) : [];
  const needTo = pivotBench.length > 0 && act.to == null;
  const needForce = FORCE_MOVES.has(act.move) && !willFaint && fbench.length > 0 && act.forceTo == null;
  const blocked = act.stage === 'hp' && (needTo || needForce || (act.eject && act.eject.to == null));
  const sec = (mv?.sec || []).flatMap(e => {
    const out = [];
    if (e.st) for (const st of [].concat(e.st)) out.push({e: {st}, label: STATUS_OPTS.find(x => x[0] === st)?.[1] || st});
    if (e.bo) out.push({e: {bo: e.bo}, label: `相手の${Object.entries(e.bo).map(([k, v]) => `${k.toUpperCase()}${v > 0 ? '+' : ''}${v}`).join(' ')}`});
    if (e.sb) out.push({e: {sb: e.sb}, label: `自分の${Object.entries(e.sb).map(([k, v]) => `${k.toUpperCase()}${v > 0 ? '+' : ''}${v}`).join(' ')}`});
    if (e.vo === 'flinch') out.push({e: {vo: 'flinch'}, label: 'ひるみ'});
    return out;
  });
  const secOn = x => act.secFx.some(y => JSON.stringify(y) === JSON.stringify(x.e));
  // 予測表示の対象は「盤面に表示されている受ける側」: 受ける側が控えをプレビュー中なら
  // そのポケモン (preds は PlayBoard がその対象で計算済み)、そうでなければ記録対象 (act.tgt)。
  // プレビューは表示だけの切り替えで、技の記録対象 (act.tgt) は変えない。
  const effTgt = preview && tgt && preview.side === tgt.side && preview.to !== tgt.mon ? {side: tgt.side, mon: preview.to} : tgt;
  const viewPreds = preds;
  const viewHp = effTgt ? (condOf(battle, effTgt.side, effTgt.mon)?.hp ?? 100) : 100;
  const viewMax = effTgt?.side === 'me' ? maxHPOf(battle, effTgt.mon) : null;
  // 表示するシナリオは最小と最大の2行だけ (ダメージタブと同じラベル)。
  // 想定配分で計算する技は最小=最大になるので1行 (想定配分) に畳む
  const assumed = viewPreds?.base?.rangeMode === 'assumed';
  const scenRows = assumed ? [['min', '想定配分']]
    : side === 'me' ? [['min', '耐久全振り'], ['max', '耐久無振り']]
    : [['min', '最小側'], ['max', '最大側']];
  const scen = act.scen === 'max' && !assumed ? 'max' : 'min';
  const onKeyDown = e => {
    if(e.key === 'Enter' && !e.isComposing && e.target?.type === 'number' && act.stage === 'hp' && !blocked && !disguiseOnly) {
      e.preventDefault(); if(!e.repeat) save();
    }
  };
  // 下部ストリップ (part='bottom'): 残りHPの横長バー・反動などの行動後HP・記録を、技リストと
  // 入力欄の両方にまたがる全幅で最下部に置く。操作系 (予測・結果チップ・交代先) は右カラム (main) 側。
  if (part === 'bottom') return (
    <div class="pl-act pl-act-bottom" onKeyDown={onKeyDown}>
      {((damaging && tgt) || (act.stage === 'hp' && (!disguiseOnly || act.manualDisguiseHp))) && <div class="pa-bottom-opts">
        {damaging && tgt && <Toggle small on={!!act.afterResidual} onChange={v => set({afterResidual: v})}>回復・定数ダメージ後のHP</Toggle>}
        {act.stage === 'hp' && (!disguiseOnly || act.manualDisguiseHp) && <button class="btn ghost sm pa-faint" onClick={() => set({hp:0})}>ひんし</button>}
      </div>}
      {act.stage === 'pick' && hpInputs}
      {act.stage === 'pick' && hpTargets.length > 0 && <small class="hint">HPは任意。空欄は未確認として記録し、あとで補正できます。</small>}
      {act.stage === 'pick' && <div class="btnrow pa-record"><button class="btn primary grow" disabled={(!damaging && (needTo || needForce)) || (act.move === 'revivalblessing' && dead.length > 0 && act.revive == null)} onClick={confirm}>記録</button></div>}
      {act.stage === 'hp' && disguiseOnly && <div class="disguise-record">
        <p>ばけのかわで防がれた場合は、残りHPの入力は不要です。</p>
        <button class="btn primary" disabled={needTo} onClick={() => record({to:act.to,forceTo:act.forceTo,selfFx:sureSelfFx(battle,side,mon,tgt,act.move,null).filter(k => ['lifeorb','helmet','roughskin'].includes(k) || k === 'recoil' && HALF_RECOIL.has(act.move))})}>ばけのかわを記録</button>
        <small class="muted">皮がはがれた状態とHPの減少を反映します。</small>
        <button class="btn ghost sm" onClick={() => set({manualDisguiseHp:!act.manualDisguiseHp})}>{act.manualDisguiseHp ? 'HP入力を閉じる' : '実際のHPを指定する'}</button>
      </div>}
      {act.stage === 'hp' && (!disguiseOnly || act.manualDisguiseHp) && <>
        <div class="pa-quick-fields">
        <HPInput label="残りHP" visibleLabel={`${SIDE_JA[tgt.side]}の残りHP`} sliderLabel="残りHPの調整" buttonLabel="残りHPの調整" value={act.hp == null ? null : targetValue} current={tgtHp*(tgtMax || 100)/100} max={tgtMax || 100} unit={tgtMax ? `/${tgtMax}` : '%'} onChange={n => n == null ? set({hp:null}) : changeTarget(n)} />
        {hpInputs}

        <small class="hint pa-unknown">分かったHPだけ入力。空欄は未確認で記録します。</small>
        </div>
        {blocked && <p class="hint warn">{needTo ? '交代先を選択' : '出てきたポケモンを選択'}</p>}
        <div class="btnrow pa-record"><button class="btn primary grow" disabled={blocked} onClick={() => save()}>記録</button></div>
      </>}
    </div>
  );
  return (
    <div class={cx('pl-act move',variableFx && 'variable-hp')} onKeyDown={onKeyDown}>
      {/* ヘッダー行はダブルの対象選択があるときだけ出す (取消は技の再タップで) */}
      {battle.format === 'double' && targetOptions.length > 1 && !['self', 'allies', 'allySide', 'all', 'foeSide'].includes(mv?.tg) && (
        <div class="pa-h"><span class="chips">{targetOptions.map(t => <button class={cx('chip sm', tgt?.side === t.side && tgt?.mon === t.mon && 'on')} onClick={() => { if (tgt?.side !== t.side || tgt?.mon !== t.mon) set({tgt: t, resultHp: {}, stage: mv?.c === 'Z' || (act.move === 'pollenpuff' && t.side === side) ? 'pick' : 'hp', hp: null, defItem: '', defAbility: '', forceTo: null, eject: null, cst: null, secFx: []}); }}>{targetOptions.some(x => x.side === side) && `${t.side === 'me' ? '自分' : '相手'} `}{nameOf(battle, t.side, t.mon)}</button>)}</span></div>
      )}
      {damaging && tgt && <>
        <section class="pa-predictions" aria-label="ダメージ予測">
          {effTgt !== tgt && <small class="muted pa-preview-note">{nameOf(battle, effTgt.side, effTgt.mon)}（プレビュー中）への予測（記録の対象は{nameOf(battle, tgt.side, tgt.mon)}のまま）</small>}
          <div class="pa-rows">
          {scenRows.map(([k, label]) => {
            const x = viewPreds?.[k];
            const o = outcome(x, viewHp, viewMax);
            return (
              <button class={cx('pa-row', scen === k && 'on', o?.ko)} aria-pressed={scen === k} onClick={() => set({scen: k})}>
                <span class="pa-lb">{label}</span>
                {!x?.ok ? <small class="muted">計算できません</small> : x.immune ? <small>効果なし</small> : o?.ko ? <small class={cx('pa-ko', o.ko)}>{o.ko === 'sure' ? '確定でひんし' : '乱数でひんし'}</small> : null}
              </button>
            );
          })}
          </div>
        </section>
      </>}
      {!damaging && <p class="muted">{act.move === 'pollenpuff' ? '味方のHPを半分回復' : '変化技'}{act.inflict ? ` (${STATUS_OPTS.find(x => x[0] === act.inflict)?.[1]})` : ''}</p>}
      <div class="chips pa-outcomes">
        {damaging && <Toggle small on={act.crit} onChange={v => set({crit: v})}>急所</Toggle>}
        <button class="chip sm" onClick={() => fail('miss')}>外し</button>

        <button class="chip sm" onClick={() => fail('cant')}>行動不能</button>
        <button class="chip sm" onClick={() => fail('protect')}>まもられた</button>
      </div>
      {act.move === 'revivalblessing' && (dead.length
        ? <div class="chips"><span class="muted">復活:</span>{dead.map(i => <button class={cx('chip sm', act.revive === i && 'on')} onClick={() => set({revive: act.revive === i ? null : i})}>{nameOf(battle, side, i)}</button>)}</div>
        : <p class="muted">ひんしのポケモンがいません</p>)}
      {pivotBench.length > 0 && <SwitchChoice battle={battle} side={side} mons={pivotBench} value={act.to} onChange={to => set({to})} label={`${SIDE_JA[side]}の交代先`} />}
      {fbench.length > 0 && !willFaint && <SwitchChoice battle={battle} side={tgt.side} mons={fbench} value={act.forceTo} onChange={forceTo => set({forceTo})} label="強制交代で出てきたポケモン" />}
      {act.stage === 'hp' && (!disguiseOnly || act.manualDisguiseHp) && <>
        {act.pierce && <p class="hint">まもるを貫通 (1/4)</p>}
        {sec.length > 0 && <div class="chips"><span class="muted">追加効果:</span>{sec.map(x => <button class={cx('chip sm', secOn(x) && 'on')} onClick={() => set({secFx: secOn(x) ? act.secFx.filter(y => JSON.stringify(y) !== JSON.stringify(x.e)) : [...act.secFx, x.e]})}>{x.label}</button>)}</div>}
        {ejects.length > 0 && <div class="chips"><span class="muted">交代:</span>{ejects.map(([k, who]) => <button class={cx('chip sm', act.eject?.reason === k && 'on')} onClick={() => set({eject: act.eject?.reason === k ? null : {reason: k, who, to: null}})}>{EJECT_JA[k]}</button>)}</div>}
        {act.eject && <div class="chips"><span class="muted">出てきた:</span>{ejBench.map(i => <button class={cx('chip sm', act.eject.to === i && 'on')} onClick={() => set({eject: {...act.eject, to: i}})}>{nameOf(battle, ejSide, i)}</button>)}</div>}
        {cst.length > 0 && <div class="chips"><span class="muted">接触:</span>{cst.map(x => <button class={cx('chip sm', act.cst?.st === x.st && act.cst?.ab === x.ab && 'on')} onClick={() => set({cst: act.cst?.st === x.st && act.cst?.ab === x.ab ? null : x})}>{abilityName(x.ab)}で{x.l}</button>)}</div>}
      </>}
    </div>
  );
}

/** 予想の結果: 今のHP → 残りの範囲、ひんしにできるか */
export function outcome(r, hp, max) {
  if (!r?.ok || r.status || r.immune) return null;
  const lo = Math.max(0, hp - r.maxPct), hi = Math.max(0, hp - r.minPct);
  const show = v => (max ? `${Math.round((max * v) / 100)}` : `${dispOf(v)}%`);
  const cur = r.defHP || 0;
  const rolls = (r.rolls || []).filter(Number.isFinite);
  let ko = '', koLabel;
  if (cur > 0 && (r.rangeMode === 'candidates' ? r.minPct >= hp : r.min >= cur)) { ko = 'sure'; koLabel = '確定でひんし'; }
  else if (cur > 0 && (r.rangeMode === 'candidates' ? r.maxPct >= hp : r.max >= cur)) {
    const p = rolls.length === 16 ? rolls.filter(x => x >= cur).length / 16 : null; // 連続技は1発ずつの乱数なので割合は出さない
    ko = 'maybe'; koLabel = r.rangeMode === 'candidates' ? '配分・乱数によってひんし' : `乱数でひんし${p != null ? ` (${Math.round(p * 1000) / 10}%)` : ''}`;
  } else koLabel = r.koText || '';
  return {from: max ? `${Math.round((max * hp) / 100)}` : `${dispOf(hp)}%`, to: lo === hi ? show(lo) : `${show(lo)}〜${show(hi)}`, ko, koLabel};
}

// ---- ターン終了 (右下) ----
export function TurnBar({battle, ctx, mut, usage, toast, focusSide}) {
  const t = openTurn(battle);
  const doneMe = sideDone(battle, 'me'), doneOpp = sideDone(battle, 'opp');
  const cands = useMemo(() => (t ? residualCandidates(battle, usage) : []), [battle]);
  const expiries = useMemo(() => (t ? expiryCandidates(battle) : []), [battle]);
  const [maybe, setMaybe] = useState({});
  const [exp, setExp] = useState({});
  const [ev, setEv] = useState(false);
  const [keep, setKeep] = useState(false);
  const [lastUndo, setLastUndo] = useState(null);
  const [skip, setSkip] = useState(false);
  const [resOrder, setResOrder] = useState({key: '', value: ''});
  const [stepHpInput, setStepHpInput] = useState({key: '', values: {}});
  const endHpKey = `${battle.id}:${t?.n ?? ''}`;
  const [endHpInput, setEndHpInput] = useState({key: '', values: {}});
  const endHp = endHpInput.key === endHpKey ? endHpInput.values : {};
  const changeEndHp = (key, value) => setEndHpInput(s => ({key: endHpKey, values: {...(s.key === endHpKey ? s.values : {}), [key]: value}}));
  const lostSide = ['opp', 'me'].find(side => faintedCount(battle, side) >= pickCount(battle.format));
  const sure = cands.filter(c => c.checked);
  const unsure = cands.filter(c => !c.checked);
  const hpMons = ['me', 'opp'].flatMap(side => battle.state.sides[side].active.filter(mon => mon != null && !condOf(battle, side, mon)?.fainted).map(mon => ({side, mon})));
  const sharedEffects = [...new Set(cands.filter(c => c.side === 'me').map(c => c.key))].filter(key => cands.some(c => c.side === 'opp' && c.key === key) && ['grassy', 'sand', 'leftovers', 'blacksludge', 'psn', 'tox', 'brn'].includes(key));
  const orderValue = resOrder.key === endHpKey ? resOrder.value : '';
  const orderParts = orderValue.split(':');
  const orderAllowed = battle.format === 'single' && sharedEffects.includes(orderParts[0]);
  const keyOf = c => `${c.side}${c.mon}${c.key}`;
  // 終了時の確認・任意入力は、関係する事象があるターンだけ出す。何もないターンは「ターン終了」1タップで終える。
  // 出さない項目は未入力のまま end() に渡る = 従来のデフォルトどおり (期限切れは続く扱い、未選択の処理は起きなかった扱い、HPは未確認のまま)。
  // 途中HP: 行が1件もない details は出さない (行は確定済みか「起きた?」で選んだ相手の処理だけ)
  const stepHpRows = cands.filter(c => c.side === 'opp' && !c.manualHP && (c.checked || maybe[keyOf(c)]));
  // 終了後HP: 逆算・推定に効くのは HP未確認がいる / 相手の終了時処理がある (前後の%から最大HPを絞る) / やどりぎ回復がある / 既に終了後HPが仕掛けてある ときだけ
  const endHpShown = !!t && (hpMons.some(c => condOf(battle, c.side, c.mon)?.hpUnknown) || (t.acts || []).some(a => a.in?.endHp) || cands.some(c => c.side === 'opp' || c.key === 'leechheal'));
  const orderShown = !!t && battle.format === 'single' && sharedEffects.length > 0;
  // 確認事項の件数 (チップ・期限切れは1件ずつ、入力グループは1件として数える)。0件なら何も出さない
  const checkCount = unsure.length + expiries.length + (orderShown ? 1 : 0) + (endHpShown ? 1 : 0) + (stepHpRows.length ? 1 : 0);
  const end = (incomplete = false) => {
    let log = [];
    const finalHp = {...Object.fromEntries((t?.acts || []).filter(a => a.in?.endHp).map(a => [`${a.in.endHp.side}${a.in.endHp.mon}`, a.in.endHp.hpAfter])), ...Object.fromEntries(Object.entries(endHp).filter(([, value]) => value != null))};
    mut(b => { log = finishTurn(b, usage, {incomplete, noOrder: incomplete, finalHp, resFirst: orderAllowed ? orderParts[1] : undefined, residual: [...sure, ...unsure.filter(c => maybe[keyOf(c)])].map(c => ({...c, hpAfter: stepHpInput.key === endHpKey && stepHpInput.values[keyOf(c)] !== '' ? stepHpInput.values[keyOf(c)] : undefined})), expiry: expiries.filter(x => exp[x.key] != null).map(x => ({key: x.key, ended: exp[x.key], n: x.n}))}) || []; });
    setMaybe({}); setExp({}); setSkip(false);
    toast(log.length ? log[log.length - 1] : 'ターンを終えました');
  };
  const nextUndo = undoPlan(battle);
  const undo = () => {
    let result;
    mut(b => { result = undoLast(b, usage); });
    if (!result) { toast('この記録は取り消せません'); return; }
    setMaybe({}); setExp({}); setResOrder({key:'',value:''});
    setEndHpInput({key:'',values:{}}); setStepHpInput({key:'',values:{}});
    setLastUndo({id:battle.id,label:result.label});
    toast(`取消：${result.label}。現在：${result.position}`);
  };
  // ターン数は FieldBar の大きな表示が担うので、ここは状態だけを短く出す
  const actCount = t ? t.acts.filter(a => a.type === 'move' || a.type === 'switch').length : 0;
  const currentPosition = t ? (doneMe && doneOpp ? '両者記録済み・終了前' : `入力中${actCount ? `・${actCount}行動記録済み` : ''}`)
    : battle.turns.length ? `ターン${battle.turns.at(-1).n}終了後・次はターン${turnNumber(battle)}` : '最初の行動の入力前';
  const undoControls = <div class="tb-undo">
    <span class="tb-undo-position">{currentPosition}</span>
    {nextUndo && <button class="btn tb-undo-button" onClick={undo} aria-label="1つ戻す" title={`取り消す内容：${nextUndo.label}`}>
      <span class="tb-undo-main">1つ戻す</span>
      <small class="tb-undo-next">{nextUndo.label}</small>
    </button>}
    {lastUndo?.id === battle.id && <small class="tb-undo-result" role="status">戻した内容：{lastUndo.label}</small>}
  </div>;
  if (lostSide && !keep) {
    const res = lostSide === 'opp' ? 'win' : 'lose';
    return (
      <div class={cx('turnbar game-over', res)}>
        {undoControls}
        <b class="go-title">{lostSide === 'opp' ? '勝ち！' : '負け'}</b>
        {t && t.acts.length > 0 && <button class="btn primary" onClick={() => { mut(b => { finishTurn(b, usage, {result:res}); }); }}>最後のターンを確定</button>}
        {!t && battle.kind !== 'sim' && battle.result !== res && <button class="btn primary" onClick={() => mut(b => { b.result = res; })}>結果を「{res === 'win' ? '勝ち' : '負け'}」にする</button>}
        <button class="btn ghost sm" onClick={() => setKeep(true)}>記録を続ける</button>
      </div>
    );
  }
  // 中央カラムの主役は「記録状況 → ターン終了」。確認事項は終了ボタンの下に1つの箱へまとめ、
  // 件数だけを終了ボタンの上に1行出して、主操作の位置が大きくずれないようにする。
  const checks = (sure.length > 0 || (t?.acts || []).some(a => a.in?.endHp) || checkCount > 0) && (
    <section class="tb-checks" aria-label="ターン終了時の確認">
      <h3 class="tb-checks-title">ターン終了時の確認{checkCount > 0 && <span class="tb-check-count">確認事項 {checkCount}件</span>}</h3>
      {sure.length > 0 && <div class="tb-auto">自動で処理: {sure.map(c => `${SIDE_JA[c.side]}${c.label}`).join('・')}</div>}
      {(t?.acts || []).filter(a => a.in?.endHp).map(a => <p class="hint tb-staged-hp">{SIDE_JA[a.in.endHp.side]}の終了後HP {Math.round(a.in.endHp.hpAfter)}% を使用</p>)}
      {t && endHpShown && <details class="tb-hp-inputs"><summary>終了後HP入力・推定 {hpMons.some(c => condOf(battle,c.side,c.mon).hpUnknown) && <span class="tag">HP未確認 {hpMons.filter(c => condOf(battle,c.side,c.mon).hpUnknown).length}体</span>}</summary><p class="hint">回復・定数ダメージが終わった後のHP。見逃した攻撃も条件が合えば逆算します。</p>{hpMons.map(c => <ObservedHP key={`${c.side}${c.mon}`} battle={battle} target={c} when="ターン終了後HP" value={endHp[`${c.side}${c.mon}`]} onChange={value => changeEndHp(`${c.side}${c.mon}`, value)} />)}</details>}
      {orderShown && <label class="field tb-order"><span>同じ処理の順番 → 素早さ推定</span><select class="input" aria-label="終了時の処理順" value={orderAllowed ? orderValue : ''} onChange={e => setResOrder({key: endHpKey, value: e.currentTarget.value})}><option value="">未確認</option>{sharedEffects.flatMap(key => ['me', 'opp'].map(side => <option value={`${key}:${side}`}>{cands.find(c => c.key === key).label}：{SIDE_JA[side]}が先</option>))}</select><small class="hint">異なる種類の処理の前後は比較しません。同速の可能性も残します。</small></label>}
      {t && stepHpRows.length > 0 && <details class="tb-step-hp"><summary>途中の相手HP → 能力Pt推定</summary><p class="hint">各処理の直後に見えた整数%だけ入力。回復とダメージが相殺されても、途中の変化から最大HPを絞れます。</p>{stepHpRows.map(c => <label class="field"><span>{c.label}の直後（%）</span><input type="number" class="input" min="0" max="100" step="1" inputMode="numeric" value={stepHpInput.key === endHpKey ? stepHpInput.values[keyOf(c)] ?? '' : ''} onInput={e => {const v=e.currentTarget.value; setStepHpInput(s => ({key:endHpKey, values:{...(s.key === endHpKey ? s.values : {}), [keyOf(c)]: v === '' ? '' : Math.max(0, Math.min(100, Math.round(Number(v))))}}));}} /></label>)}</details>}
      {unsure.length > 0 && <div class="chips tb-maybe"><span class="muted">起きた?</span>{unsure.map(c => <button class={cx('chip sm', maybe[keyOf(c)] && 'on')} onClick={() => setMaybe({...maybe, [keyOf(c)]: !maybe[keyOf(c)]})}>{SIDE_JA[c.side]} {c.label}</button>)}</div>}
      {expiries.map(x => (
        <div class="tb-exp"><span>{x.label} 終わった?</span><Seg small value={exp[x.key] == null ? '' : exp[x.key] ? 'y' : 'n'} options={[['', '—'], ['y', '終わった'], ['n', '続く']]} onChange={v => setExp({...exp, [x.key]: v === '' ? null : v === 'y'})} /></div>
      ))}
      {expiries.length > 0 && <p class="hint tb-exp-hint">5ターン目の確認です。「続く」を選ぶと、起こしたポケモンの持ち物が延長アイテムで確定し、8ターン目まで自動で数えます。持続が分かる効果は確認なしで自動的に終わります。</p>}
      {checkCount > 0 && <p class="hint tb-checks-note">任意です。未入力でもターン終了できます。</p>}
    </section>
  );
  return (
    <div class="turnbar">
      {undoControls}
      <div class="tb-status" role="group" aria-label="両者の記録状況">
        <button class={cx('tb-side me', doneMe && 'ok')} onClick={() => focusSide?.('me')} title={doneMe ? '自分は記録済み。自分の盤面へ移動' : '自分は未入力。自分の盤面へ移動'} aria-label="自分の盤面へ"><span class="tb-side-name">自分</span><span class="tb-side-state">{doneMe ? '✓ 記録済み' : '未入力'}</span></button>
        <button class={cx('tb-side opp', doneOpp && 'ok')} onClick={() => focusSide?.('opp')} title={doneOpp ? '相手は記録済み。相手の盤面へ移動' : '相手は未入力。相手の盤面へ移動'} aria-label="相手の盤面へ"><span class="tb-side-name">相手</span><span class="tb-side-state">{doneOpp ? '✓ 記録済み' : '未入力'}</span></button>
      </div>
      {checkCount > 0 && <p class="tb-check-strip">確認事項 {checkCount}件<span>任意</span></p>}
      <button class="btn primary tb-end" disabled={!t || !doneMe || !doneOpp} onClick={() => end()}>ターン終了</button>
      {(!t || !doneMe || !doneOpp) && <button class="btn ghost tb-skip" onClick={() => setSkip(true)}>未入力のまま次へ</button>}
      {checks}
      <button class="btn ghost sm tb-manual" onClick={() => setEv(true)} title="持ち物・HP・状態異常・ランク・壁など、技入力以外で起きた変化を手で記録します">変化を手動記録…</button>
      {skip && <Confirm title="未入力のまま次のターンへ" message="未記録の行動や入力途中の内容は保存されません。このターンは未入力ありとして残し、行動順からの推定は行いません。" okLabel="次のターンへ" onOk={() => end(true)} onClose={() => setSkip(false)} />}
      {ev && <Sheet title="変化を手動記録" onClose={() => setEv(false)} wide><EventForm battle={battle} mut={mut} usage={usage} toast={m => { toast(m); setEv(false); }} /></Sheet>}
    </div>
  );
}
