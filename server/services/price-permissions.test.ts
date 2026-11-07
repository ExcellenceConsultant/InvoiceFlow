import assert from "node:assert/strict";
import { test } from "node:test";
import { PRICE_PERMISSION_MESSAGE, samePrice, validateInvoicePrices } from "./price-permissions";

const admin = { role: "admin", userId: "admin" };
const invoice = { customerId: "customer", invoiceType: "receivable" };
const product = { id: "product", basePrice: "7.00", salesPrice: "12.00" };
const line = (extra: Record<string, unknown> = {}) => ({
  productId: "product", quantity: 3, unitPrice: "12.00", lineTotal: "36.00", ...extra,
});
function mockStorage(extra: Record<string, unknown> = {}) {
  return {
    getProduct: async () => product,
    getCustomer: async () => ({ id: "customer", customerCategory: null }),
    getPriceRule: async () => undefined,
    getProductSchemes: async () => [],
    ...extra,
  } as any;
}

test("equivalent stored inventory prices compare numerically without accepting invalid prices", () => {
  assert.equal(samePrice("12.00", 12), true);
  assert.equal(samePrice(null, 0), true);
  for (const invalid of ["invalid", Infinity, -1, "12.001"]) {
    assert.equal(samePrice(invalid, "12.00"), false);
  }
});

for (const role of ["admin", "poster", "viewer"]) {
  test(`${role} cannot override invoice prices`, async () => {
    assert.equal(await validateInvoicePrices(mockStorage(), { ...admin, role },
      invoice, [line({ unitPrice: "1.00" })]), PRICE_PERMISSION_MESSAGE);
  });
}

test("Super Admin can set a custom invoice price", async () => {
  assert.equal(await validateInvoicePrices(mockStorage(), { ...admin, role: "super_admin" },
    invoice, [line({ unitPrice: "1.00" })]), null);
});

test("normal AR catalog prices are accepted and line totals cannot be forged", async () => {
  const item = line({ lineTotal: "1" });
  assert.equal(await validateInvoicePrices(mockStorage(), admin, invoice, [item]), null);
  assert.equal(item.lineTotal, "36.00");
});

test("AP prices use inventory base price", async () => {
  assert.equal(await validateInvoicePrices(mockStorage(), admin,
    { ...invoice, invoiceType: "payable" }, [line({ unitPrice: "7.00" })]), null);
  assert.equal(await validateInvoicePrices(mockStorage(), admin,
    { ...invoice, invoiceType: "payable" }, [line()]), PRICE_PERMISSION_MESSAGE);
});

test("AR customer-category price rules take precedence over catalog prices", async () => {
  const storage = mockStorage({
    getCustomer: async () => ({ customerCategory: "Wholesale" }),
    getPriceRule: async () => ({ customPrice: "9.50" }),
  });
  assert.equal(await validateInvoicePrices(storage, admin, invoice,
    [line({ unitPrice: "9.50" })]), null);
  assert.equal(await validateInvoicePrices(storage, admin, invoice,
    [line()]), PRICE_PERMISSION_MESSAGE);
});

test("existing historical prices are preserved even after catalog price changes", async () => {
  const old = [line({ id: "saved", unitPrice: "8.00" })] as any;
  assert.equal(await validateInvoicePrices(mockStorage(), admin, invoice,
    [line({ id: "saved", unitPrice: "8.00", quantity: 5 })], old), null);
  assert.equal(await validateInvoicePrices(mockStorage(), admin, invoice,
    [line({ id: "saved", unitPrice: "12.00" })], old), PRICE_PERMISSION_MESSAGE);
});

test("omitting or forging line IDs cannot bypass the historical price lock", async () => {
  const old = [line({ id: "saved", unitPrice: "8.00" })] as any;
  for (const id of [undefined, "forged"]) {
    assert.equal(await validateInvoicePrices(mockStorage(), admin, invoice,
      [line({ id, unitPrice: "12.00" })], old), PRICE_PERMISSION_MESSAGE);
  }
});

test("new product lines still use catalog prices on existing invoices", async () => {
  const old = [line({ id: "saved", productId: "other", unitPrice: "8.00" })] as any;
  assert.equal(await validateInvoicePrices(mockStorage(), admin, invoice, [line()], old), null);
});

test("a forged free flag cannot turn a paid product into a free product", async () => {
  assert.equal(await validateInvoicePrices(mockStorage(), admin, invoice,
    [line({ isFreeFromScheme: true, unitPrice: "0" })]), PRICE_PERMISSION_MESSAGE);
});

test("earned promotional free prices are accepted but excess allocations are rejected", async () => {
  const storage = mockStorage({
    getProductSchemes: async () => [{
      id: "scheme", productId: "product", isActive: true, buyQuantity: 3, freeQuantity: 1,
    }],
  });
  const free = line({
    schemeId: "scheme", isFreeFromScheme: true, unitPrice: "0", quantity: 1,
  });
  assert.equal(await validateInvoicePrices(storage, admin, invoice, [line(), free]), null);
  assert.equal(await validateInvoicePrices(storage, admin, invoice,
    [line(), { ...free, quantity: 2 }]), PRICE_PERMISSION_MESSAGE);
});

test("invoice route guards execute before data writes and inventory updates require authentication", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../routes.ts", import.meta.url), "utf8");
  assert.match(source, /app\.put\("\/api\/products\/:id", isAuthenticated,/);
  const create = source.slice(source.indexOf('app.post("/api/invoices"'));
  assert.ok(create.indexOf("validateInvoicePrices(") < create.indexOf("storage.createInvoice("));
  const update = source.slice(source.indexOf('app.put("/api/invoices/:id"'));
  assert.ok(update.indexOf("validateInvoicePrices(") < update.indexOf("storage.updateProduct("));
  assert.match(source, /"\/api\/migrate\/sales-price-from-ar-invoices",\s*isAuthenticated,\s*requireRole\(\["super_admin"\]\)/);
});
