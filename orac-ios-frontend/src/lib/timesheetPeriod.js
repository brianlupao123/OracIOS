// Calendar weeks start on Monday. Date-only arithmetic avoids browser time-zone shifts.
export function timesheetRange(anchor,period) {
  const date = new Date(anchor+"T00:00:00Z");
  const day = d=>d.toISOString().slice(0,10);
  if (!Number.isFinite(date.getTime()) || day(date)!==anchor) return null;
  if (period==="week") {
    date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
    const start=day(date);
    date.setUTCDate(date.getUTCDate()+6);
    return [start,day(date)];
  }
  if (period!=="month") return null;
  date.setUTCDate(1);
  const start=day(date);
  date.setUTCMonth(date.getUTCMonth()+1,0);
  return [start,day(date)];
}

export function commercialLabels(dispatches,quotes,clients) {
  const byQuote=new Map(quotes.map(q=>[q.id,q]));
  const byClient=new Map(clients.map(c=>[c.id,c.name]));
  const labels=new Map();
  for(const job of dispatches){
    const q=byQuote.get(job.quotation_id);
    if (q) labels.set(job.id,{quote:q.quote_number || q.id,client:byClient.get(q.client_id) || "Client not in your list"});
  }
  return labels;
}
