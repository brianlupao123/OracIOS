import React from "react";
import DataTable from "./DataTable.jsx";
import RegisterSearch from "./RegisterSearch.jsx";
import { searchRegister } from "../lib/registerSearch.js";
import { downloadColumns } from "../listDownload.js";

// download: a file name such as "vehicles" adds a Download list button. downloadExtra adds columns to the file only.
export default function RegisterTable({ data, keyField, columns, renderFromRow = false, download, downloadExtra }) {
  const [query, setQuery] = React.useState("");
  const fields = downloadColumns(columns, downloadExtra, renderFromRow);
  const rows = download ? searchRegister(data ?? [], fields, query) : data;
  return (
    <>
    {download && <RegisterSearch name={download} query={query} onChange={setQuery} rows={rows} total={data?.length ?? 0} columns={fields} />}
    <DataTable
      rows={rows}
      emptyText={query ? "No records match your search." : "No data"}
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
