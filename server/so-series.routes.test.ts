import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";

test("sales-order HTTP routes use shared numbers, keep PO separate, and preserve existing orders", async (t) => {
  // Exercise the real routes and authentication, but replace every storage call
  // and outbound series request used here. Never write to a real database/API.
  const realFetch = globalThis.fetch;
  let last = 1000;
  let upstreamDown = false;
  let postDown = false;
  const published: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    if (upstreamDown) throw new Error("Test upstream offline");
    if (init.method === "POST") {
      if (postDown) throw new Error("Test POST offline");
      const body = JSON.parse(String(init.body));
      assert.equal(body.force, undefined);
      published.push(body.seriesNumber);
      last = Math.max(last, Number(body.seriesNumber.slice(2)));
      return Response.json({ success: true });
    }
    return Response.json({
      success: true,
      data: { prefix: "SO", lastNumber: last, nextNumber: last + 1, lastSeries: `SO${last}`, nextSeries: `SO${last + 1}` },
    });
  });
  const { storage } = await import("./storage");
  const { registerRoutes } = await import("./routes");
  const { generateToken } = await import("./auth");
  const records: any[] = [];
  const items = new Map<string, any[]>();
  t.mock.method(storage, "getSalesOrderNumbers", async () => records.map((order) => order.orderNumber));
  t.mock.method(storage, "createSalesOrder", async (order: any) => {
    const saved = { ...order, id: `test-order-${records.length + 1}` };
    records.push(saved);
    return saved;
  });
  t.mock.method(storage, "createSalesOrderLineItem", async (item: any) => {
    const saved = { ...item, id: "test-item" };
    items.set(item.salesOrderId, [...(items.get(item.salesOrderId) || []), saved]);
    return saved;
  });
  t.mock.method(storage, "getSalesOrder", async (id: string) => records.find((order) => order.id === id));
  t.mock.method(storage, "getSalesOrderByExternalId", async (id: string) => records.find((order) => order.externalId === id));
  t.mock.method(storage, "getSalesOrderLineItems", async (id: string) => items.get(id) || []);
  t.mock.method(storage, "updateSalesOrder", async (id: string, fields: any) => {
    const record = records.find((order) => order.id === id);
    Object.assign(record, fields);
    return record;
  });
  t.mock.method(storage, "getApiKeyByHash", async () => ({ id: "test-key", userId: "test-user" }) as any);
  t.mock.method(storage, "updateApiKeyLastUsed", async () => {});
  t.mock.method(storage, "getNextSalesOrderNumber", async () => {
    throw new Error("Legacy local series must not be used");
  });
  const app = express();
  app.use(express.json());
  const server = await registerRoutes(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = generateToken({ userId: "test-user", username: "series-test", role: "admin" });
  async function request(path: string, body?: unknown, external = false, method = "POST") {
    return realFetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${external ? "isolated-test-key" : token}`, "Content-Type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  const unauthenticated = await realFetch(`${base}/api/sales-orders/series`);
  assert.equal(unauthenticated.status, 401);
  assert.equal((await request("/api/sales-orders/series", undefined, false, "GET")).status, 200);

  const manual = await request("/api/sales-orders", {
    order: { salesOrder: "CUSTOMER-PO-7", orderNumber: "SO9999" }, lineItems: [],
  });
  assert.equal(manual.status, 201);
  const manualData = await manual.json();
  assert.equal(manualData.orderNumber, "SO1001", "Manual caller cannot override shared allocation");
  assert.equal(manualData.salesOrder, "CUSTOMER-PO-7");
  assert.deepEqual(published, ["SO1001"]);

  last = 1005; // The third-party backend already allocated this before delivery.
  const externalBody = { order: { salesOrder: "SO1005", purchaseOrder: "PO-EXTERNAL", externalId: "test-external" } };
  const external = await request("/api/external/sales-orders", externalBody, true);
  assert.equal(external.status, 201);
  const externalData = await external.json();
  assert.equal(externalData.data.orderNumber, "SO1005");
  assert.equal(externalData.data.salesOrder, "PO-EXTERNAL");
  assert.equal(last, 1005, "Incoming number must not be incremented");

  const repeat = await request("/api/external/sales-orders", externalBody, true);
  assert.equal((await repeat.json()).action, "updated");
  assert.equal(records.length, 2);
  records[1].status = "converted";
  const convertedRepeat = await request("/api/external/sales-orders", externalBody, true);
  assert.equal((await convertedRepeat.json()).action, "unchanged");
  assert.equal(records.length, 2);

  const changed = await request("/api/external/sales-orders", {
    order: { salesOrder: "SO1006", externalId: "test-external" },
  }, true);
  assert.equal(changed.status, 409);
  const collision = await request("/api/external/sales-orders", {
    order: { salesOrder: "SO1005", externalId: "other-external" },
  }, true);
  assert.equal(collision.status, 409);
  assert.equal(records.length, 2);

  upstreamDown = true;
  const unavailable = await request("/api/sales-orders", { order: {}, lineItems: [] });
  assert.equal(unavailable.status, 503);
  assert.equal(records.length, 2);
  upstreamDown = false;

  postDown = true;
  const pending = await request("/api/sales-orders", { order: {}, lineItems: [] });
  assert.equal(pending.status, 201);
  const pendingData = await pending.json();
  assert.equal(pendingData.seriesSync.success, false);
  assert.equal(records.length, 3);
  postDown = false;
  const retry = await request(`/api/sales-orders/${pendingData.id}/sync-series`, {});
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).success, true);
  assert.equal(records.length, 3);
  assert.equal(last, 1006);
});
