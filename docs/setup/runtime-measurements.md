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

`GET /api/v1/diagnostics/pbkdf2?iterations=<n>&samples=<n>`, median of 7 runs.

| Iterations | Hash (ms) | Verify (ms) | Sign-in, hash + verify (ms) | Fits 10 ms?                 |
| ---------- | --------- | ----------- | --------------------------- | --------------------------- |
| 15,000     | 5         | 5           | 10                          | yes, 10 ms worst case       |
| 20,000     | 7         | 7           | 14                          | yes, 7 ms worst case        |
| 25,000     | 8         | 9           | 17                          | only just, 14 ms worst case |
| 50,000     | 16        | 17          | 33                          | no                          |
| 100,000    | 34        | 33          | 67                          | no                          |
| 200,000    | 66        | 65          | 131                         | no                          |
| 600,000    | 196       | 201         | 397                         | no                          |

Cost is linear, about **3.3 ms of CPU per 10,000 iterations**. The pepper adds
one HMAC, which does not register.

A request does one of these, not both: registering hashes, signing in verifies.
The "sign-in" column is the sum only as an upper bound.

### The decision

**There is no iteration count that is both secure and fits the Workers free
plan.** The free plan allows 10 ms of CPU per invocation. OWASP's current
guidance for PBKDF2-SHA256 is 600,000 iterations, which costs ~200 ms. Even
25,000 — far below any current recommendation — had a 14 ms worst case, which
would fail a sign-in outright.

**Settled on 2026-12-17: stay on the free plan, 20,000 iterations, with a
pepper.** `PBKDF2_ITERATIONS = "20000"` in every environment.

20,000 iterations is weak on its own. What carries the security is
`PASSWORD_PEPPER`: a secret, held only in Worker secrets and never written to
Postgres, that is HMAC-SHA256'd into the password before PBKDF2 runs
([`src/lib/password.ts`](../../src/lib/password.ts)). A stolen database cannot
be attacked offline **at all** — not slowly, not quickly — because without the
pepper every candidate password produces the wrong input and no amount of
guessing helps. The iteration count only matters if the pepper leaks too, and a
pepper in Worker secrets does not leak with a database dump.

What this costs:

- The pepper is now a single point of failure. **Lose it and every password
  becomes unverifiable** — there is no recovery but a reset for every user. It
  belongs in whatever holds your other irreplaceable secrets, not only in
  Cloudflare.
- `loadEnv` refuses to start outside development without it, so it cannot be
  forgotten on a deploy.
- Rotation is supported: set `PASSWORD_PEPPER_PREVIOUS` to the old value and
  old hashes keep verifying while `needsRehash` rebuilds each one on its
  owner's next sign-in. Remove the previous value once nobody is left on it.

Were the paid plan ever taken ($5/month, 30 s CPU), raise
`PBKDF2_ITERATIONS` to 600,000 and keep the pepper. The count lives inside
each stored hash, so raising it needs no migration: `needsRehash` upgrades
each hash as its owner signs in.

### Still to check

- [ ] Re-measure on staging. These numbers are from local `workerd` on this
      machine, and the margin at 20,000 is ~3 ms. If the edge is slower, drop to
      15,000 — still fine, given the pepper — rather than risk sign-ins failing.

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
