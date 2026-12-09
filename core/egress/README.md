# Outbound egress policy

This package provides the A-045 policy store, owner-gated audit/switch API, and the guard that connector code must call immediately before an outbound operation. It makes no network requests itself.

## Contract

- A fresh policy file has no enabled targets. Missing host+trigger pairs are denied.
- Grants are exact host+trigger pairs. Subdomains and other triggers do not inherit a grant.
- A destination first seen by `runWithEgressPolicy` is persisted as disabled, so the owner can inspect it in the audit listing.
- Policy changes are written to the configured app data file with atomic replacement and mode `0600`.
- The API exposes `GET` and `PUT /api/egress/policy`; both require the host's authenticated owner check. GET returns `{ ok, hosts: [{ host, trigger, enabled, updatedAt }] }`. PUT accepts `{ host, trigger, enabled }`.

## Caesar integration points

1. Construct one `EgressPolicyStore` using a dedicated app data path, for example `egress-policy.json`, and call `load()` during startup.
2. Before each provider, bridge, telemetry, update-check, or other outbound call, wrap the actual I/O callback with `runWithEgressPolicy(store, urlOrHost, trigger, callback)`. The trigger should identify the operation (for example `connector:claude:chat`). Do not call the adapter/network operation before the wrapper succeeds.
3. Compose `createEgressPolicyApi(store, { authorize })` into the existing API fallback after its Host/Origin guards. Pass the application's real owner-authentication check; do not make the API publicly writable.
4. Bind the panel's host/trigger/switch table to GET and switch changes to PUT. Register known destinations at startup with `registerTarget(host, trigger)` so they are visible and off before the first attempted call.

The current connector adapters are intentionally not modified here. Until Caesar wires every outbound boundary through `runWithEgressPolicy`, the standalone package does not intercept calls made directly by those adapters.
