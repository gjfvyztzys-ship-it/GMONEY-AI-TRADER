const INITIAL = 30700;
export const MAX_ARCHIVE_BYTES = 750 * 1024 * 1024;
const DAY = new Intl.DateTimeFormat("sv-SE", {timeZone:"America/Sao_Paulo"});
const empty = () => ({wins:0, losses:0, ties:0, missing:0, pnl:0, streak:0, maxStreak:0});
const outcomeKey = {WIN:"wins", LOSS:"losses", EMPATE:"ties", "SEM DADOS":"missing"};
export const journalKey = slot => "v243:experimental:cycle:" + slot;

function tally(stats, trade) {
  const key = outcomeKey[trade.result];
  if (!key) return;
  stats[key]++;
  stats.pnl += trade.pnl ?? 0;
  if (trade.result === "WIN") stats.streak = 0;
  if (trade.result === "LOSS") stats.streak++;
  stats.maxStreak = Math.max(stats.maxStreak, stats.streak);
}

export function labBook(state, legacyLabs) {
  return state.experimentalV243 ??= {
    days:{}, reportedDay:null, pendingJournal:null,
    labs:Object.fromEntries(Object.entries(legacyLabs).map(([id, legacy]) => {
      const stats = empty();
      for (const trade of legacy.trades) tally(stats, trade);
      return [id, {
        asset:legacy.asset, minutes:legacy.minutes, samples:legacy.trades.length,
        balance:legacy.balance ?? INITIAL, peak:legacy.peak ?? INITIAL, drawdown:legacy.drawdown ?? 0,
        pending:[], stats, evidence:{...stats}, evidenceDay:legacy.trades.at(-1)?.day ?? null
      }];
    }))
  };
}

export function dayBook(book, day) {
  return book.days[day] ??= {
    signals:{}, opportunities:{}, performance:{}, rejections:{},
    latency:{count:0,sum:0,max:0}, failures:0
  };
}

function dayPerformance(day, lab) {
  const key = lab.asset + ":M" + lab.minutes;
  return day.performance[key] ??= {asset:lab.asset, minutes:lab.minutes, samples:0, ...empty()};
}

export function addExperimental(book, lab, trade, batch) {
  trade.evidenceSample = lab.evidenceDay !== trade.day;
  if (trade.evidenceSample) lab.evidenceDay = trade.day;
  lab.pending.push(trade);
  lab.samples++;
  const daily = dayBook(book, trade.day);
  daily.signals[lab.asset] = (daily.signals[lab.asset] ?? 0) + 1;
  if (lab.minutes === 5) daily.opportunities[lab.asset] = (daily.opportunities[lab.asset] ?? 0) + 1;
  dayPerformance(daily, lab).samples++;
  batch.entries.push({...trade});
}

export function closeExperimental(book, lab, trade, batch) {
  tally(lab.stats, trade);
  if (trade.evidenceSample) tally(lab.evidence, trade);
  const daily = dayBook(book, trade.day);
  tally(dayPerformance(daily, lab), trade);
  batch.results.push({...trade});
}

export async function beginExperimentalCycle(book, env, slot) {
  const previous = book.pendingJournal;
  if (previous) {
    let record = await env.AUDIT.get(journalKey(previous.slot), "json");
    if (!record) {
      // Retain every recorded entry/outcome after an interrupted dispatch, without replaying it.
      record = {...previous, alerts:[{kind:"interrupted",result:"unconfirmed"}]};
      await env.AUDIT.put(journalKey(previous.slot), JSON.stringify(record));
    }
    book.storedBytes = (book.storedBytes ?? 0) + new TextEncoder().encode(JSON.stringify(record)).byteLength + 512;
    const firstEntry = previous.entries[0];
    if (firstEntry) {
      const daily = dayBook(book, firstEntry.day);
      const receipt = record.alerts?.find(item => item.kind === "signals");
      if (receipt?.result === "sent" && Number.isFinite(receipt.latencyMs)) {
        daily.latency.count++;
        daily.latency.sum += receipt.latencyMs;
        daily.latency.max = Math.max(daily.latency.max,receipt.latencyMs);
      } else {
        daily.failures++;
      }
    }
    book.pendingJournal = null;
  }
  return {slot, entries:[], results:[], daily:null};
}

export function finishExperimentalCycle(book, batch) {
  const day = DAY.format(batch.slot * 1000);
  // At 00:15 São Paulo, all normally timed prior-day M15 expirations have closed.
  const prior = DAY.format((batch.slot - 86400) * 1000);
  const local = new Date((batch.slot - 10800) * 1000);
  if (prior !== day && local.getUTCHours() === 0 && local.getUTCMinutes() >= 15 &&
      book.reportedDay !== prior) {
    batch.daily = {day:prior, ...dayBook(book, prior)};
    book.reportedDay = prior;
  }
  // The immutable per-cycle journal, including the daily report, retains detailed history.
  const keep = DAY.format((batch.slot - 3 * 86400) * 1000);
  for (const key of Object.keys(book.days)) if (key < keep) delete book.days[key];
  if (batch.entries.length || batch.results.length || batch.daily) {
    book.pendingJournal = batch;
    book.lastJournalSlot = batch.slot;
  }
}
