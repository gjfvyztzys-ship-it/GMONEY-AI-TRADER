import {mergePages,visibleReport} from "../report-v26-model.mjs";
const get=id=>document.getElementById(id);
const money=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const percent=new Intl.NumberFormat("pt-BR",{style:"percent",maximumFractionDigits:2});
const format=(n,formatter,multiplier=1)=>n===null?"—":formatter.format(n*multiplier);
const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo"});
get("date").value=date.format(Date.now());
let report=null, active=null;
const labels={lab:"Laboratório",principal:"Banca principal"};
const endpoint="https://gmoney-ia-worker.ttg498pwp2.workers.dev/v26/reports";

const wait=(ms,signal)=>new Promise((resolve,reject)=>{
  const stop=()=>{clearTimeout(timer);reject(signal.reason);};
  const timer=setTimeout(()=>{signal.removeEventListener("abort",stop);resolve();},ms);
  if(signal.aborted)stop();
  else signal.addEventListener("abort",stop,{once:true});
});

function render() {
  get("rows").replaceChildren(...(report?.report??[]).filter(r=>r.dimension===get("view").value).map(r=>{
    const group=r.dimension==="total"?"Total":r.dimension==="hour"&&r.key!==null?String(r.key).padStart(2,"0")+"h":r.key??"Não informado";
    const values=[labels[r.scope]+" · "+group,r.signals,r.wins,r.losses,r.ties,format(r.accuracy,percent),
      format(r.pnlCents,money,.01),format(r.returnOnSettledStake,percent),format(r.drawdownCents,money,.01),r.maxConsecutiveLosses];
    const row=document.createElement("tr");
    for(const value of values){const cell=document.createElement("td");cell.textContent=value;row.append(cell);}
    return row;
  }));
}

get("view").onchange=render;
get("cancel").onclick=()=>active?.abort();
get("period").onchange=()=>{get("date").disabled=get("period").value==="all";};
get("query").onsubmit=async event=>{
  event.preventDefault();
  if(active)return;
  const controller=new AbortController();
  active=controller;
  const token=get("token").value.trim();
  get("token").value="";
  const params=new URLSearchParams({period:get("period").value,scope:get("scope").value});
  if(params.get("period")!=="all"&&get("date").value)params.set("date",get("date").value);
  get("submit").disabled=true;
  get("cancel").disabled=false;
  get("download").disabled=true;
  get("totals").textContent="";
  report=null;
  render();
  let combined=[], pages=0, initial=null, retries=0;
  try {
    for(;;){
      get("status").textContent="Consultando o KV… "+pages+" página(s) concluída(s).";
      const r=await fetch(endpoint+"?"+params,{
        headers:{Authorization:"Bearer "+token},
        cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])
      });
      if((r.status===429||r.status===503)&&retries<2){
        retries++;
        get("status").textContent="Aguardando para retomar a consulta… "+pages+" página(s) concluída(s).";
        await wait(r.status===429?60000:20000,controller.signal);
        continue;
      }
      const data=await r.json();
      if(!r.ok)throw Error(data.error||"HTTP "+r.status);
      retries=0;
      initial??=data;
      if(data.pageFrom!==Number(params.get("cursor")??initial.from)||
         data.from!==initial.from||data.to!==initial.to||
         (data.nextCursor!==null&&(data.nextCursor!==data.pageUntil||data.nextCursor<=data.pageFrom))||
         (data.nextCursor===null&&data.pageUntil!==data.to)) throw Error("A sequência do relatório mudou. Consulte novamente.");
      combined=mergePages(combined,data.accumulators);
      pages++;
      if(data.nextCursor===null)break;
      params.set("asOf",initial.asOf);
      params.set("cursor",data.nextCursor);
    }
    const {accumulators,report:pageReport,pageFrom,pageUntil,nextCursor,...meta}=initial;
    report={...meta,complete:true,pages,report:visibleReport(combined)};
    get("status").textContent="Relatório completo para o período selecionado.";
    get("totals").textContent=report.report.length?"Intervalo em Brasília: "+date.format(report.from*1000)+" a "+
      date.format(Math.max(report.from,report.to-1)*1000)+". Dados simulados.":"Nenhum sinal ou resultado registrado no período.";
    get("download").disabled=false;
    render();
  }catch(error){
    get("status").textContent=controller.signal.aborted?"Consulta cancelada.":error.message;
  }finally{
    active=null;
    get("submit").disabled=false;
    get("cancel").disabled=true;
  }
};

get("download").onclick=()=>{
  if(!report)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
  const a=document.createElement("a");
  a.href=url;a.download="gmoney-v26-"+report.period+".json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
};
