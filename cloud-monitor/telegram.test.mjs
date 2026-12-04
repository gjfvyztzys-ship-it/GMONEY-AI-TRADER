import assert from "node:assert/strict";
import {notifyTelegram} from "./telegram.mjs";

const now=1800000000;
const prefix="v24:telegram:";
const code="1234567890abcdef";
const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(code))),n=>n.toString(16).padStart(2,"0")).join("");
const memory=new Map();
const env={TELEGRAM_BOT_TOKEN:"fixture",AUDIT:{
 async get(k,t){const value=memory.get(k);return value&&t==="json"?JSON.parse(value):value},
 async put(k,v){memory.set(k,v)}, async delete(k){memory.delete(k)}
}};
const make=(id,type,text,update_id=1)=>({update_id,message:{chat:{id,type},from:{id},text,date:now}});
const state={balance:30000,trades:[]};
let updates=[], sent=[], problem=null;
const request=async(url,options)=>{
 const method=url.split("/").at(-1);
 const p=JSON.parse(options.body);
 if(method==="getMe")return Response.json({ok:true,result:{username:"GmoneyAITrader_bot"}});
 if(method==="getUpdates")return Response.json({ok:true,result:updates});
 if(method==="sendMessage"){
  sent.push(p);
  if(problem)throw Error("unexpected transport failure");
  return Response.json({ok:true,result:{chat:{type:"private",id:p.chat_id},message_id:sent.length}});
 }
 assert.fail(method);
};
memory.set(prefix+"pair",JSON.stringify({issuedAt:now-100,expiresAt:now+500,digest}));
updates=[make(10,"private","/start"),make(-99,"group","/start "+code,2),make(20,"private","/start 0000000000000000",3)];
await notifyTelegram(state,env,now,request);
assert.equal(sent.length,0);
assert.equal(JSON.parse(memory.get(prefix+"pair")).offset,4);
updates=[make(42,"private","/start "+code,4)];
await notifyTelegram(state,env,now,request);
assert.equal(sent.length,1);
assert.equal(sent[0].chat_id,42);
assert.match(sent[0].text,/Teste de integração/);
assert.equal(memory.has(prefix+"pair"),false);
const welcome = JSON.parse(memory.get(prefix+"receipt:welcome"));
assert.equal(welcome.result,"sent");
assert.ok(Number.isFinite(welcome.apiLatencyMs) && welcome.apiLatencyMs >= 0);
assert.ok(Number.isFinite(welcome.notificationLatencyMs) && welcome.notificationLatencyMs >= 0);
assert.equal(welcome.occurredAt, now);
updates=[make(99,"private","/start "+code,5)];
await notifyTelegram(state,env,now,request);
assert.equal(sent.length,1);
const trade={id:"trade-1",direction:1,observedAt:now+20,expiresAt:now+900,result:"PENDENTE"};
await notifyTelegram({...state,trades:[trade]},env,now+25,request);
await notifyTelegram({...state,trades:[trade]},env,now+40,request);
assert.equal(sent.length,2);
assert.match(sent[1].text,/BTC\/USD · 🟢⬆️ CALL — ALTA/);
assert.match(sent[1].text,/Expiração/);
await notifyTelegram({...state,trades:[{...trade,id:"late"}]},env,now+300,request);
assert.equal(sent.length,2);
const ended={...trade,result:"LOSS",pnl:-1000,settledAt:now+910};
await notifyTelegram({balance:29000,trades:[ended],blocked:"Limite"},env,now+915,request);
assert.equal(sent.length,4);
assert.match(sent[2].text,/Resultado: ❌ LOSS — DERROTA/);
assert.match(sent[3].text,/Bloqueio de segurança/);
assert.ok(sent.every(s=>s.chat_id===42&&s.protect_content));
problem=true;
const failed={...ended,id:"failure",result:"EMPATE"};
await notifyTelegram({...state,trades:[failed]},env,now+915,request);
await notifyTelegram({...state,trades:[failed]},env,now+920,request);
assert.equal(sent.length,5);
assert.equal(JSON.parse(memory.get(prefix+"receipt:failure:result")).result,"telegram-unavailable");
console.log("OK: pareamento privado, rejeição de terceiros/grupos, teste, sinais, bloqueio, atraso e reenvio ambíguo.");
