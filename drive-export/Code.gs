const GMONEY_API = "https://gmoney-ia-worker.ttg498pwp2.workers.dev/v26/reports";
const GMONEY_GOOGLE = "https://www.googleapis.com/drive/v3/files/";
const GMONEY_TZ = "America/Sao_Paulo";
const GMONEY_SHEET_MIME = "application/vnd.google-apps.spreadsheet";
const GMONEY_FOLDER_MIME = "application/vnd.google-apps.folder";
const GMONEY_PERIODS = {daily:"Diario",weekly:"Semanal",monthly:"Mensal",all:"Acumulado"};
const GMONEY_DAY = 86400000;
const GMONEY_HISTORY_START = "2026-12-03";
const GMONEY_HANDLER = "sincronizarGmoney";
const GMONEY_FIELDS = ["scope","dimension","key","signals","wins","losses","ties","missing","decided",
  "pendingBalance","accuracy","pnlCents","returnOnSettledStake","drawdownCents","maxConsecutiveWins","maxConsecutiveLosses","settledWithPnl","settledWithoutPnl"];

function gmoneyContext() {
  const props=PropertiesService.getScriptProperties();
  const readToken=props.getProperty("GMONEY_READ_TOKEN");
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(readToken??"")){
    throw Error("Configure GMONEY_READ_TOKEN nas propriedades de um projeto privado.");
  }
  return {props,readToken,items:new Map(),verified:new Set(),remaining:9,stopAt:Date.now()+15000,total:0};
}

function gmoneyPrivate(ctx,id) {
  if(ctx.verified.has(id))return;
  const p=Drive.Permissions.list(id,{fields:"nextPageToken,permissions(type,role,deleted)",pageSize:100});
  const live=(p.permissions??[]).filter(entry=>!entry.deleted);
  if(p.nextPageToken||live.length!==1||live[0].type!=="user"||live[0].role!=="owner"){
    throw Error("A pasta ou o arquivo GMONEY precisa estar restrito ao proprietário.");
  }
  ctx.verified.add(id);
}

function gmoneyItem(ctx,parent,id,name,mime,content,uploadMime=mime) {
  let matches=ctx.items.get(id);
  if(!matches){
    const q="'"+parent+"' in parents and trashed = false and appProperties has { key='gmoneyV261' and value='"+id+"' }";
    const found=Drive.Files.list({q,fields:"nextPageToken,files(id,name,mimeType)",pageSize:10});
    if(found.nextPageToken||found.files?.length>1)throw Error("Identificador GMONEY duplicado no Drive.");
    matches=found.files?.[0]??null;
  }
  if(matches){
    if(matches.name!==name||matches.mimeType!==mime)throw Error("Um item gerenciado da GMONEY foi renomeado ou tem formato incompatível.");
    gmoneyPrivate(ctx,matches.id);
    if(content!==undefined)Drive.Files.update({},matches.id,Utilities.newBlob(content,uploadMime,name),{fields:"id"});
  }else{
    const metadata={name,mimeType:mime,parents:[parent],appProperties:{gmoneyV261:id}};
    matches=content===undefined?Drive.Files.create(metadata):
      Drive.Files.create(metadata,Utilities.newBlob(content,uploadMime,name));
    if(!matches.id)throw Error("O Drive não confirmou a criação do item GMONEY.");
    matches={...matches,name,mimeType:mime};
    gmoneyPrivate(ctx,matches.id);
  }
  ctx.items.set(id,matches);
  return matches.id;
}

function gmoneyFolders(ctx) {
  const folder=(parent,key,name)=>gmoneyItem(ctx,parent,key,name,GMONEY_FOLDER_MIME);
  const root=folder("root","root","GMONEY");
  const ai=folder(root,"ai","AI TRADER");
  const forex=folder(root,"forex","FOREX");
  const periods={};
  for(const [period,name] of Object.entries(GMONEY_PERIODS)){
    periods[period]=folder(ai,"ai-"+period,name);
    folder(forex,"forex-"+period,name);
  }
  folder(forex,"forex-control","Controle");
  return {root,periods,control:folder(ai,"ai-control","Controle")};
}

function gmoneyFetch(url,token) {
  const response=UrlFetchApp.fetch(url,{
    headers:{Authorization:"Bearer "+token},muteHttpExceptions:true,followRedirects:false
  });
  return {status:response.getResponseCode(),body:()=>JSON.parse(response.getContentText())};
}

function gmoneyRead(ctx,parent,id,name) {
  const q="'"+parent+"' in parents and trashed = false and appProperties has { key='gmoneyV261' and value='"+id+"' }";
  const found=Drive.Files.list({q,fields:"nextPageToken,files(id,name,mimeType)",pageSize:10});
  if(found.nextPageToken||found.files?.length>1)throw Error("Identificador GMONEY duplicado no Drive.");
  const file=found.files?.[0];
  if(!file)return null;
  if(file.name!==name||file.mimeType!=="application/json")throw Error("Formato inesperado em arquivo GMONEY.");
  gmoneyPrivate(ctx,file.id);
  ctx.items.set(id,file);
  const response=gmoneyFetch(GMONEY_GOOGLE+encodeURIComponent(file.id)+"?alt=media",ScriptApp.getOAuthToken());
  if(response.status!==200)throw Error("Falha ao ler a auditoria do Drive. HTTP "+response.status);
  return response.body();
}

function gmoneyPeriodRequest(ctx,query) {
  const qs=Object.entries(query).filter(([,value])=>value!==null&&value!==undefined)
    .map(([name,value])=>encodeURIComponent(name)+"="+encodeURIComponent(value)).join("&");
  ctx.remaining--;
  const response=gmoneyFetch(GMONEY_API+"?"+qs,ctx.readToken);
  if(response.status===429||response.status===503)return null;
  if(response.status!==200)throw Error("A API privada da GMONEY recusou a consulta. HTTP "+response.status);
  const data=response.body();
  if(data.version!=="V26"||data.mode!=="SIMULADO"||data.scope!=="all"||data.timezone!==GMONEY_TZ||
    !Array.isArray(data.accumulators))throw Error("Formato de relatório incompatível.");
  return data;
}

const gmoneyDate=seconds=>Utilities.formatDate(new Date(seconds*1000),GMONEY_TZ,"yyyy-MM-dd");

function gmoneyStart(period, date) {
  const d=new Date(date+"T00:00:00Z");
  if(period==="weekly")d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
  if(period==="monthly")d.setUTCDate(1);
  return d.toISOString().slice(0,10);
}

function gmoneyNext(period,date) {
  const d=new Date(date+"T00:00:00Z");
  if(period==="monthly")d.setUTCMonth(d.getUTCMonth()+1,1);
  else d.setTime(d.getTime()+GMONEY_DAY*(period==="weekly"?7:1));
  return d.toISOString().slice(0,10);
}

function gmoneyCsv(rows) {
  const quote=value=>{
    let text=String(value??"");
    if(typeof value==="string"&&/^[\s\uFEFF]*[=+\-@]/.test(text))text="'"+text;
    return '"'+text.replace(/"/g,'""')+'"';
  };
  return "\ufeff"+[GMONEY_FIELDS.join(","),...rows.map(row=>GMONEY_FIELDS.map(key=>quote(row[key])).join(","))].join("\r\n")+"\r\n";
}

// Persistent checkpoint in the folder owned by the script. Only complete reports are exported.
function gmoneyJob(ctx,tree,job,asOf) {
  const stem=job.period==="all"?"acumulado":job.period+"-"+job.date;
  const checkpoint="progresso-"+stem+".json";
  const id="progress-"+stem;
  let previous=gmoneyRead(ctx,tree.control,id,checkpoint);
  if(previous?.schema!==3)previous=null;
  const published=previous?.asOf===asOf&&previous.complete;
  if(published||previous?.complete&&previous.closed)return {done:true,closed:previous.closed};
  // Re-read the last page for late KV arrivals. Start over daily to reconcile the older prefix.
  if(previous?.complete) {
    previous=previous.replay && previous.reconciledOn===gmoneyDate(asOf)
      ? {...previous.replay,asOf,complete:false,reconciledOn:previous.reconciledOn} : null;
  }
  const freeze=previous&&!previous.complete?previous.asOf:asOf;
  const cursor=previous?.until??null;
  const request={period:job.period,date:job.date,scope:"all",group:"all",asOf:freeze,cursor};
  const data=gmoneyPeriodRequest(ctx,request);
  if(!data)return null;
  const expected=cursor??data.from;
  if(data.period!==job.period||data.asOf!==freeze||data.pageFrom!==expected||
     (previous&&data.from!==previous.from)||data.pageUntil<expected||
     (data.nextCursor===null?data.pageUntil!==data.to:data.nextCursor!==data.pageUntil||data.pageUntil<=expected)){
    throw Error("A paginação mudou. O último relatório completo foi mantido.");
  }
  const joined=mergePages(previous?.accumulators??[],data.accumulators);
  const freshness={
    latestOperationAt:Math.max(previous?.freshness?.latestOperationAt??0,data.freshness?.latestOperationAt??0)||null,
    latestResultAt:Math.max(previous?.freshness?.latestResultAt??0,data.freshness?.latestResultAt??0)||null,
    lastCollectionAt:data.freshness?.lastCollectionAt??null
  };
  const telegramDaily=Object.values(Object.fromEntries([...(previous?.telegramDaily??[]),...(data.telegramDaily??[])]
    .filter(item=>item.date>=GMONEY_HISTORY_START).map(item=>[item.date,item])));
  const completed=data.nextCursor===null;
  const closed=job.period!=="all"&&data.to<Date.now()/1000 &&
    gmoneyDate(data.to)===gmoneyNext(job.period,job.date);
  if(completed){
    const telegramTotals=Object.create(null);
    for(const day of telegramDaily) for(const [key,row] of Object.entries(day.performance??{})){
      const fields=["samples","wins","losses","ties","missing","pnl"];
      const total=telegramTotals[key]??=Object.fromEntries(fields.map(field=>[field,0]));
      for(const field of fields) total[field]=Number.isFinite(row[field])&&Number.isFinite(total[field])
        ?total[field]+row[field]:null;
    }
    const output={version:"V26.1",source:"GMONEY V26 / KV AUDIT",mode:data.mode,timezone:data.timezone,
      period:data.period,reference:job.date,from:data.from,to:data.to,asOf:data.asOf,complete:true,
      generatedAt:new Date().toISOString(),freshness,simulatedAccount:data.simulatedAccount,basis:data.basis,
      report:visibleReport(joined),pendingObserved:data.pending??null,telegramDailyConfirmed:telegramDaily,telegramExperimentalTotals:telegramTotals};
    const target=tree.periods[job.period];
    const csv=gmoneyCsv(output.report);
    gmoneyItem(ctx,target,"csv-"+stem,stem+".csv","text/csv",csv);
    gmoneyItem(ctx,target,"sheet-"+stem,stem,GMONEY_SHEET_MIME,csv,"text/csv");
    gmoneyItem(ctx,target,"json-"+stem,stem+".json","application/json",JSON.stringify(output,null,2));
    const verified=gmoneyRead(ctx,target,"json-"+stem,stem+".json");
    if(verified?.asOf!==output.asOf||verified?.report?.length!==output.report.length) {
      throw Error("O Drive não confirmou o relatório publicado.");
    }
    if(job.period==="all"){
      gmoneyItem(ctx,tree.control,"sync-ai-v26","sincronizacao-ai-trader.json","application/json",JSON.stringify({
        synchronizedAt:new Date().toISOString(),asOf:data.asOf, ...freshness
      }));
    }
    ctx.total++;
  }
  gmoneyItem(ctx,tree.control,id,checkpoint,"application/json",JSON.stringify({
    schema:3,from:data.from,until:data.pageUntil,asOf:freeze,complete:completed,closed,accumulators:joined,telegramDaily,
    freshness,reconciledOn:previous?.reconciledOn??gmoneyDate(freeze),
    replay:completed&&previous ? {from:previous.from,until:previous.until,accumulators:previous.accumulators,
      telegramDaily:previous.telegramDaily,freshness:previous.freshness} : null
  }));
  return {done:completed,closed};
}

function sincronizarGmoney() {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(1000))return;
  try {
    const ctx=gmoneyContext(), tree=gmoneyFolders(ctx);
    // Let the latest closed collection window settle in KV before freezing a report.
    const asOf=Math.floor((Date.now()/1000-120)/300)*300;
    const today=gmoneyDate(asOf);
    const first=GMONEY_HISTORY_START;
    const jobs=[{period:"all",date:first},{period:"daily",date:today}];
    for(const period of ["daily","weekly","monthly"]){
      const current=gmoneyStart(period,today);
      const property="GMONEY_BACKFILL_V2_"+period.toUpperCase();
      const previous=ctx.props.getProperty(property)??gmoneyStart(period,first);
      if(period!=="daily")jobs.push({period,date:current});
      if(previous<current)jobs.push({period,date:previous,property});
    }
    while(jobs.length&&ctx.remaining>0&&Date.now()<ctx.stopAt) {
      const job=jobs.shift();
      const result=gmoneyJob(ctx,tree,job,asOf);
      if(!result)throw Error("API de relatórios temporariamente indisponível. Os arquivos completos foram preservados.");
      if(!result.done)jobs.push(job);
      else if(job.property&&result.closed)ctx.props.setProperty(job.property,gmoneyNext(job.period,job.date));
    }
    console.log("Relatórios completos atualizados: "+ctx.total);
  }finally{lock.releaseLock();}
}

function testarIntegracaoGmoney() {
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(1000))throw Error("Já existe uma exportação GMONEY em execução.");
  try{
    const ctx=gmoneyContext(), tree=gmoneyFolders(ctx);
    const data=gmoneyPeriodRequest(ctx,{period:"all",scope:"all",group:"asset"});
    if(!data)throw Error("API ocupada. Execute novamente em instantes.");
    const sample={version:"V26.1",test:true,checkedAt:new Date().toISOString(),
      sourceVersion:data.version,mode:data.mode,scope:data.scope,pageFrom:data.pageFrom,pageUntil:data.pageUntil,
      groups:data.report.length};
    gmoneyItem(ctx,tree.control,"test","teste-integracao.json","application/json",JSON.stringify(sample,null,2));
    const reread=gmoneyRead(ctx,tree.control,"test","teste-integracao.json");
    if(reread?.checkedAt!==sample.checkedAt)throw Error("O Drive não confirmou o conteúdo do arquivo de teste.");
    console.log("OK: leitura da API privada, gravação e leitura no Drive. Pasta https://drive.google.com/drive/folders/"+tree.root);
  }finally{lock.releaseLock();}
}

function instalarGmoney() {
  testarIntegracaoGmoney();
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(1000))throw Error("Já existe uma exportação GMONEY em execução.");
  try{
    const props=PropertiesService.getScriptProperties();
    const own=ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===GMONEY_HANDLER);
    const activeId=props.getProperty("GMONEY_AI_TRADER_TRIGGER_5M");
    const active=own.find(t=>t.getUniqueId()===activeId) ??
      ScriptApp.newTrigger(GMONEY_HANDLER).timeBased().everyMinutes(5).create();
    props.setProperty("GMONEY_AI_TRADER_TRIGGER_5M",active.getUniqueId());
    for(const trigger of own)if(trigger.getUniqueId()!==active.getUniqueId())ScriptApp.deleteTrigger(trigger);
  }finally{lock.releaseLock();}
  sincronizarGmoney();
}
