import assert from "node:assert/strict";
import worker from "./worker.js";
import {records} from "./audit-v25.mjs";

const slot=Math.floor(Date.now()/300000)*300;
const entered=slot-900;
const legacy={last:slot,checks:[],rows:[{start:entered,observed:entered+2,dir:"CALL",result:"PENDENTE"}]};
const memory=new Map([["state",legacy]]);
const env={AUDIT:{
 get:async key=>Array.isArray(key)?new Map():memory.get(key),
 put:async(key,v)=>memory.set(key,JSON.parse(v))
}};
const clock=Date.now, net=globalThis.fetch;
try{
 Date.now=()=>slot*1000+5000;
 globalThis.fetch=async()=>Response.json(Array.from({length:200},(_,i)=>{
  const at=slot-(i+1)*300;
  return [at,99,103,100,at===slot-300?102:100,1];
 }));
 let task;
 await worker.scheduled({scheduledTime:slot*1000},env,{waitUntil:p=>task=p});
 await task;
 const row=memory.get("state").rows[0];
 assert.equal(row.result,"WIN");
 assert.equal(row.settledAt,slot+5);
 assert.equal(row.observed,entered+2);
 const before=await records(env.AUDIT,entered,slot,"lab");
 const after=await records(env.AUDIT,slot,slot+300,"lab");
 assert.ok(before.some(x=>x.event==="signal"&&x.stream==="v23"));
 assert.ok(!before.some(x=>x.event==="result"&&x.stream==="v23"));
 assert.ok(after.some(x=>x.event==="result"&&x.stream==="v23"&&x.timeBasis==="settled"));
 console.log("OK: um WIN legado entra no próximo intervalo incremental com o horário real em que foi registrado.");
}finally{Date.now=clock;globalThis.fetch=net}
