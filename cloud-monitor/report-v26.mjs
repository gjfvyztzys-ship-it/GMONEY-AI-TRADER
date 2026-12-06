import {authorizeMonitor} from "./monitor-api.mjs";
import {records} from "./audit-v25.mjs";
import {journalKey} from "./experimental.mjs";
import {dimensions, reportPage, visibleReport} from "../report-v26-model.mjs";

const site="https://gmoney-ai-trader.pages.dev", timezone="America/Sao_Paulo", offset=10800;
const day=86400, block=100000, maxKeys=16, maxBuckets=4;
const prefix=journalKey("");
const cutoff=Date.UTC(2020,0,1)/1000+offset;
const filters=["asset","timeframe","strategy","hour"];
const supported=new Set(["period","date","scope","group","asOf","cursor",...filters]);
const headers={"Cache-Control":"private,no-store","Access-Control-Allow-Origin":site,
  "Access-Control-Allow-Headers":"Authorization","X-Content-Type-Options":"nosniff"};

function json(body,status=200,more={}) {return Response.json(body,{status,headers:{...headers,...more}});}
function parseDate(value) {
  if(!/^\d{4}-\d\d-\d\d$/.test(value??""))return null;
  const t=Date.parse(value+"T00:00:00Z");
  return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===value?t/1000+offset:null;
}
const dateKey=time=>new Date((time-offset)*1000).toISOString().slice(0,10);
const integer=value=>/^\d{10}$/.test(value??"")?Number(value):null;

function standardRange(period,anchor) {
  if(period==="daily") return [anchor,anchor+day];
  const local=new Date((anchor-offset)*1000);
  if(period==="weekly"){
    const from=anchor-((local.getUTCDay()+6)%7)*day;
    return [from,from+7*day];
  }
  return [Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),1)/1000+offset,
    Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+1,1)/1000+offset];
}

async function getFirst(kv,main,legacy,scope,asOf) {
  const times=[];
  const add=t=>{if(Number.isFinite(t)&&t>=cutoff&&t<asOf)times.push(t);};
  if(scope!=="lab") for(const t of main?.trades??[])add(t.decisionAt??t.observedAt);
  if(scope!=="principal") {
    for(const t of legacy?.rows??[])add(t.start??t.observed);
    for(const field of ["expirationLabsV242","multiAssetLabsV243"]) {
      for(const lab of Object.values(main?.[field]??{})) {
        for(const t of lab.trades??[])add(t.decisionAt??t.observedAt);
      }
    }
    add(main?.experimentalV243?.pendingJournal?.slot);
    const keys=await kv.list({prefix,limit:1});
    add(Number(keys.keys[0]?.name.slice(prefix.length)));
  }
  return times.length?Math.floor(Math.min(...times)/300)*300:asOf;
}

async function journalsPage(kv,cursor,end) {
  const names=[];
  let boundary=Math.floor(cursor/block)*block;
  for(let count=0;count<maxBuckets&&boundary<end&&names.length<=maxKeys;count++) {
    const segment=await kv.list({prefix:prefix+String(boundary).slice(0,-5),limit:400});
    if(!segment.list_complete)throw Error("Índice incompleto");
    for(const {name} of segment.keys) {
      const slot=integer(name.slice(prefix.length));
      if(slot!==null&&slot>=cursor&&slot<end)names.push({name,slot});
    }
    boundary+=block;
  }
  names.sort((a,b)=>a.slot-b.slot);
  const until=names[maxKeys]?.slot??Math.min(Math.ceil(boundary/300)*300,end);
  const selected=names.slice(0,maxKeys);
  const journals=selected.length?await kv.get(selected.map(x=>x.name),"json"):new Map();
  if(selected.some(x=>!journals.get(x.name)))throw Error("Diário ausente");
  return {journals,until};
}

export async function reportV26(request,env,clock=Date.now) {
  const token=env.V26_REPORT_TOKEN??env.MONITOR_READ_TOKEN;
  const access=await authorizeMonitor(request,{...env,MONITOR_READ_TOKEN:token},clock);
  if(access)return access;
  const params=new URL(request.url).searchParams;
  if([...params.keys()].some(k=>!supported.has(k)||params.getAll(k).length!==1))return json({error:"Parâmetros inválidos"},400);
  const now=Math.floor(clock()/1000), latestSlot=Math.floor(now/300)*300;
  const period=params.get("period")??"daily", scope=params.get("scope")??"all";
  const anchor=parseDate(params.get("date")??dateKey(now));
  const asOf=params.has("asOf")?integer(params.get("asOf")):latestSlot;
  const cursorInput=params.has("cursor")?integer(params.get("cursor")):null;
  const group=params.get("group")??"all";
  const hour=params.get("hour");
  if(!["daily","weekly","monthly","all"].includes(period)||!["all","lab","principal"].includes(scope) ||
    !["all",...dimensions].includes(group)||anchor===null||anchor<cutoff||anchor>now||
    asOf===null||asOf>latestSlot||asOf<cutoff||asOf%300||
    (params.has("cursor")&&(cursorInput===null||cursorInput%300))||
    (hour!==null&&!/^(?:[0-9]|1[0-9]|2[0-3])$/.test(hour))||
    filters.some(field=>(params.get(field)?.length??0)>160))return json({error:"Período ou filtros inválidos"},400);
  try {
    const kv=env.AUDIT;
    const [main,legacy]=await Promise.all([kv.get("v24:state","json"),
      scope==="principal"?null:kv.get("state","json")]);
    const [from,limit]=period==="all"?[params.has("date")?Math.min(anchor,asOf):await getFirst(kv,main,legacy,scope,asOf),asOf]:standardRange(period,anchor);
    const to=Math.min(limit,asOf), cursor=cursorInput??from;
    if(cursor<from||cursor>to||(cursorInput!==null&&cursor===to))return json({error:"Cursor fora do período"},400);
    const empty=cursor===to;
    const {journals,until}=!empty&&scope!=="principal"?await journalsPage(kv,cursor,to):{journals:new Map(),until:to};
    const rows=empty?[]:(await records(kv,cursor,until,scope,{main,legacy,journals})).filter(row=>
      filters.every(k=>!params.has(k)||(k==="hour"?Number(hour)===row.entryHourBrasilia:params.get(k)===row[k])));
    const telegramDaily=scope==="principal"?[]:[...journals.values()].flatMap(batch=>
      batch.daily && batch.alerts?.some(alert=>alert.kind==="daily" && alert.result==="sent")
        ? [{date:batch.daily.day,performance:batch.daily.performance}] : []);
    const pending = period==="all" && scope==="all" && !filters.some(key=>params.has(key)) ? {
      observedAt:now,
      principal:(main?.trades??[]).filter(t=>t.result==="PENDENTE" && (t.observedAt??t.decisionAt)>=from).length,
      experimental:Object.values(main?.experimentalV243?.labs??{}).flatMap(lab=>lab.pending??[])
        .filter(t=>(t.observedAt??t.decisionAt)>=from).length
    } : null;
    const latestOperationAt=rows.reduce((latest,row)=>row.event==="signal"?Math.max(latest,row.at):latest,0)||null;
    const latestResultAt=rows.reduce((latest,row)=>row.event==="result"?Math.max(latest,row.at):latest,0)||null;
    const accumulators=reportPage(rows,group==="all"?dimensions:[group]);
    return json({version:"V26",mode:"SIMULADO",timezone,period,scope,group,from,to,asOf,
      pageFrom:cursor,pageUntil:until,nextCursor:until<to?until:null,complete:cursor===from&&until===to,
      filters:Object.fromEntries(filters.filter(k=>params.has(k)).map(k=>[k,params.get(k)])),
      report:visibleReport(accumulators),accumulators,telegramDaily,pending,
      freshness:{latestOperationAt,latestResultAt,lastCollectionAt:main?.lastRun??null},
      basis:"Vitórias / (vitórias + perdas); rentabilidade sobre entradas liquidadas conhecidas; valores em centavos. Drawdown e sequências são descritivos, por escopo e grupo. As páginas devem ser unidas em ordem. Saldo pendente é a diferença entre sinais e desfechos registrados no recorte, podendo incluir efeitos de fronteira ou lacunas do acervo. Empates e registros sem dados são neutros nas sequências.",
      backtestAvailable:false,
      simulatedAccount:{initialBalanceCents:30700,balanceCents:main?.balance??null,stakeCents:1000}
    });
  } catch {
    return json({error:"Consulta temporariamente indisponível. Nenhum período parcial foi apresentado como completo."},503,{"Retry-After":"20"});
  }
}
