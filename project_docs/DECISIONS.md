# B.H.U.M.I. — Architectural Decision Log

**Purpose:** Record *explicitly approved* resolutions to conflicts between the foundation documents.
Per `Rules.md` §3 and §11, a conflict between `PRD.md`, `Architecture.md` and `Backend_Roadmap.md` must
be escalated and resolved by a human — never silently resolved by an agent. Each decision below was
approved by the project owner on the date shown. **Do not reverse a decision here without a new entry.**

**Last updated:** 2026-11-29

---

## Decision index

| ID | Topic | Status |
|---|---|---|
| D-001 | Prisma schema authority (7 models vs 15 tables) | **Approved** |
| D-002 | Blockchain sync model (event listener vs atomic) | **Approved** |
| D-003 | Contract payload — `paymentHash` deliberately omitted | **Approved** |
| D-004 | SHA-256 of CID is NOT implemented | **Approved** |
| D-005 | Role model = 3 roles | **Approved** |
| D-006 | Document storage = IPFS/Pinata (not local disk) | **Approved** |
| D-007 | API layout = portal-based routes | **Approved** |
| D-008 | Phase 0 must be built (it does not exist in the repo) | Informational |
| D-009 | Branch constraint (Rules §10.1) | Informational |
| D-010 | Migration ownership (Rules §6.3) | Informational |

---

## D-001 — Prisma schema authority

**Conflict:** `project_docs/Architecture.md` (PDF) §8 lists 11 conceptual entities
(`User, GovernmentUser, Property, LandRecord, Application, Document, KYCVerification,
Payment, BlockchainTransaction, OwnershipHistory, AuditLog`). `project_docs/Backend_Roadmap.md`
defines **7 Prisma models** (`User, Document, Property, Appointment, VerificationLog, Payment,
BlockchainRecord`). A third, older design in the repository root (`Database_design.md`, 15 tables
including `applications`, `transfers`, `mutations`, `property_owners`, `blockchain_events`) is
superseded documentation that predates the backend roadmap.

**Decision (approved 2026-11-29):** **`Backend_Roadmap.md` is authoritative for Prisma.**
Models are created exactly as named in the roadmap, phase by phase. The root `Database_design.md`
is **not** a source of truth and must not be used to justify schema changes.

**Consequence:** The roadmap's models must still satisfy `Architecture.md` §8.1 uniqueness
constraints. Where a required constraint has no column in the roadmap (e.g. event idempotency),
an **additive** field or model is added under `Rules.md` §6.2 — see D-002.

---

## D-002 — Blockchain synchronization model

**Conflict:**
- `Architecture.md` §15: *"Blockchain confirmation and PostgreSQL synchronization are separate
  operations. They must not be implemented as one atomic transaction."* §17–19 require an event
  listener, `BLOCKCHAIN_FAILED` / `BLOCKCHAIN_SYNC_FAILED` / `BLOCKCHAIN_SYNCED` states, and
  reconciliation.
- `Rules.md` §8.3 and `Backend_Roadmap.md` Phase 6: *"Once the new block is mined and txHash is
  returned, PostgreSQL atomically saves the BlockchainRecord, transfers Property.ownerId ... and
  marks the appointment COMPLETED."*

**Decision (approved 2026-11-29):** Implement the **`Architecture.md` event-driven model.**
Phase 6 will:

```text
submit tx                      -> status PENDING
tx.wait()                      -> status BLOCKCHAIN_PENDING
receipt confirmed              -> status BLOCKCHAIN_CONFIRMED, BlockchainRecord persisted
contract event received        -> validated
idempotent projection update   -> Property ownership + appointment COMPLETED
                               -> status BLOCKCHAIN_SYNCED
failure at any point           -> BLOCKCHAIN_FAILED / BLOCKCHAIN_SYNC_FAILED
reconciliation job             -> replays un-synced confirmed records
```

**This is a recorded deviation from `Rules.md` §8.3.** `Rules.md` §8.3's stated intent —
*"never mark a mutation COMPLETED when a transaction is merely submitted"* — is fully honoured;
only the "single atomic write" mechanism is replaced.

**Additive schema required (permitted by `Rules.md` §6.2):**
- `BlockchainRecord.status` — a new enum covering the states above.
- `BlockchainEvent` model with `@@unique([txHash, logIndex])` for idempotency
  (`Architecture.md` §18).

Neither field/model exists in the roadmap text; both are additive and non-breaking.

---

## D-003 — Contract payload: `paymentHash` omitted

**Conflict:** `Architecture.md` §6.2 defines the on-chain struct as
`propertyId, currentOwner, documentHash, metadataHash, registeredAt, lastTransferAt, exists` —
**no `paymentHash`**. `Backend_Roadmap.md` Phase 6 and `Rules.md` §7 anchor
`khasraNumber`, `docHash` **and** `paymentHash`.

**Decision (approved 2026-11-29):** The `paymentHash` **is** computed (Phase 5) and **is stored
off-chain** in `Payment.paymentHash` and `BlockchainRecord.paymentHash`. It is **not** written into
the smart-contract struct, which follows `Architecture.md` §6.2 exactly.

**Rationale:** satisfies "submission ≠ confirmation" and audit traceability while keeping the
on-chain attack surface minimal (`Architecture.md` §33, §44.13). The diagram in
`project_docs/assets/backend-flow-diagram.png` shows a dashed link from the payment gateway to the
contract; per the owner's instruction that link is **not implemented as a contract field**.

---

## D-004 — SHA-256 of the CID is NOT implemented

**Owner instruction (2026-11-29):** *"you dont have to make a hash thing which is shown in the
second photo"*.

**Two hashes appear in the source diagrams.** They are not the same thing:

| Item | Source | Status |
|---|---|---|
| `docHash` = SHA-256 of the **raw file buffer** → anchored on-chain | Diagram ("sha 256 algorithm"), `Rules.md` §7.2, `Architecture.md` §20 | **IN SCOPE — implemented** |
| SHA-256 applied to the **IPFS CID** | Diagram box `sha256 CID`, and the dashed line to the contract's `doc-hash` field | **OUT OF SCOPE — not implemented** |

**Decision:** The document pipeline is exactly
`Multer memory → IPFS (Pinata) → AES-256-GCM encrypt CID → SHA-256(raw buffer) = docHash`.
The CID is protected by **AES-256-GCM only**. No SHA-256 is applied to the CID at any point.

**Caveat for the record:** `Rules.md` §7.2 does not mention hashing the CID, and its §4 forbidden
list already says *"Using SHA-256 to hide CIDs"* is forbidden. So this decision is consistent with
`Rules.md`. The only reader that conflicts is the hand-drawn diagram, which this decision
supersedes.

---

## D-005 — Role model = exactly 3 roles

**Decision:** `enum Role { CITIZEN, REGISTRAR, HQ }` — per `Rules.md` §5.
The older 5-role model (`CITIZEN, LOCAL_AUTHORITY, REGISTRAR, GOVERNMENT_HQ, ADMIN`) in the root
`Database_design.md` is superseded. No `ADMIN` role exists.

---

## D-006 — Document storage = IPFS via Pinata

**Conflict:** `Architecture.md` §5.4 says *"the MVP may use local/object storage"* and its §37 env
template lists `STORAGE_PATH` / `ENCRYPTION_KEY` instead of Pinata variables.

**Decision:** `Rules.md` §4 **locks** IPFS via Pinata. Environment variables are
`CID_ENCRYPTION_KEY`, `PINATA_JWT`, `PINATA_GATEWAY`. `STORAGE_PATH` is not used.

---

## D-007 — API layout = portal-based routes

**Conflict:** `Architecture.md` §28 proposes domain routes (`/api/applications`, `/api/kyc`,
`/api/mutations`, `/api/ownership` …); `Backend_Roadmap.md` defines portal routes
(`/api/auth`, `/api/citizen`, `/api/registrar`, `/api/payments`, `/api/verify`, `/api/hq`).

**Decision:** Implement the **roadmap's portal routes**. `Architecture.md` §28 is treated as a
conceptual domain map, not a literal route list.

---

## D-008 — Phase 0 does not exist and must be built

**Status:** Informational.

`Backend_Roadmap.md` labels Phase 0 "Completed Baseline" and lists `server.js`, `src/app.js`,
`src/config/db.js`, `prisma/schema.prisma` (base `Role` enum + `User` model), `.env`,
`.env.example`, `.gitignore`. **None of these files exist in this repository** — there is no
`Backend/` directory at all.

**Decision:** Phase 0 is to be implemented as the first coding phase, since every later phase
assumes it. It is additive and introduces no new architecture.

---

## D-009 — Branch constraint

**Status:** Informational — environment limitation, not a project decision.

`Rules.md` §10.1 requires a dedicated feature branch per phase (`feat/phase-1-auth`, …).
This working environment is bound to a single session branch,
`arena/dae55985-project-bhumi`, and cannot create or push other branches.

**Decision:** All work happens on `arena/dae55985-project-bhumi`. The substantive protection of
§10.1 — *never push directly to `main`* — is preserved. When merging, a PR is opened from this
branch rather than from a `feat/*` branch.

---

## D-010 — Migration ownership

**Status:** Informational.

`Rules.md` §6.3: only the Database Lead (Bhoomi) or Team Lead runs
`npx prisma migrate dev --name <phase_name>`.

**Decision:** This agent **authors** `prisma/schema.prisma` and the migration SQL, and **never**
runs `migrate dev`, `migrate reset`, or `db push`. Migration application is a human step.
`npx prisma generate` and `npx prisma validate` are permitted (they do not touch the database).

---

## Reference diagram

`project_docs/assets/backend-flow-diagram.png` is the owner-supplied data-flow diagram
(`image-1.png`). It is referenced for orientation only; where it conflicts with
`Rules.md` / `Backend_Roadmap.md`, those documents win.

---

## D-011 — Backend tests use Node's built-in runner

**Date:** 2026-11-29
**Status:** Accepted
**Supersedes:** nothing

### Context

`Architecture.md` §40 mandates a testing architecture (unit, smart-contract,
integration, failure tests). `Rules.md` §4 locks the technology stack and
forbids introducing unapproved libraries. It names no test framework, and the
banned list does not mention any.

### Decision

Backend tests use `node:test` + `node:assert/strict`, both built into Node 22.
No new dependency is added.

`tests/helpers/env.js` swaps `src/config/db.js` for an in-memory Prisma double
via a `Module._load` hook, so the suite runs without PostgreSQL and without
`prisma generate`. Production code is untouched; the swap only activates when a
file under `Backend/tests/**` is the entry point.

### Consequences

- `npm test` runs the unit suites; `npm run test:all` adds integration.
- Integration tests boot the real Express app, so routing, middleware,
  validation, error handling and hashing are exercised for real.
- If a test accidentally reaches the database, the stub rejects with code
  `STUB_DB_CALLED` rather than silently passing.
- Adding Jest/Vitest/Supertest later would require amending `Rules.md` §4.

### Rejected alternatives

- **Jest / Vitest / Supertest** — a new dependency against a locked stack, for
  no capability `node:test` lacks here.
- **A live PostgreSQL in CI** — not available; would make `npm test` unusable
  for anyone without a database.
