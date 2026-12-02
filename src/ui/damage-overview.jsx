import {useMemo,useState} from 'preact/hooks';
import {dex,speciesName,moveName,itemName,abilityName,STAT_JA} from '../engine/dex.js';
import {currentAbility,currentSpecies} from '../engine/calc.js';
import {damageRange} from '../engine/damage-range.js';
import {attackTable} from '../engine/board.js';
import {replay,canReplay,ppLeft} from '../engine/flow.js';
import {Sprite,TypeChip,Toggle,Sheet,Empty,cx,fmtPct} from './common.jsx';
import {DamageLab} from './dmglab.jsx';

const WALLS=[['reflect','リフレクター'],['lightScreen','ひかりのかべ'],['auroraVeil','オーロラベール']];
const STATUS={brn:'やけど',par:'まひ',psn:'どく',tox:'もうどく',slp:'ねむり',frz:'こおり'};

// 与ダメージ (自分→相手) と被ダメージ (相手→自分) を左右に並べて一望する。
// 上部に両側の攻撃側ピッカーを置き、各パネルは攻撃側1体 × 相手6体の表。
// セルを押すと、その相手をもう一方のパネルの攻撃側に選び直しつつ内訳シートを開く。
export function DamageOverview({battle,ctx,mut,usage,toast}) {
 const [selected,setSelected]=useState({me:null,opp:null}),[formes,setFormes]=useState({}),[crit,setCrit]=useState(false),[detail,setDetail]=useState(null);
 const list=s=>s==='me'?battle.my:battle.opp;
 const current=s=>{const valid=i=>i!=null&&dex.species[list(s)[i]?.species];return valid(selected[s])?selected[s]:battle.state.sides[s].active.find(valid)??list(s).findIndex(b=>dex.species[b.species]);};
 const preview=useMemo(()=>{
  const c={...ctx,cond:(s,i)=>({...ctx.cond(s,i),...(formes[`${s}${i}`]!==undefined?{forme:formes[`${s}${i}`]}:{})})};
  c.ability=(s,i)=>currentAbility(c.build(s,i),c.cond(s,i));return c;
 },[ctx,JSON.stringify(formes)]);
 const selectForm=(s,i,forme)=>setFormes(prev=>({...Object.fromEntries(Object.entries(prev).filter(([k])=>!k.startsWith(s))),[`${s}${i}`]:forme}));
 const dcur=detail?(()=>{const c=preview.cond(detail.target.side,detail.target.idx);return c?.fainted?0:(c?.hp??100);})():100;
 const stateText=(s,i)=>[STATUS[preview.cond(s,i)?.status],...WALLS.filter(([k])=>battle.state.sides[s][k]).map(([,label])=>label)].filter(Boolean).join('・');
 if(!battle.my.some(b=>dex.species[b.species])||!battle.opp.some(b=>dex.species[b.species]))return <Empty>自分と相手のポケモンを登録すると、6体のダメージを一覧できます。</Empty>;
 const pickTarget=(side,t,move,r)=>{
  const opposite=side==='me'?'opp':'me';
  setSelected(p=>({...p,[opposite]:t.idx}));
  setDetail({side,atkIdx:current(side),move,target:t,r});
 };
 return <div class="damage-overview">
  <div class="damage-overview-head"><b class="damage-title">ダメージ表</b><Toggle small on={crit} onChange={setCrit}>急所</Toggle>{mut && canReplay(battle) && <button class="btn ghost sm" onClick={()=>{mut(b=>replay(b,usage));toast?.('全記録から推定を再計算しました');}}>推定を再計算</button>}<span class="muted">セルをタップで内訳</span>
   <details class="damage-help"><summary>範囲の見方</summary><p class="damage-range-help"><b>耐久全振りの最小〜耐久無振りの最大</b>　与ダメージは、受ける側の確定していない残りの能力Ptをすべて耐久（H・B・D）に最適配分した場合の最小ダメージから、耐久に振らなかった場合の最大ダメージまで（観測で確定した配分はそのまま前提）。被ダメージは攻撃側の配分候補の範囲です。持ち物・特性は現在の想定を固定。特殊な参照をする技は「想定配分」と表示します。各セルには配分別の2パターン（与ダメージは耐久全振り／耐久無振り、被ダメージは最小側／最大側）を分けて表示します。各パターンの下のバーは、その攻撃を受けた後の残りHPです。実色が残る分、赤い縞が失う分、枠で囲った帯が乱数で残りが揺れる範囲で、色は残りの多さで緑・黄・赤に変わります。満タンでない相手には現在のHPから引いた残りになります。</p></details>
  </div>
  <div class="damage-pickers">{['me','opp'].map(s=>{const i=current(s),bd=list(s)[i],fm=dex.species[bd?.species]?.megas||[];return <div class="damage-team-picker" key={s}>
   <div class="damage-team-label"><b class={s}>{s==='me'?'自分':'相手'}</b><span>{s==='me'?'与ダメージの攻撃側':'被ダメージの攻撃側'}</span></div>
   <div class="damage-team-icons">{list(s).map((b,i)=>dex.species[b.species]&&<button class={cx('damage-mon',i===current(s)&&'on')} aria-label={`${s==='me'?'自分':'相手'}の${speciesName(b.species)}を計算`} aria-pressed={i===current(s)} onClick={()=>setSelected(p=>({...p,[s]:i}))}><Sprite id={currentSpecies(preview.build(s,i),preview.cond(s,i))} size={32}/><small>{speciesName(b.species)}</small></button>)}</div>
   {!!fm.length&&<div class="damage-form-picker"><span>計算する姿</span><button class={cx('chip sm',!preview.cond(s,i).forme&&'on')} onClick={()=>selectForm(s,i,null)}>通常</button>{fm.map(f=><button class={cx('chip sm',preview.cond(s,i).forme===f&&'on')} aria-pressed={preview.cond(s,i).forme===f} onClick={()=>selectForm(s,i,f)}>{speciesName(f)}</button>)}</div>}
  </div>;})}</div>
  <p class="hint damage-forme-note">姿の切り替えは計算用です。対戦の記録は変更しません。天候・フィールド・壁・状態異常・能力ランクは盤面を反映します。</p>
  <div class="damage-duo">
   {['me','opp'].map(s=><DamagePanel key={s} side={s} battle={battle} preview={preview} idx={current(s)} crit={crit} focusedIdx={current(s==='me'?'opp':'me')} stateText={stateText} onPick={pickTarget}/>)}
  </div>
  <details class="damage-manual"><summary>配分・持ち物・特性を指定して詳しく計算</summary><DamageLab battle={battle} ctx={preview}/></details>
  {detail&&<Sheet title={`${moveName(detail.move)} → ${speciesName(detail.target.species)}`} onClose={()=>setDetail(null)}><div class="pad">
   {detail.r?.ok&&!detail.r.status?<><p class="big num">{fmtPct(detail.r.minPct)}〜{fmtPct(detail.r.maxPct)}%</p>{detail.r.rangeMode==='assumed'&&<HpBar cur={dcur} res={detail.r}/>}<p>{detail.r.rangeMode==='assumed'?'この技は現在の想定配分で計算しています。':detail.side==='me'?'最小は、観測で確定していない残りの能力Ptをすべて耐久（H・B・D）に最適配分した場合、最大は耐久に振らなかった場合のダメージです（確定済みの配分は前提として尊重します）。下の配分はそのときの配分です。':'攻撃側の観測条件に合う配分候補と、実際のダメージ乱数から求めた範囲です。下の配分は最小・最大を出す候補の一例です。'}</p>{(detail.side==='me'?[['耐久全振り',detail.r.lowResult,detail.r.lowBuild],['耐久無振り',detail.r.highResult,detail.r.highBuild]]:[['最小側',detail.r.lowResult,detail.r.lowBuild],['最大側',detail.r.highResult,detail.r.highBuild]]).map(([label,res,build])=>(res||build)&&<div class="damage-detail-scen"><p><b>{label}</b>：{res&&<><span class="num">{fmtPct(res.minPct)}〜{fmtPct(res.maxPct)}%</span>{res.koText&&`（${res.koText}）`}</>}{build&&<>{res&&<br/>}{dex.natures[build.nature]?.j||build.nature} / {build.sp.map((v,i)=>`${STAT_JA[i]}${v}`).join('・')} Pt</>}</p>{res&&<HpBar cur={dcur} res={res}/>}</div>)}</>:<p>{detail.r?.status?'変化技です。実際の効果は盤面で技を記録すると反映されます。':detail.r?.error||'計算できませんでした'}</p>}
   <h4>相手の計算条件</h4>{(()=>{const i=detail.side==='me'?detail.target.idx:detail.atkIdx,bd=preview.build('opp',i);return <p>持ち物：{itemName(bd.item)||'なし'}{!battle.opp[i].item?'（想定）':''}<br/>特性：{abilityName(preview.ability('opp',i))||'なし'}{!battle.opp[i].ability?'（想定）':''}</p>;})()}
   <p>{stateText(detail.target.side,detail.target.idx)||'受ける側の壁・状態異常なし'}</p>{(detail.target.notes||[]).map(note=><p class="hint">{note}</p>)}
  </div></Sheet>}
 </div>;
}

// セル用の短い確定数表記: 確率%や前置き (ばけのかわ・威力変動の注記) を落とす。全文は title と詳細シートに残す
const shortKo=res=>{
 if(!res?.koText)return '';
 return res.koText.split('・その後 ').pop().replace(/^威力[\d.]+\s*\([^)]*\)・/,'').replace(/\s*\([\d.]+%\)/g,'').replace(/\s*\(HP-1\/8\)/g,'');
};

// 受けた後の残りHPバー: 受ける側の現在HP (cur: 最大HPに対する%) から、そのシナリオのダメージを引いた残りを示す。
// 盤面のHPバーと同じ見せ方 — 実色は「残りうる上限 (hi)」まで、赤い縞は失う範囲、枠は乱数で残りが揺れる帯 [lo, hi]。
// 色は hi 基準 (50超: 緑 / 20超: 黄 / 以下: 赤) で、盤面と共通。
function HpBar({cur,res}) {
 const lo=Math.max(0,cur-res.maxPct),hi=Math.max(0,cur-res.minPct);
 const cls=hi>50?'g':hi>20?'y':'r';
 return <span class="damage-hpbar" role="img" aria-label={`受けた後の残りHP ${Math.round(lo)}〜${Math.round(hi)}%`}>
  <i class={cx('dhp-fill',cls)} style={{width:`${hi}%`}}/>
  {cur>lo&&<i class="dhp-pred" style={{left:`${lo}%`,width:`${cur-lo}%`}}/>}
  {hi>lo&&<i class="dhp-range" style={{left:`${lo}%`,width:`${hi-lo}%`}}/>}
 </span>;
}

// 配分シナリオ1件ぶん: ラベル + そのシナリオ内での乱数幅 (大きめ) / 残りHPバー + 短い確定数バッジ
// 確定数はバーの行の右端に置く (％の行に並べると幅が足りず潰れるため)
function ScenBlock({label,res,cls,cur}) {
 const ko=shortKo(res);
 return <span class={cx('damage-scen',cls)}>
  <span class="damage-scen-head">
   <span class="damage-scen-label">{label}</span>
   <span class="damage-scen-pct num">{fmtPct(res.minPct)}〜{fmtPct(res.maxPct)}<small>%</small></span>
  </span>
  <span class="damage-scen-bar-row">
   <HpBar cur={cur} res={res}/>
   {ko&&<span class={cx('damage-scen-ko',res.guaranteed&&'sure')} title={res.koText}>{ko}</span>}
  </span>
 </span>;
}

// 表示桁で2パターンの範囲が一致するか (一致するなら1行に畳む)
const sameScen=(a,b)=>!!a&&!!b&&fmtPct(a.minPct)===fmtPct(b.minPct)&&fmtPct(a.maxPct)===fmtPct(b.maxPct);

// 片側ぶんの表: 攻撃側 (idx) の技 × 相手6体
function DamagePanel({side,battle,preview,idx,crit,focusedIdx,stateText,onPick}) {
 const opposite=side==='me'?'opp':'me';
 const table=useMemo(()=>attackTable(preview,side,idx,{crit,includeStatus:true,includeFainted:true}),[preview,side,idx,crit]);
 const moves=(table?.moves||[]).slice(0,side==='me'?4:8);
 const ranges=useMemo(()=>moves.map(m=>({...m,cells:(table?.targets||[]).map(t=>({...t,r:damageRange(preview,side,idx,t.idx,m.id,{crit})}))})),[preview,side,idx,crit,table]);
 // 判明済みの技は記録から数えた残りPPも出す (相手は基本PP基準: ポイントマックスの有無は分からない)。
 // 推定技 (相手の未判明技) には付けない。
 const ppOf=m=>{
  if(side==='opp'&&!(battle.opp[idx]?.moves||[]).includes(m.id))return null;
  return ppLeft(battle,side,idx,m.id);
 };
 const atkSpecies=idx!=null?currentSpecies(preview.build(side,idx),preview.cond(side,idx)):null;
 return <section class={cx('damage-panel',side)}>
  <header class="damage-panel-head"><b>{side==='me'?'与ダメージ':'被ダメージ'}</b>{atkSpecies&&<span class="damage-panel-atk"><Sprite id={atkSpecies} size={24}/>{speciesName(atkSpecies)}</span>}{stateText(side,idx)&&<span class="damage-panel-effects">攻撃側：{stateText(side,idx)}</span>}</header>
  <div class="damage-move-grid">{ranges.map(m=>{const pp=ppOf(m);return <section class="damage-move" key={m.id}>
   <header><TypeChip type={dex.moves[m.id].t} small/><b>{moveName(m.id)}</b>{pp&&<span class={cx('damage-pp num',pp.left===0&&'out')} title={side==='opp'?'残りPP（記録した使用回数から・基本PP基準）':'残りPP（記録した使用回数から）'}>PP {pp.left}/{pp.max}{pp.left===0?'・PP切れ':''}</span>}<small>{dex.moves[m.id].c==='Z'?'変化技':`${dex.moves[m.id].c==='P'?'物理':'特殊'}・威力${dex.moves[m.id].bp || '変動'}`}</small></header>
   <div class="damage-six">{m.cells.map(t=>{const r=t.r;const tc=preview.cond(t.side,t.idx);const cur=tc?.fainted?0:(tc?.hp??100);const two=r?.rangeMode==='candidates'&&r.lowResult&&r.highResult&&!sameScen(r.lowResult,r.highResult);const scenLabels=side==='me'?['耐久全振り','耐久無振り']:['最小側','最大側'];return <button key={t.idx} class={cx('damage-target',t.idx===focusedIdx&&'focused',t.active&&'active')} onClick={()=>onPick(side,t,m.id,r)}>
    <span class="damage-target-name"><Sprite id={currentSpecies(preview.build(t.side,t.idx),preview.cond(t.side,t.idx))} size={28}/><b>{speciesName(currentSpecies(preview.build(t.side,t.idx),preview.cond(t.side,t.idx)))}</b>{preview.cond(t.side,t.idx).fainted&&<small>瀕死</small>}</span>
    {!r?.ok?<small class="muted">計算条件を確認</small>:r.status?<span class="muted">変化技</span>:r.immune?<b class="muted">効果なし</b>:two?<>
     <ScenBlock label={scenLabels[0]} res={r.lowResult} cls="low" cur={cur}/>
     <ScenBlock label={scenLabels[1]} res={r.highResult} cls="high" cur={cur}/>
    </>:<>
     <span class="damage-percent num">{fmtPct(r.minPct)}<span>〜</span>{fmtPct(r.maxPct)}<small>%</small></span>
     <HpBar cur={cur} res={r}/>
    </>}
    <span class="damage-cell-caption"><small class="damage-cell-note">{r?.rangeMode==='assumed'?'想定配分':two?'':r?.koText||''}</small>{stateText(t.side,t.idx)&&<small class="damage-cell-effects">{stateText(t.side,t.idx)}</small>}</span>
   </button>;})}</div>
  </section>;})}</div>
  {!moves.length&&<Empty>攻撃側の技が未登録です。盤面で技を登録してください。</Empty>}
 </section>;
}
