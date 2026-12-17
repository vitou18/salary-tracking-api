# Runtime measurements (PLAN phase 0.3)

Two of the risks in PLAN section 12 could only be settled by running code on the
Workers runtime. Both were measured with `GET /diagnostics/pbkdf2` and
`POST /diagnostics/test-email`, which
[`src/modules/diagnostics`](../../src/modules/diagnostics) serves and which
refuse to answer anywhere but `wrangler dev`.

Measured 2026-12-17 on local `workerd` (wrangler 4.172.0, Windows 11, Node
22.17). Cloudflare's edge hardware is not this machine, so re-run these against
staging before settling production values — the shape of the numbers is what
matters, not the exact milliseconds.

---

## 1. PBKDF2-SHA256 cost

`GET /api/v1/diagnostics/pbkdf2?iterations=<n>&samples=7`, median of 7 runs.

| Iterations | Hash (ms) | Verify (ms) | Sign-in, hash + verify (ms) | Fits 10 ms?                  |
| ---------- | --------- | ----------- | --------------------------- | ---------------------------- |
| 25,000     | 8         | 9           | 17                          | only just — 14 ms worst case |
| 50,000     | 16        | 17          | 33                          | no                           |
| 100,000    | 34        | 33          | 67                          | no                           |
| 200,000    | 66        | 65          | 131                         | no                           |
| 600,000    | 196       | 201         | 397                         | no                           |

Cost is linear, about **3.3 ms of CPU per 10,000 iterations**.

### What this means

**There is no iteration count that is both secure and fits the Workers free
plan.** The free plan allows 10 ms of CPU per invocation. OWASP's current
guidance for PBKDF2-SHA256 is 600,000 iterations, which costs ~200 ms. Even
25,000 — far below any current recommendation — leaves no headroom, and a single
slow sample (14 ms) would already exceed the limit and fail the sign-in.

So this is a decision, not a tuning exercise:

| Option                                     | Iterations | Consequence                                                                                                                 |
| ------------------------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Workers paid plan** ($5/month, 30 s CPU) | 600,000    | Current best practice. Sign-in costs ~0.4 s of CPU, nowhere near the limit. **Recommended.**                                |
| Workers free plan                          | ~20,000    | Works, but the hashes are weak by today's standards. Only sensible with a pepper (below), and even then the margin is thin. |

`wrangler.toml` currently sets `PBKDF2_ITERATIONS = "600000"` for staging and
production, and `100000` locally so development stays quick. The count is stored
inside each hash, so it can be changed later without locking anyone out —
`needsRehash` in [`src/lib/password.ts`](../../src/lib/password.ts) upgrades a
hash on the next successful sign-in.

### If the free plan has to be used

Add a **pepper**: HMAC-SHA256 the password with a secret held only in Worker
secrets before running PBKDF2. A stolen database is then useless on its own,
because the attacker also needs the pepper, which never touches Postgres. One
HMAC costs microseconds. That does not make 20,000 iterations good, but it
removes the worst consequence of it.

This is not implemented. It changes the stored hash format, so it belongs with
the auth service in M2 — decide the plan question first.

## 2. Nodemailer over SMTP from the Worker

`POST /api/v1/diagnostics/test-email` with `SMTP_HOST=127.0.0.1`, `SMTP_PORT=465`:

```json
{
  "data": {
    "sent": false,
    "reason": "Error: connect ECONNREFUSED 127.0.0.1:465",
    "durationMs": 2074
  }
}
```

`ECONNREFUSED` is the answer we wanted. Nodemailer created a socket and made a
real TCP connection attempt; nothing was listening on that port. The failure is
at the network layer, not "this API does not exist on Workers", so
`nodejs_compat` gives Nodemailer the sockets it needs and **the `mail_outbox`
fallback in PLAN section 12 is not required**.

Still to confirm on staging, against the real mail server:

- [ ] A message actually arrives (port 465, implicit TLS, auth accepted)
- [ ] Cloudflare allows the outbound connection. Port 25 is blocked on Workers;
      465 and 587 are not, but confirm it rather than assume it.
- [ ] SPF, DKIM and DMARC all pass — see
      [infrastructure.md](infrastructure.md) section 6.

When SMTP is not configured at all, `sendMail` logs the message and reports
`smtp-not-configured` instead of throwing. That keeps local development working
without a mail server, and lets `/auth/forgot-password` answer identically
whether or not the address exists.

---

## Re-running these

```bash
pnpm dev
curl "http://localhost:8787/api/v1/diagnostics/pbkdf2?iterations=600000&samples=7"
curl -X POST http://localhost:8787/api/v1/diagnostics/test-email \
  -H 'Content-Type: application/json' -d '{"to":"you@example.com"}'
```

Both return 403 outside development.
