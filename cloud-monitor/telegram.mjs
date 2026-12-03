import { journalKey } from "./experimental.mjs";
import { markets } from "./markets.mjs";
const PAIR = "v24:telegram:pair";
const RECIPIENT = "v24:telegram:recipient";
const DIAGNOSTIC = "v24:telegram:pair-status";
const bot = "gmoneyaitrader_bot";
const tz = "America/Sao_Paulo";

function localTime(seconds) {
  return new Date(seconds * 1000).toLocaleString("pt-BR", {timeZone: tz});
}

function cash(cents) {
  return (cents / 100).toLocaleString("pt-BR", {style: "currency", currency: "BRL"});
}

async function api(token, method, payload = {}, request = fetch) {
  try {
    const response = await request("https://api.telegram.org/bot" + token + "/" + method, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(7000)
    });
    const result = await response.json();
    if (response.ok && result.ok) return {value: result.result};
    return {error: "telegram-" + (response.ok ? "invalid" : response.status)};
  } catch {
    return {error: "telegram-unavailable"};
  }
}

async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function pairChat(env, now, request) {
  const kv = env.AUDIT;
  const challenge = await kv.get(PAIR, "json");
  if (!challenge || challenge.expiresAt <= now) return null;
  const identity = await api(env.TELEGRAM_BOT_TOKEN, "getMe", {}, request);
  if (identity.value?.username?.toLowerCase() !== bot) {
    await kv.put(DIAGNOSTIC, JSON.stringify({at: now, result: identity.error || "bot-mismatch"}));
    return null;
  }

  const updates = await api(env.TELEGRAM_BOT_TOKEN, "getUpdates", {
    allowed_updates: ["message"], limit: 100, timeout: 0,
    ...(Number.isInteger(challenge.offset) ? {offset: challenge.offset} : {})
  }, request);
  if (!Array.isArray(updates.value)) {
    await kv.put(DIAGNOSTIC, JSON.stringify({at: now, result: updates.error || "invalid-updates"}));
    return null;
  }
  for (const update of updates.value) {
    const message = update.message;
    const chat = message?.chat;
    if (chat?.type !== "private" || !Number.isSafeInteger(chat.id) || chat.id <= 0 ||
        message.from?.id !== chat.id || message.from?.is_bot ||
        !(message.date >= challenge.issuedAt && message.date <= now + 5)) continue;
    const candidate = /^\/start ([a-f0-9]{16})$/.exec(message.text ?? "");
    if (!candidate || await digest(candidate[1]) !== challenge.digest) continue;

    const recipient = {chatId: chat.id, pairedAt: now};
    await kv.put(RECIPIENT, JSON.stringify(recipient));
    await kv.delete(PAIR);
    await kv.put(DIAGNOSTIC, JSON.stringify({at: now, result: "paired"}));
    return recipient;
  }

  if (updates.value.length) {
    const offset = Math.max(...updates.value.map(update => update.update_id)) + 1;
    await kv.put(PAIR, JSON.stringify({...challenge, offset}), {expiration: challenge.expiresAt});
  }
  await kv.put(DIAGNOSTIC, JSON.stringify({at: now, result: "waiting"}));
  return null;
}

const experimentalNotice = "SINAL EXPERIMENTAL — NÃO VALIDADO — SOMENTE SIMULAÇÃO";
const directionLabel = direction => direction === 1 ? "🟢⬆️ CALL — ALTA" : "🔴⬇️ PUT — QUEDA";
const resultLabel = result => ({WIN:"🏆 WIN — VITÓRIA", LOSS:"❌ LOSS — DERROTA", EMPATE:"🤝 EMPATE"})[result] ?? result;
const quotePrice = new Intl.NumberFormat("pt-BR", {style: "currency", currency: "USD"});

async function sendOnce(env, recipient, id, text, now, request, occurredAt, deadline = Infinity) {
  if (Date.now() > deadline * 1000) return false;
  const key = "v24:telegram:attempt:" + id;
  if (await env.AUDIT.get(key)) return false;
  const options = id === "welcome" ? {} : {expirationTtl: 172800};
  // Reserve before sending. An ambiguous Telegram response must not cause a duplicate.
  await env.AUDIT.put(key, String(now), options);
  const requestedAtMs = Date.now();
  const result = requestedAtMs > deadline * 1000 ? {error: "expired"} :
    await api(env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: recipient.chatId, text, protect_content: true
    }, request);
  const completedAtMs = Date.now();
  const confirmed = Number.isSafeInteger(result.value?.message_id) &&
    result.value?.chat?.type === "private" && result.value.chat.id === recipient.chatId;
  await env.AUDIT.put("v24:telegram:receipt:" + id, JSON.stringify({
    at: now, result: confirmed ? "sent" : result.error || "unconfirmed",
    occurredAt, requestedAtMs, completedAtMs,
    apiLatencyMs: Math.max(0, completedAtMs - requestedAtMs),
    notificationLatencyMs: confirmed ? Math.max(0, completedAtMs - occurredAt * 1000) : null
  }));
  return confirmed;
}

function fresh(now, time) {
  return Number.isFinite(time) && now - time >= 0 && now - time <= 120;
}

function groupBy(entries, key) {
  const groups = new Map();
  for (const entry of entries) {
    const id = key(entry);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  return groups;
}

function experimentalMessages(batch, state, recipient, now) {
  const messages = [];
  const labs = state.experimentalV243.labs;
  const freshEntries = batch.entries.filter(trade => fresh(now, trade.observedAt) &&
    trade.observedAt >= recipient.pairedAt && now <= trade.validUntil && now < trade.expiresAt);
  const main = state.trades.at(-1);
  const matchesMain = main?.result === "PENDENTE" && freshEntries.some(trade =>
    trade.asset === main.asset && trade.expirationMinutes === main.expirationMinutes &&
    trade.decisionAt === main.decisionAt);
  if (freshEntries.length) {
    const lines = [];
    for (const [asset, trades] of groupBy(freshEntries, t => t.asset)) {
      const first = trades[0];
      lines.push(asset + " · " + directionLabel(first.direction) + " · " +
        first.source + " · Ref. " + quotePrice.format(first.entryPrice));
      for (const t of trades) {
        const lab = labs[t.asset + ":M" + t.expirationMinutes];
        lines.push("M" + t.expirationMinutes + " · Expira " + localTime(t.expiresAt) +
          " · Válido até " + localTime(t.validUntil) + " · " + lab.samples + " amostras");
      }
    }
    if (matchesMain) lines.push("Banca principal simulada: " + main.asset + " M" +
      main.expirationMinutes + " selecionada pelo critério estatístico.");
    messages.push({kind:"signals", occurredAt:Math.min(...freshEntries.map(t=>t.observedAt)),
      deadline:Math.min(...freshEntries.map(t=>t.validUntil)),
      text:experimentalNotice + "\nIdentificação (Brasília): " + localTime(batch.slot) +
        "\n" + lines.join("\n")});
  }
  const results = batch.results.filter(t => fresh(now,t.settledAt) && t.settledAt >= recipient.pairedAt);
  if (results.length) {
    messages.push({kind:"results", occurredAt:Math.min(...results.map(t=>t.settledAt)),
      text:"📊 Resultados dos laboratórios\n" + experimentalNotice + "\n" + results.map(t =>
        t.asset + " · M" + t.expirationMinutes + " · " + directionLabel(t.direction) + " · " + resultLabel(t.result) +
        " · Expiração: " + localTime(t.expiresAt) + (Number.isFinite(t.pnl) ? " · " + cash(t.pnl) : "")
      ).join("\n")});
  }
  if (batch.daily) messages.push({kind:"daily", occurredAt:batch.slot, text:dailyMessage(batch.daily)});
  return {messages, matchesMain};
}

function dailyMessage(report) {
  const rows = markets.filter(m => m.active).flatMap(({asset}) => [5,10,15].map(minutes =>
    report.performance[asset + ":M" + minutes] ??
      {asset,minutes,samples:0,wins:0,losses:0,ties:0,missing:0,pnl:0,maxStreak:0}));
  const decided = row => row.wins + row.losses;
  const returnRate = row => row.pnl / (Math.max(1,decided(row) + row.ties) * 1000);
  const percent = value => (value * 100).toFixed(1).replace(".",",") + "%";
  rows.sort((a,b) => Number(decided(b) > 0) - Number(decided(a) > 0) ||
    returnRate(b)-returnRate(a) || decided(b)-decided(a) || a.asset.localeCompare(b.asset) || a.minutes-b.minutes);
  const signals = markets.filter(m=>m.active).map(({asset}) =>
    asset + " " + (report.opportunities?.[asset] ?? 0) + " (" + (report.signals[asset] ?? 0) + " modalidades)").join(" · ");
  const ranking = rows.map((row,index) => {
    const n=decided(row);
    const accuracy=n ? percent(row.wins/n) : "sem decididas";
    const rate=n+row.ties ? percent(returnRate(row)) : "—";
    return (index+1) + ". " + row.asset + " M" + row.minutes + " · " + row.samples + " amostras · " +
      accuracy + " (" + row.wins + "/" + n + ") · " + cash(row.pnl) + " | " + rate +
      " · perdas seguidas máx. " + row.maxStreak + " · empates " + row.ties + " · sem dados " + row.missing +
      " · pendentes " + Math.max(0,row.samples - n - row.ties - row.missing);
  });
  const latency=report.latency.count
    ? "média " + (report.latency.sum/report.latency.count/1000).toFixed(2) +
      " s · máxima " + (report.latency.max/1000).toFixed(2) + " s · " + report.latency.count + " alertas"
    : "sem confirmação de alertas";
  const reasons=Object.entries(report.rejections).sort((a,b)=>b[1]-a[1])
    .map(([reason,count])=>reason.replaceAll("_"," ").toLowerCase()+": "+count).join("; ") || "nenhuma";
  return  "📊 Relatório diário · " + report.day + " (Brasília)\n" + experimentalNotice +
    "\nSinais por ativo (oportunidades e modalidades): " + signals +
    "\nLatência dos alertas: " + latency + " · sem confirmação: " + report.failures +
    "\nRanking por retorno sobre entradas liquidadas · assertividade observada (WIN/decididas)\n" +
    ranking.join("\n") + "\nMotivos de rejeição: " + reasons;
}

async function archiveExperimental(state, env, recipient, now, request) {
  const batch = state.experimentalV243?.pendingJournal;
  if (!batch) return false;
  const key = journalKey(batch.slot);
  const existing = await env.AUDIT.get(key, "json");
  if (existing) return Boolean(existing.primaryGrouped);
  const {messages, matchesMain} = recipient
    ? experimentalMessages(batch, state, recipient, now)
    : {messages:[], matchesMain:false};
  const alerts = [];
  for (const message of messages) {
    const requestedAtMs = Date.now();
    const result = message.deadline && requestedAtMs > message.deadline * 1000
      ? {error:"expired"} : await api(env.TELEGRAM_BOT_TOKEN,"sendMessage",{
        chat_id:recipient.chatId, text:"🦅 GMONEY V24.3 · SIMULAÇÃO\n" + message.text,
        protect_content:true
      },request);
    const completedAtMs = Date.now();
    const sent = Number.isSafeInteger(result.value?.message_id) &&
      result.value?.chat?.type === "private" && result.value.chat.id === recipient.chatId;
    alerts.push({kind:message.kind,result:sent?"sent":result.error??"unconfirmed",
      requestedAtMs,completedAtMs,latencyMs:sent?Math.max(0,completedAtMs-message.occurredAt*1000):null});
  }
  await env.AUDIT.put(key,JSON.stringify({...batch, primaryGrouped:matchesMain, alerts}));
  return matchesMain;
}

export async function notifyTelegram(state, env, now = Math.floor(Date.now() / 1000), request = fetch) {
  let recipient = null;
  if (env.TELEGRAM_BOT_TOKEN) {
    const candidate = await env.AUDIT.get(RECIPIENT, "json") || await pairChat(env, now, request);
    if (Number.isSafeInteger(candidate?.chatId) && candidate.chatId > 0) recipient = candidate;
  }
  const primaryGrouped = await archiveExperimental(state, env, recipient, now, request);
  if (!recipient) return;

  const balance =  "\n💰 Banca simulada: " + cash(state.balance);
  const send = (id, text, occurredAt, deadline) => sendOnce(env, recipient, id,
    "🦅 GMONEY V24.3 · SIMULAÇÃO\n" + text + balance, now, request, occurredAt, deadline);
  await send("welcome", "Teste de integração: este chat privado foi confirmado.", recipient.pairedAt);

  const validation = state.validationV243;
  if (validation) {
    const boundary = Math.floor(now / 3600) * 3600;
    const start = validation.startedAt;
    const firstHour = Math.floor(start / 3600) * 3600;
    const protections =  "\n🛡️ Proteção: " + (state.blocked || "sem bloqueio");
    if (boundary === firstHour && now - start <= 420) {
      await send("v24.3:startup", "Relatório de funcionamento · início da validação M5, M10 e M15" +
        "\nInício da validação (Brasília): " + localTime(start) + protections, start);
    }
    if (now - boundary <= 420 && boundary > start &&
        boundary > recipient.pairedAt) {
      const previousHour = boundary - 3600;
      const bucket = validation.recentHours[previousHour] ?? {checks: 0, failures: 0, signals: 0};
      await send("v24.3:hour:" + boundary,
        "Relatório de funcionamento · última hora (Brasília)" +
        "\nPeríodo: " + localTime(Math.max(start, previousHour)) + " a " + localTime(boundary) +
        "\nVerificações: " + bucket.checks + " · Falhas: " + bucket.failures +
        " · Sinais simulados: " + bucket.signals + protections, boundary);
    }
  }

  const trade = state.trades.at(-1);
  if (!trade) return;
  const direction = directionLabel(trade.direction);
  const expiration = trade.expirationMinutes ?? 15;
  const details = (trade.asset ?? "BTC/USD") + " · " + direction + " · M" + expiration + " (Brasília)\nEntrada: " +
    localTime(trade.observedAt) + "\nExpiração: " + localTime(trade.expiresAt);
  if (!primaryGrouped && trade.result === "PENDENTE" && fresh(now, trade.observedAt) &&
      trade.observedAt >= recipient.pairedAt && now < trade.expiresAt &&
      Math.max(now, Math.floor(Date.now() / 1000)) <= (trade.validUntil ?? Infinity)) {
    const validity = trade.validUntil ? "\nVálido até: " + localTime(trade.validUntil) : "";
    await send(trade.id + ":signal", "Sinal simulado\n" + details + validity, trade.observedAt, trade.validUntil);
  }
  if (["WIN", "LOSS", "EMPATE"].includes(trade.result) && fresh(now, trade.settledAt) &&
      trade.settledAt >= recipient.pairedAt && now - trade.expiresAt <= 420) {
    await send(trade.id + ":result", "Resultado: " + resultLabel(trade.result) + "\n" + details +
      "\nVariação: " + cash(trade.pnl), trade.settledAt);
  }
  if (state.blocked && fresh(now, trade.settledAt) && trade.settledAt >= recipient.pairedAt) {
    await send(trade.id + ":block", "Bloqueio de segurança: " + state.blocked, trade.settledAt);
  }
}
