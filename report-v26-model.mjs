export const dimensions = ["asset","strategy","timeframe","hour"];
const numberFields = ["signals","wins","losses","ties","missing","knownPnl","unknownPnl","pnl",
  "knownStake","stake","matchedPnl"];
const zero = () => ({
  ...Object.fromEntries(numberFields.map(key=>[key,0])),
  peak:0, trough:0, drawdown:0, prefixLosses:0, suffixLosses:0, maxLosses:0, prefixWins:0, suffixWins:0, maxWins:0
});

function observe(a, row) {
  if (row.event==="signal") {a.signals++;return;}
  if (row.result==="WIN") {
    a.wins++;
    if (a.losses===0) a.prefixWins++;
    a.suffixWins++;
    a.maxWins=Math.max(a.maxWins,a.suffixWins);
    a.suffixLosses=0;
  }
  if (row.result==="LOSS") {
    a.losses++;
    a.suffixWins=0;
    if (a.wins===0) a.prefixLosses++;
    a.suffixLosses++;
    a.maxLosses=Math.max(a.maxLosses,a.suffixLosses);
  }
  if (row.result==="EMPATE") a.ties++;
  if (row.result==="SEM DADOS") {a.missing++;return;}
  if (!["WIN","LOSS","EMPATE"].includes(row.result)) return;
  if (!Number.isFinite(row.pnlCents)) {a.unknownPnl++;return;}
  a.knownPnl++;
  a.pnl+=row.pnlCents;
  if (Number.isFinite(row.stakeCents)&&row.stakeCents>0) {
    a.knownStake++;
    a.stake+=row.stakeCents;
    a.matchedPnl+=row.pnlCents;
  }
  a.peak=Math.max(a.peak,a.pnl);
  a.trough=Math.min(a.trough,a.pnl);
  a.drawdown=Math.max(a.drawdown,a.peak-a.pnl);
}

// Pages must be merged in chronological order.
function join(a,b) {
  const combined={};
  for(const key of numberFields) combined[key]=a[key]+b[key];
  return {
    ...combined,
    peak:Math.max(a.peak,a.pnl+b.peak),
    trough:Math.min(a.trough,a.pnl+b.trough),
    drawdown:Math.max(a.drawdown,b.drawdown,a.peak-(a.pnl+b.trough)),
    prefixLosses:a.wins===0?a.prefixLosses+b.prefixLosses:a.prefixLosses,
    suffixLosses:b.wins===0?a.suffixLosses+b.suffixLosses:b.suffixLosses,
    maxLosses:Math.max(a.maxLosses,b.maxLosses,a.suffixLosses+b.prefixLosses),
    prefixWins:a.losses===0?a.prefixWins+b.prefixWins:a.prefixWins,
    suffixWins:b.losses===0?a.suffixWins+b.suffixWins:b.suffixWins,
    maxWins:Math.max(a.maxWins,b.maxWins,a.suffixWins+b.prefixWins)
  };
}

function groupsFor(row,selected) {
  return [["total","all"],...selected.map(d=>[d,d==="hour"?row.entryHourBrasilia:row[d]])];
}

export function reportPage(rows,selected=dimensions) {
  const totals=new Map();
  for(const row of rows) {
    for(const [dimension,key] of groupsFor(row,selected)) {
      const id=JSON.stringify([row.scope,dimension,key??null]);
      if(!totals.has(id))totals.set(id,{scope:row.scope,dimension,key:key??null,accumulator:zero()});
      observe(totals.get(id).accumulator,row);
    }
  }
  return [...totals.values()];
}

export function mergePages(first,second) {
  const map=new Map(first.map(g=>[JSON.stringify([g.scope,g.dimension,g.key]),g]));
  for(const group of second) {
    const id=JSON.stringify([group.scope,group.dimension,group.key]), old=map.get(id);
    map.set(id,old?{...group,accumulator:join(old.accumulator,group.accumulator)}:group);
  }
  return [...map.values()];
}

export function visibleReport(groups) {
  return groups.map(({accumulator:a,...g})=>({
    ...g,signals:a.signals,wins:a.wins,losses:a.losses,ties:a.ties,missing:a.missing,
    pendingBalance:a.signals-a.wins-a.losses-a.ties-a.missing,
    decided:a.wins+a.losses,accuracy:a.wins+a.losses?a.wins/(a.wins+a.losses):null,
    pnlCents:a.knownPnl?a.pnl:null,returnOnSettledStake:a.stake?a.matchedPnl/a.stake:null,
    drawdownCents:a.knownPnl?a.drawdown:null,maxConsecutiveLosses:a.maxLosses,maxConsecutiveWins:a.maxWins,
    settledWithPnl:a.knownPnl,settledWithoutPnl:a.unknownPnl
  })).sort((a,b)=>a.scope.localeCompare(b.scope)||a.dimension.localeCompare(b.dimension)||String(a.key).localeCompare(String(b.key),"pt-BR",{numeric:true}));
}
