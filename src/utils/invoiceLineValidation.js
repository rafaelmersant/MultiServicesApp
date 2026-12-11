// Detail.discount is the discount for the entire line, not per unit.
export function invoiceLineError(line) {
  const quantity = Number(line.quantity), price = Number(line.price), discount = Number(line.discount);
  const product = line.product || line.description || "el producto";
  if (![quantity, price, discount].every(Number.isFinite) || quantity <= 0 || price < 0 || discount < 0) {
    return `Revisa la cantidad, el precio y el descuento de "${product}" antes de guardar.`;
  }
  const grossCents = Math.round((quantity * price + Number.EPSILON) * 100);
  const discountCents = Math.round((discount + Number.EPSILON) * 100);
  if (discountCents > grossCents) {
    return `El descuento de "${product}" (RD$${(discountCents / 100).toFixed(2)}) supera el importe de la línea (RD$${(grossCents / 100).toFixed(2)}). Corrige Desc/Unidad antes de guardar.`;
  }
  return "";
}
