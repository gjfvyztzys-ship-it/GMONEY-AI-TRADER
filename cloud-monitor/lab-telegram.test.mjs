import assert from "node:assert/strict";
import {notifyTelegram} from "./telegram.mjs";
import {journalKey} from "./experimental.mjs";

const now=Math.floor(Date.now()/1000), slot=Math.floor(now/300)*300;
const prefix="v24:telegram:";
const stores=new Map([[prefix+"recipient",JSON.stringify({chatId:42,pairedAt:now-3600})],[prefix+"attempt:welcome","done"]]);
const sent=[];
const env={TELEGRAM_BOT_TOKEN:"fixture",AUDIT:{
 get:async(k,t)=>t==="json"?JSON.parse(stores.get(k)??"null"):stores.get(k),
 put:async(k,v)=>stores.set(k,v)
}};
const send=async(url,options)=>{
  assert.ok(url.endsWith("/sendMessage"));
  const p=JSON.parse(options.body);
  assert.equal(p.chat_id,42);
  sent.push(p.text);
  return Response.json({ok:true,result:{message_id:sent.length,chat:{type:"private",id:42}}});
};
const trade=(asset,expirationMinutes, extra={})=>({
  asset,expirationMinutes,id:asset+":M"+expirationMinutes+":"+slot,
  direction:asset==="BTC/USD"?-1:1,decisionAt:slot,observedAt:now-2,
  expiresAt:now+expirationMinutes*60,validUntil:now+30,
  source:"Coinbase Exchange "+asset.replace("/","-"),entryPrice:12345.67,result:"PENDENTE",...extra
});
const btc=trade("BTC/USD",5),eth=trade("ETH/USD",10);
const entries=[btc,eth,trade("SOL/USD",15,{validUntil:now-1})];
const labs={"BTC/USD:M5":{samples:1},"ETH/USD:M10":{samples:2}};
const withBatch=(batch,trades=[])=>({balance:30700,trades,experimentalV243:{labs,pendingJournal:batch}});
const state=withBatch({slot,entries,results:[],daily:null},[eth]);
await notifyTelegram(state,env,now,send);
await notifyTelegram(state,env,now,send);
assert.equal(sent.length,1);
assert.match(sent[0],/SINAL EXPERIMENTAL — NÃO VALIDADO — SOMENTE SIMULAÇÃO/);
assert.match(sent[0],/BTC\/USD · 🔴⬇️ PUT — QUEDA · Coinbase Exchange BTC-USD/);
assert.match(sent[0],/ETH\/USD · 🟢⬆️ CALL — ALTA · Coinbase Exchange ETH-USD/);
assert.ok(!sent[0].includes("SOL/USD"));
assert.match(sent[0],/M5 · Expira.*Válido até.*1 amostras/);
assert.match(sent[0],/Banca principal simulada: ETH\/USD M10/);
let journal=JSON.parse(stores.get(journalKey(slot)));
assert.equal(journal.entries.length,3);
assert.equal(journal.alerts[0].result,"sent");
assert.ok(journal.alerts[0].latencyMs>=0);
assert.ok(!JSON.stringify(journal).includes("chat_id"));

const results=[
 {...btc,result:"LOSS",pnl:-1000,settledAt:now-1},
 {...eth,result:"WIN",pnl:800,settledAt:now-1},
 {...trade("SOL/USD",15),result:"EMPATE",pnl:0,settledAt:now-1}
];
const daily={day:"2026-12-03",opportunities:{"BTC/USD":1},
  signals:{"BTC/USD":3},performance:{"BTC/USD:M5":{asset:"BTC/USD",minutes:5,samples:1,wins:0,losses:1,ties:0,missing:0,pnl:-1000,maxStreak:1}},
  latency:{count:1,sum:1500,max:1500},failures:0,rejections:{FILTROS_TÉCNICOS:6}};
await notifyTelegram(withBatch({slot:slot+300,entries:[],results,daily}),env,now,send);
assert.equal(sent.length,3);
assert.match(sent[1],/BTC\/USD · M5 · 🔴⬇️ PUT — QUEDA · ❌ LOSS — DERROTA/);
assert.match(sent[1],/ETH\/USD · M10 · 🟢⬆️ CALL — ALTA · 🏆 WIN — VITÓRIA/);
assert.match(sent[1],/SOL\/USD · M15 · 🟢⬆️ CALL — ALTA · 🤝 EMPATE/);
assert.match(sent[2],/Relatório diário/);
assert.match(sent[2],/BTC\/USD 1 \(3 modalidades\)/);
assert.match(sent[2],/BTC\/USD M5 · 1 amostras · 0,0% \(0\/1\)/);
assert.match(sent[2],/perdas seguidas máx. 1/);
assert.match(sent[2],/média 1.50 s/);
assert.match(sent[2],/filtros técnicos: 6/);
journal=JSON.parse(stores.get(journalKey(slot+300)));
assert.equal(journal.results[0].pnl,-1000);
assert.equal(journal.alerts.length,2);
console.log("OK: alertas por coleta e agregação, resultado com perdas, recibo de latência, relatório diário e deduplicação.");
