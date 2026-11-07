import type { InvoiceLineItem } from "@shared/schema";
import type { IStorage } from "../storage";

export const PRICE_PERMISSION_MESSAGE = "Only Super Admin can change prices.";

export function samePrice(left: unknown, right: unknown): boolean {
  const a = Number(left ?? 0);
  const b = Number(right ?? 0);
  return Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= 0 &&
    Math.abs(a - b) < 0.000001;
}

type PriceStorage = Pick<
  IStorage,
  "getProduct" | "getCustomer" | "getPriceRule" | "getProductSchemes"
>;

// Validate before any invoice, inventory, or line-item writes. Existing rates
// remain valid even if the catalog price has changed since the invoice was saved.
export async function validateInvoicePrices(
  storage: PriceStorage,
  user: { role: string; userId: string },
  invoice: { customerId?: string | null; invoiceType?: string },
  lineItems: any[],
  existingItems: InvoiceLineItem[] = [],
): Promise<string | null> {
  if (user.role === "super_admin") return null;
  if (!Array.isArray(lineItems)) return "Invoice line items are required.";

  const customer = invoice.customerId
    ? await storage.getCustomer(invoice.customerId)
    : undefined;
  const remaining = [...existingItems];
  const schemes = await storage.getProductSchemes(user.userId);
  const freeUsed = new Map<string, number>();
  const paidQuantity = lineItems
    .filter((item) => !item.isFreeFromScheme && !item.isSchemeDescription)
    .reduce((sum, item) => sum + Math.max(0, Number(item.quantity) || 0), 0);

  for (const item of lineItems) {
    if (!item.productId) continue;
    if (item.id && !existingItems.some((old) => old.id === item.id)) {
      return PRICE_PERMISSION_MESSAGE;
    }
    const matchingIndex = remaining.findIndex((old) =>
      (item.id ? old.id === item.id : true) &&
      old.productId === item.productId &&
      (old.variantId || null) === (item.variantId || null) &&
      !!old.isFreeFromScheme === !!item.isFreeFromScheme &&
      !!old.isSchemeDescription === !!item.isSchemeDescription,
    );
    const old = matchingIndex >= 0 ? remaining.splice(matchingIndex, 1)[0] : undefined;
    if (old) {
      if (!samePrice(item.unitPrice, old.unitPrice)) return PRICE_PERMISSION_MESSAGE;
    } else if (item.isFreeFromScheme) {
      // A request cannot bypass price protection simply by marking a paid item
      // as free. Only earned, active scheme allocations can carry a zero rate.
      const scheme = schemes.find((s) => s.id === item.schemeId && s.isActive);
      if (!scheme || !samePrice(item.unitPrice, 0) || scheme.buyQuantity <= 0) {
        return PRICE_PERMISSION_MESSAGE;
      }
      if (scheme.productId && scheme.productId !== item.productId) {
        return PRICE_PERMISSION_MESSAGE;
      }
      if (!scheme.productId && scheme.productIds?.length &&
          !scheme.productIds.includes(item.productId)) return PRICE_PERMISSION_MESSAGE;
      const quantity = scheme.productId
        ? lineItems.filter((li) => li.productId === scheme.productId &&
            !li.isFreeFromScheme && !li.isSchemeDescription)
          .reduce((sum, li) => sum + Math.max(0, Number(li.quantity) || 0), 0)
        : paidQuantity;
      const earned = Math.floor(quantity / scheme.buyQuantity) * scheme.freeQuantity;
      const used = (freeUsed.get(scheme.id) || 0) + Number(item.quantity);
      if (!Number.isFinite(used) || Number(item.quantity) < 0 || used > earned) {
        return PRICE_PERMISSION_MESSAGE;
      }
      freeUsed.set(scheme.id, used);
    } else {
      const product = await storage.getProduct(item.productId);
      if (!product) return "Product not found.";
      let expectedPrice = product.basePrice;
      if (invoice.invoiceType === "receivable") {
        const rule = customer?.customerCategory
          ? await storage.getPriceRule(customer.customerCategory, product.id)
          : undefined;
        expectedPrice = rule?.customPrice ?? product.salesPrice ?? "0";
      }
      if (!samePrice(item.unitPrice, expectedPrice)) return PRICE_PERMISSION_MESSAGE;
    }

    // Do not allow a forged line amount to act as a price override.
    item.lineTotal = (Number(item.unitPrice) * Number(item.quantity)).toFixed(2);
  }
  return null;
}
