// Live-testnet proof of the 2-of-3 threshold *success* path, plus biller
// registration and one real pay(), against an already-deployed
// BillPaymentRouter.
//
// Why this exists: Stellar CLI 27.1.0 cannot submit a call that needs
// Soroban authorization entries from several distinct addresses (see
// router/README.md, "Threshold success ... NOT independently proven").
// This script signs each signer's SorobanAuthorizationEntry directly with
// stellar-sdk's authorizeEntry, which is what the CLI can't do.
//
// Usage (secrets come from the environment, never from argv or files, and
// are never printed):
//
//   SOURCE_SECRET=$(stellar keys secret <fee-payer>) \
//   SIGNER_A_SECRET=$(stellar keys secret <admin signer>) \
//   SIGNER_B_SECRET=$(stellar keys secret <another admin signer>) \
//   SETTLEMENT_ADDRESS=G... \
//   PAYER_SECRET=$(stellar keys secret <funded payer>)   # optional: runs pay()
//   deno run --allow-net --allow-env scripts/testnet-quorum-register.ts \
//     <ROUTER_CONTRACT_ID> <biller_id> [<biller_id> ...]
//
// Testnet only: the network passphrase and RPC URL are hard-coded so this
// can never sign a mainnet transaction by accident.
import {
  Address,
  authorizeEntry,
  BASE_FEE,
  Keypair,
  nativeToScVal,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "npm:@stellar/stellar-sdk@14";
import { Buffer } from "node:buffer";

const RPC_URL = "https://soroban-testnet.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const PAY_AMOUNT_STROOPS = 10_000_000n; // 1 XLM
const SYMBOL_RE = /^[A-Za-z0-9_]{1,32}$/;

const server = new rpc.Server(RPC_URL);

function env(name: string, required = true): string | undefined {
  const v = Deno.env.get(name);
  if (required && !v) throw new Error(`missing env var ${name}`);
  return v;
}

const sym = (s: string) => nativeToScVal(s, { type: "symbol" });
const addr = (s: string) => new Address(s).toScVal();

/** Simulate → sign any address-credential auth entries → re-simulate →
 * assemble → sign envelope → submit → wait. Returns the tx hash. */
async function invoke(
  contractId: string,
  fn: string,
  args: xdr.ScVal[],
  source: Keypair,
  authSigners: Keypair[] = [],
): Promise<{ hash: string; returnValue?: xdr.ScVal }> {
  const build = async (auth: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server.getAccount(source.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase: PASSPHRASE,
    })
      .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fn, args, auth }))
      .setTimeout(120)
      .build();

  const first = await server.simulateTransaction(await build([]));
  if (rpc.Api.isSimulationError(first)) throw new Error(`${fn} simulation failed: ${first.error}`);

  const entries = first.result?.auth ?? [];
  const latest = (await server.getLatestLedger()).sequence;
  const signed: xdr.SorobanAuthorizationEntry[] = [];
  for (const entry of entries) {
    if (entry.credentials().switch() !== xdr.SorobanCredentialsType.sorobanCredentialsAddress()) {
      signed.push(entry); // source-account credentials: covered by the envelope signature
      continue;
    }
    const who = Address.fromScAddress(entry.credentials().address().address()).toString();
    const kp = authSigners.find((k) => k.publicKey() === who);
    if (!kp) throw new Error(`${fn} needs auth from ${who}, which no supplied key controls`);
    signed.push(await authorizeEntry(entry, kp, latest + 60, PASSPHRASE));
  }

  // Re-simulate with the signed entries so the footprint and fee include
  // signature verification; assembleTransaction keeps non-empty auth.
  const tx = await build(signed);
  const second = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(second)) throw new Error(`${fn} re-simulation failed: ${second.error}`);
  const ready = rpc.assembleTransaction(tx, second).build();
  ready.sign(source);

  const sent = await server.sendTransaction(ready);
  if (sent.status === "ERROR") throw new Error(`${fn} send failed: ${sent.errorResult?.toXDR("base64")}`);
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${fn} tx ${sent.hash} ended ${res.status}`);
  }
  return { hash: sent.hash, returnValue: res.returnValue };
}

async function read(contractId: string, fn: string, args: xdr.ScVal[], source: Keypair): Promise<unknown> {
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: fn, args }))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} read failed: ${sim.error}`);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

async function main() {
  const [router, ...billers] = Deno.args;
  if (!router?.startsWith("C") || billers.length === 0) {
    throw new Error("usage: testnet-quorum-register.ts <ROUTER_CONTRACT_ID> <biller_id>...");
  }
  for (const b of billers) if (!SYMBOL_RE.test(b)) throw new Error(`not a Soroban Symbol: ${b}`);

  const source = Keypair.fromSecret(env("SOURCE_SECRET")!);
  const signerA = Keypair.fromSecret(env("SIGNER_A_SECRET")!);
  const signerB = Keypair.fromSecret(env("SIGNER_B_SECRET")!);
  const settlement = env("SETTLEMENT_ADDRESS")!;
  const payerSecret = env("PAYER_SECRET", false);

  const [signers, threshold] = await read(router, "get_admin_config", [], source) as [string[], number];
  console.log(`router ${router}: ${threshold}-of-${signers.length} admin threshold`);
  for (const k of [signerA, signerB]) {
    if (!signers.includes(k.publicKey())) throw new Error(`${k.publicKey()} is not a configured admin signer`);
  }

  for (const biller of billers) {
    const { hash } = await invoke(
      router,
      "set_settlement_address",
      [nativeToScVal([addr(signerA.publicKey()), addr(signerB.publicKey())]), sym(biller), addr(settlement)],
      source,
      [signerA, signerB],
    );
    const stored = await read(router, "get_settlement_address", [sym(biller)], source);
    if (stored !== settlement) throw new Error(`${biller}: read back ${stored}, expected ${settlement}`);
    console.log(`set_settlement_address ${biller} -> ${settlement}  tx ${hash}`);
  }

  if (payerSecret) {
    const payer = Keypair.fromSecret(payerSecret);
    const orderRef = crypto.getRandomValues(new Uint8Array(32));
    const { hash } = await invoke(
      router,
      "pay",
      [
        addr(payer.publicKey()),
        addr(XLM_SAC),
        nativeToScVal(PAY_AMOUNT_STROOPS, { type: "i128" }),
        sym(billers[0]),
        xdr.ScVal.scvBytes(Buffer.from(orderRef)),
      ],
      payer,
    );
    const hex = Array.from(orderRef, (b) => b.toString(16).padStart(2, "0")).join("");
    console.log(`pay ${PAY_AMOUNT_STROOPS} stroops XLM, biller ${billers[0]}, order_ref ${hex}  tx ${hash}`);
  }
}

await main();
