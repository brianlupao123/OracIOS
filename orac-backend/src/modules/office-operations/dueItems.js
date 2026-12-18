import { randomUUID } from "node:crypto";
import { roles } from "../../permissions.js";
import { actorFor } from "../../controllers/internalWorkRequestsController.js";
import { calendarDay, updateOfficeDueReminders } from "../../services/officeDueReminders.js";

// Finance "bills ORAC owes": small explicit record for expenses and subscriptions.
// Customer receipts and invoice payments are a different collection and never enter this feature.
export const DUE_ITEM_KINDS = Object.freeze(["expense", "subscription"]);
export const DUE_ITEM_STATES = Object.freeze(["open", "paid", "cancelled"]);

const text = (value, label, max = 160) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new Error(`Enter ${label}.`);
  return value.trim();
};
const dueDate = value => {
  if (calendarDay(value) === null) throw new Error("Enter the due date as YYYY-MM-DD.");
  return value;
};
const minorUnits = value => {
  const minor = Math.round(Number(value) * 100);
  if (!Number.isFinite(Number(value)) || Number(value) <= 0 || Math.abs(minor - Number(value) * 100) > 1e-6 || !Number.isSafeInteger(minor)) {
    throw new Error("Enter an amount above zero with at most two decimals.");
  }
  return minor;
};
const error = (res, status, message) => res.status(status).json({ success: false, message, error: message });
const financeActor = actor => actor?.is_active === true && actor.role === roles.FINANCE;
const readerActor = actor => actor?.is_active === true && [roles.FINANCE, roles.ADMIN].includes(actor.role);

export function createOfficeOperationsHandlers({ readDirectory = null, clock = () => new Date() } = {}) {
  const directory = db => { try { return readDirectory ? readDirectory(db) : null; } catch { return null; } };
  const refresh = (db, now) => updateOfficeDueReminders(db, now, { readDirectory });
  const find = (req, id) => (req.db.finance_due_items || []).find(row => row.id === id);
  const history = (row, actor, now, change, reason) => {
    row.revision += 1; row.updated_at = now.toISOString();
    row.history.push({ revision: row.revision, at: now.toISOString(), by: actor.id, reason, change });
  };

  return {
    listDueItems(req, res) {
      const actor = actorFor(req);
      if (!readerActor(actor)) return error(res, 403, "Finance access is required.");
      return res.json({ success: true, data: [...(req.db.finance_due_items || [])].sort((a, b) => a.due_date.localeCompare(b.due_date)) });
    },

    createDueItem(req, res) {
      const actor = actorFor(req);
      if (!financeActor(actor)) return error(res, 403, "Finance access is required.");
      const input = req.body || {};
      let row;
      const now = clock();
      try {
        const officeId = text(input.officeId, "the office", 80);
        const dir = directory(req.db);
        if (dir && !(dir.offices || []).some(office => office.id === officeId && office.active === true)) {
          throw new Error("Choose an active office.");
        }
        const ownerUserId = input.ownerUserId == null ? actor.id : text(input.ownerUserId, "the owner", 80);
        const owner = (req.db.users || []).find(user => user.id === ownerUserId);
        if (owner?.is_active !== true) throw new Error("The owner must be an active user.");
        if (!DUE_ITEM_KINDS.includes(input.kind)) throw new Error("Choose expense or subscription.");
        const currency = text(input.currency, "the currency", 3).toUpperCase();
        if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Enter a three-letter currency code.");
        row = {
          id: randomUUID(), office_id: officeId, owner_user_id: owner.id,
          title: text(input.title, "what is owed"), supplier: text(input.supplier, "the supplier"),
          kind: input.kind, amount_minor: minorUnits(input.amount), currency,
          due_date: dueDate(input.dueDate), state: "open", created_by: actor.id,
          created_at: now.toISOString(), updated_at: now.toISOString(), revision: 1,
          history: [{ revision: 1, at: now.toISOString(), by: actor.id, reason: "Created", change: {} }]
        };
      } catch (err) {
        return error(res, 400, err.message);
      }
      req.db.finance_due_items ??= [];
      req.db.finance_due_items.push(row);
      req.store.audit(req.db, actor, "finance_due_item", row.id, "FINANCE_DUE_ITEM_CREATED", null,
        { office_id: row.office_id, due_date: row.due_date, state: row.state });
      refresh(req.db, now);
      return res.status(201).json({ success: true, data: row });
    },

    amendDueItem(req, res) {
      const actor = actorFor(req);
      if (!financeActor(actor)) return error(res, 403, "Finance access is required.");
      const row = find(req, req.params.id);
      if (!row) return error(res, 404, "Due item unavailable.");
      if (row.state !== "open") return error(res, 409, "Reopen the item before amending it.");
      const input = req.body || {};
      const now = clock();
      const before = { due_date: row.due_date, amount_minor: row.amount_minor, owner_user_id: row.owner_user_id };
      let reason;
      try {
        reason = text(input.reason, "the reason for the correction", 300);
        const next = { ...before };
        if (input.dueDate !== undefined) next.due_date = dueDate(input.dueDate);
        if (input.amount !== undefined) next.amount_minor = minorUnits(input.amount);
        if (input.ownerUserId !== undefined) {
          const owner = (req.db.users || []).find(user => user.id === input.ownerUserId);
          if (owner?.is_active !== true) throw new Error("The owner must be an active user.");
          next.owner_user_id = owner.id;
        }
        if (JSON.stringify(next) === JSON.stringify(before)) throw new Error("Nothing was changed.");
        Object.assign(row, next);
      } catch (err) {
        return error(res, 400, err.message);
      }
      history(row, actor, now, { before, after: { due_date: row.due_date, amount_minor: row.amount_minor, owner_user_id: row.owner_user_id } }, reason);
      req.store.audit(req.db, actor, "finance_due_item", row.id, "FINANCE_DUE_ITEM_AMENDED", before,
        { due_date: row.due_date, amount_minor: row.amount_minor, revision: row.revision });
      refresh(req.db, now);
      return res.json({ success: true, data: row });
    },

    // open -> paid | cancelled, and paid | cancelled -> open (a reversal, always with a reason).
    setDueItemState(req, res) {
      const actor = actorFor(req);
      if (!financeActor(actor)) return error(res, 403, "Finance access is required.");
      const row = find(req, req.params.id);
      if (!row) return error(res, 404, "Due item unavailable.");
      const target = req.body?.state;
      const allowed = row.state === "open" ? ["paid", "cancelled"] : ["open"];
      if (!DUE_ITEM_STATES.includes(target) || !allowed.includes(target)) {
        return error(res, 409, `This item is ${row.state}; it can only become ${allowed.join(" or ")}.`);
      }
      let reason;
      try { reason = text(req.body?.reason, "the reason", 300); } catch (err) { return error(res, 400, err.message); }
      const now = clock();
      const from = row.state;
      row.state = target;
      history(row, actor, now, { state: { from, to: target }, reversal: target === "open" }, reason);
      req.store.audit(req.db, actor, "finance_due_item", row.id, "FINANCE_DUE_ITEM_STATE_CHANGED",
        { state: from }, { state: target, revision: row.revision });
      refresh(req.db, now);
      return res.json({ success: true, data: row });
    }
  };
}
