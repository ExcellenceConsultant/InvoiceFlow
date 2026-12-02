---
name: Shared sales-order series
description: Meaning of the shared SO series and its distinction from customer PO references.
---

Use the KitchenXpress shared SO series for the displayed sales-order number, not for the customer purchase-order reference. Incoming third-party orders supply their already allocated SO number in `salesOrder`; do not increment that number again.

**Why:** The user explicitly selected displayed SO numbering for this integration. They said the third-party backend increments and stores the shared counter before sending its order.

**How to apply:** Preserve existing order numbers. Keep customer PO references separate from incoming `salesOrder` values. Do not use forced counter resets or fall back to an independent local sequence when the shared service is unavailable. The supplied GET-next / POST-latest contract does not guarantee atomic allocation across apps; do not claim otherwise.
