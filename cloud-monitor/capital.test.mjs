import a from "node:assert/strict";
import {runV24,statusV24} from "./v24.mjs";
const slot = Math.floor(Date.now()/300000)*300;
const legacy = {startedAt:slot-900,lastSlot:slot-300,lastRun:slot-290,balance:28500,
  peak:31000,drawdown:2500,streak:2,blocked:"Bloqueio anterior",checks:3,
  failureCount:0,missedSlots:0,failures:[],trades:[
    {id:"old",result:"LOSS",pnl:-1000,stake:1000,settledAt:slot-290,balance:28500}
  ]};
const initial = structuredClone(legacy);
let state = legacy;
const env = {AUDIT:{get:async()=>state&&structuredClone(state),put:async(k,v)=>{a.equal(k,"v24:state");state=JSON.parse(v)}}};
const candles = s=>Array.from({length:160},(_,i)=>[s-(i+1)*300,90,110,100,100,2]);
const status = async()=> (await statusV24(env)).json();
const tick=async(s,dir=0,close=100)=>runV24({scheduledTime:s*1000},env,()=>dir,{
  candles:async()=>candles(s).map(v=>v.with(4,close)),
  quote:async()=>({price:"100",time:new Date(s*1000+2500).toISOString()})
},()=>s*1000+3500);
let result=await status();
a.deepEqual(state,initial);
a.equal(result.initialBalance,30700);
a.equal(result.balance,29200);
a.equal(result.metrics.operationalPnl,-1500);
a.equal(result.metrics.observedExpectancy,-1500);
a.equal(result.capitalAdjustments[0].amount,700);
a.equal(result.capitalAdjustments[0].previousBalance,28500);
a.equal(result.capitalAdjustments[0].balance,29200);
await tick(slot,1);
await tick(slot+300,1);
a.deepEqual(state.trades,initial.trades);
a.equal(state.balance,29200);
a.equal(state.peak,31700);
a.equal(state.drawdown,2500);
a.equal(state.streak,2);
a.equal(state.blocked,"Bloqueio anterior");
a.equal(state.capitalAdjustments.length,1);

state=null;
result=await status();
a.equal(result.balance,30700);
a.equal(result.metrics.operationalPnl,0);
state={...result};
const qualified=state.multiAssetLabsV243["BTC/USD:M15"];
qualified.trades=Array.from({length:30},(_,i)=>({id:"lab-"+i,day:"old",result:"WIN",pnl:800}));
qualified.balance=54700;
qualified.peak=54700;
await tick(slot,1);
a.equal(state.trades[0].stake,1000);
a.equal(state.trades[0].signalLatencyMs,3500);
a.equal(state.trades[0].quoteLatencyMs,1000);
await tick(slot+900,1,99);
a.equal(state.balance,29700);
a.equal(state.trades.length,1);
a.equal(state.trades[0].result,"LOSS");
a.equal(state.capitalAdjustments.length,1);
for(let i=1;i<3;i++){
 await tick(slot+i*86400,1);
 await tick(slot+i*86400+900,1,99);
}
a.equal(state.balance,27700);
a.match(state.blocked,/Queda de R\$30/);
console.log("OK: migração idempotente, ajuste separado, histórico intacto, latência e limite de risco.");
