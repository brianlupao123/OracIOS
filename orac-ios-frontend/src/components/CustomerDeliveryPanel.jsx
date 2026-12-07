import React, { useCallback, useEffect, useState } from "react";
import Button from "./ui/Button.jsx";
import Badge from "./ui/Badge.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import { customerDeliveries, documents } from "../api/client.js";

const STATUS_TONE = {
  verified: "success",
  recorded_unverified: "warning",
  voided: "danger",
  superseded: "neutral"
};

const MAX_POD_FILE_BYTES = 5 * 1024 * 1024;

function readFileAsPodAttachment(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    if (file.size > MAX_POD_FILE_BYTES) {
      return reject(new Error(`Selected POD file '${file.name}' exceeds the 5 MiB limit.`));
    }
    const reader = new FileReader();
    reader.onload = () => resolve({
      original_name: file.name,
      mime_type: file.type || "application/octet-stream",
      content_base64: String(reader.result || "")
    });
    reader.onerror = () => reject(new Error(`Unable to read selected file '${file.name}'.`));
    reader.readAsDataURL(file);
  });
}

export default function CustomerDeliveryPanel({ order, user, onChanged }) {
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    quote_line_id: order?.lines?.[0]?.quote_line_id || "",
    delivered_quantity: "",
    deliver_to: "",
    notes: ""
  });
  const [podForms, setPodForms] = useState({});

  const canManage = ["Admin", "Operations"].includes(user?.role);
  const canVerify = ["Admin", "Operations", "Client Viewer"].includes(user?.role);

  const load = useCallback(async () => {
    if (!order?.quote_id) return;
    setLoading(true);
    setError("");
    try {
      const res = await customerDeliveries.list({ quotation_id: order.quote_id });
      setDeliveries(Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []));
    } catch (err) {
      setError(err.message || "Unable to load outbound customer deliveries.");
    } finally {
      setLoading(false);
    }
  }, [order?.quote_id]);

  useEffect(() => {
    setForm((prev) => ({
      ...prev,
      quote_line_id: order?.lines?.[0]?.quote_line_id || ""
    }));
    load();
  }, [load, order?.lines]);

  async function handleCreate(e) {
    e.preventDefault();
    if (!canManage || busy) return;
    setBusy("create");
    setError("");
    setNotice("");
    try {
      const created = await customerDeliveries.create({
        quotation_id: order.quote_id,
        purchase_order_id: order.purchase_order_id || undefined,
        deliver_to: form.deliver_to || order.client_name || "",
        notes: form.notes,
        idempotency_key: `cdel-${order.quote_id}-${Date.now()}`,
        lines: [{ quote_line_id: form.quote_line_id, delivered_quantity: Number(form.delivered_quantity) }]
      });
      setNotice(`Recorded unverified delivery ${created.delivery_number}. POD verification is required before billing readiness counts this quantity.`);
      setShowForm(false);
      setForm((prev) => ({ ...prev, delivered_quantity: "", notes: "" }));
      await load();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.message || "Failed to record customer delivery.");
    } finally {
      setBusy("");
    }
  }

  async function handleVerify(delivery) {
    if (!canVerify || busy) return;
    const pf = podForms[delivery.id] || {};
    setBusy(`verify:${delivery.id}`);
    setError("");
    setNotice("");
    try {
      const payload = {
        proof_of_delivery_ref: pf.proof_of_delivery_ref || "",
        receiver_name: pf.receiver_name || ""
      };
      if (pf.proof_file) {
        payload.proof_attachment = await readFileAsPodAttachment(pf.proof_file);
      }
      const updated = await customerDeliveries.verify(delivery.id, payload);
      setNotice(`Verified POD ${updated.proof_of_delivery_ref} on ${updated.delivery_number}${updated.proof_attachment ? ` with attached file ${updated.proof_attachment.filename}` : ""}. Billing readiness now counts verified delivered quantities.`);
      await load();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.message || "POD verification failed.");
    } finally {
      setBusy("");
    }
  }

  async function handleAttachProof(delivery) {
    if (!canVerify || busy) return;
    const pf = podForms[delivery.id] || {};
    if (!pf.proof_file) {
      setError("Choose a PDF or image scan before uploading POD evidence.");
      return;
    }
    setBusy(`attach:${delivery.id}`);
    setError("");
    setNotice("");
    try {
      const proofAttachment = await readFileAsPodAttachment(pf.proof_file);
      const updated = await customerDeliveries.attachProof(delivery.id, { proof_attachment: proofAttachment });
      setNotice(`Attached POD evidence '${updated.proof_attachment?.filename}' to ${updated.delivery_number}.`);
      setPodForms((prev) => ({ ...prev, [delivery.id]: { ...(prev[delivery.id] || {}), proof_file: null } }));
      await load();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.message || "Failed to attach POD evidence file.");
    } finally {
      setBusy("");
    }
  }

  function handlePodFileSelect(dlvId, e) {
    const file = e.target.files?.[0] || null;
    if (file && file.size > MAX_POD_FILE_BYTES) {
      setError(`Selected POD file '${file.name}' exceeds the 5 MiB limit.`);
      setPodForms((prev) => ({ ...prev, [dlvId]: { ...(prev[dlvId] || {}), proof_file: null } }));
      return;
    }
    setError("");
    setPodForms((prev) => ({ ...prev, [dlvId]: { ...(prev[dlvId] || {}), proof_file: file } }));
  }

  async function handleOpenAttachment(delivery) {
    if (!delivery?.proof_attachment || busy) return;
    setBusy(`open-att:${delivery.id}`);
    setError("");
    try {
      await customerDeliveries.openAttachment(delivery.id, delivery.proof_attachment.id, delivery.proof_attachment.filename);
    } catch (err) {
      setError(err.message || "Unable to open POD attachment.");
    } finally {
      setBusy("");
    }
  }

  async function handleVoid(delivery) {
    if (!canManage || busy) return;
    const pf = podForms[delivery.id] || {};
    setBusy(`void:${delivery.id}`);
    setError("");
    setNotice("");
    try {
      const updated = await customerDeliveries.voidDelivery(delivery.id, pf.void_reason || "Voided outbound delivery record");
      setNotice(`Voided ${updated.delivery_number}. Delivery quantity released from verified count.`);
      await load();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(err.message || "Failed to void delivery.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div data-evidence="customer-delivery-pod-panel" className="rounded-lg border border-orac-border bg-orac-surface-muted p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-ux-label text-orac-text-primary">Outbound Customer Deliveries &amp; POD Evidence</h4>
          <p className="text-ux-caption text-orac-text-muted">
            Only verified POD deliveries count toward delivered quantity and delivery note sign-off.
          </p>
        </div>
        {canManage && (
          <Button size="sm" variant={showForm ? "secondary" : "primary"} onClick={() => setShowForm((v) => !v)}>
            {showForm ? "Cancel Delivery Entry" : "Record Outbound Delivery"}
          </Button>
        )}
      </div>

      {notice && (
        <div role="status" className="rounded-md border border-orac-success-border bg-orac-success-bg px-3 py-2 text-ux-caption text-orac-success-text">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-md border border-orac-danger-border bg-orac-danger-bg px-3 py-2 text-ux-caption text-orac-danger-text">
          {error}
        </div>
      )}

      {showForm && canManage && (
        <form onSubmit={handleCreate} className="grid gap-3 rounded-lg border border-orac-border bg-orac-surface p-3 sm:grid-cols-3">
          <Field id="cdel-line" label="Approved Order Line" required>
            <Select id="cdel-line" value={form.quote_line_id} onChange={(e) => setForm((p) => ({ ...p, quote_line_id: e.target.value }))} required>
              {(order?.lines || []).map((l) => (
                <option key={l.quote_line_id} value={l.quote_line_id}>
                  {l.description} (Ordered: {l.ordered_quantity})
                </option>
              ))}
            </Select>
          </Field>
          <Field id="cdel-qty" label="Delivered Quantity" required>
            <Input
              id="cdel-qty"
              type="number"
              step="0.000001"
              min="0.000001"
              value={form.delivered_quantity}
              onChange={(e) => setForm((p) => ({ ...p, delivered_quantity: e.target.value }))}
              required
            />
          </Field>
          <Field id="cdel-to" label="Ship-To / Site">
            <Input id="cdel-to" value={form.deliver_to} placeholder={order?.client_name || "Customer site"} onChange={(e) => setForm((p) => ({ ...p, deliver_to: e.target.value }))} />
          </Field>
          <div className="sm:col-span-3 flex justify-end">
            <Button type="submit" size="sm" variant="primary" disabled={busy === "create"}>
              {busy === "create" ? "Saving..." : "Save Unverified Delivery"}
            </Button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-ux-caption text-orac-text-muted">Loading outbound deliveries...</p>
      ) : deliveries.length === 0 ? (
        <p className="text-ux-caption text-orac-text-muted">No outbound customer delivery notes recorded yet.</p>
      ) : (
        <ul className="space-y-2">
          {deliveries.map((dlv) => {
            const pf = podForms[dlv.id] || {};
            const updatePf = (patch) => setPodForms((prev) => ({ ...prev, [dlv.id]: { ...(prev[dlv.id] || {}), ...patch } }));
            return (
              <li key={dlv.id} className="rounded-md border border-orac-border bg-orac-surface p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ux-body text-orac-text-primary">{dlv.delivery_number}</span>
                    <Badge tone={STATUS_TONE[dlv.status] || "neutral"}>{dlv.status}</Badge>
                    <span className="text-ux-caption text-orac-text-muted">
                      {(dlv.lines || []).map((l) => `${l.description}: ${l.delivered_quantity}/${l.ordered_quantity}`).join(" · ")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {dlv.proof_attachment && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy === `open-att:${dlv.id}`}
                        onClick={() => handleOpenAttachment(dlv)}
                      >
                        {busy === `open-att:${dlv.id}` ? "Opening POD..." : `Open POD Proof (${dlv.proof_attachment.filename})`}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => documents.download("delivery_notes", dlv.id)}
                    >
                      Download Delivery Note PDF
                    </Button>
                  </div>
                </div>

                {dlv.proof_of_delivery_verified && (
                  <div className="text-ux-caption text-orac-success-text">
                    POD Ref: {dlv.proof_of_delivery_ref} · Received by: {dlv.receiver_name} · Verified at: {dlv.verified_at}
                    {dlv.proof_attachment ? ` · Attached file: ${dlv.proof_attachment.filename}` : ""}
                  </div>
                )}

                {dlv.status === "verified" && canVerify && (
                  <div className="grid gap-2 border-t border-orac-border pt-2 sm:grid-cols-3">
                    <Field id={`pod-attach-${dlv.id}`} label={dlv.proof_attachment ? "Replace POD Proof File (PDF / Image, max 5 MiB)" : "Attach POD Proof File (PDF / Image, max 5 MiB)"}>
                      <Input
                        id={`pod-attach-${dlv.id}`}
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                        onChange={(e) => handlePodFileSelect(dlv.id, e)}
                      />
                    </Field>
                    <div className="flex items-end">
                      <Button size="sm" variant="secondary" disabled={busy === `attach:${dlv.id}`} onClick={() => handleAttachProof(dlv)}>
                        {busy === `attach:${dlv.id}` ? "Uploading POD..." : (dlv.proof_attachment ? "Update POD File" : "Upload POD File")}
                      </Button>
                    </div>
                  </div>
                )}

                {dlv.status === "recorded_unverified" && canVerify && (
                  <div className="grid gap-2 border-t border-orac-border pt-2 sm:grid-cols-2">
                    <Field id={`pod-ref-${dlv.id}`} label="POD Proof Ref" required>
                      <Input id={`pod-ref-${dlv.id}`} placeholder="e.g. POD-SCAN-001" value={pf.proof_of_delivery_ref || ""} onChange={(e) => updatePf({ proof_of_delivery_ref: e.target.value })} />
                    </Field>
                    <Field id={`pod-rec-${dlv.id}`} label="Customer Receiver" required>
                      <Input id={`pod-rec-${dlv.id}`} placeholder="Receiver name" value={pf.receiver_name || ""} onChange={(e) => updatePf({ receiver_name: e.target.value })} />
                    </Field>
                    <Field id={`pod-file-${dlv.id}`} label="POD Evidence File (PDF / Image, max 5 MiB, optional)">
                      <Input
                        id={`pod-file-${dlv.id}`}
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                        onChange={(e) => handlePodFileSelect(dlv.id, e)}
                      />
                    </Field>
                    <div className="flex items-end gap-2">
                      <Button size="sm" variant="primary" disabled={busy === `verify:${dlv.id}`} onClick={() => handleVerify(dlv)}>
                        Verify POD
                      </Button>
                      {canManage && (
                        <Button size="sm" variant="danger" disabled={busy === `void:${dlv.id}`} onClick={() => handleVoid(dlv)}>
                          Void
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
