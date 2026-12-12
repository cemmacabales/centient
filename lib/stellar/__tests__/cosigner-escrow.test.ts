import { Account, Keypair, nativeToScVal, Networks, Operation, Asset, TransactionBuilder, Contract, xdr, Address } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ABOVE_RELEASED_CODE,
  assertWithinReleasedTranches,
  decideEscrowCall,
  escrowCallArgs,
  EscrowRefusal,
  parseEscrowRequest,
  type CoSignerEscrow,
  type EscrowAdminCall,
  type OnChainCampaign,
} from "../cosigner-escrow";
import { handleCoSignRequest, type CoSignerDeps } from "../cosigner-service";
import { signCoSignRequest } from "../cosigner-transport";
import { merkleRootHex } from "@/lib/dataset-export/merkle";

// #253 / #255: the co-signer signs the payout account's escrow calls only
// after its own reads, and holds contributor payouts to released tranches.

const ESCROW = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const OTHER_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const admin = Keypair.random();
const ops = Keypair.random();
const policy = Keypair.random();
const partner = Keypair.random().publicKey();
const campaign = "8a6f2c1e-4b7d-4e2a-9c3f-1d5e6f7a8b9c";
const secret = "b".repeat(32);

beforeEach(() => {
  process.env.STELLAR_NETWORK = "testnet";
  process.env.COSIGNER_ISOLATION_LEVEL = "same-workspace";
});

function chain(over: Partial<OnChainCampaign> = {}): OnChainCampaign {
  return {
    funder: partner,
    tranche_cap: 10_000_000n,
    funded: 30_000_000n,
    released: 0n,
    returned: 0n,
    queued: 0n,
    closed: false,
    ...over,
  };
}

function port(over: Partial<CoSignerEscrow> & { campaign?: OnChainCampaign | null } = {}): CoSignerEscrow {
  return {
    contractId: ESCROW,
    readAdmin: async () => admin.publicKey(),
    readCampaign: async () => (over.campaign === undefined ? chain() : over.campaign),
    recordedFunder: async () => partner,
    linkForPayout: async () => null,
    exportFile: async () => null,
    ...over,
  };
}

/** A call envelope like the one the payout service builds, ops-signed. */
function envelope(
  opts: { source?: string; contract?: string; fn?: string; args?: xdr.ScVal[]; extraOp?: boolean; auth?: xdr.SorobanAuthorizationEntry[]; feeBump?: boolean } = {},
  call: EscrowAdminCall = { method: "queue_release", campaign, amountUnits: 5_000_000n },
) {
  const args = opts.args ?? escrowCallArgs(call);
  const contract = new Contract(opts.contract ?? ESCROW);
  const op = contract.call(opts.fn ?? call.method, ...args);
  const b = new TransactionBuilder(new Account(opts.source ?? admin.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET });
  if (opts.auth) {
    b.addOperation(Operation.invokeHostFunction({ func: (op.body().value() as xdr.InvokeHostFunctionOp).hostFunction(), auth: opts.auth }));
  } else {
    b.addOperation(op);
  }
  if (opts.extraOp) b.addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: "1" }));
  const tx = b.setTimeout(60).build();
  tx.sign(ops);
  if (opts.feeBump) {
    const fb = TransactionBuilder.buildFeeBumpTransaction(admin, "200", tx, Networks.TESTNET);
    return fb.toXDR();
  }
  return tx.toXDR();
}

const queue = (amountUnits = 5_000_000n): EscrowAdminCall => ({ method: "queue_release", campaign, amountUnits });
const refund: EscrowAdminCall = { method: "refund", campaign };

async function refusal(p: Promise<unknown>): Promise<EscrowRefusal> {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(EscrowRefusal);
  return err as EscrowRefusal;
}

describe("queue_release: the co-signer reads the campaign through RPC before signing", () => {
  it("signs a tranche within the cap and the balance", async () => {
    const reads: string[] = [];
    const p = port({
      readCampaign: async (c, id) => {
        reads.push(`${c}:${id}`);
        return chain();
      },
    });
    const tx = await decideEscrowCall({ stage: "escrow", xdr: envelope(), call: queue() }, p);
    expect(tx.source).toBe(admin.publicKey());
    expect(reads).toEqual([`${ESCROW}:${campaign}`]);
  });

  it.each([
    ["above the funder's cap", chain({ tranche_cap: 4_999_999n }), /above the funder's cap/],
    ["above the escrowed balance", chain({ funded: 10_000_000n, released: 6_000_000n }), /above the 4000000 units the campaign holds/],
    ["a tranche already queued", chain({ queued: 1n }), /already queued/],
    ["a closed campaign", chain({ closed: true }), /closed/],
    ["a funder other than the recorded partner", chain({ funder: Keypair.random().publicKey() }), /isn't the partner Centient recorded/],
  ])("refuses %s", async (_what, c, reason) => {
    const err = await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope(), call: queue() }, port({ campaign: c })));
    expect(err.message).toMatch(reason);
  });

  it("refuses a campaign that was never funded, or isn't Centient's", async () => {
    expect((await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope(), call: queue() }, port({ campaign: null })))).message).toMatch(/never funded/);
    expect(
      (await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope(), call: queue() }, port({ recordedFunder: async () => null })))).message,
    ).toMatch(/isn't a Centient partner campaign/);
  });

  it("answers 'not now' (503), never a signature, when RPC can't be read", async () => {
    const err = await refusal(
      decideEscrowCall(
        { stage: "escrow", xdr: envelope(), call: queue() },
        port({
          readCampaign: async () => {
            throw new Error("rpc down");
          },
        }),
      ),
    );
    expect(err.status).toBe(503);
  });

  it.each([
    ["another source account", { source: Keypair.random().publicKey() }, /isn't the escrow's admin/],
    ["another contract", { contract: OTHER_CONTRACT }, /not the escrow/],
    ["another function", { fn: "execute_release" }, /not a queue_release/],
    ["another amount", { args: [nativeToScVal(campaign, { type: "string" }), nativeToScVal(9_000_000n, { type: "i128" })] }, /amount differs/],
    ["another campaign", { args: [nativeToScVal("00000000-0000-4000-8000-000000000000", { type: "string" }), nativeToScVal(5_000_000n, { type: "i128" })] }, /not the requested campaign/],
    ["an extra operation", { extraOp: true }, /exactly one contract call/],
    ["a fee bump", { feeBump: true }, /fee-bump/],
  ])("refuses an envelope with %s", async (_what, opts, reason) => {
    const err = await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope(opts as never), call: queue() }, port()));
    expect(err.message).toMatch(reason);
  });

  it("refuses an envelope that smuggles another account's authorization", async () => {
    const other = Keypair.random().publicKey();
    const invocation = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(ESCROW).toScAddress(),
          functionName: "queue_release",
          args: [],
        }),
      ),
      subInvocations: [],
    });
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(other).toScAddress(),
          nonce: xdr.Int64.fromString("1"),
          signatureExpirationLedger: 1,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: invocation,
    });
    const err = await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope({ auth: [entry] }), call: queue() }, port()));
    expect(err.message).toMatch(/authorization for another account/);
  });
});

describe("refund (#255): only back to the recorded funder", () => {
  it("signs a refund of a campaign that holds something", async () => {
    await expect(decideEscrowCall({ stage: "escrow", xdr: envelope({}, refund), call: refund }, port())).resolves.toBeTruthy();
  });

  it("refuses when the contract's funder isn't the partner Centient recorded", async () => {
    const err = await refusal(
      decideEscrowCall({ stage: "escrow", xdr: envelope({}, refund), call: refund }, port({ recordedFunder: async () => Keypair.random().publicKey() })),
    );
    expect(err.message).toMatch(/isn't the partner Centient recorded/);
  });

  it("refuses a refund with nothing unreleased", async () => {
    const err = await refusal(
      decideEscrowCall({ stage: "escrow", xdr: envelope({}, refund), call: refund }, port({ campaign: chain({ released: 30_000_000n }) })),
    );
    expect(err.message).toMatch(/nothing to refund/);
  });
});

describe("anchor (#258): only a root the co-signer recomputes from an export Centient generated", () => {
  const exportId = "3f1c9a52-6b7e-4d8a-9e0f-1a2b3c4d5e6f";
  const jsonl = '{"judgment_id":"j1"}\n{"judgment_id":"j2"}\n';
  const root = merkleRootHex(jsonl);
  const anchor = (r = root, e = exportId): EscrowAdminCall => ({ method: "anchor", campaign, export: e, root: r });
  const withExport = (over: Partial<CoSignerEscrow> = {}) =>
    port({ exportFile: async (c, camp, e) => (c === ESCROW && camp === campaign && e === exportId ? jsonl : null), ...over });

  it("signs the anchor of a stored export's own root", async () => {
    const tx = await decideEscrowCall({ stage: "escrow", xdr: envelope({}, anchor()), call: anchor() }, withExport());
    expect(tx.source).toBe(admin.publicKey());
  });

  it("refuses an export Centient didn't generate for this campaign", async () => {
    const other = anchor(root, "not-an-export");
    const err = await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope({}, other), call: other }, withExport()));
    expect(err.message).toMatch(/isn't one Centient generated/);
  });

  it("refuses a root other than the one it recomputes", async () => {
    const wrong = anchor("ab".repeat(32));
    const err = await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope({}, wrong), call: wrong }, withExport()));
    expect(err.message).toMatch(/isn't export .*'s root/);
  });

  it("refuses an envelope whose root or export differs from the request", async () => {
    const forged = envelope({}, anchor("cd".repeat(32)));
    expect((await refusal(decideEscrowCall({ stage: "escrow", xdr: forged, call: anchor() }, withExport()))).message).toMatch(/root differs/);
    const otherExport = envelope({}, anchor(root, "another-export"));
    expect((await refusal(decideEscrowCall({ stage: "escrow", xdr: otherExport, call: anchor() }, withExport()))).message).toMatch(
      /not the requested export/,
    );
  });

  it("refuses a campaign that isn't Centient's, and an empty export", async () => {
    expect(
      (await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope({}, anchor()), call: anchor() }, withExport({ recordedFunder: async () => null })))).message,
    ).toMatch(/isn't a Centient partner campaign/);
    const empty = withExport({ exportFile: async () => "" });
    expect((await refusal(decideEscrowCall({ stage: "escrow", xdr: envelope({}, anchor()), call: anchor() }, empty))).message).toMatch(/no rows/);
  });

  it("parses an anchor request and rejects a malformed root", () => {
    expect(parseEscrowRequest({ xdr: "x", call: { method: "anchor", campaign, export: exportId, root } }).call).toEqual(anchor());
    expect(() => parseEscrowRequest({ xdr: "x", call: { method: "anchor", campaign, export: exportId, root: "XYZ" } })).toThrow(/64 lowercase hex/);
  });
});

describe("contributor payouts stay within released tranches (SOW metric: 0 above)", () => {
  const ref = { kind: "submission" as const, id: "sub-1" };
  const linked = (paidUnits: bigint, released: bigint) =>
    port({
      linkForPayout: async () => ({ escrowCampaign: campaign, contractId: ESCROW, paidUnits }),
      campaign: chain({ released }),
    });

  it("allows a payout up to the released total", async () => {
    await expect(assertWithinReleasedTranches(ref, 2_000_000n, () => 0n, linked(8_000_000n, 10_000_000n))).resolves.toMatchObject({
      escrowCampaign: campaign,
    });
  });

  it("refuses a payout that would go above it, counting what's in flight", async () => {
    const err = await refusal(assertWithinReleasedTranches(ref, 2_000_000n, () => 1n, linked(8_000_000n, 10_000_000n)));
    expect(err.code).toBe(ABOVE_RELEASED_CODE);
    const none = await refusal(assertWithinReleasedTranches(ref, 1n, () => 0n, linked(0n, 0n)));
    expect(none.message).toMatch(/above the 0 units its tranches have released/);
  });

  it("leaves payouts from campaigns escrow doesn't fund alone", async () => {
    await expect(assertWithinReleasedTranches(ref, 10n ** 12n, () => 0n, port())).resolves.toBeNull();
  });
});

describe("the deployed handler", () => {
  function deps(escrow: CoSignerEscrow): CoSignerDeps {
    return {
      policy,
      secret,
      nonces: { take: () => true },
      asset: new Asset("USDC", Keypair.random().publicKey()),
      capUnits: 10n ** 12n,
      ledger: { readPayout: async () => null, broadcastVolumeSince: async () => 0n },
      escrow,
    };
  }
  const body = (call: EscrowAdminCall, xdrOverride?: string) =>
    JSON.stringify({
      stage: "escrow",
      xdr: xdrOverride ?? envelope({}, call),
      call: call.method === "queue_release" ? { ...call, amountUnits: call.amountUnits.toString() } : call,
    });

  it("returns a detached policy signature over the exact envelope", async () => {
    const raw = body(queue());
    const res = await handleCoSignRequest(deps(port()), raw, signCoSignRequest(raw, secret));
    expect(res.status).toBe(200);
    const { publicKey, signature } = res.body as { publicKey: string; signature: string };
    expect(publicKey).toBe(policy.publicKey());
    const tx = TransactionBuilder.fromXDR(JSON.parse(raw).xdr, Networks.TESTNET);
    expect(policy.verify(tx.hash(), Buffer.from(signature, "base64"))).toBe(true);
  });

  it("answers 409 with the reason for an over-cap tranche, and 401 without the shared secret", async () => {
    const raw = body(queue(20_000_000n));
    const res = await handleCoSignRequest(deps(port()), raw, signCoSignRequest(raw, secret));
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toMatch(/above the funder's cap/);
    expect((await handleCoSignRequest(deps(port()), raw, signCoSignRequest(raw, "c".repeat(32)))).status).toBe(401);
  });
});
