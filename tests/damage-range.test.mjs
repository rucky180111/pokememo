import test from 'node:test';
import assert from 'node:assert/strict';
import {newTeam,newBuild,newBattle,newOpp,normalizeBattle,sendOut,condOf} from '../src/engine/battle.js';
import {boardContext,attackTable} from '../src/engine/board.js';
import {damageRange,candidateSpreads} from '../src/engine/damage-range.js';
import {addAct,addEvent,replay,editAct} from '../src/engine/flow.js';
import {comboOf} from '../src/engine/assume.js';
function setup(){const team=newTeam();team.mons=[{...newBuild('garchomp'),moves:['earthquake','flamethrower']}];const b=newBattle({team});b.opp=[{...newOpp('umbreon'),moves:['seismictoss','icebeam']}];normalizeBattle(b);sendOut(b,'me',0,0);sendOut(b,'opp',0,0);return b;}
const mask=entries=>Array.from({length:99},(_,i)=>entries.includes(i)?'1':'0').join('');
test('壁を技として記録すると物理/特殊の計算に反映され、削除すると戻る',()=>{for(const [move,key,attack] of [['reflect','reflect','earthquake'],['lightscreen','lightScreen','flamethrower'],['auroraveil','auroraVeil','earthquake']]){const b=setup();if(move==='auroraveil')b.state.field.weather='Snow';const ctx=()=>boardContext(b);const max=()=>attackTable(ctx(),'me',0).targets[0].results[attack].max;const before=max();addAct(b,{side:'opp',mon:0,type:'move',move,sameTurn:true});assert.equal(b.state.sides.opp[key],true);assert.ok(max()<before*0.55);editAct(b,0,0,null);assert.equal(b.state.sides.opp[key],false);assert.equal(max(),before);}});
test('状態異常は技の記録だけで反映し、再生後も保つ。入力による明示的な抑止も尊重',()=>{const b=setup();addAct(b,{side:'opp',mon:0,type:'move',move:'willowisp',sameTurn:true});assert.equal(condOf(b,'me',0).status,'brn');const ctx=boardContext(b),burn=attackTable(ctx,'me',0).targets[0].results.earthquake.max;addEvent(b,{kind:'status',side:'me',mon:0,status:''});assert.ok(attackTable(boardContext(b),'me',0).targets[0].results.earthquake.max>burn);replay(b);assert.equal(condOf(b,'me',0).status,'');const b2=setup();addAct(b2,{side:'opp',mon:0,type:'move',move:'willowisp',inflict:'',sameTurn:true});assert.equal(condOf(b2,'me',0).status,'');});
test('無効タイプ・フィールド・既存状態を上書きしない',()=>{const b=setup();addAct(b,{side:'opp',mon:0,type:'move',move:'thunderwave',sameTurn:true});assert.equal(condOf(b,'me',0).status,'');b.state.field.terrain='Misty';addAct(b,{side:'opp',mon:0,type:'move',move:'toxic',sameTurn:true});assert.equal(condOf(b,'me',0).status,'');b.state.field.terrain='';addAct(b,{side:'opp',mon:0,type:'move',move:'toxic',sameTurn:true});assert.equal(condOf(b,'me',0).status,'tox');addAct(b,{side:'opp',mon:0,type:'move',move:'willowisp',sameTurn:true});assert.equal(condOf(b,'me',0).status,'tox');});
test('残ったHP×防御の相関候補すべてから範囲を求める',()=>{const b=setup();const pairs=[[0,comboOf(1,32)],[32,comboOf(1,0)],[16,comboOf(1.1,10)]];b.opp[0].statOk={def:Array.from({length:3267},(_,i)=>pairs.some(([h,c])=>i===h*99+c)?'1':'0').join('')};const ctx=boardContext(b),r=damageRange(ctx,'me',0,0,'earthquake');const candidates=candidateSpreads(b.opp[0],ctx.build('opp',0),'umbreon','def');assert.ok(candidates.length>1);let min=Infinity,max=-Infinity;for(const p of candidates){assert.ok(p.sp.reduce((a,v)=>a+v,0)<=66);const alt={...ctx.build('opp',0),nature:p.nature,sp:p.sp};const c={...ctx,build:(s,i)=>s==='opp'?alt:ctx.build(s,i)};const x=attackTable(c,'me',0,{only:{def:0,move:'earthquake'}}).targets[0].results.earthquake;min=Math.min(min,x.minPct);max=Math.max(max,x.maxPct);}assert.equal(r.minPct,min);assert.equal(r.maxPct,max);});
test('攻撃側の観測候補で範囲が狭まり、変更時にキャッシュを更新する',()=>{const b=setup(),ctx=boardContext(b);const wide=damageRange(ctx,'opp',0,0,'icebeam');b.opp[0].statOk={spa:mask([comboOf(1,10)])};const narrow=damageRange(ctx,'opp',0,0,'icebeam');assert.ok(narrow.minPct>=wide.minPct);assert.ok(narrow.maxPct<=wide.maxPct);assert.equal(narrow.lowBuild.sp[3],10);assert.equal(narrow.highBuild.sp[3],10);});
test('矛盾する性格や能力Pt合計は候補にしない。特殊技は想定配分と明示',()=>{const b=setup();b.opp[0].statOk={atk:mask([comboOf(1.1,32)]),spa:mask([comboOf(1.1,32)])};const ctx=boardContext(b);assert.equal(damageRange(ctx,'me',0,0,'earthquake').ok,false);assert.equal(damageRange(ctx,'opp',0,0,'foulplay').rangeMode,'assumed');});

test('オーロラベールは雪以外で失敗理由を示し、状態異常の反射とタイプ無効を扱う',()=>{const b=setup();const log=addAct(b,{side:'opp',mon:0,type:'move',move:'auroraveil',sameTurn:true});assert.equal(b.state.sides.opp.auroraVeil,false);assert.ok(log.some(x=>x.includes('ゆきではない')));b.opp[0].ability='magicbounce';addAct(b,{side:'me',mon:0,type:'move',move:'willowisp',sameTurn:true});assert.equal(condOf(b,'me',0).status,'brn');assert.equal(condOf(b,'opp',0).status,'');const fire=setup();fire.my[0].species='charizard';addAct(fire,{side:'opp',mon:0,type:'move',move:'willowisp',sameTurn:true});assert.equal(condOf(fire,'me',0).status,'');});

// 候補全体から極端を取るのではなく、最小側=「残りのPtをすべて耐久に振った配分」、最大側=「耐久無振りの配分」で範囲を作る
const bruteEnds=(ctx,move,stat)=>{const all=candidateSpreads(ctx.b.opp[0],ctx.build('opp',0),'umbreon',stat);let min=Infinity,max=-Infinity;for(const p of all){const alt={...ctx.build('opp',0),nature:p.nature,sp:p.sp};const c={...ctx,build:(s,i)=>s==='opp'?alt:ctx.build(s,i)};const x=attackTable(c,'me',0,{only:{def:0,move}}).targets[0].results[move];min=Math.min(min,x.minPct);max=Math.max(max,x.maxPct);}return{min,max};};
test('最小ダメージは残りのPtをすべて耐久に振ったとき、最大ダメージは耐久無振りのとき',()=>{const b=setup();const ctx=boardContext(b);const r=damageRange(ctx,'me',0,0,'earthquake');
  // 最小側: H・B は上限まで、余りはもう一方の耐久 (D) へ。耐久以外には回さない
  assert.equal(r.lowBuild.sp[0],32);assert.equal(r.lowBuild.sp[2],32);assert.equal(r.lowBuild.sp[1],0);assert.equal(r.lowBuild.sp[3],0);assert.equal(r.lowBuild.sp[5],0);
  assert.equal(r.lowBuild.sp.reduce((a,v)=>a+v,0),66);
  // 最大側: 耐久 (H・B・D) は無振り
  assert.equal(r.highBuild.sp[0],0);assert.equal(r.highBuild.sp[2],0);assert.equal(r.highBuild.sp[4],0);
  // 端の数値は、候補全体から求めた外側の範囲と一致する
  const ends=bruteEnds(ctx,'earthquake','def');assert.equal(r.minPct,ends.min);assert.equal(r.maxPct,ends.max);
  // 特殊技では D を参照し、余りは B へ
  const f=damageRange(ctx,'me',0,0,'flamethrower');assert.equal(f.lowBuild.sp[0],32);assert.equal(f.lowBuild.sp[4],32);assert.equal(f.lowBuild.sp.reduce((a,v)=>a+v,0),66);assert.equal(f.highBuild.sp[0],0);assert.equal(f.highBuild.sp[4],0);});
test('確定した配分があるときは、残りだけを耐久に回し、確定分は無振り側でも尊重する',()=>{const b=setup();b.opp[0].statOk={atk:mask([comboOf(1,32)])};const ctx=boardContext(b);const r=damageRange(ctx,'me',0,0,'earthquake');
  assert.equal(r.lowBuild.sp[1],32); // 攻撃32確定は前提のまま
  assert.equal(r.lowBuild.sp.reduce((a,v)=>a+v,0),66); // 残り34はすべて耐久 (H・B・D) へ
  assert.equal(r.lowBuild.sp[3],0);assert.equal(r.lowBuild.sp[5],0);
  assert.ok(r.lowBuild.sp[0]+r.lowBuild.sp[2]>=32);
  assert.equal(r.highBuild.sp[1],32);assert.equal(r.highBuild.sp[0],0);assert.equal(r.highBuild.sp[2],0); // 無振り側でも確定分は残る
  const ends=bruteEnds(ctx,'earthquake','def');assert.equal(r.minPct,ends.min);assert.equal(r.maxPct,ends.max);});
test('確定した耐久投資は、耐久無振りの側でも無振り扱いにしない',()=>{const b=setup();const combo=comboOf(1,20);b.opp[0].statOk={def:Array.from({length:3267},(_,i)=>i%99===combo?'1':'0').join('')};const ctx=boardContext(b);const r=damageRange(ctx,'me',0,0,'earthquake');
  assert.equal(r.highBuild.sp[2],20); // B20が確定しているので、最大側でも20のまま
  assert.equal(r.highBuild.sp[0],0);
  assert.equal(r.lowBuild.sp[2],20);assert.equal(r.lowBuild.sp[0],32); // 最小側は残りをH (と余りをD) へ
  assert.equal(r.lowBuild.sp.reduce((a,v)=>a+v,0),66);});
