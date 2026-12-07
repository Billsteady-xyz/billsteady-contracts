# Security

The `BillPaymentRouter` is non-custodial by architecture, not policy. This
file describes the contract's security model and how to report a problem.

## Security model

- **No custody, ever.** The contract holds no balance at any point before or
  after a call. `pay()` moves a payer's own XLM/USDC straight to a biller's
  registered settlement address in one atomic transfer.
- **The payer's own signature is required.** `pay()` calls
  `payer.require_auth()` and the network enforces it. No admin path can move
  a payer's funds, and no admin action can authorize a `pay()` on a payer's
  behalf.
- **Settlement addresses are admin-gated (2-of-3).** Changing a biller's
  settlement address requires `admin_threshold` distinct configured signers
  co-signing the same transaction. Blast radius is bounded: a compromised
  signer can misdirect *future* payments for one biller — never move
  already-paid funds.
- **Token allowlist.** `pay()` rejects any token not in `allowed_tokens`, so
  a payment in a worthless token can never be confirmed as a real payment.
- **Checked arithmetic, no zero or negative amounts.**
- **Non-upgradeable by design.** There is no upgrade path, so there is no
  upgrade to attack. A change means a fresh deploy with a new contract ID.

## Status (honest)

22/22 tests pass, and `pay` plus below-threshold rejection are proven on
Stellar testnet with real transactions, independently confirmed on Horizon.
The contract has **not** been externally audited and is **not** deployed to
mainnet. An external audit is required before any mainnet deployment — do
not treat "tested" as "audited".

## Reporting a vulnerability

Please report security issues privately, not in a public issue. Email the
maintainer directly (the address on the repo's profile); for now there is no
dedicated security inbox. Do not disclose a suspected vulnerability in an
issue or PR until it has been addressed.
