import React, { useEffect, useMemo, useState } from "react";
import Modal from "./Modal.jsx";
import { paperFiles } from "../api/client.js";
import { dataUrlToBlob, dataUrlBytes, formatBytes, paperEvidenceOf, paperReferenceOf, storedPaperId } from "../lib/paperPhoto.js";

// The "paper copy" badge on a Timesheet and the viewer it opens, so an auditor can inspect the photo of
// the signed physical sheet without leaving the page. Read-only: nothing here changes the record.

// A badge that opens the photo when there is one; a plain label when only a paper reference is recorded.
export function PaperEvidenceBadge({ worksheet, onOpen }) {
  const files = paperEvidenceOf(worksheet);
  const ref = paperReferenceOf(worksheet);
  if (!files.length && !ref) return null;
  const label = ref ? `Paper copy · ${ref}` : "Signed paper copy";
  const base = "inline-flex min-h-[32px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold";
  if (!files.length) {
    return <span className={`${base} border-gray-200 bg-gray-50 text-gray-600 dark:bg-transparent`} title="A paper reference is recorded but no photo is attached"><span aria-hidden="true">📄</span>{label} (no photo)</span>;
  }
  return (
    <button type="button" onClick={() => onOpen(worksheet)} aria-haspopup="dialog" aria-label={`View the signed paper copy${ref ? `, reference ${ref}` : ""}${files.length > 1 ? `, ${files.length} files` : ""}`}
      className={`${base} border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orac-blue dark:bg-sky-950/40 dark:text-sky-200`}>
      <span aria-hidden="true">📄</span>{label}{files.length > 1 ? ` (${files.length})` : ""}
    </button>
  );
}

// blob: URL for the current file, released when it changes or the viewer closes. A sheet in ORAC's file store is
// fetched with the person's own sign-in; `stored` then carries its real type and size.
function useViewableUrl(src) {
  const [view, setView] = useState({ url: "" });
  useEffect(() => {
    let blobUrl = "";
    let open = true;
    const show = (blob, stored) => {
      if (!open) return;
      blobUrl = URL.createObjectURL(blob);
      setView({ url: blobUrl, ...(stored ? { stored: { kind: blob.type.startsWith("application/pdf") ? "pdf" : "image", bytes: blob.size } } : {}) });
    };
    const id = storedPaperId(src);
    setView({ url: "", loading: Boolean(id) });
    if (id) paperFiles.open(id).then((blob) => show(blob, true)).catch((err) => { if (open) setView({ url: "", error: err.message }); });
    else if (src?.startsWith("data:")) { const blob = dataUrlToBlob(src); if (blob) show(blob); }
    else if (src) setView({ url: src });
    return () => { open = false; if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [src]);
  return view;
}

// `title` and `caption` let the same viewer open another stored document, such as an amended PO.
export function PaperEvidenceModal({ worksheet, onClose, title = "Signed paper copy", caption }) {
  const files = useMemo(() => paperEvidenceOf(worksheet), [worksheet]);
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(false);
  useEffect(() => { setIndex(0); setZoom(false); }, [worksheet]);
  const chosen = files[index] || null;
  const { url, loading, error, stored } = useViewableUrl(chosen?.src);
  const file = chosen && stored ? { ...chosen, kind: stored.kind } : chosen;
  const ref = paperReferenceOf(worksheet);
  const size = stored ? formatBytes(stored.bytes) : file?.src.startsWith("data:") ? formatBytes(dataUrlBytes(file.src)) : "";
  const fileName = `signed-paper-${worksheet?.id || "timesheet"}${file?.kind === "pdf" ? ".pdf" : ".jpg"}`;

  return (
    <Modal title={title} isOpen={Boolean(worksheet)} onClose={onClose} size="3xl">
      {worksheet && (
        <div className="space-y-3">
          {caption !== "" && <p className="text-sm text-gray-600">
            {caption || <>Timesheet {worksheet.id}{worksheet.work_date ? ` · ${worksheet.work_date}` : ""}{ref ? ` · Paper reference ${ref}` : ""}</>}
          </p>}
          {files.length > 1 && (
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Attached files">
              {files.map((f, i) => (
                <button key={f.src.slice(0, 64) + i} type="button" role="tab" aria-selected={i === index} onClick={() => { setIndex(i); setZoom(false); }}
                  className={`min-h-[44px] rounded-full px-4 text-sm font-semibold ${i === index ? "bg-gray-900 text-white" : "border border-gray-300 text-gray-700"}`}>{f.name || `File ${i + 1}`}</button>
              ))}
            </div>
          )}
          {loading ? (
            <p role="status" className="text-ux-body text-orac-text-secondary">Opening the signed paper…</p>
          ) : !file || !url ? (
            <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error || "This file could not be displayed."}</p>
          ) : file.kind === "pdf" ? (
            <>
              <object data={url} type="application/pdf" aria-label={`${title} PDF`} className="h-[60vh] w-full rounded-lg border border-gray-200">
                <p className="p-4 text-sm text-gray-600">This device cannot show the PDF here. Use Open or Download below.</p>
              </object>
            </>
          ) : (
            <div className={`rounded-lg border border-gray-200 bg-gray-100 dark:bg-slate-900 ${zoom ? "max-h-[65vh] overflow-auto" : ""}`}>
              <img src={url} alt={caption !== undefined ? title : `Photo of the signed paper Timesheet${ref ? `, reference ${ref}` : ""}`} className={zoom ? "max-w-none" : "mx-auto max-h-[65vh] w-auto max-w-full object-contain"} style={zoom ? { width: "200%" } : undefined} />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-500">{file ? `${file.kind === "pdf" ? "PDF scan" : "Photo"}${size ? ` · ${size}` : ""}` : ""}</p>
            <div className="flex flex-wrap gap-2">
              {file?.kind === "image" && url && (
                <button type="button" onClick={() => setZoom((z) => !z)} aria-pressed={zoom} className="min-h-[44px] rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-700 dark:text-slate-200">{zoom ? "Fit to screen" : "Zoom in"}</button>
              )}
              {url && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-700 dark:text-slate-200">Open</a>}
              {url && <a href={url} download={fileName} className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 px-4 text-sm font-semibold text-gray-700 dark:text-slate-200">Download</a>}
              <button type="button" onClick={onClose} className="min-h-[44px] rounded-lg bg-orac-blue px-5 text-sm font-semibold text-white">Close</button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
