import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./worker.js";
import { monitorApi } from "./monitor-api.mjs";
import { recordMonitorCycle } from "./monitor-audit.mjs";
import { summarize, tradeRecord } from "../monitoring/model.mjs";

const token = "monitor-read-only-test-token-1234567890";
const base = "https://worker.test";
const site = "https://gmoney-ai-trader.pages.dev";
const slot = Date.parse("2026-12-04T03:00:00Z") / 1000;
const now = (slot + 7200) * 1000;
const key = time => "v243:experimental:cycle:" + time;
const trade = (id, time, pnl, minutes = 5) => ({
  id, asset:"BTC/USD", direction:1, expirationMinutes:minutes, decisionAt:time-600,
  observedAt:time-599, settledAt:time, entryPrice:10, exitPrice:11,
  result:pnl > 0 ? "WIN" : pnl < 0 ? "LOSS" : "EMPATE",
  stake:1000, balance:30700 + pnl, pnl,
});

function environment(records = {}) {
  const values = new Map(Object.entries(records));
  const calls = { get:[], list:[], put:[] };
  return { calls, env:{
    MONITOR_READ_TOKEN:token, TELEGRAM_BOT_TOKEN:"fixture-private-telegram-key",
    MONITOR_RATE_LIMIT:{limit:async()=>({success:true})},
    AUDIT:{
      get:async (keys, type) => {
        assert.equal(type, "json");
        calls.get.push(keys);
        return Array.isArray(keys) ? new Map(keys.map(name => [name, structuredClone(values.get(name))])) : structuredClone(values.get(keys));
      },
      list:async ({prefix,limit}) => {
        calls.list.push(prefix);
        const keys = [...values.keys()].filter(name => name.startsWith(prefix)).sort().map(name => ({name}));
        assert.ok(keys.length < limit);
        return { keys, list_complete:true };
      },
      put:async key => { calls.put.push(key); assert.fail("consulta não deve gravar em KV"); },
    },
  } };
}

function request(path, options = {}) {
  const { auth = token, origin, method = "GET" } = options;
  const headers = { ...(auth ? { Authorization:"Bearer " + auth } : {}), ...(origin ? { Origin:origin } : {}) };
  return new Request(base + path, { method, headers });
}

test("autenticação, CORS, métodos, segredos ausentes e limitação precedem leitura", async () => {
  const { env, calls } = environment();
  for (const [condition, expected] of [
    [{auth:null},401], [{auth:"a".repeat(40)},401], [{origin:"https://other.test"},403], [{method:"POST"},405],
  ]) {
    const response = await monitorApi(request("/api/results", condition), env, () => now);
    assert.equal(response.status, expected);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
  assert.equal((await monitorApi(request("/api/status"), { AUDIT:env.AUDIT }, () => now)).status, 503);
  const options = await monitorApi(request("/api/status", { auth:null, origin:site, method:"OPTIONS" }), env, () => now);
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), site);
  env.MONITOR_RATE_LIMIT.limit = async () => ({ success:false });
  assert.equal((await monitorApi(request("/api/weekly"), env, () => now)).status, 429);
  for (const path of ["/status","/v24/status", "/v24/experimental/audit/" + slot]) {
    assert.equal((await worker.fetch(request(path, {auth:null}), env)).status, 401);
  }
  assert.deepEqual(calls.get, []);
});

test("histórico sobrevive a leitura, elimina duplicatas e separa banca principal, laboratório e legado", async () => {
  const primary = trade("same", slot + 50, 800);
  const lab = trade("same", slot + 50, -1000);
  const later = trade("next", slot + 350, 800, 10);
  const { env, calls } = environment({
    "v24:state":{ lastRun:slot+350, balance:31500, trades:[primary], multiAssetLabsV243:{ old:{ asset:"BTC/USD", minutes:5, trades:[lab] } } },
    state:{ rows:[{start:slot+300, observed:slot+315, dir:"PUT", result:"WIN", entry:12, exit:10}] },
    [key(slot)]:{ slot, entries:[{ ...lab, result:"PENDENTE" }], results:[lab,lab] },
    [key(slot+300)]:{ slot:slot+300, results:[lab,later], monitorV244:{ primaryBalanceCents:31500, labs:{ "BTC/USD:M5":29700 }, failureCycles:[] } },
  });
  const fetch = path => monitorApi(request(path), env, () => now);
  const main = await (await fetch("/api/results")).json();
  assert.equal(main.results.length, 1);
  assert.equal(main.results[0].entryBrasilia, "2026-12-03T23:50:51");
  assert.equal(main.results[0].settlementBrasilia, "2026-12-04T00:00:50");
  assert.equal(main.results[0].stakeCents, 1000);
  assert.equal(main.results[0].direction, "CALL");
  const page1 = await (await fetch("/api/results?scope=lab&pageSize=1")).json();
  assert.equal(page1.complete, false);
  assert.equal(page1.nextCursor, slot+300);
  assert.deepEqual(page1.results.map(record => record.id), ["lab:same"]);
  const page2 = await (await fetch("/api/results?scope=lab&pageSize=1&cursor="+page1.nextCursor)).json();
  assert.equal(page2.nextCursor, null);
  assert.deepEqual(page2.results.map(record => record.id), ["lab:next"]);
  const filtered = await (await fetch("/api/ranking?scope=lab&minutes=10&asset=BTC%2FUSD")).json();
  assert.deepEqual(filtered.ranking.map(row => [row.minutes,row.pnlCents]), [[10,800]]);
  const old = await (await fetch("/api/summary?scope=legacy")).json();
  assert.equal(old.summary.wins, 1);
  assert.equal(old.summary.pnlCents, null);
  const week = await (await fetch("/api/weekly?scope=lab")).json();
  assert.equal(week.summary, null);
  assert.equal(week.balances[0].principal, 31500);
  assert.deepEqual(calls.put, []);
});

test("cálculo líquido, PF, expectativa e drawdown por trajetória observada", () => {
  const rows = [800,-1000,-1000,800,0].map((pnl,index) => tradeRecord(trade("p"+index,slot+index*600,pnl),"principal"));
  const report = summarize(rows);
  assert.equal(report.pnlCents, -400);
  assert.equal(report.profitFactor, 0.8);
  assert.equal(report.expectancyCents, -80);
  assert.equal(report.drawdownCents, 2000);
  assert.equal(report.winRate, 0.5);
  assert.equal(report.samples, 4);
  assert.equal(report.observedDays, 1);
  assert.equal(report.maxConsecutiveLosses, 2);
  assert.equal(report.consecutiveLosses, 0);
  assert.equal(summarize([]).pnlCents, null);
  assert.equal(summarize(rows.slice(0,1)).profitFactor, null);
});

test("diagnóstico de status, CSV, validação de filtros e limites de leituras", async () => {
  const records = { "v24:state":{lastRun:slot+1,balance:30700,trades:[],failureCount:3} };
  for (let i=0;i<40;i++) {
    const at = slot + i * 300;
    records[key(at)] = { slot:at, results:[trade("r"+i,at+1,800)] };
  }
  const { env, calls } = environment(records);
  const status = await (await monitorApi(request("/api/status"), env, () => now)).json();
  assert.equal(status.worker, "coleta atrasada");
  assert.equal(status.banks.principal.balanceCents, 30700);
  assert.ok(!JSON.stringify(status).includes(env.TELEGRAM_BOT_TOKEN));
  const csv = await monitorApi(request("/api/results?scope=lab&format=csv"), env, () => now);
  assert.ok(csv.headers.get("x-next-cursor"));
  assert.equal(csv.headers.get("x-complete"), "false");
  assert.match(await csv.text(), /"lab:r0"/);
  assert.equal(Math.max(...calls.get.filter(Array.isArray).map(batch=>batch.length)),32);
  for (const query of ["from=2026-10-01&to=2026-12-04","from=2026-11-31","pageSize=33","minutes=4","cursor=abc","token=not-allowed","scope=all"]) {
    assert.equal((await monitorApi(request("/api/results?"+query), env, () => now)).status,400);
  }
});

test("extensão de auditoria só anexa dados ao diário já agendado e preserva lançamentos", () => {
  const batch = { slot, entries:[trade("existing",slot,800)], results:[], daily:{day:"2026-12-03"} };
  const book = { pendingJournal:batch, labs:{ x:{ balance:29700 } } };
  const old = { balance:30700, trades:[trade("untouched",slot,800)] };
  const copy = structuredClone(old.trades);
  recordMonitorCycle(old, book, batch, slot, [{asset:"BTC/USD"}], 2);
  assert.deepEqual(old.trades, copy);
  assert.equal(batch.entries[0].id,"existing");
  assert.equal(batch.monitorV244.primaryBalanceCents,30700);
  assert.equal(batch.monitorV244.labs.x,29700);
  assert.equal(batch.monitorV244.failureCycles.length,2);
  const empty = { slot:slot+300, entries:[] };
  recordMonitorCycle(old, { ...book, pendingJournal:null }, empty, slot+300, [], 0);
  assert.equal(empty.monitorV244, undefined);
});
