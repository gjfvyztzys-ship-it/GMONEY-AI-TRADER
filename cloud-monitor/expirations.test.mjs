import a from "node:assert/strict";
import {runV24,statusV24} from "./v24.mjs";
import {notifyTelegram} from "./telegram.mjs";

const D=86400, S=Date.parse("2026-12-06T08:00:00Z")/1000;
let state=null;
const archive=new Map();
const kv={get:async key=>key==="v24:state"?structuredClone(state):archive.get(key),
 put:async(key,value)=>{if(key==="v24:state")state=JSON.parse(value);else archive.set(key,JSON.parse(value))}};
const env={AUDIT:kv,V24_PAYOUT_PERCENT:"80"};
const status=async()=> (await statusV24(env)).json();
const closes=new Map();
const entryPrice="100";
let quoteCount=0, afterQuote=null;
const tick=(slot,{dir=1,age=6}={})=>{
 let now=slot*1000+age*1000;
 return runV24({scheduledTime:slot*1000},env,c=>c.at(-1)[5]===1?dir:0,{
  candles: async asset=>Array.from({length:160},(_,i)=>{
   const closeAt=slot-i*300, close=closes.get(closeAt)??100;
   return [closeAt-300,90,110,100,asset==="BTC/USD"?close:99,asset==="BTC/USD"?1:2];
  }),
  quote:async()=>{
   quoteCount++;
   if(afterQuote!==null)now=slot*1000+afterQuote*1000;
   return {price:entryPrice,time:new Date(slot*1000+4500).toISOString()};
  }
 },()=>now);
};
await tick(S);
a.equal(quoteCount,1);
a.equal(state.trades.length,0);
const labs=()=>[5,10,15].map(m=>state.experimentalV243.labs["BTC/USD:M"+m]);
a.deepEqual(labs().map(l=>l.pending[0].expiresAt-S),[300,600,900]);
a.ok(labs().every(l=>l.pending[0].validUntil===S+45));
await tick(S);
a.equal(quoteCount,1);
closes.set(S+300,101);closes.set(S+600,99);closes.set(S+900,100);
await tick(S+300,{dir:0});
a.deepEqual(labs().map(l=>l.stats.wins),[1,0,0]);
await tick(S+600,{dir:0});
await tick(S+900,{dir:0});
a.deepEqual(labs().map(l=>[l.stats.wins,l.stats.losses,l.stats.ties]),[[1,0,0],[0,1,0],[0,0,1]]);
a.deepEqual(labs().map(l=>l.balance),[31500,29700,30700]);
let report=await status();
a.deepEqual(report.expirationComparison.filter(l=>l.asset==="BTC/USD").map(l=>l.drawdown),[0,1000,0]);
a.deepEqual(report.expirationComparison.filter(l=>l.asset==="BTC/USD").map(l=>l.decided),[1,1,0]);
a.deepEqual(report.expirationComparison.filter(l=>l.asset==="BTC/USD").map(l=>l.samples),[1,1,1]);
a.ok(report.expirationComparison.every(l=>!l.eligible&&l.observedWinRate===null));
a.equal(quoteCount,1);

await tick(S+D,{age:46});
a.equal(quoteCount,1);
afterQuote=46;
await tick(S+D+300);
a.equal(quoteCount,2);
a.equal(state.failureCount,1);
a.equal(state.rejectionsV243.totals["BTC/USD"].SINAL_ATRASADO,1);
a.ok(labs().every(l=>l.samples===1));
afterQuote=null;

for(const [index,lab] of labs().entries()){
 const wins=[21,27,25][index];
 Object.assign(lab.evidence,{wins,losses:30-wins,pnl:wins*800-(30-wins)*1000});
 Object.assign(lab.stats,lab.evidence);
 lab.samples=30;
 lab.balance=30700+wins*800-(30-wins)*1000;
 lab.peak=lab.balance;
}
report=await status();
a.deepEqual(report.expirationComparison.filter(l=>l.asset==="BTC/USD").map(l=>l.eligible),[false,true,true]);
await tick(S+2*D);
a.equal(state.trades.length,1);
a.equal(state.trades[0].expirationMinutes,10);
a.equal(state.trades[0].evidence.decided,30);
a.equal(state.trades[0].evidence.wins,27);
a.ok(state.trades[0].evidence.lowerBound>state.trades[0].evidence.breakEven);
a.equal(state.trades[0].stake,1000);
a.equal(quoteCount,3);
await tick(S+2*D+900,{dir:0});
a.equal(state.trades.length,1);
state.blocked="Proteção vigente";
await tick(S+3*D);
a.equal(state.trades.length,1);
a.deepEqual(labs().map(l=>l.samples),[32,32,32]);

const now=Math.floor(Date.now()/1000);
const tkv=new Map([["v24:telegram:recipient",JSON.stringify({chatId:42,pairedAt:now-3600})],
 ["v24:telegram:attempt:welcome","true"]]);
const telegramEnv={TELEGRAM_BOT_TOKEN:"fixture",AUDIT:{
 get:async(k,t)=>t==="json"?JSON.parse(tkv.get(k)??"null"):tkv.get(k),
 put:async(k,v)=>tkv.set(k,v)
}};
const sent=[];
const api=async(url,opt)=>{
 a.match(url,/sendMessage$/);
 const p=JSON.parse(opt.body);sent.push(p.text);
 return Response.json({ok:true,result:{message_id:1,chat:{id:42,type:"private"}}});
};
const base={balance:30700,trades:[]};
const trade={...state.trades[0],result:"PENDENTE",observedAt:now-6,expiresAt:now+550,validUntil:now+30};
await notifyTelegram({...base,trades:[trade]},telegramEnv,now,api);
await notifyTelegram({...base,trades:[{...trade,id:"expired",validUntil:now-1}]},telegramEnv,now,api);
a.equal(sent.length,1);
a.match(sent[0],/BTC\/USD · 🟢⬆️ CALL — ALTA · M10/);
a.match(sent[0],/Válido até:/);
console.log("OK: três expirações independentes, WIN/LOSS/EMPATE, seleção com amostras anteriores, bloqueios globais e descarte de alertas vencidos.");
