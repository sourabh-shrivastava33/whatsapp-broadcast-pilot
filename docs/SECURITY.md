# Security

## Controls in place
- **Tenant isolation:** fail-closed tenant-scoped Prisma client; workspace from verified membership only; tests
  cover cross-tenant read/write/list/delete, spoofed workspace header, socket rooms, webhooks and workers.
- **Auth:** bcrypt (cost 12), JWT HS256 with issuer/audience and token version; login/register/reset rate limited
  per IP+email; reset tokens single-use, 30 minutes, stored hashed; same response for unknown emails.
- **CSRF:** cookie-authenticated writes require a custom header.
- **Webhooks:** Meta `X-Hub-Signature-256` HMAC over the raw body with constant-time compare; requests rejected
  when META_APP_SECRET is missing. Razorpay signature verified; events idempotent. Lead-source webhooks use
  per-connection random keys stored as SHA-256 hashes.
- **Secrets at rest:** integration tokens encrypted with AES-256-GCM (`ENCRYPTION_KEY`).
- **Files:** uploads checked by file signature, stored under random tenant-prefixed keys. The old local
  `/api/media/:filename` path traversal was removed; the media proxy only fetches Meta hosts.
- **Errors and logs:** 5xx responses are generic; logs redact tokens, passwords and phone/email fields; health
  endpoint returns status only; no stack traces to clients.
- **Headers:** helmet, strict CORS allowlist, `x-powered-by` off, strict/case-sensitive routing.
- **AI:** PII scrubbed before sending; conversation passed as delimited data; JSON output validated; timeouts.
- **Public forms:** rate limited, honeypot field, consent required and stored with evidence.

## Known gaps (to fix before scale)
- WhatsApp `Account.accessToken` is still stored in plaintext and copied into Redis broadcast job payloads.
  Plan: encrypt with `encryptSecret` and load by id inside the worker.
- Session token also in localStorage (see DECISIONS #11).
- No automated dependency/vulnerability scanning in CI yet.
- Email verification is not required to use the app (only encouraged).

## Reporting
Report vulnerabilities privately to the repository owner. Do not open public issues for security bugs.

## Compliance note
Consent records, opt-out keywords, export and deletion support DPDP-minded practice. They do not by themselves
make a business compliant with the DPDP Act 2023 or WhatsApp policies; get legal review before launch.
