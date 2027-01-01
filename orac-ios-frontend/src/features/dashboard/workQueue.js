import { canApproveQuote } from "../../quoteModel.js";

// Counts describe record sets the current user can access, never ownership or deadlines.
export function quoteWorkCounts(quotes, user) {
  return {
    draftQuotes: quotes.filter(q => q.status === "Draft").length,
    reviewQuotes: quotes.filter(q => canApproveQuote(q, user)).length,
    pending_po: quotes.filter(q => q.status === "Approved_Pending_PO").length,
    readyToDispatch: quotes.filter(q => q.status === "PO_Verified").length
  };
}

export function groupWork(actions, counts) {
  const groups = { active: [], waiting: [], links: [], unknown: [], cleared: [] };
  for (const item of actions) {
    // A dispatch total includes history. It is not a count of unfinished jobs.
    if (!item.count || item.count === "dispatches") {
      groups.links.push(item);
      continue;
    }
    const value = counts[item.count];
    if (!Number.isSafeInteger(value) || value < 0) groups.unknown.push(item);
    else if (!value) groups.cleared.push(item);
    else if (item.count === "pending_po") groups.waiting.push(item);
    else groups.active.push(item);
  }
  return groups;
}
