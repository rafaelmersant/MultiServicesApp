import { ecfTablePage, remainingNCFs, filterEcfRecords, withPreviousAttempts, rejectedRetryMode } from "./ecfTablePage";

test.each([[false, "same"], [true, "new"], [null, "check"], ["false", "check"], [0, "check"]])("rejected retry mode requires explicit DGII boolean %s", (value, expected) => {
  expect(rejectedRetryMode({ dgii_sequence_used: value })).toBe(expected);
});

test("blocks new retry controls until the backend supports reuse verification", () => {
  expect(rejectedRetryMode({})).toBe("unavailable");
});

test("archived rejected e-NCFs stay searchable after their sale is accepted with another number", () => {
  const previous = { id: "attempt-1", encf: "E310000000034", status: "rejected", is_archived: true };
  const records = [{ id: 1, encf: "E310000000043", status: "accepted", previous_attempts: [previous] }];
  const visible = withPreviousAttempts(records);
  expect(visible).toHaveLength(2);
  expect(filterEcfRecords(visible, { encf: "E310000000034" })).toEqual([previous]);
  expect(filterEcfRecords(visible, { status: "Aceptado" })).toHaveLength(1);
  expect(filterEcfRecords(visible, { status: "Rechazado" })).toEqual([previous]);
  expect(records).toHaveLength(1);
});

const searchable = [
  { id: 1, encf: "E310000000034", invoice_sequence: 79784, status: "rejected" },
  { id: 2, encf: "E320000002266", invoice_sequence: 80300, status: "accepted" },
  { id: 3, encf: "E320000002265", invoice_sequence: 80299, status: "ready", rfce_status: "sending" },
  { id: 4, encf: null, invoice_sequence: null, status: "draft" },
];

test("searches partial e-NCF case-insensitively and trims whitespace", () => {
  expect(filterEcfRecords(searchable, { encf: " e310 " }).map(row => row.id)).toEqual([1]);
  expect(filterEcfRecords(searchable, { encf: "226" }).map(row => row.id)).toEqual([2, 3]);
});

test("combines invoice, e-NCF and status filters", () => {
  expect(filterEcfRecords(searchable, { invoice: " 80300 ", encf: "E32", status: "Aceptado" }).map(row => row.id)).toEqual([2]);
  expect(filterEcfRecords(searchable, { invoice: "80300", status: "Rechazado" })).toEqual([]);
});

test("filters by the visible RFCE status rather than its internal ready state", () => {
  expect(filterEcfRecords(searchable, { status: "Envío por conciliar" }).map(row => row.id)).toEqual([3]);
});

test("clearing filters restores all records and handles missing values", () => {
  expect(filterEcfRecords(searchable, { encf: "", invoice: "", status: "" })).toEqual(searchable);
  expect(filterEcfRecords(searchable, { invoice: "null" })).toEqual([]);
});

test("finds older records before applying the thirty-record pagination", () => {
  const records = Array.from({ length: 65 }, (_, i) => ({ id: i + 1, invoice_sequence: i + 1000, creation_date: "2026-12-14T12:00:00Z" }));
  expect(ecfTablePage(records, 1, 30).records.some(row => row.invoice_sequence === 1000)).toBe(false);
  const result = ecfTablePage(filterEcfRecords(records, { invoice: "1000" }), 1, 30);
  expect(result.total).toBe(1);
  expect(result.records[0].invoice_sequence).toBe(1000);
});

test.each([
  [2001, 2500, 2214, 286], [36, 55, 47, 8], [2501, 4500, null, 2000],
  [1, 15, 15, 0], [1, 15, 16, 0], [36, 55, 0, 20], [1, 1, null, 1],
  [null, 15, null, null], [10, 1, null, null],
])("counts remaining numbers for %s–%s after %s", (start, end, current, expected) => {
  expect(remainingNCFs({ authorized_start: start, authorized_end: end, current })).toBe(expected);
});

test("sorts remaining NCFs numerically while retaining active ranges first", () => {
  const records = [{ id: 1, active: true, authorized_start: 1, authorized_end: 15, current: 5 },
    { id: 2, active: true, authorized_start: 1, authorized_end: 100, current: 98 },
    { id: 3, active: false, authorized_start: 1, authorized_end: 1, current: 1 }];
  expect(ecfTablePage(records, 1, 5, { key: "available", direction: "asc" }, true).records.map(row => row.id)).toEqual([2, 1, 3]);
});

const rows = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, active: i === 1 || i === 4,
  document_type: i % 2 ? "31" : "32", authorized_start: i * 100 + 1, authorized_end: (i + 1) * 100,
  creation_date: `2026-12-${String(i + 1).padStart(2, "0")}T12:00:00Z` }));

test("ranges pin active records, then newest first, and paginate by five", () => {
  const first = ecfTablePage(rows, 1, 5, undefined, true);
  expect(first.records.map(row => row.id)).toEqual([5, 2, 12, 11, 10]);
  expect(first.total).toBe(12);
  expect(first.pages).toBe(3);
  expect(ecfTablePage(rows, 3, 5, undefined, true).records).toHaveLength(2);
  expect(rows[0].id).toBe(1);
});

test.each(["asc", "desc"])("keeps active ranges first when sorting %s", direction => {
  const result = ecfTablePage(rows, 1, 20, { key: "authorized_start", direction }, true).records;
  expect(result.slice(0, 2).every(row => row.active)).toBe(true);
  expect(result.slice(2).every(row => !row.active)).toBe(true);
  const active = result.slice(0, 2).map(row => row.authorized_start);
  expect(active).toEqual(direction === "asc" ? [101, 401] : [401, 101]);
});

test("invoice numbers sort numerically before pagination", () => {
  const records = [{ id: 1, invoice_sequence: "100" }, { id: 2, invoice_sequence: "9" }, { id: 3, invoice_sequence: "20" }];
  expect(ecfTablePage(records, 1, 2, { key: "invoice_sequence", direction: "asc" }).records.map(row => row.invoice_sequence)).toEqual(["9", "20"]);
});

test("records retain thirty per page and newest-first default", () => {
  const records = Array.from({ length: 65 }, (_, i) => ({ id: i + 1, creation_date: "2026-12-12T12:00:00Z" }));
  expect(ecfTablePage(records, 1, 30).records[0].id).toBe(65);
  expect(ecfTablePage(records, 2, 30).records).toHaveLength(30);
  expect(ecfTablePage(records, 3, 30).records).toHaveLength(5);
});

test.each(["asc", "desc"])("missing expiration dates stay last (%s)", direction => {
  const records = [{ id: 1, due_date: null }, { id: 2, due_date: "2027-12-31" }, { id: 3, due_date: "2028-01-01" }];
  const result = ecfTablePage(records, 1, 5, { key: "due_date", direction }).records;
  expect(result[2].id).toBe(1);
  expect(result[0].id).toBe(direction === "asc" ? 2 : 3);
});

test("sorts statuses by their displayed label", () => {
  const records = [{ id: 1, status: "ready" }, { id: 2, status: "rejected" }, { id: 3, status: "accepted" }, { id: 4, status: "ready", rfce_status: "sending" }];
  expect(ecfTablePage(records, 1, 30, { key: "status", direction: "asc" }).records.map(row => row.id)).toEqual([3, 4, 1, 2]);
});

test("clamps invalid pages after refreshed data changes", () => {
  expect(ecfTablePage(rows, 99, 5).page).toBe(3);
  expect(ecfTablePage([], 99, 5)).toMatchObject({ records: [], page: 1, pages: 1, total: 0 });
});
