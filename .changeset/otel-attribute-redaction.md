---
"@iln/opentelemetry": patch
---

Apply full sensitive-data redaction (Stellar secret keys, Bearer tokens, and raw XDR payloads) to span attributes in `sanitizeAttributeValue` and `ILNInstrumentation.setSafeAttribute` when `redactSensitiveData` is enabled, including stringified non-string values and `customRedactor` outputs (#1695).
