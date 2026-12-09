# BillPaymentRouter

A thin, non-upgradeable, non-custodial Soroban contract: one function that
moves a payer's own XLM/USDC straight to a registered settlement address
for a specific Nigerian biller, in a single atomic transfer. The contract
never holds a balance at any point before or after the call.

Supersedes [`jar/`](../jar) — see that contract's README for why. `jar/`
was built for a "save over time, then pay from what you saved" product;
BillSteady pivoted to a pay-now flow (connect an existing Stellar wallet,
pay a bill directly), so a contract that holds user funds between deposit
and payout is no longer the right shape. This keeps the one part of `jar/`
still worth keeping — an on-chain allowlist of payment destinations, so a
compromised or malicious frontend can't quietly redirect a signed payment
to the wrong address, the single most common way crypto apps actually get
users robbed.

## Interface

```
__constructor(admin_signers: Vec<Address>, admin_threshold: u32, allowed_tokens: Vec<Address>)
set_settlement_address(signers: Vec<Address>, biller_id: Symbol, address: Address)
    // at least admin_threshold DISTINCT addresses from admin_signers must
    // each require_auth() in this one transaction (not a multi-transaction
    // propose/approve flow - see "Trust boundary" below for why)
get_admin_config() -> (Vec<Address>, u32)                       // read-only
get_allowed_tokens() -> Vec<Address>                            // read-only
get_settlement_address(biller_id: Symbol) -> Address            // read-only
extend_ttl(biller_id: Symbol) -> ()                             // permissionless TTL bump
pay(payer: Address, token: Address, amount: i128, biller_id: Symbol, order_ref: BytesN<32>)
    // payer.require_auth(); token must be in allowed_tokens; transfers token
    // from payer straight to the registered settlement address in one call;
    // rejects amount <= 0, a disallowed token and an unknown biller_id with
    // typed errors (InvalidAmount, TokenNotAllowed, UnknownBiller). Entirely
    // unaffected by the admin-signer-threshold mechanism above.
```

Events:
- `BillPaid { payer: Address, biller_id: Symbol, order_ref: BytesN<32>, amount: i128, token: Address }`
  — topics are `("bill_paid", payer, biller_id)` (the event name topic is the
  lowercase `#[contractevent]` value, not the PascalCase struct name),
  data is a field-name-keyed map `{ order_ref, amount, token }`. `token` is
  the asset that actually moved — `billsteady-backend` checks it against the
  order's expected asset, so an amount in a worthless token can never confirm
  a payment.
- `SettlementAddressChanged { biller_id: Symbol, address: Address }`
  — emitted on every settlement-address change, so the backend can audit and
  alert on the most security-sensitive state change in the contract.

`billsteady-backend` indexes this event and must never call VTpass to pay a
biller until it's seen — that's what keeps "non-custodial" true in
practice, not just in copy.

## Trust boundary (read this before building on it)

**Updated**: a configurable N-of-M signer set now controls the
`biller_id -> settlement_address` map (`admin_signers` / `admin_threshold`
at `__constructor`; deployed as 2-of-3). A single compromised signer key
can no longer redirect *future* payments for a biller alone — it takes
`admin_threshold` distinct configured signers co-signing the *same*
transaction. The bound is otherwise unchanged from the original single-key
design: this can only misdirect *future* `pay` calls for a biller, never
move funds already paid out, and never authorize a `pay` call on a payer's
behalf — `payer.require_auth()` on `pay` is enforced by the network
itself, independent of this mechanism entirely.

**Why a single-transaction multisig, not jar's multi-transaction
propose/approve/48h-timelock pattern**: jar's upgrade gate needed a
timelock because upgrading changes contract *code* — an irreversible,
unbounded change that benefits from a real-world window for someone to
notice and react before it takes effect. `set_settlement_address` changes
one *data mapping* with an already-bounded blast radius (misdirect, never
steal, never touch payer auth). A timelock without any complementary
"someone can react" capability (this contract has no `set_paused`, unlike
jar) mostly just delays the same outcome rather than preventing it, while
a multi-transaction flow adds real complexity (replay/staleness handling,
state tracked between calls) that a single-transaction multisig avoids
entirely: every signer's authorization is checked fresh, in the same
atomic call, with no window where a stale partial approval lingers.
Revisit together with a pause mechanism if settlement-address change
volume or stakes grow enough to justify the added complexity.

Same trust-boundary *class* as the archived jar contract's `set_payees`
(see that repo's issue #5) — the mitigation path named there (a signer
threshold) is exactly what this is.

## What was verified

- `cargo test --manifest-path router/Cargo.toml`: **22/22 passing** (was
  18 before the audit hardening, 11 before the signer-threshold change),
  including every case that matters for a fund-moving, admin-gated contract:
  - `pay_cannot_be_called_without_the_real_payers_own_auth` / `pay_requires_the_named_payers_own_auth`
    — an attacker cannot be authorized to move someone else's funds.
  - `set_settlement_address_succeeds_with_exactly_threshold_signers` /
    `..._rejects_below_threshold_signers` / `..._a_duplicate_signer_in_the_list_does_not_count_twice` /
    `..._rejects_a_non_configured_signer` / `..._requires_each_counted_signers_own_auth`
    — the full threshold mechanism, including that a caller can't pad a
    short list with a duplicate or an outsider address to fake quorum.
  - `constructor_rejects_threshold_of_zero` / `..._rejects_threshold_greater_than_signer_count`.
  These exercise soroban-sdk's own authorization framework directly (via
  `env.auths()` assertions and deliberately-unmocked auth scenarios), the
  same checking logic the real network runs — not just application-level
  assertions layered on top of it.
- `stellar contract build`: compiles clean, **9,418 bytes** optimized wasm,
  7 exported functions (added `get_allowed_tokens`, `extend_ttl` and the
  `SettlementAddressChanged` event on top of the signer-set machinery).
- **Real testnet proof, with real precision about what kind of proof each
  piece is**:
  - Router contract (2-of-3 admin threshold + XLM/USDC token allowlist):
    `CCTMNS55XRTO54S4FBQ3Y2MBYNONKJ3DFUYZDFEGTABEBPBYZFWSPZOA` — deploy tx
    [`2a18c3a8...5055d4`](https://stellar.expert/explorer/testnet/tx/2a18c3a87767f70b10b2d0b92eb21e3d351468a7bdf9fc312fe4e75ee75055d4),
    deployed 2026-12-03. **This is the post-audit deploy** — it supersedes
    the earlier 2-of-3 `CDYSRZEQ5SN75PUWOTZ23P5CUNWCXAEJM74IMJTEIA47VFLIURJ2SPGM`
    (which itself superseded the single-admin
    `CA5VHLWTG7UXT6MKYWRMAVXSQ3J4SQFBG2RQVBYUKBAPHUTO7XEPQMOA`). The contract is
    explicitly non-upgradeable, so every change means a fresh deploy with a
    new contract ID, never an upgrade. The older deployments still exist on
    testnet and still behave exactly as their sections of this README
    describe — they just aren't the current one to build against.
  - **Below-threshold rejection, proven against the real deployed
    contract**: a `set_settlement_address` call naming only 1 of the 3
    configured signers was rejected during RPC simulation with
    `HostError: Error(Contract, #6)` — `Error::ThresholdNotMet`, the real
    contract's real error code, not a guess. A follow-up
    `get_settlement_address` call confirmed nothing had been written
    (`Error(Contract, #3)`, `UnknownBiller`). Precision note: this is a
    **simulation-level** rejection (RPC ran the actual contract bytecode
    and returned the real error before any transaction was ever
    submitted to the network) — real and reproducible, but there's no
    separate Horizon-queryable transaction hash for it the way a
    submitted-and-failed transaction would have, since it was never
    submitted.
  - **Threshold success (2-of-3 signers), proven on live testnet
    against the current deployment (2026-12-09)**. Stellar CLI 27.1.0
    cannot submit a call needing Soroban auth entries from several distinct
    addresses (`--sign-with-key` fails with `Missing signing key`, and
    `tx sign` only signs the outer envelope, giving `TxMalformed`).
    `scripts/testnet-quorum-register.ts` (Deno + stellar-sdk) signs each
    signer's `SorobanAuthorizationEntry` with `authorizeEntry` instead.
    Signers `GB66…M4MV` and `GAKR…HHNQ` (2 of the 3 returned by
    `get_admin_config`) registered all five seeded billers to the testnet
    settlement account `GASRN3W3TWL66HIPMRTOCVLZPKNBK5PVAHGKFYYAM25IJBH2YGRXHTCV`.
    The fee source (`GDOO…YXYK`) is not a signer. Each change was read back
    with `get_settlement_address`:
    `ikeja_electric` [`7702bc07…`](https://stellar.expert/explorer/testnet/tx/7702bc071b169de5aa33607680c19324f3d597a6e6f893f5899158670937e29e),
    `mtn` [`ed16e327…`](https://stellar.expert/explorer/testnet/tx/ed16e3275a65a26e610851d7893df61ca7a00471f332e5612eeef19f290266a8),
    `mtn_data` [`2ab8668f…`](https://stellar.expert/explorer/testnet/tx/2ab8668f60ab3d4925647289d2db0b7631e5e4cb9ce5d3b933ade19d8f19961f),
    `dstv` [`a99b1d00…`](https://stellar.expert/explorer/testnet/tx/a99b1d00c9f0c49f39cb7c6ed9abd84800eb5a714a0080aa9f77e0cb6fe5aabe),
    `waec` [`06310fa3…`](https://stellar.expert/explorer/testnet/tx/06310fa396f005b796937ea79dff65d8948201ac62a3bb8bca56e23c12a596bf).
  - **`pay()` on the current deployment (2026-12-09)**: 1 XLM (10,000,000
    stroops, native SAC) for `ikeja_electric`, tx
    [`7160726e…`](https://stellar.expert/explorer/testnet/tx/7160726ea022f6dfb3125f08516e7480097d717205551682354217e64b5fa2a3),
    order_ref `55fa3676…add104c`. billsteady-backend's real verifier
    (`createOnchainVerifier` in `_shared/stellar-rpc.ts`) was run against
    this tx. It returned the expected payer, biller, amount and token, and
    rejected the same tx when given a different order_ref
    (`order_ref_not_found`). Not yet proven on this deployment: a USDC
    `pay()`, which needs testnet USDC from Circle's faucet.
  - Earlier deployment `CDYSRZ…`, kept for the record: `pay()` confirmed
    working on that deployment,
    independently of the threshold proof above: `pay` tx (10 TESTUSDC)
    submitted successfully against the fresh 2-of-3 router contract after
    the quorum-signed `set_settlement_address` command above was issued
    (even though that specific command's on-chain success wasn't
    independently confirmable per the CLI limitation, the biller's
    settlement address was in fact registered by it, since the
    subsequent `pay` resolved it correctly and moved real funds) —
    balances read back after matched the expected amounts.

## What was not verified

- **No external audit.** Same standard as `jar/` — required before any
  mainnet deploy, has not started.
- **No static analysis or fuzz testing run on this contract specifically**
  (see `jar/`'s README and issues #2/#3 for what that process looked like
  there and what it's worth doing here too before an audit).
- Built and tested against Stellar CLI 27.1.0 / soroban-sdk 27 — re-check
  against the PRD's originally-stated 28.1.0 before any real deploy, same
  caveat as `jar/`. The multi-party-auth CLI limitation above is
  worked around with stellar-sdk, not fixed.
