// 対戦フェーズ: 横幅があれば自分と相手の盤面を横並びにする。ターン操作は共通。
import {useMemo, useState} from 'preact/hooks';
import {dex, speciesName, STAT_JA, STAT_KEYS, natureMod, natureName} from '../engine/dex.js';
import {currentSpecies} from '../engine/calc.js';
import {condOf} from '../engine/battle.js';
import {estimateStats, bulkPatterns, speedBranches} from '../engine/estimate.js';
import {cx} from './common.jsx';
import {OppSheet} from './battle.jsx';
import {MonEditor} from './teams.jsx';
import {PlayBoard} from './play.jsx';
import {BoostRow} from './boostrow.jsx';

export function Arena({battle, ctx, mut, usage, toast, wide, onDelete, store, center}) {
  const [sheet, setSheet] = useState(null);
  const p = {battle, ctx, mut, usage, toast, setSheet, onDelete, store, center};
  return (
    <div class={cx('arena', wide && 'wide')}>
      <div class="ar-center"><PlayBoard {...p} /></div>
      {sheet && sheet.side === 'opp' && battle.opp[sheet.idx] && <OppSheet battle={battle} idx={sheet.idx} ctx={ctx} mut={mut} usage={usage} onClose={() => setSheet(null)} />}
      {sheet && sheet.side === 'me' && battle.my[sheet.idx] && (
        <MonEditor title="この対戦での自分の型" usage={usage} build={battle.my[sheet.idx]}
          onSave={bd => { mut(b => { b.my[sheet.idx] = bd; }); setSheet(null); }} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}

/** 相手の能力表 (中央の盤面と同じもの)。相手の詳細シートでも使う */
export function OppStatTable({battle, idx, forme, onBoosts}) {
  const opp = battle.opp[idx];
  const raw0 = condOf(battle, 'opp', idx) || {boosts: {}};
  const raw = forme ? {...raw0, forme} : raw0;
  const sid = currentSpecies(opp, raw);
  const s = dex.species[sid];
  const est = useMemo(() => estimateStats(opp, sid), [opp, sid]);
  const patterns = useMemo(() => bulkPatterns(opp), [opp]);
  const br = useMemo(() => speedBranches(opp, sid), [opp, sid]);
  if (!s || !est) return null;
  // 素早さのスカーフ分岐: 両分岐が生きていて絞り込みが効いている間は、推定Pt・実数値の行を
  // 分岐パターンごとに分ける (S列だけ分岐ごとの範囲、他の列は合算を繰り返す)。
  // 片方の分岐だけが残った場合は従来どおり1行表示で、注記で分岐の結論を示す。
  const narrowed = r => r && (r.valLo > br.full.valLo || r.valHi < br.full.valHi);
  const branchRows = br && !opp.item && !raw.itemGone && !br.merged && !s.mega && br.plain && br.scarf &&
    (narrowed(br.plain) || narrowed(br.scarf))
    ? [['スカーフなし', br.plain], ['スカーフ', br.scarf]] : null;
  const speNote = (() => {
    if (!br || branchRows || opp.item || raw.itemGone || br.merged || s.mega) return null;
    const rgv = r => (r.valLo === r.valHi ? `${r.valLo}` : `${r.valLo}〜${r.valHi}`);
    if (br.scarf && !br.plain) return `S実数値: スカーフ ${rgv(br.scarf)}（スカーフでないと説明がつかない）`;
    if (br.plain && !br.scarf && narrowed(br.plain)) return `S実数値: スカーフなし ${rgv(br.plain)}（スカーフは否定）`;
    return null;
  })();
  const rg = e => (e[0] === e[1] ? `${e[0]}` : `${e[0]}〜${e[1]}`);
  const fmtVal = r => (r.valLo === r.valHi ? `${r.valLo}` : `${r.valLo}〜${r.valHi}`);
  const ptRow = (label, branch) => (
    <tr class="est"><th>推定Pt{label && <small>{label}</small>}</th>{est.rows.map((r, i) => i === 5 && branch
      ? <td class="num known">{rg([branch.spLo, branch.spHi])}</td>
      : <td class={cx('num', r.known && 'known')}>{r.known ? rg([r.spLo, r.spHi]) : '—'}</td>)}</tr>
  );
  const realRow = (label, branch) => (
    <tr class="real"><th>実数値{label && <small>{label}</small>}</th>
      {STAT_KEYS.map((k, i) => {
        const st = raw.boosts?.[k] || 0;
        const r = i === 5 && branch ? branch : est.rows[i];
        const base = fmtVal(r);
        if (!st) return <td class={cx('num', (branch && i === 5 || est.rows[i].known) && 'known')}>{base}{est.rows[i].known && r.valLo === r.valHi && <small class="estimate-fixed">確定</small>}</td>;
        const up = v => Math.floor(st > 0 ? (v * (2 + st)) / 2 : (v * 2) / (2 - st));
        return <td class={cx('num', (branch && i === 5 || est.rows[i].known) && 'known', st > 0 ? 'pos' : 'neg')}>{fmtVal({valLo: up(r.valLo), valHi: up(r.valHi)})}<small>({base})</small></td>;
      })}
    </tr>
  );
  return (
    <div class="opp-estimate"><table class="mp-table">
      <thead><tr><th></th>{STAT_JA.map(l => <th>{l}</th>)}</tr></thead>
      <tbody>
        <tr><th>種族値</th>{s.bs.map(v => <td class="num">{v}</td>)}</tr>
        {branchRows
          ? branchRows.flatMap(([label, branch]) => [ptRow(label, branch), realRow(label, branch)])
          : [ptRow(null, null), realRow(null, null)]}
        {patterns.map(p => <tr class="est-pattern" title={`${natureName(p.nature)}・観測に合う配分の一例`}>
          <th>{p.labels.join('・')}<small>配分例 · Pt</small></th>
          {STAT_KEYS.map((key, i) => {const mod = natureMod(p.nature, key);return <td class="num">{p.sp[i]}{mod !== 1 && <span class={mod > 1 ? 'pos' : 'neg'}>{mod > 1 ? '↑' : '↓'}</span>}</td>;})}
        </tr>)}
        <BoostRow boosts={raw.boosts} onSave={onBoosts} />
      </tbody>
    </table>
    {speNote && <p class="estimate-note spe-branches">{speNote}</p>}
    {patterns.length > 0 && <p class="estimate-note">省Pt例：観測に合うH＋B／H＋Dが最少の配分。確定ではありません。↑↓は性格補正。</p>}
    </div>
  );
}
