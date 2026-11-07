---
name: Price authority
description: Business rule for inventory prices and invoice rate overrides.
---

Only Super Admin can change Sales Price or Base Price in Inventory, or edit invoice prices. This includes admins: the admin role does not grant price-override authority.

**Why:** The user explicitly requested these restrictions.

**How to apply:** Enforce the rule in both the UI and backend. Non-Super-Admin invoice creation should use existing inventory/customer-category prices and earned scheme rates, not user-entered overrides. Preserve saved historical invoice rates during unrelated edits rather than repricing them from the current catalog. Do not extend this restriction to sales-order editing or conversion permissions without a user request.
