// Price lists - pure UI helpers (no React, no network). The server checks every price again when a list is saved.

// The headings a price-list file needs. Exports with their own names for these (such as "Selling Price (Excl)") work too.
export const PRICE_LIST_TEMPLATE = "item code,description,unit,price before VAT,type\nEXAMPLE-1,Example part (delete this line),each,10.00,\nEXAMPLE-2,Example labour (delete this line),hours,14.00,labour\n";

const sameList = (a, b) => a.book_code === b.book_code && a.book_kind === b.book_kind && (a.client_id || null) === (b.client_id || null);

// The list that would stop being used if this version is published.
export function versionInUse(books, book) {
  return (books || []).find((item) => item.id !== book.id && item.status === "published" && sameList(item, book)) || null;
}

const prices = (book) => new Map((book?.entries || []).filter((entry) => entry.is_active !== false).map((entry) => [entry.item_key, entry]));

// What publishing would change, so nobody replaces 500 prices with one by accident.
export function comparePriceLists(current, next) {
  const before = prices(current);
  const after = prices(next);
  const changed = [...after].filter(([key, entry]) => before.has(key)
    && (before.get(key).unit_rate_cents !== entry.unit_rate_cents || before.get(key).unit_of_measure !== entry.unit_of_measure));
  return {
    added: [...after.keys()].filter((key) => !before.has(key)),
    removed: [...before.keys()].filter((key) => !after.has(key)),
    changed: changed.map(([key]) => key)
  };
}

const count = (n, word) => `${n} ${word}`;

export function describePriceListChange(current, next) {
  if (!current) return "";
  const { added, removed, changed } = comparePriceLists(current, next);
  return `Compared with version ${current.version_number}: ${[count(added.length, "new"), count(changed.length, "changed"), count(removed.length, "removed")].join(", ")}.`
    + (removed.length ? " Removed items can no longer be quoted at a list price." : "");
}
