import { deduplicate, localDay, localTime, rank, summarize, timezone, tradeRecord } from "../monitoring/model.mjs";

const apiPaths = new Set(["status", "results", "summary", "ranking", "daily", "weekly"]);
const site = "https://gmoney-ai-trader.pages.dev";
const prefix = "v243:experimental:cycle:";
const daySeconds = 86400;
const block = 100000;
const maxJournals = 32;
const keyPattern = /^v243:experimental:cycle:(\d{10})$/;
const limiter = new Map();
const encoder = new TextEncoder();
const parseDate = text => {
  if (!/^\d{4}-\d\d-\d\d$/.test(text ?? "")) return null;
  const epoch = Date.parse(text + "T00:00:00Z") / 1000;
  if (!Number.isFinite(epoch) || new Date(epoch * 1000).toISOString().slice(0, 10) !== text) return null;
  return epoch;
};
const dateLabel = time => new Date(time * 1000).toISOString().slice(0, 10);

function headers(request) {
  const response = new Headers({ "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff", "Vary":"Origin" });
  if (request.headers.get("Origin") === site) {
    response.set("Access-Control-Allow-Origin", site);
    response.set("Access-Control-Expose-Headers", "X-Next-Cursor, X-Complete, Content-Disposition");
  }
  return response;
}
const json = (request, body, status = 200, more = {}) => {
  const reply = headers(request);
  for (const [key, value] of Object.entries(more)) reply.set(key, value);
  return Response.json(body, { status, headers:reply });
};

async function digest(text) { return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))); }

export async function authorizeMonitor(request, env, clock = Date.now) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== site) return json(request, { error:"Origem não autorizada" }, 403);
  if (request.method === "OPTIONS") {
    const reply = headers(request);
    reply.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    reply.set("Access-Control-Allow-Headers", "Authorization");
    reply.set("Access-Control-Max-Age", "600");
    return new Response(null, { status:204, headers:reply });
  }
  if (request.method !== "GET") return json(request, { error:"Apenas leitura" }, 405, { Allow:"GET, OPTIONS" });
  const token = env.MONITOR_READ_TOKEN;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token ?? "")) return json(request, { error:"Consulta privada pendente de configuração" }, 503);
  const header = /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(request.headers.get("Authorization") ?? "");
  if (!header) return json(request, { error:"Credencial de leitura necessária" }, 401, { "WWW-Authenticate":"Bearer" });
  const [expected, actual] = await Promise.all([digest(token), digest(header[1])]);
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= actual[index] ^ expected[index];
  if (difference) return json(request, { error:"Credencial inválida" }, 401, { "WWW-Authenticate":"Bearer" });
  const kind = new URL(request.url).pathname === "/api/status" ? "status" : "historico";
  if (env.MONITOR_RATE_LIMIT) {
    const { success } = await env.MONITOR_RATE_LIMIT.limit({ key:kind });
    if (!success) return json(request, { error:"Limite de consultas atingido" }, 429, { "Retry-After":"60" });
  } else {
    const window = Math.floor(clock() / 60000);
    const current = limiter.get(kind);
    const used = current?.window === window ? current.used : 0;
    if (used >= 12) return json(request, { error:"Limite de consultas atingido" }, 429, { "Retry-After":"60" });
    limiter.set(kind, { window, used:used + 1 });
  }
  return null;
}

export function queryOptions(url, route, now) {
  const params = url.searchParams;
  const allowed = new Set(["from","to","asset","minutes","scope","format","cursor","pageSize"]);
  if ([...params.keys()].some(key => !allowed.has(key) || params.getAll(key).length !== 1)) return null;
  const today = parseDate(localDay(now));
  const defaultStart = route === "weekly" ? today - 6 * daySeconds : today;
  const from = parseDate(params.get("from") ?? dateLabel(defaultStart));
  const to = parseDate(params.get("to") ?? (route === "daily" && params.has("from") ? params.get("from") : dateLabel(today)));
  const scope = params.get("scope") ?? "principal";
  const minutes = params.get("minutes");
  const asset = params.get("asset")?.toUpperCase() ?? null;
  const format = params.get("format") ?? "json";
  const pageSize = Number(params.get("pageSize") ?? maxJournals);
  // The Worker only contains contemporary observations, when Brasilia is UTC-03.
  if (from === null || to === null || from < Date.UTC(2020, 0, 1) / 1000 || from > to || to > today ||
      to - from >= 31 * daySeconds || !["principal","lab","legacy"].includes(scope) || !["json","csv"].includes(format) ||
      (minutes !== null && !["5","10","15"].includes(minutes)) || (asset && !/^[A-Z0-9]{2,12}\/[A-Z0-9]{2,12}$/.test(asset)) ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > maxJournals) return null;
  const begin = from + 10800, end = to + daySeconds + 10800;
  const cursorText = params.get("cursor");
  if (cursorText !== null && !/^\d{10}$/.test(cursorText)) return null;
  const cursor = cursorText === null ? begin : Number(cursorText);
  if (cursor < begin || cursor >= end || (cursor - begin) % 300) return null;
  return { begin, end, cursor, scope, minutes:minutes === null ? null : Number(minutes), asset, format, pageSize };
}

async function journalPage(kv, options) {
  const keys = [];
  for (let start = Math.floor(options.cursor / block) * block; start < options.end && keys.length <= options.pageSize; start += block) {
    const group = prefix + String(start).slice(0, -5);
    const listed = await kv.list({ prefix:group, limit:400 });
    if (!listed.list_complete) throw Error("Índice de auditoria incompleto");
    for (const { name } of listed.keys) {
      const parsed = keyPattern.exec(name);
      if (!parsed) continue;
      const slot = Number(parsed[1]);
      if (slot >= options.cursor && slot < options.end) keys.push({ name, slot });
    }
  }
  keys.sort((a,b) => a.slot - b.slot);
  const next = keys[options.pageSize]?.slot ?? null;
  const selected = keys.slice(0, options.pageSize);
  const values = selected.length ? await kv.get(selected.map(item => item.name), "json") : new Map();
  const journals = selected.map(item => values.get(item.name)).filter(Boolean);
  if (journals.length !== selected.length) throw Error("Leitura parcial do KV; repita a consulta");
  return { journals, next };
}

function directRows(state, legacy, scope) {
  if (scope === "principal") return (state?.trades ?? []).map(trade => tradeRecord(trade, scope, { asset:"BTC/USD", minutes:15 }));
  if (scope === "legacy") return (legacy?.rows ?? []).map(trade => tradeRecord(trade, scope, { asset:"BTC/USD", minutes:15 }));
  const older = Object.values(state?.multiAssetLabsV243 ?? {}).flatMap(book =>
    (book.trades ?? []).map(trade => tradeRecord(trade, scope, book)));
  const pending = Object.values(state?.experimentalV243?.labs ?? {}).flatMap(book =>
    (book.pending ?? []).map(trade => tradeRecord(trade, scope, book)));
  return [...older, ...pending];
}

function collectRows(state, legacy, journals, options, next) {
  const slots = [...journals];
  const pending = state?.experimentalV243?.pendingJournal;
  if (pending && !slots.some(batch => batch.slot === pending.slot)) slots.push(pending);
  const archive = options.scope === "lab" ? slots.flatMap(batch => (batch.results ?? []).flatMap(trade => {
    // A result belongs only to the journal of its actual settlement, even if a record was replayed elsewhere.
    if (!(trade.settledAt >= batch.slot && trade.settledAt < batch.slot + 300)) return [];
    return [tradeRecord(trade, "lab")];
  })) : [];
  const rows = deduplicate([...directRows(state, legacy, options.scope), ...archive]);
  return rows.filter(row => row.dateAt >= options.cursor && row.dateAt < (next ?? options.end) &&
    (!options.asset || row.asset === options.asset) && (options.minutes === null || row.minutes === options.minutes));
}

function bankStatus(state) {
  if (!state) return { principal:null, labs:[] };
  const principal = { balanceCents:state.balance ?? null, historicalDrawdownCents:state.drawdown ?? null,
    consecutiveLosses:state.streak ?? null, blocked:state.blocked ?? null };
  const books = state.experimentalV243?.labs ?? state.multiAssetLabsV243 ?? {};
  return { principal, labs:Object.values(books).map(lab => ({
    asset:lab.asset, minutes:lab.minutes, balanceCents:lab.balance ?? null, historicalDrawdownCents:lab.drawdown ?? null,
  })) };
}

function failures(state, journals, start, end) {
  const grouped = new Map();
  const add = (slot, type, assetList = []) => {
    if (!(Number.isFinite(slot) && slot >= start && slot < end)) return;
    grouped.set(slot + ":" + type, { slot, brasilia:localTime(slot), type, assets:assetList });
  };
  for (const row of state?.failures ?? []) add(row.slot, row.message?.includes("sem registro") ? "janela sem registro" : "coleta ou execução");
  for (const row of [...journals.flatMap(batch => batch.monitorV244?.failureCycles ?? []), ...(state?.monitorV244?.failureCycles ?? [])]) {
    add(row.slot, row.type, row.assets);
  }
  return [...grouped.values()].sort((a,b) => a.slot - b.slot);
}

function observationStatus(state, now) {
  const last = state?.lastRun ?? null;
  return {
    version:"V24.4", mode:"SIMULADO", timezone, lastRun:last, lastRunBrasilia:localTime(last),
    worker:last === null ? "sem histórico" : now - last > 900 ? "coleta atrasada" : "coleta recente",
    checks:state?.checks ?? null, failures:state?.failureCount ?? null, missedSlots:state?.missedSlots ?? null,
    lastJournalSlot:state?.experimentalV243?.lastJournalSlot ?? null, banks:bankStatus(state),
    sources:Object.entries(state?.sourcesV243 ?? {}).map(([asset, source]) => ({
      asset, checks:source.checks ?? null, failed:source.failures ?? null, lastValidBrasilia:localTime(source.lastValidCandles),
    })),
  };
}

const csvCell = value => {
  let text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(text.trimStart())) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};

function csv(request, rows, fallback, next = null, complete = next === null) {
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))];
  if (!columns.length) columns.push(...fallback);
  const body = [columns.map(csvCell).join(","), ...rows.map(row => columns.map(key => csvCell(row[key])).join(","))].join("\r\n");
  const response = headers(request);
  response.set("Content-Type", "text/csv; charset=utf-8");
  response.set("Content-Disposition", 'attachment; filename="gmoney-v244.csv"');
  response.set("X-Complete", String(complete));
  if (next !== null) response.set("X-Next-Cursor", String(next));
  return new Response(body, { headers:response });
}

export async function monitorApi(request, env, clock = Date.now) {
  const url = new URL(request.url);
  const route = url.pathname.slice(5);
  if (!apiPaths.has(route)) return json(request, { error:"Rota inexistente" }, 404);
  const access = await authorizeMonitor(request, env, clock);
  if (access) return access;
  const now = Math.floor(clock() / 1000);
  const options = queryOptions(url, route, now);
  if (!options) return json(request, { error:"Filtros inválidos. Consulte de 1 a 31 dias e consulte o README." }, 400);
  try {
    const state = await env.AUDIT.get("v24:state", "json");
    if (route === "status") {
      const status = observationStatus(state, now);
      return options.format === "csv" ? csv(request, [status], ["version"]) : json(request, status);
    }
    const legacy = options.scope === "legacy" ? await env.AUDIT.get("state", "json") : null;
    const { journals, next } = options.scope === "lab" || route === "daily" || route === "weekly" || route === "results"
      ? await journalPage(env.AUDIT, options) : { journals:[], next:null };
    const rows = collectRows(state, legacy, journals, options, next);
    const metadata = { mode:"SIMULADO", timezone, scope:options.scope, complete:options.cursor === options.begin && next === null,
      nextCursor:next, fromBrasilia:localTime(options.cursor), untilBrasilia:localTime(next ?? options.end),
      accounting:"Centavos de BRL. Consultas por data de liquidação; quando ausente, data de entrada.",
      evidence:"Dias observados não são observações independentes; ranking descritivo." };
    const ranking = rank(rows, true);
    const summary = options.scope === "lab" ? null : summarize(rows);
    const alerts = failures(state, journals, options.cursor, next ?? options.end);
    const balances = journals.filter(batch => batch.monitorV244).map(batch => ({
      at:batch.slot, brasilia:localTime(batch.slot), principal:batch.monitorV244.primaryBalanceCents,
      labs:batch.monitorV244.labs,
    }));
    const payload = route === "results" ? { results:rows, failures:alerts } :
      route === "ranking" ? { ranking } :
      route === "summary" ? { summary, ranking } : { summary, ranking, failures:alerts, balances };
    if (options.format === "csv") {
      const out = route === "results" ? rows : route === "ranking" ? ranking : [
        ...(summary ? [{ kind:"summary", scope:options.scope, ...summary }] : []),
        ...ranking.map(row => ({ kind:"ranking", ...row })),
        ...((route === "daily" || route === "weekly") ? alerts.map(row => ({ kind:"failure", ...row })) : []),
        ...((route === "daily" || route === "weekly") ? balances.map(row => ({ kind:"balance", ...row })) : []),
      ];
      return csv(request, out, route === "results" ? ["id","scope","asset","result"] : ["kind","scope"], next, metadata.complete);
    }
    return json(request, { ...metadata, ...payload });
  } catch {
    return json(request, { error:"Consulta temporariamente indisponível" }, 503, { "Retry-After":"20" });
  }
}
