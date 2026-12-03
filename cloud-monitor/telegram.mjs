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

function sampleCount(lab) {
  const decided = lab.trades.filter(t => t.result === "WIN" || t.result === "LOSS").length;
  return lab.trades.length + " amostras · " + decided + " decididas";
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

async function notifyLabs(state, recipient, now, send) {
  const labs = Object.values(state.multiAssetLabsV243 ?? {}).sort((a, b) => a.minutes - b.minutes);
  const opportunities = [];
  const results = [];
  for (const lab of labs) {
    for (const trade of lab.trades.slice(-2)) {
      if (trade.result === "PENDENTE" && fresh(now, trade.observedAt) &&
          trade.observedAt >= recipient.pairedAt && Number.isFinite(trade.validUntil) &&
          now < trade.expiresAt && now <= trade.validUntil) {
        opportunities.push({trade, lab});
      }
      if (["WIN", "LOSS", "EMPATE", "SEM DADOS"].includes(trade.result) &&
          fresh(now, trade.settledAt) && trade.settledAt >= recipient.pairedAt &&
          (trade.result === "SEM DADOS" || now - trade.expiresAt <= 420)) {
        results.push({trade, lab});
      }
    }
  }

  const primary = state.trades.at(-1);
  let primaryGrouped = false;
  for (const [decisionAt, group] of groupBy(opportunities, item => item.trade.decisionAt)) {
    const first = group[0].trade;
    const lines = [];
    for (const [asset, entries] of groupBy(group, item => item.trade.asset)) {
      const reference = entries[0].trade;
      lines.push(asset + " · " + (reference.direction === 1 ? "CALL" : "PUT") + " · " +
        reference.source + " · Preço de referência: " + quotePrice.format(reference.entryPrice));
      for (const {trade, lab} of entries) {
        lines.push("M" + lab.minutes + " · Expiração: " + localTime(trade.expiresAt) +
          " · Válido até: " + localTime(trade.validUntil) + " · " + sampleCount(lab));
      }
    }
    const primaryMatches = primary?.phase === "V24.3" && primary.result === "PENDENTE" &&
      primary.decisionAt === decisionAt && group.some(({trade}) => trade.asset === primary.asset) &&
      now < primary.expiresAt;
    if (primaryMatches) {
      primaryGrouped = true;
      lines.push("Banca principal simulada: " + primary.asset + " M" + primary.expirationMinutes +
        " selecionada pelo critério estatístico.");
    }
    const deadline = Math.min(...group.map(({trade}) => trade.validUntil));
    await send("v24.3:labs:signal:" + decisionAt,
      experimentalNotice + "\nIdentificação (Brasília): " + localTime(decisionAt) +
      "\n" + lines.join("\n"), first.observedAt, deadline);
  }

  for (const [id, group] of groupBy(results, ({trade}) =>
    trade.decisionAt + ":" + Math.floor(trade.settledAt / 300))) {
    const first = group[0].trade;
    const lines = group.map(({trade, lab}) => {
      const settlement = trade.result === "SEM DADOS" ? "sem preço de liquidação" :
        "Saída: " + quotePrice.format(trade.exitPrice) + " · Resultado: " + cash(trade.pnl);
      return trade.asset + " · M" + lab.minutes + " · " + trade.result + " · Expiração: " +
        localTime(trade.expiresAt) + " · " + settlement + " · " + sampleCount(lab) +
        " · " + trade.source + " · Referência: " + quotePrice.format(trade.entryPrice);
    });
    await send("v24.3:labs:result:" + id,
      "Resultados dos laboratórios · somente simulação\n" +
      experimentalNotice + "\nIdentificação (Brasília): " + localTime(first.decisionAt) +
      "\n" + lines.join("\n"),
      first.settledAt);
  }
  return primaryGrouped;
}

export async function notifyTelegram(state, env, now = Math.floor(Date.now() / 1000), request = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const recipient = await env.AUDIT.get(RECIPIENT, "json") || await pairChat(env, now, request);
  if (!Number.isSafeInteger(recipient?.chatId) || recipient.chatId <= 0) return;

  const balance = "\nBanca simulada: " + cash(state.balance);
  const send = (id, text, occurredAt, deadline) => sendOnce(env, recipient, id,
    "GMONEY V24.3 · SIMULAÇÃO\n" + text + balance, now, request, occurredAt, deadline);
  await send("welcome", "Teste de integração: este chat privado foi confirmado.", recipient.pairedAt);

  const primaryGrouped = await notifyLabs(state, recipient, now, send);

  const validation = state.validationV243;
  if (validation) {
    const boundary = Math.floor(now / 3600) * 3600;
    const start = validation.startedAt;
    const firstHour = Math.floor(start / 3600) * 3600;
    const protections = "\nProteção: " + (state.blocked || "sem bloqueio");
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
  const direction = trade.direction === 1 ? "CALL" : "PUT";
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
    await send(trade.id + ":result", "Resultado: " + trade.result + "\n" + details +
      "\nVariação: " + cash(trade.pnl), trade.settledAt);
  }
  if (state.blocked && fresh(now, trade.settledAt) && trade.settledAt >= recipient.pairedAt) {
    await send(trade.id + ":block", "Bloqueio de segurança: " + state.blocked, trade.settledAt);
  }
}
