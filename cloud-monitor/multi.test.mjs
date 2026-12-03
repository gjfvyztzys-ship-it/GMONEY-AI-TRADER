import assert from "node:assert/strict";
import {runV24,statusV24} from "./v24.mjs";
import {forexWeeklySession, markets} from "./markets.mjs";

const unix=s=>Date.parse(s)/1000;
assert.equal(forexWeeklySession(unix("2026-12-06T21:59:00Z")),false);
assert.equal(forexWeeklySession(unix("2026-12-06T22:00:00Z")),true);
assert.equal(forexWeeklySession(unix("2026-07-05T20:59:00Z")),false);
assert.equal(forexWeeklySession(unix("2026-07-05T21:00:00Z")),true);
assert.equal(forexWeeklySession(unix("2026-12-04T22:00:00Z")),false);
assert.equal(forexWeeklySession(unix("2026-12-05T17:00:00Z")),false);
assert.equal(markets.filter(m=>m.active).length,4);
assert.equal(markets.filter(m=>m.otc).length,0);

const start=unix("2026-12-06T07:00:00Z");
let state=null;
let writes=0;
const archive=new Map();
let unavailable="XRP/USD";
const quoteCalls=[], candleCalls=[];
const env={AUDIT:{get:async key=>key==="v24:state"?structuredClone(state):archive.get(key),put:async(key,v)=>{
  if(key!=="v24:state"){archive.set(key,JSON.parse(v));return;}
  writes++;state=JSON.parse(v);
}}};
const close=(asset,slot)=>asset==="ETH/USD"&&slot>start+86400?101:100;
async function tick(slot, direction=1) {
 await runV24({scheduledTime:slot*1000},env,()=>({direction}),{
   candles:async asset=>{
     candleCalls.push(asset);
     if(asset===unavailable)throw Error("Coinbase indisponível");
     return Array.from({length:160},(_,i)=>[slot-(i+1)*300,90,110,100,close(asset,slot),1]);
   },
   quote:async asset=>{
     quoteCalls.push(asset);
     return {price:"100",time:new Date((slot+1)*1000).toISOString()};
   }
 },()=> (slot+5)*1000);
}
await tick(start);
assert.equal(writes,1);
assert.equal(candleCalls.length,4);
assert.deepEqual(quoteCalls.sort(),["BTC/USD","ETH/USD","SOL/USD"]);
assert.equal(Object.keys(state.multiAssetLabsV243).length,30);
assert.equal(state.trades.length,0);
assert.equal(state.rejectionsV243.totals["XRP/USD"].VELAS_INCOMPLETAS_OU_FONTE_INDISPONÍVEL,1);
assert.equal(state.rejectionsV243.totals["EUR/USD"].MERCADO_FECHADO,1);
for(const asset of ["BTC/USD","ETH/USD","SOL/USD"]) {
 const labs=Object.values(state.experimentalV243.labs).filter(l=>l.asset===asset);
 assert.deepEqual(labs.map(l=>l.pending[0].expirationMinutes),[5,10,15]);
}
await tick(start);
assert.equal(writes,1);
await tick(start+900,0);
assert.equal(writes,2);

const fund=(asset,minutes,wins,losses,drawdown,returnCents)=>{
 const lab=state.experimentalV243.labs[asset+":M"+minutes];
 Object.assign(lab.stats,{wins,losses,pnl:returnCents});
 Object.assign(lab.evidence,{wins,losses,pnl:returnCents});
 lab.samples=wins+losses;
 lab.balance=30700+returnCents;
 lab.drawdown=drawdown;
};
fund("BTC/USD",5,27,3,3000,18000);
fund("ETH/USD",10,27,3,1500,18000);
fund("SOL/USD",15,26,4,1000,24000);
fund("XRP/USD",15,29,0,0,23200);
unavailable=null;
await tick(start+86400);
assert.equal(state.trades.length,1);
assert.equal(state.trades[0].asset,"ETH/USD");
assert.equal(state.trades[0].expirationMinutes,10);
assert.equal(state.trades[0].evidence.decided,30);
assert.equal(state.rejectionsV243.totals["EUR/USD"].FONTE_GRATUITA_NÃO_VERIFICADA,1);
await tick(start+86400+600,0);
assert.equal(state.trades.length,1);
assert.equal(state.trades[0].result,"WIN");
assert.equal(state.balance,31500);
const result=await (await statusV24(env)).json();
assert.equal(result.marketCoverage.filter(m=>m.active).length,4);
assert.equal(result.expirationComparison.length,30);
assert.equal(result.expirationComparison.find(l=>l.asset==="XRP/USD"&&l.minutes===15).eligible,false);
assert.ok(result.expirationComparison.filter(l=>l.asset==="EUR/USD").every(l=>l.samples===0));
console.log("OK: 30 combinações, sessão Forex com DST, falha isolada, uma gravação por ciclo, desempate por risco e liquidação no ativo certo.");
