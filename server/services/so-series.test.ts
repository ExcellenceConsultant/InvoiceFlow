import assert from "node:assert/strict";
import { test } from "node:test";
import { incomingPurchaseOrder, incomingSoNumber, normalizeSoNumber, SoSeriesError, SoSeriesService } from "./so-series";

function fixture(initial = 1000, local: string[] = []) {
  let last = initial;
  let getFails = false;
  let postFails = false;
  let getOverride: unknown;
  const calls: { method: string; body?: any }[] = [];
  const numbers = [...local];
  const request = (async (url: string, init: RequestInit) => {
    assert.equal(url, "https://series.example/api/v1/api/so-series");
    assert.ok(init.signal, "Every request must have a timeout");
    assert.equal((init.headers as Record<string, string>).Authorization, undefined);
    const method = init.method!;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, body });
    if ((method === "GET" && getFails) || (method === "POST" && postFails)) {
      throw new Error("Upstream offline");
    }
    if (method === "GET") {
      return Response.json(getOverride ?? {
        success: true,
        data: { prefix: "SO", lastNumber: last, nextNumber: last + 1, lastSeries: `SO${last}`, nextSeries: `SO${last + 1}` },
      });
    }
    assert.equal(body.force, undefined, "Never override the remote monotonic counter");
    const value = Number(normalizeSoNumber(body.seriesNumber).slice(2));
    if (value < last) return Response.json({ success: false }, { status: 400 });
    last = value;
    return Response.json({ success: true });
  }) as typeof fetch;
  const service = new SoSeriesService(async () => [...numbers], request, "https://series.example/api/");
  const persist = async (number: string) => {
    numbers.push(number);
    return { id: `order-${number}`, orderNumber: number };
  };
  return {
    service, calls, numbers, persist,
    get last() { return last; },
    setLast: (value: number) => { last = value; },
    failGet: (value: boolean) => { getFails = value; },
    failPost: (value: boolean) => { postFails = value; },
    overrideGet: (value: unknown) => { getOverride = value; },
  };
}

test("SO number formats normalize without accepting unrelated customer PO values", () => {
  for (const value of ["SO1005", "1005", 1005, "SO-01005", " so1005 "]) {
    assert.equal(normalizeSoNumber(value), "SO1005");
  }
  for (const value of [null, true, {}, "PO-1005", "", "-5", "SO0", "1.5", "9007199254740992"]) {
    assert.throws(() => normalizeSoNumber(value), SoSeriesError);
  }
});

test("incoming salesOrder sets the displayed SO number; PO has its own field", () => {
  const order = { salesOrder: "SO1005", purchaseOrder: "CUSTOMER-PO-88" };
  assert.equal(incomingSoNumber(order), "SO1005");
  assert.equal(incomingPurchaseOrder(order), "CUSTOMER-PO-88");
  assert.equal(incomingPurchaseOrder({ salesOrder: "SO1005" }), undefined);
  assert.equal(incomingSoNumber({ orderNumber: "SO1005" }), "SO1005");
  assert.equal(incomingSoNumber({}), undefined);
  assert.throws(() => incomingSoNumber({ salesOrder: "SO1005", orderNumber: "SO1006" }));
});

test("manual creation GETs the shared next number, saves, then POSTs that number", async () => {
  const f = fixture();
  const result = await f.service.create(async (number) => {
    assert.equal(f.calls.filter((call) => call.method === "POST").length, 0);
    return f.persist(number);
  });
  assert.equal(result.order.orderNumber, "SO1001");
  assert.equal(result.seriesSync.success, true);
  assert.equal(f.last, 1001);
  assert.deepEqual(f.calls.find((call) => call.method === "POST")?.body, { seriesNumber: "SO1001" });
});

test("allocation stays ahead of the highest legacy number across all users", async () => {
  const f = fixture(1000, ["SO-0999", "SO-2041", "old-reference"]);
  const result = await f.service.create(f.persist);
  assert.equal(result.order.orderNumber, "SO2042");
  assert.equal(f.last, 2042);
});

test("incoming third-party number is retained without allocating or incrementing again", async () => {
  const f = fixture(1010);
  const result = await f.service.create(f.persist, "SO1005");
  assert.equal(result.order.orderNumber, "SO1005");
  assert.equal(f.last, 1010);
  assert.equal(f.calls.filter((call) => call.method === "POST").length, 0);
});

test("unpublished supplied numbers are synced forwards but never forced backwards", async () => {
  const f = fixture();
  await f.service.create(f.persist, "SO1005");
  assert.equal(f.last, 1005);
  assert.deepEqual(f.calls.find((call) => call.method === "POST")?.body, { seriesNumber: "SO1005" });
});

test("local duplicate numbers, including legacy formatting, are rejected before saving", async () => {
  const f = fixture(1010, ["SO-1005"]);
  let saved = false;
  await assert.rejects(f.service.create(async () => { saved = true; }, "SO1005"),
    (error: unknown) => error instanceof SoSeriesError && error.status === 409);
  assert.equal(saved, false);
  assert.equal(f.calls.length, 0);
});

test("concurrent creations in one app instance receive consecutive different numbers", async () => {
  const f = fixture();
  const results = await Promise.all(Array.from({ length: 5 }, () => f.service.create(f.persist)));
  assert.deepEqual(results.map((result) => result.order.orderNumber),
    ["SO1001", "SO1002", "SO1003", "SO1004", "SO1005"]);
  assert.equal(f.last, 1005);
});

test("unavailable GET fails closed without saving or using a local fallback", async () => {
  const f = fixture();
  f.failGet(true);
  await assert.rejects(f.service.create(f.persist), SoSeriesError);
  assert.deepEqual(f.numbers, []);
  f.failGet(false);
  assert.equal((await f.service.create(f.persist)).order.orderNumber, "SO1001");
});

test("invalid or failed upstream responses cannot allocate order numbers", async () => {
  for (const response of [
    { success: false },
    { success: true, data: { prefix: "SO", lastNumber: 1000, nextNumber: 1002, nextSeries: "SO1001" } },
    { success: true, data: { prefix: "SO", lastNumber: 1000, nextNumber: 1001, nextSeries: "garbage" } },
  ]) {
    const f = fixture();
    f.overrideGet(response);
    await assert.rejects(f.service.create(f.persist),
      (error: unknown) => error instanceof SoSeriesError && error.status === 503);
    assert.deepEqual(f.numbers, []);
  }
});

test("failed POST returns a saved-order warning, and sync retry does not create another order", async () => {
  const f = fixture();
  f.failPost(true);
  const result = await f.service.create(f.persist);
  assert.equal(result.order.orderNumber, "SO1001");
  assert.equal(result.seriesSync.success, false);
  assert.match(result.seriesSync.message!, /was saved/);
  assert.deepEqual(f.numbers, ["SO1001"]);
  f.failPost(false);
  assert.equal((await f.service.sync(result.order.orderNumber)).success, true);
  assert.deepEqual(f.numbers, ["SO1001"]);
  assert.equal(f.last, 1001);
});

test("a subsequent creation repairs an earlier failed publication without reusing its number", async () => {
  const f = fixture();
  f.failPost(true);
  await f.service.create(f.persist);
  f.failPost(false);
  const result = await f.service.create(f.persist);
  assert.equal(result.order.orderNumber, "SO1002");
  assert.equal(f.last, 1002);
});

test("database failure does not publish an unused number or block future requests", async () => {
  const f = fixture();
  await assert.rejects(f.service.create(async () => { throw new Error("Database offline"); }));
  assert.equal(f.calls.filter((call) => call.method === "POST").length, 0);
  assert.equal((await f.service.create(f.persist)).order.orderNumber, "SO1001");
});

test("sync succeeds if another app has advanced beyond this order during publication", async () => {
  const f = fixture();
  f.setLast(2000);
  assert.equal((await f.service.sync("SO1001")).success, true);
  assert.equal(f.last, 2000);
  assert.equal(f.calls.filter((call) => call.method === "POST").length, 0);
});
