import { invoiceLineError } from "./invoiceLineValidation";

test("rejects the reported RD$8 discount on a RD$5.60 line", () => {
  const message = invoiceLineError({ product: "TARUGO NARANJ 3/8", quantity: 4, price: 1.4, discount: 8 });
  expect(message).toContain("TARUGO NARANJ 3/8");
  expect(message).toContain("RD$8.00");
  expect(message).toContain("RD$5.60");
});

test.each([0, 1.25, 5.6])("allows a valid total line discount of %s", discount => {
  expect(invoiceLineError({ quantity: 4, price: 1.4, discount })).toBe("");
});

test("handles decimal quantities and numeric strings", () => {
  expect(invoiceLineError({ quantity: "0.5", price: "10", discount: "4.25" })).toBe("");
  expect(invoiceLineError({ quantity: "0.5", price: "10", discount: "5.01" })).not.toBe("");
});

test.each([{ quantity: 0, price: 10, discount: 0 }, { quantity: 1, price: 10, discount: -1 },
  { quantity: 1, price: 10, discount: NaN }, { quantity: 1, price: -1, discount: 0 }])("rejects invalid numeric input", line => {
  expect(invoiceLineError(line)).not.toBe("");
});
