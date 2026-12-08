# Contributing to billsteady-contracts

This repo is the Soroban contracts (`router/` is active, `jar/` is archived). It's one of four BillSteady repos: [`billsteady-web`](https://github.com/Billsteady-xyz/billsteady-web), [`billsteady-backend`](https://github.com/Billsteady-xyz/billsteady-backend), [`billsteady-landing`](https://github.com/Billsteady-xyz/billsteady-landing). BillSteady is a non-custodial bill-pay app for Nigeria on Stellar. Users pay electricity, airtime, data and cable bills in XLM or USDC from their own wallet, and we never hold funds or keys.

## Finding and claiming work

1. Pick an open issue. Each one states the problem, evidence, scope, "done when" checks and what's out of scope. Issues labelled `good first issue` don't need knowledge of the whole system. The `size: trivial`, `size: medium` and `size: high` labels give the rough effort.
2. Comment on the issue to claim it, with a sentence on how you plan to do it. The maintainer assigns it to you. Please hold one claimed issue at a time.
3. If an assigned issue has no PR or progress update for 7 days, it may be unassigned so someone else can pick it up.
4. For anything not covered by an issue, open an issue first. PRs without an agreed issue may be closed.

The maintainer aims to reply to new issues, claims and PRs within 2 working days.

## Making a change

You need Rust stable (plus the Stellar CLI only for testnet deploys; see `router/README.md`). Before opening a PR, run the same checks CI runs:

```sh
cargo test --manifest-path router/Cargo.toml --locked
cargo fmt --manifest-path router/Cargo.toml --check                      # added to CI by #1
cargo clippy --manifest-path router/Cargo.toml --locked -- -D warnings   # added to CI by #1
```

PR rules:
- Keep each PR to one issue, and put `Closes #N` in the description.
- Add or update tests for the behaviour you change. A fix should come with a test that fails without it.
- Keep the diff focused: no drive-by refactors or reformatting outside the issue's scope.
- CI must be green before review.

## Project rules

- The router must never hold a balance: `pay()` moves funds from payer to settlement address in one call.
- Don't change the `BillPaid` event shape without a matching PR in `billsteady-backend` (its parser depends on it).
- Every new code path needs a test, including the failure and auth-rejection paths.
- `jar/` is archived. Don't send PRs for it unless an issue asks for one.

## Reporting a security problem

Don't open a public issue. Report it privately through GitHub: go to the **Security** tab of this repo, then **Report a vulnerability**. See [SECURITY.md](SECURITY.md) for the security model.

## License

By contributing, you agree that your contributions are licensed under this repo's [MIT License](LICENSE).
