import { reportV26 } from "./report-v26.mjs";
import { auditV25 } from "./audit-v25.mjs";
import { authorizeMonitor, monitorApi } from "./monitor-api.mjs";
import { cyclePrices } from "./markets.mjs";
import { notifyTelegram } from "./telegram.mjs";
import { runV24, statusV24, experimentalJournal } from "./v24.mjs";

function ema(p,n){
let e=p[0];
return p.map(v=>e+=(v-e)*2/(n+1));
}

function indicadores(c){
const p=c.map(v=>v[4]);
const e12=ema(p,12);
const e26=ema(p,26);
const e50=ema(p,50);
const e150=ema(p,150);
const mac=e12.map((v,i)=>v-e26[i]);
const sig=ema(mac,9);
let g=0,l=0,tr=0,plus=0,minus=0,adx=0;
let soma=0,sq=0,vol=0;

for(let i=0;i<c.length;i++){
const v=p[i];
soma+=v;
sq+=v*v;

if(i>=20){
soma-=p[i-20];
sq-=p[i-20]**2;
}

if(i){
const d=v-p[i-1];
g=(13*g+Math.max(d,0))/14;
l=(13*l+Math.max(-d,0))/14;

const up=c[i][2]-c[i-1][2];
const down=c[i-1][1]-c[i][1];

const range=Math.max(
c[i][2]-c[i][1],
Math.abs(c[i][2]-p[i-1]),
Math.abs(c[i][1]-p[i-1]));

tr=(13*tr+range)/14;
plus=(13*plus+(up>down&&up>0?up:0))/14;
minus=(13*minus+(down>up&&down>0?down:0))/14;

const dx=plus+minus?
100*Math.abs(plus-minus)/(plus+minus):0;

adx=(13*adx+dx)/14;
}

const r=g+l?100*g/(g+l):50;
const media=soma/20;
const dp=Math.sqrt(Math.max(0,sq/20-media**2));

const forte=i>=20&&c[i][5]>vol/20*1.3;
vol+=c[i][5];
if(i>=20)vol-=c[i-20][5];
if(i!==c.length-1)continue;

const t=e12[i]>e26[i]&&v>e50[i]?1:
e12[i]<e26[i]&&v<e50[i]?-1:0;

const m=mac[i]>sig[i]?1:-1;

let hi=-Infinity,lo=Infinity;
for(let j=Math.max(0,i-20);j<i;j++){
hi=Math.max(hi,c[j][2]);
lo=Math.min(lo,c[j][1]);
}
const cross=i>0?(e12[i]>e26[i]&&e12[i-1]<=e26[i-1]?1:e12[i]<e26[i]&&e12[i-1]>=e26[i-1]?-1:0):0;
return {
r,media,dp,adx,atr:tr/v,
t,m,forte,v,hi,lo,cross,fast:e12[i],slow:e26[i],long:e150[i],prev:p[i-1]
};
}
}

function sinal(x,k,f){
if(x.atr<Math.max(f,.0003)||x.atr>.008)return 0;
if(k<2&&x.adx>=25)return 0;
if(k===0&&x.adx<20)
return x.v<x.media-2*x.dp?1:
x.v>x.media+2*x.dp?-1:0;

if(k===1)
return x.r<40&&x.m===1?1:
x.r>60&&x.m===-1?-1:0;

if(k===2&&x.forte&&x.t===x.m)
return x.t;

if(k===3&&x.adx>=25&&x.t===x.m)
return x.t;
if(k===4&&x.adx<25)return x.v<x.media-2*x.dp&&x.r<35?1:x.v>x.media+2*x.dp&&x.r>65?-1:0;
if(k===5&&x.forte)return x.v>x.hi?1:x.v<x.lo?-1:0;
if(k===6&&x.adx>=20)return x.t===1&&x.prev<=x.fast&&x.v>x.fast?1:x.t===-1&&x.prev>=x.fast&&x.v<x.fast?-1:0;
if(k===7)return x.cross;
if(k===8&&x.adx>=20)return x.t===1&&x.v>x.long&&x.m===1?1:x.t===-1&&x.v<x.long&&x.m===-1?-1:0;

return 0;
}



const day=t=>Math.floor((t-10800)/86400);
export function evaluateSignal(candles) {
  return sinal(indicadores(candles), 4, .0005);
}

function evaluateOpportunity(candles) {
  const sample = indicadores(candles);
  const direction = sinal(sample, 4, .0005);
  if (direction) return {direction};
  if (sample.atr < .0005 || sample.atr > .008) return {direction:0, reason:"ATR_FORA_DA_FAIXA"};
  if (sample.adx >= 25) return {direction:0, reason:"ADX_FORA_DA_FAIXA"};
  return {direction:0, reason:"SEM_REVERSÃO_BOLLINGER_RSI"};
}

async function collect(env,prices){
const now=Math.floor(Date.now()/1000);
const raw=await prices.candles("BTC/USD");
const c=raw.filter(v=>Array.isArray(v)&&v.length===6&&v.every(Number.isFinite)&&v[0]+300<=now).sort((a,b)=>a[0]-b[0]);
if(c.length<151||c.some((v,i)=>i&&v[0]-c[i-1][0]!==300))throw Error("Historico incompleto");
const state=await env.AUDIT.get("state","json")||{rows:[],checks:[],last:0};
const start=c.at(-1)[0]+300;
for(const x of state.rows){if(x.result!=="PENDENTE")continue;const entry=c.find(v=>v[0]===x.start),exit=c.find(v=>v[0]===x.start+600);if(entry&&exit){x.entry=entry[3];x.exit=exit[4];const sign=Math.sign(x.exit-x.entry);x.result=!sign?"EMPATE":sign===(x.dir==="CALL"?1:-1)?"WIN":"LOSS";x.settledAt=now;}else if(now>x.start+86400){x.result="SEM DADOS";x.settledAt=now;}}
if(start>state.last&&now-start<=120){
const gap=state.last?Math.max(0,(start-state.last)/300-1):null;
const dir=now-start<=45?evaluateSignal(c):0;
state.checks.push({start,observed:now,gap,signal:dir,phase:"V24.3"});
if(dir&&!state.rows.some(x=>day(x.start)===day(start)))state.rows.push({start,observed:now,dir:dir===1?"CALL":"PUT",result:"PENDENTE",phase:"V24.3"});
state.last=start;
}
state.checks=state.checks.slice(-26000);state.lastRun=now;
await env.AUDIT.put("state",JSON.stringify(state));
}
export default {
async scheduled(event,env,ctx){
  const prices = cyclePrices();
  ctx.waitUntil(Promise.all([
    collect(env, prices),
    runV24(event, env, evaluateOpportunity, prices).then(state => state && notifyTelegram(state, env))
  ]));
},
async fetch(request,env){const url=new URL(request.url);
if(url.pathname==="/v26/reports")return reportV26(request,env);
if(url.pathname==="/v25/audit"||url.pathname.startsWith("/v25/audit/"))return auditV25(request,env);
if(url.pathname.startsWith("/api/"))return monitorApi(request,env);
if(url.pathname==="/status"||url.pathname==="/v24/status"||url.pathname.startsWith("/v24/experimental/audit/")){
  const access=await authorizeMonitor(request,env);
  if(access)return access;
}
if(request.method==="GET"&&url.pathname==="/v24/status")return statusV24(env);if(request.method==="GET"&&url.pathname.startsWith("/v24/experimental/audit/"))return experimentalJournal(url.pathname.split("/").at(-1),env);if(request.method!=="GET"||url.pathname!=="/status")return new Response("Not found",{status:404});const state=await env.AUDIT.get("state","json")||{rows:[],checks:[],lastRun:null};return Response.json(state,{headers:{"Access-Control-Allow-Origin":"https://gmoney-ai-trader.pages.dev","Cache-Control":"no-store"}});}
};
