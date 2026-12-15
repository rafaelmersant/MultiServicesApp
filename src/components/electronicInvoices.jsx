import React, { Component } from "react";
import { Link } from "react-router-dom";
import { apiErrorMessage } from "../utils/apiErrorMessage";
import { ecfTablePage, remainingNCFs, filterEcfRecords, ecfStatusText, withPreviousAttempts, rejectedRetryMode } from "../utils/ecfTablePage";
import http from "../services/httpService";
import { getCurrentUser } from "../services/authService";
import { environment } from "../settings";

const apiEndpoint = `${environment.apiUrl}/ecf`;
const invoiceUrl = `${apiEndpoint}/electronic-invoices`;
const sequenceUrl = `${apiEndpoint}/electronic-invoice-sequences`;
const requiredTypes = ["31", "32", "33", "34", "41", "43", "44", "45", "46", "47"];
const simulationTargets = [["31", "Crédito fiscal", 4], ["32 ≥ 250 mil", "Consumo", 2], ["33", "Nota de débito", 1], ["34", "Nota de crédito", 2], ["41", "Compras", 2], ["43", "Gastos menores", 2], ["44", "Regímenes especiales", 2], ["45", "Gubernamental", 2], ["46", "Exportación", 2], ["47", "Pagos al exterior", 2]];
const certificationSendOrder = ["31", "32", "41", "43", "44", "45", "46", "47", "33", "34"];
const certificationExpectedCounts = { "31": 4, "32": 2, "41": 2, "43": 2, "44": 2, "45": 2, "46": 2, "47": 2, "33": 1, "34": 2 };

export function invoiceResultDetail(invoice) {
  const parts = [invoice.last_error];
  if (invoice.dgii_code != null) parts.push(`Código DGII: ${invoice.dgii_code}`);
  const messages = apiErrorMessage(invoice.dgii_messages);
  if (messages) parts.push(messages);
  const rfceMessages = apiErrorMessage(invoice.rfce_messages);
  if (rfceMessages && rfceMessages !== messages) parts.push(rfceMessages);
  return parts.filter(Boolean).join("\n");
}

export function invoicePage(records, environment, requestedPage, sort, filters) {
  return ecfTablePage(filterEcfRecords(records.filter(item => item.environment === environment), filters), requestedPage, 30, sort);
}

class ElectronicInvoices extends Component {
  state = {
    invoices: [], sequences: [], sales: [], loading: true, busy: false, error: "", notice: "",
    salesStartDate: "2026-11-09", selectedSale: "", documentType: "32", environment: "prod",
    sequenceType: "32", sequenceEnvironment: "prod", rangeStart: "", rangeEnd: "", dueDate: "",
    recordsPage: 1, sequencesPage: 1,
    recordsFilters: { encf: "", invoice: "", status: "" },
    numberAudit: null, auditingNumber: false,
    recordsSort: { key: "creation_date", direction: "desc" }, sequencesSort: { key: "creation_date", direction: "desc" },
    fiscalOverrides: "{}", authorizationReference: "", zeroTaxTreatment: "", configuredEnvironment: "", viewEnvironment: "prod"
  };

  async componentDidMount() {
    getCurrentUser();
    try {
      const { data } = await http.get(`${invoiceUrl}/configuration/`);
      const mode = data.environment;
      this.setState({ configuredEnvironment: mode, environment: "prod", sequenceEnvironment: "prod", viewEnvironment: "prod" }, this.refresh);
    } catch (error) {
      this.setState({ error: this.errorMessage(error, "No se pudo leer la configuración e-CF."), loading: false });
    }
  }

  refresh = async () => {
    try {
      const [invoices, sequences, sales] = await Promise.all([
        http.get(`${invoiceUrl}/`), http.get(`${sequenceUrl}/`), http.get(`${invoiceUrl}/eligible-sales/`, { params: { environment: this.state.environment, start_date: this.state.salesStartDate || undefined } })
      ]);
      const records = withPreviousAttempts(invoices.data);
      this.setState({ invoices: records, sequences: sequences.data, sales: sales.data, loading: false });
    } catch (error) {
      this.setState({ error: this.errorMessage(error, "No fue posible cargar el estado e-CF."), loading: false });
    }
  };

  errorMessage = (error, fallback) => {
    const data = error && error.response && error.response.data;
    if (data && data.detail && /credentials|sesión|Token/.test(data.detail)) return "Cierra sesión y vuelve a entrar para acceder al módulo e-CF con un token vigente.";
    if (data) return apiErrorMessage(data) || fallback;
    return fallback;
  };

  run = async (label, action) => {
    this.setState({ busy: true, error: "", notice: "" });
    try {
      const response = await action();
      await this.refresh();
      const result = response && response.data;
      const outcome = result && result.outcome;
      this.setState({ notice: (result && result.message) || label, busy: false,
        noticeKind: ['inconclusive', 'not_found', 'processing', 'busy', 'skip'].includes(outcome) ? 'info' : outcome === 'rejected' ? 'warning' : 'success' });
    } catch (error) {
      await this.refresh();
      this.setState({ error: this.errorMessage(error, "La acción no pudo completarse."), busy: false });
    }
  };

  createSequence = (event) => {
    event.preventDefault();
    const { sequenceType, sequenceEnvironment, rangeStart, rangeEnd, dueDate } = this.state;
    const start = Number(rangeStart), end = Number(rangeEnd);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      return this.setState({ error: "Indica un inicio y fin válidos para el rango autorizado.", notice: "" });
    }
    const overlapping = this.state.sequences.find(item => item.document_type === sequenceType &&
      item.environment === sequenceEnvironment && item.authorized_start != null && item.authorized_end != null &&
      Number(item.authorized_start) <= end && Number(item.authorized_end) >= start);
    if (overlapping) {
      const from = Math.max(start, Number(overlapping.authorized_start));
      const to = Math.min(end, Number(overlapping.authorized_end));
      return this.setState({ error: `El rango ${start}–${end} se cruza con el ${overlapping.authorized_start}–${overlapping.authorized_end} ya registrado para E${sequenceType}. Los números ${from}–${to} ya pertenecen a ese rango, aunque no se hayan consumido. Verifica los límites de la nueva autorización DGII; no pueden reutilizarse.`, notice: "" });
    }
    return this.run("Secuencia guardada. Verifica el rango contra la autorización DGII.", () => http.post(`${sequenceUrl}/`, {
      document_type: sequenceType, environment: sequenceEnvironment,
      authorized_start: Number(rangeStart), authorized_end: Number(rangeEnd),
      due_date: dueDate || null, active: true, authorization_reference: this.state.authorizationReference.trim()
    }));
  };

  createDraft = () => {
    const { selectedSale, documentType, environment } = this.state;
    let payload;
    try { payload = JSON.parse(this.state.fiscalOverrides || "{}"); }
    catch (error) { return this.setState({ error: "Los ajustes fiscales deben ser JSON válido." }); }
    if (!payload || Array.isArray(payload) || typeof payload !== "object") {
      return this.setState({ error: "Los ajustes fiscales deben ser un objeto JSON." });
    }
    if (["31", "32"].includes(documentType) && !selectedSale && Object.keys(payload).length === 0) {
      return this.setState({ error: "Selecciona una factura fuente o incluye los datos fiscales completos de la operación." });
    }
    if (this.state.zeroTaxTreatment) payload.zero_tax_treatment = this.state.zeroTaxTreatment;
    return this.run("Borrador creado; no se ha reservado e-NCF ni enviado a DGII.", () => http.post(`${invoiceUrl}/`, {
      invoice: selectedSale ? Number(selectedSale) : null, document_type: documentType, environment, payload
    }));
  };

  act = (invoice, action, label) => this.run(label, () => http.post(`${invoiceUrl}/${invoice.id}/${action}/`, {}));

  localDate = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  };

  updateDraft = invoice => {
    let payload;
    try { payload = JSON.parse(this.state.fiscalOverrides || "{}"); }
    catch (error) { return this.setState({ error: "Los ajustes fiscales deben ser JSON válido." }); }
    if (!payload || Array.isArray(payload) || typeof payload !== "object") return this.setState({ error: "Los ajustes fiscales deben ser un objeto JSON." });
    if (this.state.zeroTaxTreatment) payload.zero_tax_treatment = this.state.zeroTaxTreatment;
    return this.run("Ajustes del borrador actualizados.", () => http.post(`${invoiceUrl}/${invoice.id}/update-draft/`, { payload }));
  };

  reserve = (invoice) => {
    const sequence = [...this.state.sequences].sort((a, b) => Number(a.authorized_start) - Number(b.authorized_start) || Number(a.id) - Number(b.id)).find(s => s.document_type === invoice.document_type && s.environment === invoice.environment && s.active && (s.current === null || Number(s.current) < Number(s.authorized_end)) && (!s.due_date || s.due_date >= this.localDate()));
    if (!sequence) return this.setState({ error: `No hay una secuencia activa ${invoice.document_type} en ${invoice.environment}.` });
    return this.run("e-NCF reservado de forma única.", () => http.post(`${invoiceUrl}/${invoice.id}/reserve-encf/`, { sequence: sequence.id }));
  };

  buildRepresentation = (invoice) => this.run("Representación impresa generada.", () => http.post(`${invoiceUrl}/${invoice.id}/build-representation/`, {}));

  getCurrentCertificationAttempt = () => {
    const records = this.state.invoices.filter(
      item => item.environment === "cert" && item.certification_attempt
    );
    if (!records.length) return "";
    return records.reduce((latest, item) => (
      !latest || Date.parse(item.creation_date) > Date.parse(latest.creation_date) ? item : latest
    ), null).certification_attempt;
  };

  countAccepted = (type, predicate = () => true) => {
    const attempt = this.getCurrentCertificationAttempt();
    return this.state.invoices.filter(item => (
      item.environment === "cert" && (!attempt || item.certification_attempt === attempt) &&
      item.document_type === type && item.status === "accepted" && predicate(item)
    )).length;
  };

  countAttemptAccepted = (attempt, type) => this.state.invoices.filter(item => (
    item.environment === "cert" && item.certification_attempt === attempt && item.document_type === type &&
    item.status === "accepted" && (type !== "32" || Number(item.invoice_total) >= 250000)
  )).length;

  getCertificationOrderBlock = (invoice) => {
    const attempt = invoice.certification_attempt;
    if (invoice.environment !== "cert" || !attempt) return "";
    const index = certificationSendOrder.indexOf(invoice.document_type);
    if (index < 0) return "Este tipo e-CF no forma parte del orden de simulación DGII.";
    for (const type of certificationSendOrder.slice(0, index)) {
      const accepted = this.countAttemptAccepted(attempt, type);
      const expected = certificationExpectedCounts[type];
      if (accepted !== expected) return `Orden DGII: completa tipo ${type} (${accepted}/${expected}) antes de enviar tipo ${invoice.document_type}.`;
    }
    const accepted = this.countAttemptAccepted(attempt, invoice.document_type);
    const expected = certificationExpectedCounts[invoice.document_type];
    if (accepted >= expected) return `Límite DGII: el tipo ${invoice.document_type} ya tiene ${accepted}/${expected} aceptados.`;
    return "";
  };

  getRFCEOrderBlock = (invoice) => {
    const attempt = invoice.certification_attempt;
    if (invoice.environment !== "cert" || !attempt) return "";
    for (const type of certificationSendOrder) {
      const accepted = this.countAttemptAccepted(attempt, type);
      const expected = certificationExpectedCounts[type];
      if (accepted !== expected) return `Orden DGII: completa tipo ${type} (${accepted}/${expected}) antes de enviar RFCE.`;
    }
    return "";
  };

  authorizeRFCERetry = invoice => {
    if (!window.confirm(`DGII informó No encontrado para ${invoice.encf}. Se consultará nuevamente antes de habilitar el reintento. Luego podrás reenviar EXACTAMENTE el mismo RFCE firmado y el mismo e-NCF, conservando el historial. ¿Continuar?`)) return;
    return this.run("Reintento habilitado; pulsa Enviar RFCE.", () => http.post(`${invoiceUrl}/${invoice.id}/authorize-rfce-retry/`, { confirm_encf: invoice.encf }));
  };

  retryRejected = (invoice, mode = "check") => {
    const operation = mode === "same" ? `conservando el MISMO e-NCF ${invoice.encf}` : "usando un NUEVO e-NCF autorizado";
    if (mode !== "check" && !window.confirm(`Se consultará DGII nuevamente. Si confirma el permiso correspondiente, se regenerará, firmará y enviará el comprobante ${operation}. Se conservará el intento anterior. No se duplicará la venta ni se moverá inventario. ¿Ya corregiste la causa y deseas continuar?`)) return;
    return this.run(mode === "check" ? "Permiso de reutilización consultado." : "Reintento procesado.", () => http.post(`${invoiceUrl}/${invoice.id}/retry-rejected/`, { confirm_encf: invoice.encf, mode }, { timeout: 120000 }));
  };

  statusText = ecfStatusText;

  filterRecords = ({ currentTarget: { name, value } }) => {
    this.setState(previous => ({ recordsFilters: { ...previous.recordsFilters, [name]: value }, recordsPage: 1, numberAudit: null }));
  };

  auditNumber = async () => {
    this.setState({ auditingNumber: true, numberAudit: null });
    try {
      const encf = this.state.recordsFilters.encf.trim().toUpperCase();
      const { data } = await http.get(`${invoiceUrl}/audit-encf/`, { params: { encf } });
      if (this.state.recordsFilters.encf.trim().toUpperCase() === encf) this.setState({ numberAudit: data });
    } catch (error) {
      this.setState({ error: this.errorMessage(error, "No se pudo verificar el e-NCF.") });
    } finally { this.setState({ auditingNumber: false }); }
  };

  downloadSignedXml = async (invoice, rfce = false) => {
    try {
      const urlPath = invoice.is_archived
        ? `${invoiceUrl}/${invoice.record_id}/previous-attempt-xml/?attempt=${invoice.attempt_id}${rfce ? "&rfce=1" : ""}`
        : `${invoiceUrl}/${invoice.id}/${rfce ? "rfce-xml" : "xml"}/`;
      const response = await http.get(urlPath, { responseType: "blob" });
      const url = window.URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${rfce ? "RFCE" : "eCF"}-${invoice.encf}.xml`;
      link.click();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      this.setState({ error: this.errorMessage(error, "No se pudo descargar el XML firmado.") });
    }
  };

  confirmPortalResult = (invoice) => {
    if (!window.confirm("Confirma que cargaste este XML en el portal DGII y ya observaste su resultado.")) return;
    const entered = window.prompt("Resultado mostrado por DGII: escribe Aceptado o Rechazado.");
    const result = (entered || "").trim().toLowerCase();
    if (!["aceptado", "accepted", "rechazado", "rejected"].includes(result)) {
      return this.setState({ error: "No se registró el resultado. Indica Aceptado o Rechazado." });
    }
    const confirmation = window.prompt("Anota el mensaje o referencia visible en DGII.");
    if (!confirmation || !confirmation.trim()) return this.setState({ error: "La referencia de confirmación es requerida." });
    const normalized = ["aceptado", "accepted"].includes(result) ? "accepted" : "rejected";
    return this.run("Resultado del portal registrado; la confirmación queda identificada como manual.", () => http.post(`${invoiceUrl}/${invoice.id}/portal-result/`, { result: normalized, confirmation: confirmation.trim() }));
  };

  downloadRepresentation = async (invoice) => {
    try {
      const response = await http.get(`${invoiceUrl}/${invoice.id}/representation/`, { responseType: "blob" });
      const url = window.URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `RI-${invoice.encf}.pdf`;
      link.click();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      this.setState({ error: this.errorMessage(error, "No se pudo descargar la RI.") });
    }
  };

  sortTable = (table, key) => {
    this.setState(previous => ({
      [`${table}Sort`]: { key, direction: previous[`${table}Sort`].key === key
        ? (previous[`${table}Sort`].direction === "asc" ? "desc" : "asc") : key === "creation_date" || key === "active" ? "desc" : "asc" },
      [`${table}Page`]: 1,
    }));
  };

  sortHeader = (table, key, label) => {
    const sort = this.state[`${table}Sort`];
    return <th key={key} aria-sort={sort.key === key ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="btn btn-link p-0 text-dark font-weight-bold text-left" style={{ fontSize: "inherit" }}
        onClick={() => this.sortTable(table, key)} title={table === "sequences" ? "Ordenar; los rangos activos siempre aparecen primero" : "Ordenar por esta columna"}>
        {label}<span className="small ml-1" aria-hidden="true">{sort.key === key ? (sort.direction === "asc" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>;
  };

  sequenceDate = (date, dateOnly = false) => {
    if (!date) return "—";
    const value = new Date(dateOnly ? `${date}T00:00:00-04:00` : date);
    return dateOnly ? value.toLocaleDateString("es-DO", { timeZone: "America/Santo_Domingo" })
      : value.toLocaleString("es-DO", { timeZone: "America/Santo_Domingo" });
  };

  render() {
    const { sequences, sales, loading, busy, error, notice } = this.state;
    const canConfigure = ["Admin", "Owner"].includes((getCurrentUser() || {}).role);
    const listing = invoicePage(this.state.invoices, this.state.viewEnvironment, this.state.recordsPage, this.state.recordsSort, this.state.recordsFilters);
    const statuses = [...new Set(this.state.invoices.filter(item => item.environment === this.state.viewEnvironment).map(ecfStatusText))].filter(Boolean).sort((a, b) => a.localeCompare(b, "es"));
    const sequenceListing = ecfTablePage(sequences, this.state.sequencesPage, 5, this.state.sequencesSort, true);
    const invoices = listing.records;
    const sequenceAvailable = invoice => sequences.some(s => s.document_type === invoice.document_type && s.environment === invoice.environment && s.active && (s.current === null || Number(s.current) < Number(s.authorized_end)) && s.authorized_start && s.authorized_end && (!s.due_date || s.due_date >= this.localDate()));
    const maxRange = this.state.sequenceEnvironment === "prod" ? "9999999999" : "10000000";
    return (
      <div className="container-fluid py-3">
        <h3>Facturación electrónica (e-CF)</h3>
        <div className="alert alert-info">
          <strong>Ambiente del servidor: {this.state.configuredEnvironment || "cargando"}.</strong> Puedes preparar borradores antes de obtener rangos.
          La reserva y emisión requieren un rango DGII autorizado, vigente y del mismo ambiente. No se emiten comprobantes sin autorización.
          Para consumo menor de RD$250,000 se envía el RFCE; en producción no se carga el XML al portal de certificación.
          Conserva el XML firmado y su representación impresa.
        </div>
        {error && <div className="alert alert-danger">{error}</div>}
        {notice && <div className={`alert alert-${this.state.noticeKind || "success"}`}>{notice}</div>}
        {loading ? <p>Cargando…</p> : (
          <React.Fragment>
            <h5>Rangos autorizados DGII</h5>
            <form className="form-row align-items-end mb-3" onSubmit={this.createSequence}>
              <div className="form-group col-md-2"><label>Tipo e-CF</label><select className="form-control" value={this.state.sequenceType} onChange={e => this.setState({ sequenceType: e.target.value })}>{requiredTypes.map(t => <option key={t}>{t}</option>)}</select></div>
              <div className="form-group col-md-2"><label>Ambiente</label><select className="form-control" value={this.state.sequenceEnvironment} onChange={e => this.setState({ sequenceEnvironment: e.target.value })}><option value="prod">Producción</option></select></div>
              <div className="form-group col-md-2"><label>Inicio DGII</label><input required min="1" max={maxRange} type="number" className="form-control" value={this.state.rangeStart} onChange={e => this.setState({ rangeStart: e.target.value })} /></div>
              <div className="form-group col-md-2"><label>Fin DGII</label><input required min="1" max={maxRange} type="number" className="form-control" value={this.state.rangeEnd} onChange={e => this.setState({ rangeEnd: e.target.value })} /></div>
              <div className="form-group col-md-2"><label>Vencimiento (si aplica)</label><input type="date" className="form-control" value={this.state.dueDate} onChange={e => this.setState({ dueDate: e.target.value })} /></div>
              {this.state.sequenceEnvironment === "prod" && <div className="form-group col-md-6"><label>Referencia de autorización DGII</label><input required maxLength="200" className="form-control" value={this.state.authorizationReference} onChange={e => this.setState({ authorizationReference: e.target.value })} /></div>}
              <div className="form-group col-md-2"><button disabled={busy || !canConfigure} className="btn btn-outline-primary">Guardar rango</button></div>
              {this.state.sequenceEnvironment === "prod" && <div className="col-12 mb-2"><small>Puedes agregar próximos rangos autorizados antes de agotar el actual. Se consume primero el rango vigente disponible con menor inicio y luego el siguiente. No se permiten rangos solapados.</small></div>}
            </form>
            {sequences.length ? <React.Fragment><div className="table-responsive"><table className="table table-sm table-striped"><thead><tr>
              {[["document_type", "Tipo"], ["authorized_start", "Rango DGII"], ["current", "Último reservado"], ["available", "NCF disponibles"], ["active", "Activa"], ["due_date", "Vencimiento"], ["creation_date", "Fecha agregada"]].map(([key, label]) => this.sortHeader("sequences", key, label))}
            </tr></thead><tbody>{sequenceListing.records.map(s => <tr key={s.id}><td>{s.document_type}</td><td>{s.authorized_start || "—"} – {s.authorized_end || "—"}</td><td>{s.current || "—"}</td><td className="text-danger font-weight-bold">{remainingNCFs(s) == null ? "—" : remainingNCFs(s).toLocaleString("es-DO")}</td><td>{s.active ? "Sí" : "No"}</td><td className="text-nowrap">{this.sequenceDate(s.due_date, true)}</td><td className="text-nowrap">{this.sequenceDate(s.creation_date)}</td></tr>)}</tbody></table></div>
              <div className="d-flex align-items-center justify-content-between mb-3">
                <small>{(sequenceListing.page - 1) * 5 + 1}–{Math.min(sequenceListing.page * 5, sequenceListing.total)} de {sequenceListing.total} rangos</small>
                <div><button type="button" className="btn btn-sm btn-outline-secondary mr-2" disabled={sequenceListing.page === 1} onClick={() => this.setState({ sequencesPage: sequenceListing.page - 1 })}>Anterior</button>
                  <span>Página {sequenceListing.page} de {sequenceListing.pages}</span>
                  <button type="button" className="btn btn-sm btn-outline-secondary ml-2" disabled={sequenceListing.page === sequenceListing.pages} onClick={() => this.setState({ sequencesPage: sequenceListing.page + 1 })}>Siguiente</button></div>
              </div>
            </React.Fragment> : <p>No hay rangos configurados.</p>}

            {this.state.viewEnvironment === "cert" && <React.Fragment>
            <h5 className="mt-4">Objetivos Paso 4 · resultados locales de certificación</h5>
            <div className="row">
              {simulationTargets.map(([type, label, target]) => {
                const count = type === "32 ≥ 250 mil"
                  ? this.countAccepted("32", item => Number(item.invoice_total) >= 250000)
                  : this.countAccepted(type);
                return <div className="col-sm-6 col-lg-4 mb-2" key={type}><div className="border rounded p-2"><strong>{count}/{target}</strong> {label} ({type})</div></div>;
              })}
              <div className="col-sm-6 col-lg-4 mb-2"><div className="border rounded p-2"><strong>{this.countAccepted("32", item => Number(item.invoice_total) < 250000 && item.portal_result === "accepted" && item.rfce_status === "accepted")}/4</strong> RFCE + e-CF tipo 32 menor de DOP 250 mil</div></div>
            </div>
            <p className="small text-muted">Estos conteos reflejan registros aceptados en esta aplicación; el estatus del portal DGII sigue siendo la referencia de certificación.</p>

            </React.Fragment>}
            <details className="border rounded p-2 mt-3">
              <summary className="text-primary" style={{ cursor: "pointer" }}>Mostrar / ocultar preparación manual (opcional)</summary>
              <small className="d-block text-muted mt-2 mb-2">Úsala para preparar un e-CF desde una venta sin NCF. Si ya existe un borrador, continúa su emisión en el listado inferior.</small>
            <p>Para E31/E32, guarda la venta con NCF «No usar» y selecciónala aquí. Las ventas con NCF tradicional quedan excluidas de producción. No entregues el borrador como comprobante fiscal.</p>
            <div className="form-group" style={{ maxWidth: "240px" }}>
              <label>Facturas desde</label>
              <input type="date" className="form-control" value={this.state.salesStartDate} disabled={busy}
                onChange={e => this.setState({ salesStartDate: e.target.value, selectedSale: "" }, this.refresh)} />
            </div>
            <div className="form-row align-items-end mb-3">
              <div className="form-group col-md-6"><label>Factura fuente (hasta 200 recientes sin e-CF)</label><select className="form-control" value={this.state.selectedSale} onChange={e => this.setState({ selectedSale: e.target.value })}><option value="">Selecciona…</option>{sales.map(s => <option key={s.id} value={s.id}>#{s.sequence} · {new Date(s.date).toLocaleDateString()} · {s.customer} · DOP {s.total} · ID {s.customer_id || "sin ID"}</option>)}</select></div>
              <div className="form-group col-md-2"><label>Tipo e-CF</label><select className="form-control" value={this.state.documentType} onChange={e => this.setState({ documentType: e.target.value })}>{[["31", "Crédito fiscal"], ["32", "Consumo"], ["33", "Nota de débito"], ["34", "Nota de crédito"], ["41", "Compras"], ["43", "Gastos menores"], ["44", "Regímenes especiales"], ["45", "Gubernamental"], ["46", "Exportación"], ["47", "Pagos al exterior"]].map(([type, label]) => <option key={type} value={type}>{type} · {label}</option>)}</select></div>
              <div className="form-group col-md-2"><label>Ambiente</label><select className="form-control" value={this.state.environment} onChange={e => this.setState({ environment: e.target.value, selectedSale: "", viewEnvironment: e.target.value, recordsPage: 1 }, this.refresh)}><option value="prod">Producción</option></select></div>
              <div className="form-group col-md-2"><button disabled={busy || !canConfigure} className="btn btn-primary" onClick={this.createDraft}>Crear borrador</button></div>
            </div>
            <div className="form-group"><label>Tratamiento de líneas sin ITBIS (si aplica)</label><select className="form-control" value={this.state.zeroTaxTreatment} onChange={e => this.setState({ zeroTaxTreatment: e.target.value })}><option value="">Selecciona si la venta incluye líneas sin ITBIS…</option><option value="3">Gravadas a tasa 0%</option><option value="4">Exentas</option></select><small>Si mezcla exentas y tasa 0%, especifica el indicador de cada línea en los ajustes fiscales.</small></div>
            <div className="form-group"><label>Ajustes fiscales verificados (JSON opcional)</label><textarea className="form-control" rows="2" value={this.state.fiscalOverrides} onChange={e => this.setState({ fiscalOverrides: e.target.value })} /><small className="form-text text-muted">Para líneas sin ITBIS, indica explícitamente el tratamiento real, por ejemplo: {'{ "IndicadorFacturacion[1]": "3" }'} (0%) o {'{ "IndicadorFacturacion[1]": "4" }'} (exento). No se incorporan valores automáticamente.</small></div>
            <p className="small text-muted">Tipos 31 y 32 pueden derivarse de una venta real de la lista. Para otros tipos, el objeto JSON debe contener todos los datos correctos de la operación real y sus referencias; el XML debe pasar su XSD. No se inventan transacciones ni identificaciones. Facturas incompletas se detienen antes de firma.</p>

            </details>

            <h5 className="mt-4">Registros e-CF y flujo</h5>
            <select className="form-control mb-3" value={this.state.viewEnvironment} onChange={e => this.setState({ viewEnvironment: e.target.value, recordsPage: 1 })}><option value="prod">Producción</option></select>
            <div className="form-row align-items-end mb-3">
              <div className="col-md-4 mb-2 mb-md-0"><label htmlFor="ecf-filter-encf">e-NCF</label><input id="ecf-filter-encf" name="encf" type="search" className="form-control form-control-sm" placeholder="Buscar e-NCF…" value={this.state.recordsFilters.encf} onChange={this.filterRecords} /></div>
              <div className="col-md-3 mb-2 mb-md-0"><label htmlFor="ecf-filter-invoice">Factura</label><input id="ecf-filter-invoice" name="invoice" type="search" inputMode="numeric" className="form-control form-control-sm" placeholder="Número de factura…" value={this.state.recordsFilters.invoice} onChange={this.filterRecords} /></div>
              <div className="col-md-4 mb-2 mb-md-0"><label htmlFor="ecf-filter-status">Estado</label><select id="ecf-filter-status" name="status" className="form-control form-control-sm" value={this.state.recordsFilters.status} onChange={this.filterRecords}><option value="">Todos</option>{statuses.map(status => <option key={status} value={status}>{status}</option>)}</select></div>
              <div className="col-md-1"><button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => this.setState({ recordsFilters: { encf: "", invoice: "", status: "" }, recordsPage: 1, numberAudit: null })}>Limpiar</button></div>
            </div>
            {/^(?:E31|E32)\d{10}$/i.test(this.state.recordsFilters.encf.trim()) && <button type="button" className="btn btn-sm btn-outline-info mb-2" disabled={this.state.auditingNumber} onClick={this.auditNumber}>{this.state.auditingNumber ? "Verificando…" : "Verificar e-NCF en registros e historial"}</button>}
            {this.state.numberAudit && <div className="alert alert-info small py-2">
              <strong>{this.state.numberAudit.encf}</strong>: {this.state.numberAudit.message}
              {this.state.numberAudit.sources.map((source, index) => <div key={index}>{source.source}: <strong>{source.status || "Sin estado confirmado"}</strong>
                {source.invoice_sequence && <> · Factura <Link to={`/invoice/${source.invoice_sequence}`}>{source.invoice_sequence}</Link></>}
                {source.replaced_by_encf && ` · Reemitido como ${source.replaced_by_encf}`}
                {source.track_id && ` · Track ID: ${source.track_id}`}
              </div>)}
              {this.state.numberAudit.ranges.map((range, index) => <div key={index}>Rango autorizado: {range.authorized_start}–{range.authorized_end} · Último reservado: {range.current == null ? "—" : range.current}</div>)}
              {this.state.numberAudit.warning && <div className="text-danger">{this.state.numberAudit.warning}</div>}
              <div className="text-muted">Solo consulta registros locales; no reserva ni reenvía comprobantes.</div>
            </div>}
            {invoices.length ? <div className="table-responsive"><table className="table table-sm table-striped"><thead><tr>
              {[["creation_date", "Fecha y hora"], ["encf", "e-NCF"], ["invoice_sequence", "Factura"], ["status", "Estado"]].map(([key, label]) => this.sortHeader("records", key, label))}<th>Acciones</th>
            </tr></thead><tbody>{invoices.map(invoice => (
              <tr key={invoice.id}><td className="text-nowrap">{invoice.creation_date ? new Date(invoice.creation_date).toLocaleString("es-DO", { timeZone: "America/Santo_Domingo" }) : "—"}</td><td><span title={invoice.track_id ? `Track ID: ${invoice.track_id}` : undefined}>{invoice.encf || "Pendiente"}</span></td><td>{invoice.invoice_sequence ? <Link to={`/invoice/${invoice.invoice_sequence}`}>{invoice.invoice_sequence}</Link> : "—"}</td><td style={{ minWidth: "165px", maxWidth: "280px" }}>
                {this.statusText(invoice)}
                {invoice.is_archived && <div className="small text-muted">Intento anterior{invoice.replaced_by_encf === invoice.encf ? " · Mismo e-NCF conservado" : invoice.replaced_by_encf ? ` · Reemitido como ${invoice.replaced_by_encf}` : " · Reemisión pendiente"}</div>}
                {!["accepted", "accepted_conditional"].includes(invoice.status) && invoiceResultDetail(invoice) && <details className="small mt-1" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}><summary className="text-info" style={{ cursor: "pointer" }}>Ver detalle</summary><div style={{ whiteSpace: "pre-wrap" }}>{invoiceResultDetail(invoice)}</div></details>}
              </td><td className="text-nowrap">
                {invoice.is_archived ? <React.Fragment>
                  {invoice.has_signed_xml && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.downloadSignedXml(invoice)}>XML anterior</button>}
                  {invoice.has_rfce_xml && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.downloadSignedXml(invoice, true)}>RFCE anterior</button>}
                </React.Fragment> : <React.Fragment>
                {invoice.status === "rejected" && invoice.environment === "prod" && ["31", "32"].includes(invoice.document_type) && invoice.invoice && (rejectedRetryMode(invoice) !== "unavailable" ? <React.Fragment>
                  {rejectedRetryMode(invoice) === "same" && <button disabled={busy} className="btn btn-sm btn-outline-warning mr-1" onClick={() => this.retryRejected(invoice, "same")}>Reintentar mismo e-NCF</button>}
                  {rejectedRetryMode(invoice) === "new" && <button disabled={busy} className="btn btn-sm btn-outline-warning mr-1" onClick={() => this.retryRejected(invoice, "new")}>Reemitir con nuevo e-NCF</button>}
                  <button disabled={busy} title="Consulta DGII sin reservar ni enviar comprobantes." className="btn btn-sm btn-outline-primary mr-1" onClick={() => this.retryRejected(invoice, "check")}>Verificar reutilización</button>
                </React.Fragment> : <span className="small text-muted mr-2">Actualiza el backend para verificar reutilización.</span>)}
                {!invoice.encf && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.updateDraft(invoice)}>Aplicar ajustes fiscales</button>}
                {!invoice.encf && !sequenceAvailable(invoice) && <span className="badge badge-secondary mr-2">Pendiente de rango autorizado</span>}
                {!invoice.encf && <button title="Requiere un rango autorizado vigente" disabled={busy || !sequenceAvailable(invoice)} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.reserve(invoice)}>Reservar</button>}
                {invoice.encf && !invoice.has_unsigned_xml && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.act(invoice, "build-xml", "XML generado y validado contra XSD.")}>XML</button>}
                {invoice.has_signed_xml && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.downloadSignedXml(invoice)}>Descargar XML</button>}
                {invoice.has_unsigned_xml && !invoice.has_signed_xml && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.act(invoice, "sign", "XML firmado y verificado.")}>Firmar</button>}
                {invoice.has_signed_xml && invoice.status === "ready" && invoice.document_type === "32" && Number(invoice.invoice_total) < 250000 && invoice.rfce_status === "draft" && !invoice.has_rfce_xml && <button disabled={busy} className="btn btn-sm btn-outline-info mr-1" onClick={() => this.act(invoice, "build-rfce", "RFCE preparado.")}>Crear RFCE</button>}
                {invoice.rfce_status === "draft" && invoice.has_rfce_xml && <button disabled={busy} className="btn btn-sm btn-outline-info mr-1" onClick={() => this.act(invoice, "sign-rfce", "RFCE firmado.")}>Firmar RFCE</button>}
                {invoice.has_rfce_xml && <button disabled={busy} className="btn btn-sm btn-outline-secondary mr-1" onClick={() => this.downloadSignedXml(invoice, true)}>XML RFCE</button>}
                {invoice.environment === "prod" && invoice.document_type === "32" && Number(invoice.invoice_total) < 250000 && invoice.has_signed_rfce_xml && ['ready', 'uncertain'].includes(invoice.status) && <button disabled={busy} title="Consulta DGII sin reenviar; sincroniza únicamente respuestas confirmadas." className="btn btn-sm btn-outline-primary mr-1" onClick={() => this.act(invoice, "query-rfce", "Consulta RFCE completada.")}>Consultar RFCE</button>}
                {invoice.environment === "prod" && invoice.document_type === "32" && invoice.has_signed_rfce_xml && ['ready', 'uncertain'].includes(invoice.status) && ['sending', 'uncertain'].includes(invoice.rfce_status) && (invoice.last_error || "").includes("DGII no encontró el comprobante") && <button disabled={busy} title="Vuelve a consultar DGII y permite habilitar el mismo RFCE solo con respuesta No encontrado. No reenvía todavía." className="btn btn-sm btn-outline-warning mr-1" onClick={() => this.authorizeRFCERetry(invoice)}>Habilitar reintento</button>}
                {invoice.rfce_status === "ready" && <button disabled={busy || Boolean(this.getRFCEOrderBlock(invoice))} title={this.getRFCEOrderBlock(invoice) || "Enviar RFCE según la secuencia DGII."} className="btn btn-sm btn-outline-info mr-1" onClick={() => this.act(invoice, "send-rfce", "RFCE enviado; revisa su resultado DGII.")}>Enviar RFCE</button>}
                {invoice.environment === "cert" && invoice.document_type === "32" && Number(invoice.invoice_total) < 250000 && invoice.status === "ready" && invoice.rfce_status === "accepted" && <React.Fragment><button disabled={busy} className="btn btn-sm btn-outline-info mr-1" onClick={() => this.downloadSignedXml(invoice)}>XML para portal</button><button disabled={busy} className="btn btn-sm btn-outline-primary mr-1" onClick={() => this.confirmPortalResult(invoice)}>Registrar resultado portal</button></React.Fragment>}
                {invoice.status === "ready" && !(invoice.document_type === "32" && Number(invoice.invoice_total) < 250000) && <button disabled={busy || Boolean(this.getCertificationOrderBlock(invoice))} title={this.getCertificationOrderBlock(invoice) || "Enviar e-CF según la secuencia DGII."} className="btn btn-sm btn-warning mr-1" onClick={() => this.act(invoice, "send", "e-CF enviado; TrackId registrado.")}>Enviar e-CF</button>}
                {invoice.track_id && ["submitted", "processing", "uncertain"].includes(invoice.status) && <button disabled={busy} className="btn btn-sm btn-outline-primary mr-1" onClick={() => this.act(invoice, "query-result", "Estado DGII consultado.")}>Consultar</button>}
                {["accepted", "accepted_conditional"].includes(invoice.status) && invoice.environment === "cert" && invoice.representation_identity_current === false ? <span className="badge badge-warning" title="El XML firmado no coincide con los datos legales actuales; se requiere un nuevo e-CF.">RI bloqueada: identidad firmada distinta</span> : ["accepted", "accepted_conditional"].includes(invoice.status) && (invoice.has_representation_pdf ? <button className="btn btn-sm btn-success" onClick={() => this.downloadRepresentation(invoice)}>PDF RI</button> : <button disabled={busy} className="btn btn-sm btn-outline-success" onClick={() => this.buildRepresentation(invoice)}>Generar RI</button>)}
                </React.Fragment>}
              </td></tr>
            ))}</tbody></table></div> : <p>No hay registros e-CF que coincidan con la búsqueda.</p>}
            {listing.total > 0 && <div className="d-flex align-items-center justify-content-between mb-3">
              <small>{(listing.page - 1) * 30 + 1}–{Math.min(listing.page * 30, listing.total)} de {listing.total} registros</small>
              <div>
                <button type="button" className="btn btn-sm btn-outline-secondary mr-2" disabled={listing.page === 1}
                  onClick={() => this.setState({ recordsPage: listing.page - 1 })}>Anterior</button>
                <span>Página {listing.page} de {listing.pages}</span>
                <button type="button" className="btn btn-sm btn-outline-secondary ml-2" disabled={listing.page === listing.pages}
                  onClick={() => this.setState({ recordsPage: listing.page + 1 })}>Siguiente</button>
              </div>
            </div>}
          </React.Fragment>
        )}
      </div>
    );
  }
}

export default ElectronicInvoices;

