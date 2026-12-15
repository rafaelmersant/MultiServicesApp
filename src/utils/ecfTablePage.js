const numericFields = ["document_type", "authorized_start", "authorized_end", "current", "invoice_sequence", "active"];
const statusLabels = { accepted: "Aceptado", accepted_conditional: "Aceptado condicional", rejected: "Rechazado", ready: "Listo; pendiente DGII", uncertain: "Resultado incierto", draft: "Borrador", submitted: "Enviado", processing: "En proceso" };

export function withPreviousAttempts(records) {
  return records.reduce((all, record) => all.concat(record, record.previous_attempts || []), []);
}

export function rejectedRetryMode(record) {
  if (!Object.prototype.hasOwnProperty.call(record, "dgii_sequence_used")) return "unavailable";
  return record.dgii_sequence_used === false ? "same" : record.dgii_sequence_used === true ? "new" : "check";
}

export function remainingNCFs(sequence) {
  if (sequence.authorized_start == null || sequence.authorized_end == null) return null;
  const start = Number(sequence.authorized_start), end = Number(sequence.authorized_end);
  const current = sequence.current == null ? start - 1 : Number(sequence.current);
  if (![start, end, current].every(Number.isSafeInteger) || start < 1 || end < start) return null;
  return Math.max(0, end - Math.max(start - 1, current));
}

export function ecfStatusText(row) {
  if (["accepted", "accepted_conditional", "rejected"].includes(row.status)) return row.dgii_status || statusLabels[row.status];
  if (row.rfce_status === "sending") return "Envío por conciliar";
  if (row.rfce_status === "uncertain") return "Resultado incierto";
  return statusLabels[row.status] || row.status;
}

export function filterEcfRecords(records, filters = {}) {
  const encf = (filters.encf || "").trim().toLowerCase();
  const invoice = (filters.invoice || "").trim();
  return records.filter(row => (!encf || (row.encf || "").toLowerCase().includes(encf))
    && (!invoice || String(row.invoice_sequence == null ? "" : row.invoice_sequence).includes(invoice))
    && (!filters.status || ecfStatusText(row) === filters.status));
}

function value(row, key) {
  if (key === "available") return remainingNCFs(row);
  if (key === "status") return ecfStatusText(row);
  if (key === "creation_date" || key === "due_date") return row[key] ? Date.parse(row[key]) : null;
  if (numericFields.includes(key)) return row[key] == null ? null : Number(row[key]);
  return row[key];
}

export function ecfTablePage(records, requestedPage, pageSize, sort = { key: "creation_date", direction: "desc" }, pinActive = false) {
  const ordered = [...records].sort((a, b) => {
    if (pinActive && Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
    const left = value(a, sort.key), right = value(b, sort.key);
    const emptyLeft = left == null || left === "" || Number.isNaN(left);
    const emptyRight = right == null || right === "" || Number.isNaN(right);
    if (emptyLeft !== emptyRight) return emptyLeft ? 1 : -1;
    let compared = emptyLeft ? 0 : typeof left === "number" && typeof right === "number"
      ? left - right : String(left).localeCompare(String(right), "es", { numeric: true, sensitivity: "base" });
    if (sort.key === "authorized_start" && !compared) compared = Number(a.authorized_end) - Number(b.authorized_end);
    return compared * (sort.direction === "desc" ? -1 : 1)
      || (Date.parse(b.creation_date) || 0) - (Date.parse(a.creation_date) || 0) || Number(b.id) - Number(a.id);
  });
  const pages = Math.max(1, Math.ceil(ordered.length / pageSize));
  const page = Math.max(1, Math.min(requestedPage, pages));
  return { records: ordered.slice((page - 1) * pageSize, page * pageSize), total: ordered.length, pages, page };
}
