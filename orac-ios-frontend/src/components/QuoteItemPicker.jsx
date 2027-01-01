import React, { useMemo } from "react";
import SearchableSelect from "./SearchableSelect.jsx";
import { formatUSD, quoteItemKey, quoteItemKeyOfLine } from "../quoteModel.js";

const LIST_NAMES = { price_list: "Price list", stock: "Stores item", catalog: "Catalog item", vehicle: "Vehicle or plant", trade: "Labour" };

// One searchable list of everything Sales can quote. "Other" is always at the bottom for anything that is not in it.
export default function QuoteItemPicker({ id, line, items, loading, onSelect, onOther }) {
  const options = useMemo(() => {
    const rows = items.map((item) => ({
      value: quoteItemKey(item),
      label: [item.code, item.description].filter((part, index, all) => part && all.indexOf(part) === index).join(" · "),
      hint: item.unit_price === null
        ? `${LIST_NAMES[item.type]} · no approved price, type the price`
        : `${LIST_NAMES.price_list}${item.price_list.for_this_client ? " for this client" : ""} · ${formatUSD(item.unit_price)} / ${item.unit_of_measure}`
    }));
    return line.rate_source_line_id ? [{ value: "saved", label: `${line.rate_item_key} · price kept from this draft` }, ...rows] : rows;
  }, [items, line.rate_source_line_id, line.rate_item_key]);
  const value = quoteItemKeyOfLine(line);
  return (
    <SearchableSelect
      id={id}
      ariaLabel="Choose an item"
      options={options}
      value={value}
      loading={loading}
      placeholder={line.item_source_type === "other" ? "Other: details typed below" : "Choose an item, or Other"}
      unavailableLabel={`${line.item_code || line.description || "This item"} (no longer in the list)`}
      emptyLabel="Nothing matches. Choose Other and type the details."
      onChange={(next) => { const item = items.find((row) => quoteItemKey(row) === next); if (item) onSelect(item); }}
      footer={{ label: "Other: it is not in the list", onSelect: onOther }}
    />
  );
}
