import a from "node:assert/strict";
import {auditV25} from "./audit-v25.mjs";
import {journalKey} from "./experimental.mjs";

const slot=Math.floor(Date.now()/3600000)*3600-3600;
const t={id:"trade1",asset:"BTC/USD",expirationMinutes:5,strategy:"strategy-A",phase:"V24.3",
  decisionAt:slot,observedAt:slot+3,expiresAt:slot+300,settledAt:slot+305,
  direction:1,result:"LOSS",stake:1000,pnl:-1000,balance:29700,entryPrice:100,exitPrice:99};
const labWin={...t,id:"trade2",decisionAt:slot+300,observedAt:slot+303,settledAt:slot+605,
  result:"WIN",pnl:800,balance:30500};
const labTie={...t,id:"trade3",decisionAt:slot+600,observedAt:slot+603,settledAt:slot+905,
  result:"EMPATE",pnl:0,balance:30500};
const principal={...t,id:"main",strategy:"strategy-B",result:"WIN",pnl:800,balance:31500};
const s=new Map([
 ["v24:state",{trades:[principal],multiAssetLabsV243:{old:{asset:"BTC/USD",minutes:5,trades:[t]}}}],
 ["state",{rows:[{start:slot,observed:slot+4,dir:"PUT",result:"WIN",entry:100,exit:99}]}],
 [journalKey(slot),{entries:[t],results:[]}],
 [journalKey(slot+300),{entries:[labWin],results:[t]}],
 [journalKey(slot+600),{entries:[labTie],results:[labWin]}],
 [journalKey(slot+900),{entries:[],results:[labTie]}]
]);
let reads=0;
const env={MONITOR_READ_TOKEN:"fixture-only-test-token-1234567890",MONITOR_RATE_LIMIT:{limit:async()=>({success:true})},AUDIT:{
 async get(key){reads++;return Array.isArray(key)?new Map(key.map(k=>[k,s.get(k)??null])):s.get(key)},
 async list(){return {keys:[{name:journalKey(slot)}],list_complete:false,cursor:"page2"}},
 async put(){a.fail("audit must be read only")}
}};
const q="from="+slot+"&to="+(slot+3600);
const request=(path,token="fixture-only-test-token-1234567890",method="GET")=>auditV25(new Request("https://example.test/v25/audit/"+path,{
  method,headers:token?{authorization:"Bearer "+token}:{}
}),env);
a.equal((await request("records",null)).status,401);
a.equal((await request("records","wrong")).status,401);
a.equal((await request("records","fixture-only-test-token-1234567890","POST")).status,405);
a.equal(reads,0);
const cov=await (await request("coverage")).json();
a.equal(cov.coverage.backtest.available,false);
a.deepEqual(await (await request("index")).json(),{version:"V25",timezone:"America/Sao_Paulo",slots:[slot],nextCursor:"page2"});
const all=await (await request("records?"+q)).json();
a.equal(all.records.length,10);
a.equal(new Set(all.records.map(r=>r.id)).size,10);
a.equal(all.records.find(r=>r.id==="trade1:result").stream,"v24.3_daily");
const old=all.records.find(r=>r.stream==="v23"&&r.event==="result");
a.equal(old.pnlCents,null);
a.equal(old.settledAt,null);
a.equal(old.timeBasis,"entry_only");
const group=await (await request("report?"+q+"&group=strategy&strategy=strategy-A&scope=lab")).json();
const totals=group.report[0];
a.equal(totals.wins,1);
a.equal(totals.losses,1);
a.equal(totals.ties,1);
a.equal(totals.winRate,.5);
a.equal(totals.pnlCents,-200);
a.equal(totals.returnOnSettledStake,-200/3000);
a.equal(totals.drawdownCents,1000);
a.equal(totals.maxConsecutiveLosses,1);
a.equal((await request("report?"+q+"&scope=backtest").then(r=>r.json())).report.length,0);
a.equal((await request("records?from=0&to=3601")).status,400);
const csv=await request("records?"+q+"&format=csv&scope=principal");
a.match(csv.headers.get("content-type"),/text\/csv/);
a.match(await csv.text(),/"main:result","main","principal"/);
a.equal((await request("records?"+q+"&format=bad")).status,400);
console.log("OK: autenticação, só leitura, recuperação de streams, deduplicação, CSV/JSON e métricas sem inventar P&L legado.");
