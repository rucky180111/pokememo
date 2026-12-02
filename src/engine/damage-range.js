// ダメージの外側の範囲を求める。受ける側が相手のときは、配分シナリオを2つに固定する:
//   最小側 = 観測で確定していない残りの能力Ptをすべて耐久に最適な形で振ったとき (bulkScenarioSpreads の bulk)
//   最大側 = 耐久 (HP・防御・特防) を観測で確定した最小にしたとき = 耐久無振り (frail)
// どちらも観測マスク (statOk/speOk)、性格、能力Pt合計66を満たす配分の中から作り、確定済みの配分は前提として尊重する。
// 攻撃側が相手のときは、従来どおり攻撃能力の観測候補の両端で範囲を求める。
// 持ち物・特性はコンテキストの条件を固定する。未判明の全持ち物を網羅する範囲ではない。
import {dex,STAT_KEYS,SP_TOTAL,natureMod,statValue} from './dex.js';
import {currentAbility,currentSpecies} from './calc.js';
import {attackTable} from './board.js';
import {spreadDomains} from './spread-domains.js';

const cache = new WeakMap();
export function candidateSpreads(opp, base, sid, stat) {
  const signature=JSON.stringify([opp.statOk,opp.speOk]);
  let cached = cache.get(opp);
  if (!cached || cached.signature!==signature) {cached=new Map();cached.signature=signature;cache.set(opp,cached);}
  const key=`${sid}:${stat}:${base.item}`;
  if(cached.has(key))return cached.get(key);
  const si=STAT_KEYS.indexOf(stat), out=[];
  for(const block of spreadDomains(opp,base.item,true)) for(const value of block.choices[si-1]) {
    const sp=block.mins.slice();sp[si]=value;
    out.push({nature:block.nature,sp,hp:statValue(dex.species[sid].bs[0],block.h,1,true),value:statValue(dex.species[sid].bs[si],value,natureMod(block.nature,stat),false)});
  }
  // 同じ実数値の組をまとめる。通常技はHPと参照能力の大小に対して単調。
  const unique=[...new Map(out.map(v=>[`${v.hp}:${v.value}`,v])).values()];
  cached.set(key,unique);return unique;
}

/**
 * 受ける側 (相手) の配分シナリオ候補を、(HP・性格) の切り口ごとに2種類作る。
 * - bulk: 切り口の最小配分から、残りの能力Ptをすべて耐久に回した配分。
 *   まず技が参照する防御能力を上限まで上げ、余ればもう一方の防御能力も上げる (HPは切り口の軸として全切り口を列挙する)。
 * - frail: 切り口の最小配分のまま = 耐久は観測で確定した分だけ (耐久無振り)。
 * 戻り値は candidateSpreads と同じ {nature, sp, hp, value} の配列。
 * ダメージは HP と参照能力に対して単調なので、支配される候補 (HPも能力も以下) は落としてある。
 */
export function bulkScenarioSpreads(opp, base, sid, stat) {
  const si=STAT_KEYS.indexOf(stat), oi=stat==='def'?4:2; // oi: もう一方の防御能力 (def <-> spd)
  const bs=dex.species[sid].bs;
  const bulk=new Map(), frail=new Map();
  for(const block of spreadDomains(opp,base.item,true)) {
    const fsp=block.mins.slice();
    const fc={nature:block.nature,sp:fsp,hp:statValue(bs[0],fsp[0],1,true),value:statValue(bs[si],fsp[si],natureMod(block.nature,stat),false)};
    const fk=`${fc.hp}:${fc.value}`, pf=frail.get(fk);
    if(!pf||fc.sp[si]<pf.sp[si])frail.set(fk,fc); // 同じ (HP, 能力) なら参照能力のPtが小さい方を代表にする
    const bsp=block.mins.slice();
    let budget=SP_TOTAL-block.cost;
    for(const idx of [si,oi]) {
      if(budget<=0)break;
      let v=bsp[idx];
      for(const c of block.choices[idx-1]) if(c>v&&c-bsp[idx]<=budget)v=c;
      budget-=v-bsp[idx]; bsp[idx]=v;
    }
    const bc={nature:block.nature,sp:bsp,hp:statValue(bs[0],bsp[0],1,true),value:statValue(bs[si],bsp[si],natureMod(block.nature,stat),false)};
    const bk=`${bc.hp}:${bc.value}`, pb=bulk.get(bk);
    if(!pb||bc.sp[0]+bc.sp[si]+bc.sp[oi]>pb.sp[0]+pb.sp[si]+pb.sp[oi])bulk.set(bk,bc);
  }
  const prune=(map,maximize)=>{
    const arr=[...map.values()].sort((a,b)=>maximize?(b.hp-a.hp||b.value-a.value):(a.hp-b.hp||a.value-b.value));
    const out=[]; let best=maximize?-Infinity:Infinity;
    for(const c of arr) if(maximize?c.value>best:c.value<best){out.push(c);best=c.value;}
    return out;
  };
  return {bulk:prune(bulk,true),frail:prune(frail,false)};
}

function frontier(candidates, bulk) {
  if(!candidates.length)return [];
  if(!bulk) return [...new Set([candidates.reduce((a,b)=>a.value<b.value?a:b),candidates.reduce((a,b)=>a.value>b.value?a:b)])];
  // 片方の実数値だけが極端でも、HPと防御の相関を無視しない。
  const ends=[];
  for(const sign of [1,-1]) {
    const ordered=candidates.slice().sort((a,b)=>sign*(a.hp-b.hp || a.value-b.value));
    let best=sign===1?Infinity:-Infinity;
    for(const c of ordered)if(sign*c.value<sign*best){ends.push(c);best=c.value;}
  }
  return [...new Set(ends)];
}

const SPECIAL = new Set(['payback','boltbeak','fishiousrend','avalanche','brine','gyroball','electroball','foulplay','photongeyser','shellsidearm','terablast','waterspout','eruption','dragonenergy','flail','reversal','wringout','crushgrip','hardpress','finalgambit','endeavor','counter','mirrorcoat','metalburst','comeuppance','beatup','punishment']);
export function damageRange(ctx,side,attacker,defender,move,opts={}) {
  const mv=dex.moves[move], oi=side==='me'?defender:attacker;
  const base=ctx.build('opp',oi), cond=ctx.cond('opp',oi);
  const calc=c=>attackTable(c,side,attacker,{...opts,includeFainted:true,only:{def:defender,move}})?.targets[0]?.results[move];
  if(!mv||!base)return null;
  if(mv.c==='Z'||SPECIAL.has(move)||cond.transformed||ctx.ability(side,attacker)==='analytic') {
    const r=calc(ctx);return r?{...r,rangeMode:mv.c==='Z'?'status':'assumed'}:null;
  }
  const stat=side==='me' ? (mv.c==='P'||['psyshock','psystrike','secretsword'].includes(move)?'def':'spd') : move==='bodypress'?'def':mv.c==='P'?'atk':'spa';
  const calcSpread=spread=>{
    const alt={...base,nature:spread.nature,sp:spread.sp,natureMods:undefined};
    const c={...ctx,build:(sd,i)=>sd==='opp'&&i===oi?alt:ctx.build(sd,i)};
    c.ability=(sd,i)=>currentAbility(c.build(sd,i),c.cond(sd,i));
    return calc(c);
  };
  let low=null,high=null, count=0;
  if(side==='me') {
    // 受ける側が相手: 最小側は「残りの能力Ptをすべて耐久に振った」配分、最大側は「耐久無振り」の配分から求める
    const {bulk,frail}=bulkScenarioSpreads(ctx.b.opp[oi],base,currentSpecies(base,cond),stat);
    for(const spread of bulk) { const r=calcSpread(spread); if(!r?.ok)continue; count++; if(!low||r.minPct<low.r.minPct)low={r,spread}; }
    for(const spread of frail) { const r=calcSpread(spread); if(!r?.ok)continue; count++; if(!high||r.maxPct>high.r.maxPct)high={r,spread}; }
  } else {
    // 攻撃側が相手: 攻撃能力の観測候補の両端 (弱い側/強い側) から求める (従来どおり)
    const candidates=frontier(candidateSpreads(ctx.b.opp[oi],base,currentSpecies(base,cond),stat),false);
    for(const spread of candidates) {
      const r=calcSpread(spread);if(!r?.ok)continue;count++;
      if(!low||r.minPct<low.r.minPct)low={r,spread};
      if(!high||r.maxPct>high.r.maxPct)high={r,spread};
    }
  }
  if(!low||!high)return {ok:false,error:'観測条件に合う配分がありません'};
  return {...high.r,min:low.r.min,minPct:low.r.minPct,max:high.r.max,maxPct:high.r.maxPct,immune:high.r.max===0,rangeMode:'candidates',candidateCount:count,lowBuild:low.spread,highBuild:high.spread,lowResult:low.r,highResult:high.r,
    koText:low.r.minPct>=100?'全候補で確定1発':high.r.maxPct>=100?'1発の可能性あり':'',rolls:undefined,chance:null,guaranteed:low.r.minPct>=100};
}
