# Shared sales-order numbering

InvoiceFlow uses `https://hoteltiptopplaza.in/KitchenXpress/v1/api/so-series`
server-side, without authentication as specified by the API owner.

## Orders created in InvoiceFlow

- The server reads the current shared series.
- The assigned number is greater than both the remote last number and existing
  local SO numbers, including legacy `SO-####` numbers across users.
- The saved number is published with `POST { "seriesNumber": "SO1005" }`.
- No request sends `force: true`. No existing orders are renumbered.
- If the initial lookup fails, creation returns HTTP 503 without saving an order.
- If publishing fails after saving, creation returns HTTP 201 and
  `seriesSync: { "success": false, "message": "..." }`. The order was saved:
  **do not create it again**. The UI offers a sync-only retry.

Authenticated users can read the upstream series through
`GET /api/sales-orders/series`. Retry publication for a saved order through
`POST /api/sales-orders/:id/sync-series`. A retry never creates another order.

## Orders delivered by the third-party app

The third-party backend has already allocated and stored its number. Send that
number in `order.salesOrder` (or `order.orderNumber` for compatibility):

```json
{
  "order": {
    "externalId": "third-party-order-id",
    "salesOrder": "SO1005",
    "purchaseOrder": "CUSTOMER-PO-123",
    "customerName": "Customer name"
  },
  "lineItems": []
}
```

Use InvoiceFlow's normal API-key authentication for
`POST /api/external/sales-orders`.

- `salesOrder` now maps to the **displayed SO number**, not the customer PO.
- `purchaseOrder` or `purchaseOrderNo` maps to the customer PO reference.
- If both `salesOrder` and `orderNumber` are supplied, they must agree.
- Incoming assigned numbers are not incremented again.
- A duplicate local SO number returns HTTP 409.
- Use the same `externalId` when retrying an existing order. Existing orders keep
  their number; converted orders are returned unchanged rather than recreated.
- Missing incoming numbers are allocated through the shared service.
- No existing customer PO values or historical SO numbers are migrated.

The existing overdue-customer checks and user/API authentication remain in place.

## Concurrency boundary

InvoiceFlow serializes new-order numbering within a running application instance.
However, GET-next followed by POST-latest is **not** an atomic reservation across
apps or multiple running instances. The upstream service must expose atomic
allocation/reservation (ideally with an idempotency key) to guarantee globally
unique numbering during simultaneous creation. A database uniqueness guard and
durable sync retry queue are additional hardening options, not guarantees provided
by this GET/POST contract.

## Verification

Run:

```sh
node --import tsx --test server/services/so-series.test.ts server/so-series.routes.test.ts
```

Tests mock outbound calls and database operations; they do not advance the live
series or create real orders.
