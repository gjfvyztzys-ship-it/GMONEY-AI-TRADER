import assert from "node:assert/strict";
import {reportV26} from "./report-v26.mjs";
import {journalKey} from "./experimental.mjs";
import {mergePages,visibleReport,reportPage} from "../report-v26-model.mjs";

const when=Date.parse("2026-12-05T15:00:23Z");
const base=Date.parse("2026-12-05T03:00:00Z")/1000;
const kv=new Map();
let ops=0;
const original="normal-read-token-1234567890123456789";
const reportToken="separate-report-token-1234567890123456";
const fixture={
 MONITOR_READ_TOKEN:original,V26_REPORT_TOKEN:reportToken,MONITOR_RATE_LIMIT:{limit:async()=>({success:true})},
 AUDIT:{
  async get(key){ops++;return Array.isArray(key)?new Map(key.map(k=>[k,kv.get(k)])):kv.get(key)},
  async list({prefix,limit}){
   ops++;
   const keys=[...kv.keys()].filter(k=>k.startsWith(prefix)).sort();
   return {keys:keys.slice(0,limit).map(name=>({name})),list_complete:keys.length<=limit};
  },
  async put(){assert.fail("API de leitura escreveu no KV")}
 }
};
const rows=[];
for(let i=0;i<22;i++){
 const slot=base+i*300;
 const loss=i>=14&&i<=18;
 const type=loss?"LOSS":i===3?"EMPATE":"WIN";
 const pnl=loss?-1000:type==="EMPATE"?0:800;
 const signal={id:"v243-lab-"+i,decisionAt:slot,observedAt:slot+5,asset:"BTC/USD",
  expirationMinutes:5,expiresAt:slot+300,stake:1000,strategy:"reversao",direction:1,result:"PENDENTE"};
 const result={...signal,result:type,settledAt:slot+305,pnl};
 const batch=kv.get(journalKey(slot))??{slot,entries:[],results:[]};
 batch.entries.push(signal);kv.set(journalKey(slot),batch);
 kv.set(journalKey(slot+300),{slot:slot+300,entries:[],results:[result]});
 rows.push({event:"signal",scope:"lab",asset:"BTC/USD"},
  {event:"result",result:type,pnlCents:pnl,stakeCents:1000,scope:"lab",asset:"BTC/USD"});
}
const confirmed = kv.get(journalKey(base+300));
confirmed.daily = {day:"2026-12-04",performance:{"BTC/USD:M5":{wins:1}}};
confirmed.alerts = [{kind:"daily",result:"sent"}];
const unconfirmed = kv.get(journalKey(base+600));
unconfirmed.daily = {day:"2026-12-03",performance:{}};
unconfirmed.alerts = [{kind:"daily",result:"unconfirmed"}];

kv.set("v24:state",{balance:30700,trades:[]});
kv.set("state",{rows:[]});
const read=(q="",token=reportToken,method="GET")=>reportV26(new Request("https://fixture.test/v26/reports?"+q,{
 method,headers:token?{Authorization:"Bearer "+token}:{}
}),fixture,()=>when);
assert.equal((await read("",null)).status,401);
assert.equal((await read("",reportToken,"POST")).status,405);
assert.equal((await read("",original)).status,401);
assert.equal(ops,0);
const auth=(await read("scope=principal",reportToken));
assert.equal(auth.status,200);
assert.equal((await read("period=fish")).status,400);

async function collect(period) {
 let previous=0, more=null, start=null, groups=[], pages=0;
 do {
  const params=new URLSearchParams({period,scope:"lab",date:"2026-12-05",group:"asset"});
  if(more!==null){params.set("cursor",more);params.set("asOf",start.asOf);}
  const r=await read(params);
  const data=await r.json();
  assert.equal(r.status,200,JSON.stringify(data));
  if(start===null)start=data;
  if(previous)assert.equal(previous,data.pageFrom);
  previous=data.pageUntil;
  groups=mergePages(groups,data.accumulators);
  more=data.nextCursor;pages++;
  assert.ok(pages<10);
 }while(more!==null);
 assert.ok(pages>1);
 assert.equal(previous,start.to);
 return {start,groups:visibleReport(groups)};
}

for(const period of ["daily","weekly","monthly","all"]){
 const {start,groups}=await collect(period);
 const row=groups.find(x=>x.dimension==="asset");
 assert.equal(row.wins,16);
 assert.equal(row.losses,5);
 assert.equal(row.ties,1);
 assert.equal(row.signals,22);
 assert.equal(row.maxConsecutiveLosses,5);
 assert.equal(row.drawdownCents,5000);
 const direct=visibleReport(reportPage(rows,["asset"])).find(x=>x.dimension==="asset");
 assert.equal(row.pnlCents,direct.pnlCents);
 assert.equal(row.returnOnSettledStake,direct.returnOnSettledStake);
 const date=new Date((start.from-10800)*1000).toISOString().slice(0,10);
 assert.equal(date,({daily:"2026-12-05",weekly:"2026-11-30",monthly:"2026-12-01",all:"2026-12-05"})[period]);
}
const requested=await (await read("period=all&date=2026-12-03")).json();
assert.equal(new Date((requested.from-10800)*1000).toISOString().slice(0,10),"2026-12-03");
const empty=await (await read("scope=principal&period=all")).json();
assert.equal(empty.complete,true);
assert.deepEqual(empty.report,[]);
const older=await (await read("period=monthly&date=2026-01-15")).json();
assert.equal(older.nextCursor%300,0);
console.log("V26 OK: quatro períodos, autenticação, paginação sem lacunas, drawdown e perdas que cruzam páginas.");
