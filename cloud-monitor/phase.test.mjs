import assert from "node:assert/strict";
import worker,{evaluateSignal} from "./worker.js";
import {notifyTelegram} from "./telegram.mjs";

const candles = slot => Array.from({length:200},(_,i)=>{
  const close=i===199?98.8:100+(i%2===0?.1:-.1);
  return [slot-(200-i)*300,close-.075,close+.075,close,close,2];
});
const sunday = Date.parse("2026-12-06T07:00:00Z")/1000;
assert.equal(evaluateSignal(candles(sunday)),1);
const flat=candles(sunday).map(v=>[v[0],99.99,100.01,100,100,2]);
assert.equal(evaluateSignal(flat),0);
for(const at of ["2026-12-06T03:00:00Z","2026-12-06T07:00:00Z","2026-12-06T18:00:00Z","2026-12-06T19:00:00Z","2026-12-06T23:00:00Z"]){
 const slot=Date.parse(at)/1000;
 const old={start:slot-86400,observed:slot-86400,signal:0};
 const legacy={state:{rows:[],checks:[old],last:slot-86400}};
 const token="fixture-monitor-token-for-phase-tests";
 const env={MONITOR_READ_TOKEN:token,MONITOR_RATE_LIMIT:{limit:async()=>({success:true})},AUDIT:{get:async key=>legacy[key]&&structuredClone(legacy[key]),put:async(key,value)=>legacy[key]=JSON.parse(value)}};
 const realNow=Date.now, realFetch=globalThis.fetch;
 try {
  Date.now=()=>slot*1000+5000;
  globalThis.fetch=async path=>Response.json(path.endsWith("/ticker")
   ?{price:"99",time:new Date(slot*1000+1000).toISOString()}:candles(slot));
  let pending;
  await worker.scheduled({scheduledTime:slot*1000},env,{waitUntil:p=>pending=p});
  await pending;
  assert.deepEqual(legacy.state.checks[0],old);
  assert.equal(legacy.state.checks.at(-1).signal,1);
  assert.equal(legacy.state.rows.at(-1).phase,"V24.3");
  const updated=legacy["v24:state"];
  assert.equal(updated.trades.length,0);
  assert.deepEqual(Object.values(updated.experimentalV243.labs).filter(lab=>lab.pending.length).map(lab=>lab.pending[0].expirationMinutes),Array(4).fill([5,10,15]).flat());
  for (const lab of Object.values(updated.experimentalV243.labs).filter(lab=>lab.pending.length)) assert.equal(lab.pending[0].phase,"V24.3");
  const result=await (await worker.fetch(new Request("https://unit.test/v24/status",{headers:{Authorization:"Bearer "+token}}),env)).json();
  assert.equal(result.initialBalance,30700);
  assert.equal(result.stake,1000);
  assert.equal(result.validation.hours.length,24);
  const h=((slot-10800)/3600)%24;
  assert.equal(result.validation.hours[h].checks,1);
  assert.equal(result.validation.hours[h].signals,0);
  assert.ok(result.expirationComparison.every(lab=>lab.samples===(result.marketCoverage.find(m=>m.asset===lab.asset).active?1:0)&&!lab.eligible));
 }finally{Date.now=realNow;globalThis.fetch=realFetch}
}

const telegramKV=new Map([
 ["v24:telegram:recipient",JSON.stringify({chatId:7,pairedAt:sunday-7200})],
 ["v24:telegram:attempt:welcome","true"]
]);
const messages=[];
const env={TELEGRAM_BOT_TOKEN:"test",AUDIT:{
 get:async (k,t)=>t==="json"?JSON.parse(telegramKV.get(k)||"null"):telegramKV.get(k),
 put:async (k,v)=>telegramKV.set(k,v)
}};
const api=async (url,options)=>{
 assert.match(url,/\/sendMessage$/);
 const p=JSON.parse(options.body);messages.push(p.text);
 return Response.json({ok:true,result:{message_id:messages.length,chat:{type:"private",id:p.chat_id}}});
};
const validationV243={startedAt:sunday-1200,recentHours:{[sunday-3600]:{checks:4,failures:1,signals:0}}};
const state={validationV243,balance:30700,trades:[]};
await notifyTelegram(state,env,sunday+20,api);
await notifyTelegram(state,env,sunday+300,api);
await notifyTelegram(state,env,sunday+1900,api);
assert.equal(messages.length,1);
assert.match(messages[0],/Verificações: 4 · Falhas: 1 · Sinais simulados: 0/);
assert.equal(JSON.parse(telegramKV.get("v24:telegram:receipt:v24.3:hour:"+sunday)).result,"sent");
const signal={id:"madrugada",result:"PENDENTE",direction:1,observedAt:sunday+1300,expiresAt:sunday+2200};
await notifyTelegram({...state,trades:[signal]},env,sunday+1320,api);
assert.equal(messages.length,2);
assert.match(messages[1],/Sinal simulado/);
console.log("V24.3 OK: domingo, múltiplos horários nos dois motores, filtros, auditoria de fase, relatório sem sinal e alertas de madrugada.");
