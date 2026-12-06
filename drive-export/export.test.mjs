import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const files=new Map(), properties=new Map([["GMONEY_READ_TOKEN","fixture-read-key-12345678901234567890"]]);
let actualReport=null;
let now=Date.parse("2026-12-05T15:11:00Z"), nextId=1, triggers=1, block=false, splitAll=false, calls=[];
const triggerIds=new Set(["legacy-hourly"]);
const fromLabel=label=>Date.parse(label+"T03:00:00Z")/1000;
const labelAt=epoch=>new Date((epoch-10800)*1000).toISOString().slice(0,10);
const baseline=fromLabel("2026-12-03")+3600;
const fixtureFor=q=>{
  const period=q.get("period"),date=q.get("date")??labelAt(now/1000);
  const base=fromLabel(date);
  const asOf=Number(q.get("asOf")??Math.floor(now/300000)*300);
  const from=period==="all"?baseline:base;
  const periodEnd=period==="daily"?base+86400:period==="weekly"?base+604800:
    period==="monthly"?fromLabel("2027-01-01"):asOf;
  const to=Math.min(periodEnd,asOf);
  const pageFrom=Number(q.get("cursor")??from);
  const split=fromLabel("2026-12-05")+13*3600;
  const pageUntil=splitAll&&period==="all"&&pageFrom<split&&split<to?split:to;
  const rows=[baseline+5,fromLabel("2026-12-05")+12*3600,fromLabel("2026-12-05")+13*3600]
    .filter(t=>t>=pageFrom&&t<pageUntil).flatMap(t=>[
      {scope:"lab",event:"signal",asset:"BTC/USD",entryHourBrasilia:12,timeframe:"M5",strategy:"reversao"},
      {scope:"lab",event:"result",result:"LOSS",asset:"BTC/USD",entryHourBrasilia:12,timeframe:"M5",
        strategy:"reversao",stakeCents:1000,pnlCents:-1000}
    ]);
  const accumulators=vm.runInContext("reportPage(fixtureRows)",contextWith(rows));
  return {version:"V26",mode:"SIMULADO",scope:"all",group:"all",timezone:"America/Sao_Paulo",
    period,from,to,asOf,pageFrom,pageUntil,nextCursor:pageUntil<to?pageUntil:null,report:accumulators,accumulators,
    simulatedAccount:{balanceCents:30700},basis:"simulação"};
};
const response=(status,body)=>({getResponseCode:()=>status,getContentText:()=>JSON.stringify(body)});
class Clock extends Date{
 constructor(...args){super(...(args.length?args:[now]));}
 static now(){return now;}
}
const content=(name)=>fs.readFileSync(new URL(name,import.meta.url),"utf8");
const context=vm.createContext({
  Date:Clock, console:{log(){}},
  PropertiesService:{getScriptProperties:()=>({
    getProperty:k=>properties.get(k)??null,setProperty:(k,v)=>properties.set(k,v)
  })},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
  ScriptApp:{
    getOAuthToken:()=>"google-fixture",
    getProjectTriggers:()=>[...triggerIds,"forex-fixture"].map(id=>({getHandlerFunction:()=>id==="forex-fixture"
      ?"sincronizarGmoneyForex":"sincronizarGmoney",getUniqueId:()=>id})),
    deleteTrigger:t=>{assert.notEqual(t.getUniqueId(),"forex-fixture");triggerIds.delete(t.getUniqueId());triggers--;},
    newTrigger:()=>({timeBased:()=>({everyMinutes:n=>{assert.equal(n,5);return {create:()=>{
      triggers++; triggerIds.add("five-minute"); return {getUniqueId:()=>"five-minute"};
    }};}})})
  },
  Utilities:{formatDate:d=>labelAt(d.valueOf()/1000),newBlob:(text,type,name)=>({text,type,name})},
  UrlFetchApp:{fetch(url,opt){
    assert.equal(opt.followRedirects,false);
    if(url.startsWith("https://www.googleapis.com/drive/v3/files/")) {
      assert.equal(opt.headers.Authorization,"Bearer google-fixture");
      const id=new URL(url).pathname.split("/").at(-1);
      return response(200,JSON.parse(files.get(id).body));
    }
    assert.ok(url.startsWith("https://gmoney-ia-worker.ttg498pwp2.workers.dev/v26/reports?"));
    assert.equal(opt.headers.Authorization,"Bearer "+properties.get("GMONEY_READ_TOKEN"));
    const q=new URL(url).searchParams;
    calls.push(Object.fromEntries(q));
    return block?response(429,{}):response(200,actualReport??fixtureFor(q));
  }},
  Drive:{
    Permissions:{list(id){return {permissions:files.get(id).permissions};}},
    Files:{
      list({q}){
        const [parent]=q.match(/'([^']+)' in parents/).slice(1), [id]=q.match(/value='([^']+)'/).slice(1);
        return {files:[...files.values()].filter(f=>f.parent===parent&&f.tag===id).map(({id,name,mimeType})=>({id,name,mimeType}))};
      },
      create(meta,blob){
        const id="file"+nextId++, file={id,name:meta.name,parent:meta.parents[0],tag:meta.appProperties.gmoneyV261,
          mimeType:meta.mimeType,body:blob?.text,permissions:[{type:"user",role:"owner"}]};
        files.set(id,file);return {id};
      },
      update(meta,id,blob){files.get(id).body=blob.text;return {id};}
    }
  }
});
function contextWith(rows){context.fixtureRows=rows;return context;}
vm.runInContext(content("Modelo.gs")+"\n"+content("Code.gs"),context);
const run=expression=>vm.runInContext(expression,context);
const find=tag=>[...files.values()].find(f=>f.tag===tag);
const read=tag=>JSON.parse(find(tag).body);
run("instalarGmoney()");
assert.equal(triggers,1);
assert.deepEqual([...triggerIds],["five-minute"]);
assert.equal(find("root").name,"GMONEY");
assert.equal(find("forex-monthly").parent,find("forex").id);
assert.ok(![...files.values()].some(f=>f.parent===find("forex-daily").id));
assert.equal(read("test").test,true);
assert.equal(read("json-acumulado").report.find(x=>x.dimension==="total").losses,2);
assert.equal(read("json-daily-2026-12-05").report.find(x=>x.dimension==="total").losses,1);
assert.ok(read("json-daily-2026-12-03").complete);
assert.match(find("csv-daily-2026-12-05").body,/drawdownCents/);

const old=find("json-acumulado").id;
now+=3600000;
splitAll=true;
calls=[];
run("sincronizarGmoney()");
assert.equal(find("json-acumulado").id,old);
assert.equal(read("json-acumulado").report.find(x=>x.dimension==="total").losses,3);
assert.equal(read("json-daily-2026-12-05").report.find(x=>x.dimension==="total").drawdownCents,2000);
assert.equal(calls.filter(call=>call.period==="all"&&call.cursor).length,1);
assert.ok(read("sync-ai-v26").synchronizedAt);
assert.equal(find("sheet-acumulado").mimeType,"application/vnd.google-apps.spreadsheet");
assert.equal(find("json-daily-2026-12-03").mimeType,"application/json");
const splice=read("progress-acumulado").replay.until;
now+=300000;
calls=[];
run("sincronizarGmoney()");
assert.equal(calls.find(call=>call.period==="all").cursor,String(splice));
assert.equal(read("json-acumulado").report.find(x=>x.dimension==="total").losses,3);

block=true;
now+=3600000;
const before=find("json-acumulado").body;
assert.throws(()=>run("sincronizarGmoney()"),/temporariamente indisponível/);
assert.equal(find("json-acumulado").body,before);
block=false;
run("instalarGmoney()");
assert.equal(triggers,1);
if(process.env.GMONEY_REAL_REPORT){
  actualReport=JSON.parse(fs.readFileSync(process.env.GMONEY_REAL_REPORT,"utf8"));
  run("testarIntegracaoGmoney()");
  assert.equal(read("test").groups,actualReport.report.length);
  assert.equal(read("test").sourceVersion,actualReport.version);
  console.log("Resposta autenticada real da V26 processada e persistida no Drive simulado.");
}
find("root").permissions.push({type:"anyone",role:"reader"});
assert.throws(()=>run("sincronizarGmoney()"),/restrito ao proprietário/);
assert.ok(![...files.values()].some(f=>f.body?.includes(properties.get("GMONEY_READ_TOKEN"))));
console.log("OK: autenticação, pasta privada, estrutura Forex inativa, gatilho único, arquivos históricos e atualização incremental sem duplicação.");
