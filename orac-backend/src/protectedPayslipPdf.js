import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { formatBusinessDate } from "./businessTimezone.js";
import { generateControlledPdf } from "./pdfGenerator.js";

const script = fileURLToPath(new URL("../scripts/encrypt-payslip-pdf.py", import.meta.url));

const MAX_ACTIVE_RENDERS = 2;
let activeRenders = 0;

function documentScope(batch, row) {
  return JSON.stringify(["orac-payslip-v1", batch.id, batch.source_revision, row.worker_id]);
}

export function payslipReference(batch, row) {
  const suffix = createHash("sha256").update(documentScope(batch, row)).digest("hex").slice(0, 16);
  return "PAY-" + suffix.toUpperCase();
}

function buildPayslip(batch, row, company) {
  const formatter = new Intl.NumberFormat("en-ZW", {
    style: "currency", currency: batch.currency, currencyDisplay: "code"
  });
  const unit = 10 ** formatter.resolvedOptions().maximumFractionDigits;
  return generateControlledPdf({
    documentType: "payslip",
    documentTypeLabel: "Payslip",
    documentNumber: payslipReference(batch, row),
    status: "Confidential",
    company,
    headerMeta: [
      { label: "Employee code", value: row.employee_code },
      { label: "Period start", value: batch.period_start },
      { label: "Period end", value: batch.period_end },
      { label: "Currency", value: batch.currency },
      { label: "Payroll revision", value: String(batch.source_revision) },
      { label: "Approved on", value: formatBusinessDate(batch.approved_at) || batch.approved_at }
    ],
    sections: [{
      type: "table",
      heading: "Pay summary",
      columns: [{ label: "Description", weight: 3 }, { label: "Amount", weight: 2, align: "right" }],
      rows: [
        ["Gross pay", formatter.format(row.gross_minor / unit)],
        ["Total deductions", formatter.format(row.deductions_minor / unit)],
        ["Net pay", formatter.format(row.net_minor / unit)]
      ]
    }],
    controlledNote: "Confidential payroll record. Keep the file and its password private."
  });
}

function encryptPdf(pdf, password, env) {
  const executable = env.ORAC_PAYSLIP_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const childEnv = Object.fromEntries(
    Object.entries(env).filter(([key]) => /^(path|systemroot|windir)$/i.test(key))
  );
  return new Promise((resolve, reject) => {
    const child = execFile(executable, ["-I", script], {
      encoding: "buffer", env: childEnv, maxBuffer: 2_000_000, timeout: 25000, windowsHide: true
    }, (error, stdout) => {
      if (error || !Buffer.isBuffer(stdout) || !stdout.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
          !/\/Encrypt\s+\d+\s+\d+\s+R/.test(stdout.toString("latin1"))) {
        reject(new Error("Protected PDF generation failed."));
        return;
      }
      resolve(stdout);
    });
    child.stdin.on("error", () => {
      // A child that exits before reading stdin is reported by execFile.
    });
    child.stdin.end(JSON.stringify({ pdf: pdf.toString("base64"), password }));
  });
}

export async function protectedPayslipPdf(batch, row, company, password, env = process.env) {
  if (activeRenders >= MAX_ACTIVE_RENDERS) throw new Error("Protected PDF generation is busy.");
  activeRenders++;
  try {
    return await encryptPdf(buildPayslip(batch, row, company), password, env);
  } finally {
    activeRenders--;
  }
}
