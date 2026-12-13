import React, { useEffect, useState } from "react";
import { pastelBatches } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";

const GL_FIELDS = {
  "SALES-SERVICE": "Service and labour sales",
  "SALES-MATERIALS": "Materials sales",
  "SALES-EQUIPMENT": "Equipment sales",
  "SALES-TRANSPORT": "Transport sales"
};

const TAX_FIELDS = {
  unconfigured: "Unconfigured",
  "zero-rated": "Zero-rated",
  exempt: "Exempt",
  taxable: "Taxable",
  provisional: "Provisional"
};

function taxRulesFrom(mapping) {
  return Object.fromEntries(Object.keys(TAX_FIELDS).map((status) => {
    const code = mapping.tax_codes[status];
    const rate = mapping.tax_rates[code];
    return [status, { code, percent: rate === undefined ? "" : String(Number((rate * 100).toFixed(6))) }];
  }));
}

function changedFields(initial, proposed) {
  return Object.fromEntries(Object.entries(proposed).filter(([key, value]) => initial[key] !== value));
}

export default function PastelMappingSettings({ clients }) {
  const [mode, setMode] = useState("test_company_rehearsal");
  const [mapping, setMapping] = useState(null);
  const [currency, setCurrency] = useState("");
  const [accounts, setAccounts] = useState({});
  const [taxRules, setTaxRules] = useState({});
  const [clientId, setClientId] = useState("");
  const [customerCode, setCustomerCode] = useState("");
  const [savedCustomerCode, setSavedCustomerCode] = useState("");
  const [termsBasis, setTermsBasis] = useState("");
  const [termsDays, setTermsDays] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let current = true;
    setError("");
    setNotice("");
    setMapping(null);
    setClientId("");
    setCustomerCode("");
    setSavedCustomerCode("");
    setTermsBasis("");
    setTermsDays("");
    pastelBatches.overview(mode).then((data) => {
      if (!current) return;
      setMapping(data.mapping);
      setCurrency(data.mapping.home_currency);
      setAccounts(data.mapping.gl_accounts);
      setTaxRules(taxRulesFrom(data.mapping));
    }).catch((err) => {
      if (current) setError(err.message || "Unable to load Pastel settings.");
    });
    return () => { current = false; };
  }, [mode]);

  function selectClient(id) {
    const client = clients.find((item) => item.id === id);
    const companyCode = mode === "production_staged" ? client?.pastel_account_code : "";
    const code = mapping.customer_codes[id] || companyCode || "";
    setClientId(id);
    setCustomerCode(code);
    setSavedCustomerCode(code);
    const terms = mapping.customer_terms?.[id];
    setTermsBasis(terms?.basis || "");
    setTermsDays(String(terms?.days ?? ""));
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (saving || !mapping) return;
    setError("");
    setNotice("");

    const taxCodes = {};
    const taxRates = {};
    for (const [status, rule] of Object.entries(taxRules)) {
      if (!rule.code && !rule.percent) {
        taxCodes[status] = "";
        continue;
      }
      if (!rule.code || rule.percent === "") {
        setError(`Enter both the Sage code and rate for ${TAX_FIELDS[status]}, or leave both blank.`);
        return;
      }
      const rate = Number(rule.percent) / 100;
      if (Object.hasOwn(taxRates, rule.code) && taxRates[rule.code] !== rate) {
        setError("Statuses that share a Sage tax code must use the same rate.");
        return;
      }
      taxCodes[status] = rule.code;
      taxRates[rule.code] = rate;
    }

    const payload = {
      mode,
      gl_accounts: changedFields(mapping.gl_accounts, accounts),
      tax_codes: changedFields(mapping.tax_codes, taxCodes),
      tax_rates: changedFields(mapping.tax_rates, taxRates)
    };
    if (currency !== mapping.home_currency) payload.home_currency = currency;
    if (clientId && customerCode !== savedCustomerCode) {
      payload.customer_codes = { [clientId]: customerCode };
    }
    const prior = mapping.customer_terms?.[clientId];
    if (clientId && (termsBasis !== (prior?.basis || "") || (termsBasis && Number(termsDays) !== prior?.days))) {
      payload.customer_terms = { [clientId]: termsBasis ? { basis: termsBasis, days: Number(termsDays) } : null };
    }

    setSaving(true);
    try {
      const data = await pastelBatches.updateMappings(payload);
      setMapping(data);
      setCurrency(data.home_currency);
      setAccounts(data.gl_accounts);
      setTaxRules(taxRulesFrom(data));
      if (payload.customer_codes) {
        const code = data.customer_codes[clientId];
        setCustomerCode(code);
        setSavedCustomerCode(code);
      }
      setNotice(mode === "test_company_rehearsal" ? "Rehearsal settings saved." : "Company settings saved.");
    } catch (err) {
      setError(err.message || "Unable to save Pastel settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-6 space-y-4 rounded-xl border border-orac-border bg-orac-surface p-4 sm:p-5" aria-labelledby="pastel-settings-title">
      <h2 id="pastel-settings-title" className="text-ux-title font-semibold text-orac-text-primary">Sage Pastel settings</h2>
      <p className="text-ux-caption text-orac-text-secondary">
        Choose the target and enter the values you have checked in Sage. Leave unused accounts and tax rows blank.
        You can save partial settings. Each invoice needs its own customer, currency, tax and applicable sales account or item before export.
      </p>
      <Field id="pastel-settings-target" label="Batch target">
        <Select id="pastel-settings-target" value={mode} disabled={saving} onChange={(event) => setMode(event.target.value)}>
          <option value="test_company_rehearsal">Test company rehearsal</option>
          <option value="production_staged">Company accounts</option>
        </Select>
      </Field>
      {error && <p role="alert" className="text-ux-body text-orac-danger-text">{error}</p>}
      {notice && <p role="status" className="text-ux-body text-orac-success-text">{notice}</p>}
      {!mapping && !error && <p role="status" className="text-ux-body text-orac-text-muted">Loading Pastel settings…</p>}
      {mapping && (
        <form onSubmit={saveSettings}>
          <fieldset disabled={saving} className="space-y-5">
            {mapping.previous_settings && (
              <details className="text-ux-body text-orac-text-secondary">
                <summary>Earlier settings may contain examples. Review before entering them again.</summary>
                <p>Previous home currency {mapping.previous_settings.home_currency}</p>
                {Object.entries(mapping.previous_settings.gl_accounts || {}).map(([key, value]) =>
                  <p key={key}>{GL_FIELDS[key] || key} · {value}</p>)}
                {Object.entries(mapping.previous_settings.tax_codes || {}).map(([key, code]) => {
                  const rate = mapping.previous_settings.tax_rates?.[code];
                  return <p key={key}>{TAX_FIELDS[key] || key} · {code} · {rate == null ? "Rate missing" : Number((rate * 100).toFixed(6)) + "%"}</p>;
                })}
              </details>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="pastel-home-currency" label="Pastel company home currency">
                <Input id="pastel-home-currency" maxLength={3} pattern="[A-Z]{3}" value={currency}
                  onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
              </Field>
              <Field id="pastel-settings-client" label="ORAC customer">
                <Select id="pastel-settings-client" value={clientId} onChange={(event) => selectClient(event.target.value)}>
                  <option value="">Choose a customer to edit its code and terms</option>
                  {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
                </Select>
              </Field>
              {clientId && (
                <Field id="pastel-settings-customer-code" label="Pastel customer code" required>
                  <Input id="pastel-settings-customer-code" required maxLength={6} value={customerCode}
                    onChange={(event) => setCustomerCode(event.target.value.toUpperCase())} />
                </Field>
              )}
              {clientId && (
                <Field id="pastel-terms-basis" label="Payment terms if the invoice has no due date">
                  <Select id="pastel-terms-basis" value={termsBasis} onChange={(event) => setTermsBasis(event.target.value)}>
                    <option value="">Require a recorded due date</option>
                    <option value="invoice_date">Days after the invoice date</option>
                    <option value="month_end">Days after the end of the invoice month</option>
                  </Select>
                </Field>
              )}
              {clientId && termsBasis && (
                <Field id="pastel-terms-days" label="Calendar days (0 for the selected day)" required>
                  <Input id="pastel-terms-days" type="number" min="0" max="9999" step="1" required
                    value={termsDays} onChange={(event) => setTermsDays(event.target.value)} />
                </Field>
              )}
            </div>

            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-2 text-ux-body font-semibold text-orac-text-primary">Sales GL accounts</legend>
              {Object.entries(GL_FIELDS).map(([key, label]) => (
                <Field key={key} id={"pastel-gl-" + key} label={label}>
                  <Input id={"pastel-gl-" + key} maxLength={15} value={accounts[key] || ""}
                    onChange={(event) => setAccounts({ ...accounts, [key]: event.target.value })} />
                </Field>
              ))}
            </fieldset>

            <fieldset className="space-y-3">
              <legend className="mb-2 text-ux-body font-semibold text-orac-text-primary">Tax mappings</legend>
              {Object.entries(TAX_FIELDS).map(([status, label]) => (
                <div key={status} className="grid gap-3 sm:grid-cols-2">
                  <Field id={"pastel-tax-code-" + status} label={label + " Sage code"}>
                    <Input id={"pastel-tax-code-" + status} inputMode="numeric" maxLength={2}
                      pattern="(0[0-9]|[12][0-9]|30)" value={taxRules[status].code}
                      onChange={(event) => setTaxRules({ ...taxRules, [status]: { ...taxRules[status], code: event.target.value } })} />
                  </Field>
                  <Field id={"pastel-tax-rate-" + status} label={label + " rate (%)"}>
                    <Input id={"pastel-tax-rate-" + status} type="number" min="0" max="100" step="any"
                      value={taxRules[status].percent}
                      onChange={(event) => setTaxRules({ ...taxRules, [status]: { ...taxRules[status], percent: event.target.value } })} />
                  </Field>
                </div>
              ))}
            </fieldset>

            <Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving…" : "Save Pastel Settings"}</Button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
