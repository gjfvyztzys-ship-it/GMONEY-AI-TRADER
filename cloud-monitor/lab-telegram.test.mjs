import assert from "node:assert/strict";
import {notifyTelegram} from "./telegram.mjs";

const now = Math.floor(Date.now() / 1000);
const decisionAt = Math.floor(now / 300) * 300;
const prefix = "v24:telegram:";
const recipient = 42;
const kv = new Map([
  [prefix + "recipient", JSON.stringify({chatId: recipient, pairedAt: now - 3600})],
  [prefix + "attempt:welcome", "done"]
]);
const sent = [];
const env = {TELEGRAM_BOT_TOKEN: "dummy", AUDIT: {
  async get(key,type) { return type === "json" ? JSON.parse(kv.get(key) ?? "null") : kv.get(key); },
  async put(key,value) { kv.set(key,value); }
}};
const api = async (url,options) => {
  assert.ok(url.endsWith("/sendMessage"));
  const payload = JSON.parse(options.body);
  assert.equal(payload.chat_id, recipient);
  assert.equal(payload.protect_content, true);
  sent.push(payload.text);
  return Response.json({ok:true,result:{message_id:sent.length,chat:{id:recipient,type:"private"}}});
};
const trade = minutes => ({
  id: "test-M" + minutes, asset:"BTC/USD", phase: "V24.3", direction: -1,
  source:"Coinbase Exchange BTC-USD", decisionAt, observedAt:now-2,
  expiresAt:now+minutes*60, validUntil: now+30,
  expirationMinutes:minutes, entryPrice:12345.67, result:"PENDENTE"
});
const labs = Object.fromEntries([5,10,15].map((minutes,index) => [
  minutes,{minutes,trades:[
    ...Array.from({length:index},()=>({result:"WIN"})),
    trade(minutes)
  ]}
]));
labs["ETH/USD:M5"]={minutes:5,trades:[{...trade(5),asset:"ETH/USD",source:"Coinbase Exchange ETH-USD",direction:1}]};
const state = {balance:30700, trades:[], multiAssetLabsV243:labs};
await notifyTelegram(state,env,now,api);
await notifyTelegram(state,env,now,api);
assert.equal(sent.length,1);
assert.match(sent[0],/SINAL EXPERIMENTAL — NÃO VALIDADO — SOMENTE SIMULAÇÃO/);
assert.match(sent[0],/BTC\/USD · PUT · Coinbase Exchange BTC-USD/);
assert.match(sent[0],/ETH\/USD · CALL · Coinbase Exchange ETH-USD/);
assert.match(sent[0],/Identificação \(Brasília\):/);
assert.match(sent[0],/Preço de referência: .*12\.345,67/);
for(const [minutes,count] of [[5,1],[10,2],[15,3]]) {
  assert.match(sent[0],new RegExp("M"+minutes+".*Expiração:.*Válido até:.*"+count+" amostras"));
}
// An independently validated primary entry goes into the same notice.
const next=labs[10].trades.at(-1);
const qualified={...state,trades:[{...next,id:"validated-main"}]};
await notifyTelegram(qualified,env,now,api);
assert.equal(sent.length,1);
const groupingKey=prefix+"attempt:v24.3:labs:signal:"+decisionAt;
kv.delete(groupingKey);
await notifyTelegram(qualified,env,now,api);
assert.equal(sent.length,2);
assert.match(sent[1],/Banca principal simulada: BTC\/USD M10 selecionada/);
// A retry never emits a second message just for the primary entry.
await notifyTelegram(qualified,env,now,api);
assert.equal(sent.length,2);
assert.equal(kv.has(prefix+"attempt:validated-main:signal"),false);

const settled=structuredClone(state);
for(const [minutes,outcome,pnl] of [[5,"WIN",800],[10,"LOSS",-1000],[15,"EMPATE",0]]) {
 Object.assign(settled.multiAssetLabsV243[minutes].trades.at(-1),{
   result:outcome, settledAt: now-1, expiresAt:now-10, pnl, exitPrice:12340
 });
}
await notifyTelegram(settled,env,now,api);
await notifyTelegram(settled,env,now+1,api);
assert.equal(sent.length,3);
assert.match(sent[2],/Resultados dos laboratórios/);
assert.match(sent[2],/M5 · WIN/);
assert.match(sent[2],/M10 · LOSS/);
assert.match(sent[2],/M15 · EMPATE/);

const late=structuredClone(state);
for(const lab of Object.values(late.multiAssetLabsV243)) {
 Object.assign(lab.trades.at(-1),{decisionAt:decisionAt+300,validUntil:now-1});
}
await notifyTelegram(late,env,now,api);
assert.equal(sent.length,3);

const originalClock=Date.now;
try {
 const deadline=now+4;
 let clock=now*1000;
 Date.now=()=>clock;
 const race=structuredClone(state);
 for(const lab of Object.values(race.multiAssetLabsV243)) {
  Object.assign(lab.trades.at(-1),{decisionAt:decisionAt+600,validUntil:deadline});
 }
 const put=env.AUDIT.put;
 env.AUDIT.put=async (key,value)=>{
   await put(key,value);
   if(key.includes(":attempt:v24.3:labs:signal:")) clock=(deadline+1)*1000;
 };
 await notifyTelegram(race,env,now,api);
 assert.equal(sent.length,3);
 assert.equal(JSON.parse(kv.get(prefix+"receipt:v24.3:labs:signal:"+(decisionAt+600))).result,"expired");
} finally {
 Date.now=originalClock;
}
console.log("OK: alertas experimentais abaixo de 30, campos completos, agrupamento, resultados, deduplicação e expiração durante a reserva.");
