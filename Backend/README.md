# B.H.U.M.I. — Backend

Node.js + Express + PostgreSQL (Prisma 6) REST API for the Blockchain Hosted
Unified Mutation Infrastructure.

Governed by `project_docs/Rules.md`. Built phase by phase per
`project_docs/Backend_Roadmap.md`.

---

## Phase status

| Phase | Scope | Status |
|---|---|---|
| 0 | Boilerplate, health check, Prisma base (`Role`, `User`) | ✅ |
| 1 | Auth, RBAC, Google Sign-In, Forgot/Reset Password | ✅ |
| 2 | AES-256-GCM + SHA-256 + IPFS (Pinata) | ✅ |
| 3 | Citizen properties, appointments, document upload | ✅ |
| 4 | Registrar verification, e-KYC, Khasra subdivision | ✅ |
| 5 | Royalty payment + `paymentHash` | ✅ |
| 6 | Final preview, Gov gas relayer, blockchain anchoring, public verify | ✅ |
| 7 | HQ dashboard, analytics, audit, registrar management | ✅ |

---

## Quick start

```bash
cp .env.example .env          # fill DATABASE_URL, JWT_SECRET, CID_ENCRYPTION_KEY
npm install
npx prisma generate           # engines download from binaries.prisma.sh
npx prisma migrate dev --name phase0_core_boilerplate   # DB Lead only (Rules §6.3)
npm run dev
```

Health check: `GET http://localhost:5000/api/health`

### Generate the AES key

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Testing

```bash
npm test          # unit suites (75 assertions, no database needed)
npm run test:all  # unit + integration (96 assertions)
```

Tests use Node's built-in `node:test` runner — no Jest, Vitest or Supertest, so
no new dependencies and nothing that could drift from the locked stack.
`tests/helpers/env.js` substitutes `src/config/db.js` with an in-memory Prisma
double, so the whole suite runs without PostgreSQL or a generated client.

| Suite | Covers |
|---|---|
| `tests/unit/crypto.test.js` | AES-256-GCM round-trip, tamper rejection, SHA-256 byte-exactness, D-004 |
| `tests/unit/khasra.test.js` | Subdivision sequence, nesting, area math, gap-safety |
| `tests/unit/jwt.test.js` | Issue/verify, tamper, expiry, `alg:none` rejection |
| `tests/unit/payment.test.js` | 7.5% royalty, `paymentHash` determinism, failure paths |
| `tests/unit/rbac.test.js` | `protect` + `authorizeRoles`, role escalation blocked |
| `tests/integration/api.test.js` | Real HTTP: health, 404, CORS, error shape, RBAC matrix, validation |

Mapped to `Architecture.md` §40 (Testing Architecture): unit, failure, and
API boundary tests. Smart-contract tests remain outstanding — see
`contracts/README.md`.

---

## API surface

### Public
| Method | Path |
|---|---|
| GET | `/api/health` |
| POST | `/api/auth/signup` |
| POST | `/api/auth/login` |
| POST | `/api/auth/google` (CITIZEN only) |
| POST | `/api/auth/forgot-password` |
| POST | `/api/auth/reset-password` |
| GET | `/api/verify/:khasraNumber` |

### CITIZEN
| Method | Path |
|---|---|
| GET | `/api/auth/me` |
| POST | `/api/citizen/appointments` |
| POST | `/api/citizen/appointments/:id/documents` |
| GET | `/api/citizen/appointments` |
| GET | `/api/citizen/appointments/:id` |
| GET | `/api/citizen/properties` |
| POST | `/api/payments/create-order` |
| POST | `/api/payments/verify` |
| GET | `/api/payments/:appointmentId` |

### REGISTRAR
| Method | Path |
|---|---|
| GET | `/api/registrar/appointments` |
| GET | `/api/registrar/appointments/:id/documents` |
| PATCH | `/api/registrar/appointments/:id/verify-identity` |
| POST | `/api/registrar/appointments/:id/initiate-transfer` |
| POST | `/api/registrar/appointments/:id/generate-khasra` |
| GET | `/api/registrar/appointments/:id/final-preview` |
| POST | `/api/registrar/appointments/:id/finalize` |
| POST | `/api/registrar/appointments/:id/reject` |

### HQ
| Method | Path |
|---|---|
| GET | `/api/hq/stats` |
| GET/POST | `/api/hq/registrars` |
| PATCH | `/api/hq/registrars/:id/status` |
| GET | `/api/hq/audit-logs` |
| GET | `/api/hq/sync-failures` |

---

## Business state machine

Strictly ordered — a skipped stage returns `409`:

```
PENDING → OFFLINE_VERIFIED → DOCS_VERIFIED → TRANSFER_INITIATED
        → KHASRA_GENERATED → PAYMENT_PENDING → PAID → COMPLETED
```

Any non-terminal stage may go to `REJECTED` (remarks mandatory).

Blockchain state is tracked **separately** in `BlockchainRecord.status`
(`DECISIONS.md` D-002):

```
SUBMITTED → PENDING → CONFIRMED → SYNCED
                   ↘ FAILED
                              ↘ SYNC_FAILED → reconcile → SYNCED
```

---

## Security invariants

- RBAC enforced server-side on every protected route (`protect` + `authorizeRoles`).
- Roles are never read from the request body.
- Google Sign-In is CITIZEN-only; officials get `403`.
- REGISTRAR accounts are provisioned by HQ only.
- CIDs are AES-256-GCM encrypted before reaching PostgreSQL — never stored in plaintext.
- `docHash` = SHA-256 of the exact raw file bytes, and is anchored on-chain.
- **No SHA-256 is ever applied to a CID** (`DECISIONS.md` D-004).
- All secrets are backend-only; nothing appears in `VITE_*` or the browser.
- Citizens never need MetaMask, crypto, or gas — the Government relayer pays.

---

## Locked versions

`prisma` / `@prisma/client` are pinned to **6.19.3**. `prisma@latest` currently
resolves to an 8.x release candidate, which `Rules.md` §4/§6.1 forbids.

| Package | Version |
|---|---|
| express | 4.21.2 |
| @prisma/client / prisma | 6.19.3 |
| bcryptjs | 2.4.3 |
| jsonwebtoken | 9.0.2 |
| google-auth-library | 9.15.0 |
| nodemailer | 6.9.16 |
| multer | 2.0.2 |
| ethers | 6.13.4 |

---

## Forbidden

`prisma migrate reset` · `prisma db push --force-reset` · `prisma@latest` ·
manual Neon SQL edits · `git push --force` · `git reset --hard`.
