const formats = new Map<string, Intl.NumberFormat>();

/** A price as people write it: $99, or $49.50. */
export function money(amount: number, currency: string): string {
  let format = formats.get(currency);
  if (!format) {
    format = new Intl.NumberFormat("en", { style: "currency", currency, trailingZeroDisplay: "stripIfInteger" });
    formats.set(currency, format);
  }
  return format.format(amount);
}

export type Discount = { code: string; percentOff: number; months: number | null; plans: string[]; removable: boolean };

export function discountLength(months: number | null): string {
  return months === null ? "for as long as you subscribe" : months === 1 ? "for the first month" : `for the first ${months} months`;
}
