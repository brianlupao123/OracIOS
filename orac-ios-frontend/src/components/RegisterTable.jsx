import React from "react";
import DataTable from "./DataTable.jsx";
import DownloadListButton from "./DownloadListButton.jsx";
import { downloadColumns } from "../listDownload.js";

// download: a file name such as "vehicles" adds a Download list button. downloadExtra adds columns to the file only.
export default function RegisterTable({ data, keyField, columns, renderFromRow = false, download, downloadExtra }) {
  return (
    <>
    {download && <DownloadListButton name={download} rows={data} columns={downloadColumns(columns, downloadExtra, renderFromRow)} />}
    <DataTable
      rows={data}
      columns={columns.map(column => column.title || column.label)}
      renderRow={row => (
        <tr key={row[keyField]}>
          {columns.map(column => {
            const value = row[column.key];
            return (
              <td key={column.key} className="px-6 py-3">
                {column.render ? column.render(renderFromRow ? row : value, row) : value ?? "—"}
              </td>
            );
          })}
        </tr>
      )}
    />
    </>
  );
}
