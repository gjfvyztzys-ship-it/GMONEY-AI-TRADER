import assert from "node:assert/strict";
import {runV24,statusV24,experimentalJournal} from "./v24.mjs";
import {journalKey} from "./experimental.mjs";
import {notifyTelegram} from "./telegram.mjs";

const kv=new Map(), writes=new Map();
const env={AUDIT:{
 get:async(key,type)=>type==="json"?JSON.parse(kv.get(key)??"null"):kv.get(key),
 put:async(key,value)=>{writes.set(key,(writes.get(key)??0)+1);kv.set(key,value)}
}};
const start=Date.parse("2026-12-06T20:00:00Z")/1000;
const key="BTC/USD:M15";
let state;
function closes(asset,slot) {return asset==="BTC/USD"&&slot>start ? 98:100}
const tick=async(slot,{signal=true,dispatch=true}={})=>{
 state=await runV24({scheduledTime:slot*1000},env,c=>c.at(-1)[5]===1&&signal?1:0,{
  candles:async(asset)=>Array.from({length:350},(_,i)=>{
    const t=slot-i*300;
    return [t-300,90,110,100,closes(asset,t),asset==="BTC/USD"?1:2]
  }),
  quote:async()=>({price:"100",time:new Date((slot+2)*1000).toISOString()})
 },()=> (slot+5)*1000);
 if(state&&dispatch)await notifyTelegram(state,env,slot+5);
 return state;
};
await tick(start);
await tick(start+300);
await tick(start+600);
assert.equal(state.trades.length,0);
const book=()=>state.experimentalV243;
assert.equal(book().labs[key].samples,3);
assert.equal(book().labs[key].pending.length,3);
assert.equal(new Set(book().labs[key].pending.map(t=>t.id)).size,3);
assert.equal(book().labs[key].pending.filter(t=>t.evidenceSample).length,1);
assert.equal(book().days["2026-12-06"].opportunities["BTC/USD"],3);
assert.equal(book().days["2026-12-06"].signals["BTC/USD"],9);

await tick(start+900,{signal:false});
await tick(start+1200,{signal:false,dispatch:false});
const interrupted=book().pendingJournal;
assert.ok(interrupted.results.some(t=>t.expirationMinutes===15&&t.result==="LOSS"));
assert.equal(kv.has(journalKey(start+1200)),false);
await tick(start+1500,{signal:false});
const recovered=JSON.parse(kv.get(journalKey(start+1200)));
assert.equal(recovered.alerts[0].result,"unconfirmed");
assert.ok(recovered.results.some(t=>t.result==="LOSS"&&t.pnl===-1000));
assert.equal(book().labs[key].stats.losses,3);
assert.equal(book().labs[key].stats.maxStreak,3);
assert.equal(book().labs[key].evidence.losses,1);
assert.equal(book().labs[key].pending.length,0);
assert.equal(state.balance,30700);
assert.equal(state.blocked,null);
assert.equal(writes.get(journalKey(start+1200)),1);

const reportSlot=Date.parse("2026-12-07T03:15:00Z")/1000;
await tick(reportSlot,{signal:false});
const archived=JSON.parse(kv.get(journalKey(reportSlot)));
assert.equal(archived.daily.day,"2026-12-06");
assert.equal(archived.daily.performance[key].losses,3);
assert.equal(archived.daily.performance[key].maxStreak,3);
assert.equal(archived.daily.performance[key].pnl,-3000);
assert.equal(archived.daily.signals["BTC/USD"],9);
assert.ok(archived.daily.rejections.FILTROS_TÉCNICOS>0);
await tick(reportSlot+300,{signal:false});
assert.equal(kv.has(journalKey(reportSlot+300)),false);
const api=await experimentalJournal(String(reportSlot),env);
assert.equal(api.status,200);
assert.equal((await api.json()).daily.day,"2026-12-06");
const publicState=await (await statusV24(env)).json();
const summary=publicState.expirationComparison.find(l=>l.asset==="BTC/USD"&&l.minutes===15);
assert.equal(summary.decided,3);
assert.equal(summary.evidenceDecided,1);
assert.equal(summary.eligible,false);
assert.equal(publicState.experimentalAudit.lastJournalSlot,reportSlot);
assert.equal(publicState.experimentalV243,undefined);
console.log("OK: oportunidades ilimitadas no dia, expirações sobrepostas, perdas preservadas, evidência diária e recuperação de arquivo.");
