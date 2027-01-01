import React from "react";
import Input from "./ui/Input.jsx";
import Button from "./ui/Button.jsx";
import DownloadListButton from "./DownloadListButton.jsx";

export default function RegisterSearch({name, query, onChange, rows, total, columns}) {
  const label = "Search " + name.replaceAll("-", " ");
  return <div className="flex flex-wrap items-center gap-3 py-2">
    <div className="w-full sm:max-w-xs">
      <Input aria-label={label} placeholder={label} type="search" value={query} onChange={event => onChange(event.target.value)} />
    </div>
    {query && <Button type="button" variant="link" onClick={() => onChange("")}>Clear search</Button>}
    <span role="status" className="text-ux-secondary text-orac-text-secondary">{rows.length} of {total} records</span>
    <div className="ml-auto [&>div]:mb-0"><DownloadListButton name={name} rows={rows} columns={columns} /></div>
  </div>;
}
