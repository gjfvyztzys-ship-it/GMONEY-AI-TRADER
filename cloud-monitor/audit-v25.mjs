import { journalKey } from "./experimental.mjs";
import { authorizeMonitor } from "./monitor-api.mjs";

const PATH = "/v25/audit";
const TZ = "America/Sao_Paulo";
const origin = "https://gmoney-ai-trader.pages.dev";
const scopes = ["all","backtest","lab","principal"];
const groups = ["asset","timeframe","strategy","hour"];
const resultSet = new Set(["WIN","LOSS","EMPATE","SEM DADOS","PENDENTE"]);
const brHour = new Intl.DateTimeFormat("en-GB",{timeZone:TZ,hour:"2-digit",hourCycle:"h23"});
const brTime = new Intl.DateTimeFormat("sv-SE",{timeZone:TZ,dateStyle:"short",timeStyle:"medium"});
const fields = ["id","tradeId","scope","stream","event","asset","timeframe","strategy","phase","source",
  "direction","at","atBrasilia","entryHourBrasilia","timeBasis","decisionAt","observedAt","expiresAt","settledAt","result",
  "entryPrice","exitPrice","stakeCents","payoutPercent","pnlCents","balanceCents","latencyMs"];

const headers = {
  "Cache-Control":"private, no-store","Access-Control-Allow-Origin":origin,
  "Access-Control-Allow-Headers":"Authorization","Access-Control-Allow-Methods":"GET, OPTIONS",
  "X-Content-Type-Options":"nosniff"
};

function json(value,status=200,extra={}) {
  return Response.json(value,{status,headers:{...headers,...extra}});
}

const value = n => Number.isFinite(n)?n:null;
const knownResult = result => resultSet.has(result)?result:null;

function normalize(trade,scope,stream,event,meta={}) {
  const legacy = stream === "v23";
  const identified = value(legacy ? trade.start : trade.decisionAt);
  const observed = value(legacy ? trade.observed : trade.observedAt);
  const settledAt = value(trade.settledAt);
  const expiration = value(trade.expiresAt);
  const outcome = knownResult(trade.result);
  const entryAt = observed ?? identified;
  const at = event === "result" ? settledAt ?? expiration ?? entryAt : entryAt;
  const minutes = value(trade.expirationMinutes) ??
    (expiration !== null && identified !== null ? (expiration-identified)/60 : null);
  const identity = trade.id ?? (legacy && identified !== null ? "v23:BTC/USD:"+identified : null);
  if (identity === null || at === null || !Number.isFinite(at * 1000) || Math.abs(at * 1000)>8640000000000000) return null;
  const clockAt=identified ?? observed;
  return {
    id:identity+":"+event, tradeId:identity, scope, stream, event,
    asset:trade.asset ?? meta.asset ?? (legacy?"BTC/USD":null),
    timeframe:minutes !== null ? "M"+minutes : meta.timeframe??null,
    strategy:trade.strategy ?? null, phase:trade.phase ?? null, source:trade.source ?? null,
    direction:legacy ? trade.dir ?? null : trade.direction===1?"CALL":trade.direction===-1?"PUT":null,
    at, atBrasilia:brTime.format(at * 1000),
    entryHourBrasilia:clockAt===null?null:Number(brHour.format(clockAt*1000)),
    timeBasis:event!=="result"?"identified_or_observed":settledAt!==null?"settled":expiration!==null?"expiration":"entry_only",
    decisionAt:identified, observedAt:observed, expiresAt:expiration, settledAt,
    result:event==="result"?outcome:null,
    entryPrice:value(legacy?trade.entry:trade.entryPrice),
    exitPrice:event==="result"?value(legacy?trade.exit:trade.exitPrice):null,
    stakeCents:value(trade.stake), payoutPercent:value(trade.payout),
    pnlCents:event==="result"?value(trade.pnl):null,
    balanceCents:event==="result"?value(trade.balance):null,
    latencyMs:value(trade.signalLatencyMs)
  };
}

function collectTrades(target,trades,scope,stream,meta) {
  for(const t of trades??[]) {
    target.push(normalize(t,scope,stream,"signal",meta));
    if (knownResult(t.result) && t.result!=="PENDENTE") target.push(normalize(t,scope,stream,"result",meta));
  }
}

function addLabRows(target,state) {
  for (const [field,stream] of [["expirationLabsV242","v24.2"],["multiAssetLabsV243","v24.3_daily"]]) {
    for (const lab of Object.values(state?.[field]??{})) {
      collectTrades(target,lab.trades,"lab",stream,{asset:lab.asset??"BTC/USD",timeframe:"M"+lab.minutes});
    }
  }
}

export async function records(kv,from,to,scope,preloaded) {
  const keys = [];
  // Read the slot containing the inclusive lower bound for observed timestamps.
  if(!preloaded&&(scope==="all" || scope==="lab")) {
    for (let slot=Math.floor(from/300)*300;slot<to;slot+=300) keys.push(journalKey(slot));
  }
  const [main,legacy,journals]=await Promise.all([
    preloaded ? preloaded.main : scope==="backtest"?null:kv.get("v24:state","json"),
    preloaded ? preloaded.legacy : scope==="lab"||scope==="all"?kv.get("state","json"):null,
    preloaded ? preloaded.journals : keys.length?kv.get(keys,{type:"json"}):new Map()
  ]);
  const entries=[];
  if(scope==="all"||scope==="principal") collectTrades(entries,main?.trades,"principal","v24_principal");
  if(scope==="all"||scope==="lab") {
    collectTrades(entries,legacy?.rows,"lab","v23");
    addLabRows(entries,main);
    const prev = main?.experimentalV243?.pendingJournal;
    if (prev && (preloaded ? prev.slot<to && prev.slot+300>from : keys.includes(journalKey(prev.slot))) && !journals.get(journalKey(prev.slot))) {
      journals.set(journalKey(prev.slot),prev);
    }
    for(const journal of journals.values()) {
      if (!journal) continue;
      for(const t of journal.entries??[]) entries.push(normalize(t,"lab","v24.3_live","signal"));
      for(const t of journal.results??[]) entries.push(normalize(t,"lab","v24.3_live","result"));
    }
  }
  // Legacy records are first and retain their provenance if also in the settlement journal.
  const unique=new Map();
  for(const row of entries) if(row && row.at>=from && row.at<to && !unique.has(row.id)) unique.set(row.id,row);
  return [...unique.values()].sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
}

function summarize(rows,group) {
  const buckets=new Map();
  for(const row of rows) {
    const attribute = group==="hour"?row.entryHourBrasilia:row[group];
    const key=JSON.stringify([row.scope,attribute]);
    const stats = buckets.get(key)??{
      scope:row.scope,key:attribute,signals:0,wins:0,losses:0,ties:0,missing:0,
      decided:0,winRate:null,pnlCents:null,stakeCents:null,returnOnSettledStake:null,
      drawdownCents:null,maxConsecutiveLosses:0,settledWithPnl:0,settledWithoutPnl:0,matchedPnl:0,streak:0,peak:0
    };
    if(row.event==="signal") stats.signals++;
    else {
      if(row.result==="WIN") {stats.wins++;stats.streak=0;}
      if(row.result==="LOSS") {stats.losses++;stats.streak++;}
      if(row.result==="EMPATE") stats.ties++;
      if(row.result==="SEM DADOS") stats.missing++;
      stats.maxConsecutiveLosses=Math.max(stats.maxConsecutiveLosses,stats.streak);
      if(["WIN","LOSS","EMPATE"].includes(row.result)) {
        if(row.pnlCents===null) stats.settledWithoutPnl++;
        else {
          stats.settledWithPnl++;
          stats.pnlCents=(stats.pnlCents??0)+row.pnlCents;
          stats.peak=Math.max(stats.peak,stats.pnlCents);
          stats.drawdownCents=Math.max(stats.drawdownCents??0,stats.peak-stats.pnlCents);
          if(row.stakeCents!==null) {stats.stakeCents=(stats.stakeCents??0)+row.stakeCents;stats.matchedPnl+=row.pnlCents;}
        }
      }
    }
    buckets.set(key,stats);
  }
  return [...buckets.values()].map(({streak,peak,matchedPnl,...s})=>{
    s.decided=s.wins+s.losses;
    s.winRate=s.decided?s.wins/s.decided:null;
    s.returnOnSettledStake=s.stakeCents?matchedPnl/s.stakeCents:null;
    return s;
  });
}

function csvCell(input) {
  let s=String(input??"");
  if(typeof input==="string" && /^[=+\-@\t\r\n]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}

function csv(rows,columns) {
  return new Response("\ufeff"+[columns.join(","),...rows.map(row=>columns.map(key=>csvCell(row[key])).join(","))].join("\r\n"), {
    headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="gmoney-v25-audit.csv"'}
  });
}

const coverage = {
  backtest:{available:false,reason:"O KV não contém resultados históricos de backtest. Relatórios locais do navegador não são recuperáveis desta API."},
  lab:{available:true,streams:["v23","v24.2","v24.3_daily","v24.3_live"]},
  principal:{available:true,streams:["v24_principal"]},
  incompleteFields:"Campos ausentes permanecem nulos. O V23 não arquivava o horário exato de liquidação nem o P&L em BRL."
};

export async function auditV25(request,env) {
  const url=new URL(request.url);
  const access=await authorizeMonitor(request,env);
  if(access)return access;
  const endpoint=url.pathname.slice(PATH.length);
  if(endpoint==="/coverage") return json({version:"V25",timezone:TZ,coverage});
  if(endpoint==="/index") {
    const cursor=url.searchParams.get("cursor");
    if (cursor && cursor.length>4096) return json({error:"Cursor inválido"},400);
    const index=await env.AUDIT.list({prefix:journalKey(""),limit:100,...(cursor?{cursor}:{})});
    return json({version:"V25",timezone:TZ,
      slots:index.keys.map(key=>Number(key.name.slice(journalKey("").length))).filter(Number.isFinite),
      nextCursor:index.list_complete?null:index.cursor??null});
  }
  if(endpoint!=="/records"&&endpoint!=="/report") return json({error:"Rota inválida"},404);

  const p=url.searchParams, scope=p.get("scope")??"all", group=p.get("group")??"asset";
  const format=p.get("format")??"json", now=Math.floor(Date.now()/1000);
  const to=Number(p.get("to")??now+1), from=Number(p.get("from")??to-3600);
  const hour=p.has("hour")?Number(p.get("hour")):null;
  if(!scopes.includes(scope)||!groups.includes(group)||!["json","csv"].includes(format) ||
      !Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to>now+300||to<=from||to-from>3600 ||
      (hour!==null&&(!Number.isInteger(hour)||hour<0||hour>23))) {
    return json({error:"Use timestamps Unix em segundos, janela de até uma hora e filtros válidos."},400);
  }
  const rows=(await records(env.AUDIT,from,to,scope)).filter(row=>
    ["asset","timeframe","strategy"].every(key=>!p.has(key)||p.get(key)===row[key]) &&
    (hour===null||row.entryHourBrasilia===hour));
  const meta={version:"V25",timezone:TZ,mode:"SIMULADO",scope,from,to,coverage,
    financialBasis:"Rentabilidade é P&L conhecido dividido pelas entradas liquidadas com valor disponível. Drawdown e sequência são calculados dentro da janela. Grupos de diferentes escopos permanecem separados."};
  if(endpoint==="/records") return format==="csv"?csv(rows,fields):json({...meta,records:rows});
  const report=summarize(rows,group);
  return format==="csv"?csv(report,["scope","key","signals","wins","losses","ties","missing","decided","winRate","pnlCents",
    "stakeCents","returnOnSettledStake","drawdownCents","maxConsecutiveLosses","settledWithPnl","settledWithoutPnl"])
    :json({...meta,group,report});
}
