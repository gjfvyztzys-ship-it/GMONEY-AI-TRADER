import { deduplicate, rank, summarize } from "./model.mjs";

const worker = "https://gmoney-ia-worker.ttg498pwp2.workers.dev";
const get = id => document.getElementById(id);
const money = new Intl.NumberFormat("pt-BR", { style:"currency", currency:"BRL" });
const percent = new Intl.NumberFormat("pt-BR", { style:"percent", maximumFractionDigits:2 });
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits:2 });
const local = new Intl.DateTimeFormat("sv-SE", { timeZone:"America/Sao_Paulo", dateStyle:"short" });
const monetary = amount => Number.isFinite(amount) ? money.format(amount / 100) : "—";
const presentation = value => value ?? "—";
let token = "", params, cursor = null, rows = [], alerts = new Map(), inFlight, hasReport = false;
get("date").value = local.format(new Date());
get("date").max = get("date").value;

function nodes(tag, content) {
  const element = document.createElement(tag);
  if (content !== undefined) element.textContent = content;
  return element;
}

function stats(target, entries) {
  const list = nodes("dl");
  for (const [label, value] of entries) {
    const block = nodes("div");
    block.append(nodes("dt", label), nodes("dd", presentation(value)));
    list.append(block);
  }
  get(target).replaceChildren(list);
}

function table(target, headings, lines) {
  if (!lines.length) { get(target).replaceChildren(nodes("p", "Nenhum registro disponível nesta consulta.")); return; }
  const grid = nodes("table");
  const header = grid.createTHead().insertRow();
  for (const name of headings) header.append(nodes("th", name));
  const body = grid.createTBody();
  for (const values of lines) {
    const row = body.insertRow();
    for (const value of values) row.append(nodes("td", presentation(value)));
  }
  get(target).replaceChildren(grid);
}

function performance(result) {
  return [
    ["Operações", result.observations], ["Amostras decididas", result.samples],
    ["Vitórias", result.wins], ["Derrotas", result.losses], ["Empates", result.ties],
    ["Dias observados", result.observedDays], ["Taxa de acerto", result.winRate === null ? "—" : percent.format(result.winRate)],
    ["Lucro líquido", monetary(result.pnlCents)], ["Profit factor", result.profitFactor === null ? "—" : decimal.format(result.profitFactor)],
    ["Expectativa", monetary(result.expectancyCents)], ["Drawdown máximo", monetary(result.drawdownCents)],
    ["Perdas seguidas", result.consecutiveLosses], ["Máx. perdas seguidas", result.maxConsecutiveLosses],
  ];
}

function render() {
  const scoped = params?.get("scope");
  get("coverage").textContent = !hasReport ? "" : cursor ? "Consulta parcial. Carregue as páginas restantes para fechar a janela." : "Janela consultada integralmente no histórico disponível.";
  if (!hasReport) return;
  if (scoped !== "lab") stats("summary", performance(summarize(rows)));
  else get("summary").replaceChildren(nodes("p", "Desempenho calculado por laboratório, sem somar bancas."));
  table("ranking", ["Ativo", "Período", "Amostras", "Vitórias", "Derrotas", "Taxa", "Dias", "Líquido", "Profit factor", "Expectativa", "Drawdown máximo", "Máx. perdas seguidas"],
    rank(rows).map(row => [row.asset, row.minutes ? "M" + row.minutes : "—", row.samples, row.wins, row.losses,
      row.winRate === null ? "—" : percent.format(row.winRate), row.observedDays, monetary(row.pnlCents),
      row.profitFactor === null ? "—" : decimal.format(row.profitFactor), monetary(row.expectancyCents), monetary(row.drawdownCents), row.maxConsecutiveLosses]));
  table("trades", ["Brasília · entrada", "Brasília · liquidação", "Ativo", "Período", "Direção", "Preço entrada", "Preço liquidação", "Resultado", "Valor", "P&L", "Banca"],
    rows.slice(-500).reverse().map(row => [row.entryBrasilia, row.settlementBrasilia, row.asset, row.minutes ? "M" + row.minutes : null,
      row.direction, row.entryPrice, row.settlementPrice, row.result, monetary(row.stakeCents), monetary(row.pnlCents), monetary(row.bankCents)]));
  table("failures", ["Brasília", "Falha", "Ativos"], [...alerts.values()].sort((a,b) => b.slot-a.slot).map(row => [row.brasilia, row.type, row.assets.join(", ")]));
  get("next").hidden = !cursor;
  get("csv").disabled = !rows.length;
}

async function fetchReport(route, query, signal) {
  const url = new URL("/api/" + route, worker);
  if (query) url.search = query;
  const response = await fetch(url, { headers:{ Authorization:"Bearer " + token }, cache:"no-store", signal });
  if (!response.ok) {
    const info = await response.json().catch(() => null);
    throw Error(info?.error ?? "Worker respondeu HTTP " + response.status);
  }
  return response.json();
}

async function loadPage(initial) {
  inFlight?.abort();
  const aborter = new AbortController();
  inFlight = aborter;
  const signal = AbortSignal.any([aborter.signal, AbortSignal.timeout(20000)]);
  get("load").disabled = get("next").disabled = true;
  get("status").textContent = "Consultando o Worker…";
  const query = new URLSearchParams(params);
  if (cursor) query.set("cursor", cursor);
  try {
    const [page, status] = await Promise.all([
      fetchReport("results", query, signal), initial ? fetchReport("status", null, signal) : null,
    ]);
    if (aborter.signal.aborted) return;
    rows = deduplicate([...rows, ...page.results]);
    for (const failure of page.failures ?? []) alerts.set(failure.slot + ":" + failure.type, failure);
    cursor = page.nextCursor;
    hasReport = true;
    if (status) stats("worker", [
      ["Estado", status.worker], ["Última coleta (Brasília)", status.lastRunBrasilia],
      ["Verificações", status.checks], ["Falhas acumuladas", status.failures],
      ["Janelas perdidas", status.missedSlots], ["Banca principal atual", monetary(status.banks.principal?.balanceCents)],
      ...(params.get("scope") === "lab" ? status.banks.labs.map(lab => [lab.asset + " M" + lab.minutes, monetary(lab.balanceCents)]) : []),
    ]);
    render();
    get("status").textContent = "Relatório carregado.";
  } catch (error) {
    if (!aborter.signal.aborted) get("status").textContent = error.message;
  } finally {
    if (inFlight === aborter) get("load").disabled = get("next").disabled = false;
  }
}

get("filters").addEventListener("submit", event => {
  event.preventDefault();
  if (get("token").value) token = get("token").value.trim();
  get("token").value = "";
  get("token").required = false;
  if (!token) { get("status").textContent = "Informe o token de leitura."; return; }
  const end = Date.parse(get("date").value + "T00:00:00Z");
  const start = new Date(end - (Number(get("window").value) - 1) * 86400000);
  params = new URLSearchParams({ from:start.toISOString().slice(0,10), to:get("date").value, scope:get("scope").value });
  for (const field of ["asset","minutes"]) if (get(field).value) params.set(field, get(field).value);
  cursor = null;
  rows = [];
  alerts = new Map();
  hasReport = false;
  for (const id of ["coverage","worker","summary","ranking","trades","failures"]) get(id).replaceChildren();
  get("csv").disabled = true;
  get("next").hidden = true;
  loadPage(true);
});
get("next").addEventListener("click", () => loadPage(false));
get("clear").addEventListener("click", () => location.reload());
get("csv").addEventListener("click", () => {
  const fields = ["id","scope","asset","minutes","direction","entryBrasilia","settlementBrasilia","entryPrice","settlementPrice","result","stakeCents","pnlCents","bankCents"];
  const quote = value => {
    const text = String(value ?? "");
    return '"' + ((typeof value !== "number" && /^[=+\-@]/.test(text.trimStart())) ? "'" : "") + text.replaceAll('"','""') + '"';
  };
  const csv = [fields.join(","), ...rows.map(row => fields.map(field => quote(row[field])).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type:"text/csv;charset=utf-8" }));
  const link = nodes("a");
  link.href = url;
  link.download = cursor ? "g-money-operacoes-parcial.csv" : "g-money-operacoes.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
