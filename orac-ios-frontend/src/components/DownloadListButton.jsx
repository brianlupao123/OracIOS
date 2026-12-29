import React from "react";
import Button from "./ui/Button.jsx";
import { formatBusinessDate } from "../lib/format.js";
import { listCsv, saveCsv } from "../listDownload.js";

// Saves the whole list as a CSV file that opens in Excel. name: "vehicles" gives orac-vehicles-2026-12-29.csv.
export default function DownloadListButton({ name, columns, rows }) {
  if (!rows?.length) return null;
  return (
    <div className="mb-2 flex justify-end">
      <Button type="button" variant="secondary" size="sm" onClick={() => saveCsv(`orac-${name}-${formatBusinessDate(new Date())}.csv`, listCsv(columns, rows))}>
        Download list ({rows.length})
      </Button>
    </div>
  );
}
