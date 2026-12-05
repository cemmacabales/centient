import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@/lib/stellar/escrow/client.generated";
import {
  EscrowConfigError,
  EscrowError,
  checkEscrow,
  contractErrorCode,
  contractErrorName,
  createEscrowClient,
  escrowConfigured,
  escrowContractId,
  read,
  submit,
  usdcSacId,
  type Config,
  type SubmittableTx,
} from "@/lib/stellar/escrow";

const ORIGINAL_ENV = { ...process.env };

// Live testnet values (docs/escrow-runbook.md).
const CONTRACT = "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU";
const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PAYOUT = "GCP34RITQIVSLHS5T4XZRENIBUS3T7FHL3VSR24GK7HPMHGAAKWK4BUO";

beforeEach(() => {
  process.env.STELLAR_NETWORK = "testnet";
  process.env.STELLAR_USDC_ISSUER = USDC_ISSUER;
  delete process.env.STELLAR_USDC_CODE;
  delete process.env.STELLAR_RPC_URL;
  delete process.env.ESCROW_CONTRACT_ID;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("configuration", () => {
  it("reads the contract ID per environment", () => {
    expect(escrowContractId({ ESCROW_CONTRACT_ID: ` ${CONTRACT} ` })).toBe(CONTRACT);
    expect(escrowConfigured({ ESCROW_CONTRACT_ID: CONTRACT })).toBe(true);
    expect(escrowConfigured({})).toBe(false);
  });

  it("refuses a missing or non-contract ID", () => {
    expect(() => escrowContractId({})).toThrow(EscrowConfigError);
    expect(() => escrowContractId({ ESCROW_CONTRACT_ID: PAYOUT })).toThrow(/contract address/);
    expect(() => escrowContractId({ ESCROW_CONTRACT_ID: "C123" })).toThrow(/contract address/);
  });

  it("derives the USDC SAC from the classic asset", () => {
    expect(usdcSacId()).toBe(USDC_SAC);
  });
});

describe("generated client", () => {
  it("binds the configured contract and exposes exactly the contract's entry points", () => {
    const client = createEscrowClient({ env: { ESCROW_CONTRACT_ID: CONTRACT } });
    expect(client).toBeInstanceOf(Client);
    expect(client.options.contractId).toBe(CONTRACT);
    const fns = client.spec.funcs().map((f) => f.name().toString()).sort();
    expect(fns).toEqual([
      "__constructor",
      "anchor",
      "anchored",
      "balance",
      "campaign",
      "config",
      "execute_release",
      "fund",
      "queue_release",
      "reclaim",
      "refund",
    ]);
    expect(fns.some((f) => /upgrade|admin|owner/.test(f))).toBe(false);
  });
});

describe("contract errors", () => {
  it("maps Error(Contract, #n) to the contract's error name", () => {
    expect(contractErrorCode("HostError: Error(Contract, #3)\n…")).toBe(3);
    expect(contractErrorCode(new Error("Error(Contract, #10)"))).toBe(10);
    expect(contractErrorCode("Error(Auth, InvalidAction)")).toBeUndefined();
    expect(contractErrorName(3)).toBe("CampaignNotFound");
    expect(contractErrorName(7)).toBe("AboveBalance");
    expect(contractErrorName(99)).toBeUndefined();
  });
});

describe("read", () => {
  it("returns a simulated value", async () => {
    await expect(read("balance", async () => ({ result: { escrowed: 1n, released: 0n } }))).resolves.toEqual({
      escrowed: 1n,
      released: 0n,
    });
  });

  it("turns a failed simulation into the contract's error", async () => {
    const err = await read("campaign", async () => ({
      simulation: { error: "HostError: Error(Contract, #3)" },
      result: undefined,
    })).catch((e) => e);
    expect(err).toBeInstanceOf(EscrowError);
    expect(err.contractError).toBe("CampaignNotFound");
    expect(err.contractCode).toBe(3);
  });

  it("never returns an Err result as a value", async () => {
    const errResult = { isErr: () => true, error: { message: "No campaign" } };
    await expect(read("campaign", async () => ({ result: errResult }))).rejects.toBeInstanceOf(EscrowError);
  });
});

function fakeTx(overrides: Partial<SubmittableTx<string>> & { log?: string[] } = {}): SubmittableTx<string> {
  const log = overrides.log ?? [];
  return {
    isReadCall: false,
    simulation: { result: {} },
    async sign() {
      log.push("sign");
    },
    async send() {
      log.push("send");
      return {
        result: "ok",
        sendTransactionResponse: { hash: "abc" },
        getTransactionResponse: { status: "SUCCESS", ledger: 42 },
      };
    },
    ...overrides,
  };
}

describe("submit", () => {
  it("signs, then sends and returns the confirmed hash, ledger and result", async () => {
    const log: string[] = [];
    await expect(submit("fund", fakeTx({ log }))).resolves.toEqual({ hash: "abc", ledger: 42, result: "ok" });
    expect(log).toEqual(["sign", "send"]);
  });

  it("signs nothing when the simulation was refused", async () => {
    const log: string[] = [];
    const err = await submit(
      "fund",
      fakeTx({ log, simulation: { error: "HostError: Error(Contract, #5)" } }),
    ).catch((e) => e);
    expect(err.contractError).toBe("WrongFunder");
    expect(log).toEqual([]);
  });

  it("refuses to submit a read", async () => {
    await expect(submit("balance", fakeTx({ isReadCall: true }))).rejects.toThrow(/read/);
  });

  it("fails when getTransaction doesn't report SUCCESS", async () => {
    const err = await submit(
      "fund",
      fakeTx({
        async send() {
          return {
            result: "x",
            sendTransactionResponse: { hash: "def" },
            getTransactionResponse: { status: "FAILED", ledger: 43 },
          };
        },
      }),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(EscrowError);
    expect(err.hash).toBe("def");
    expect(err.message).toMatch(/FAILED/);
  });

  it("maps a signer rejection", async () => {
    const err = await submit(
      "fund",
      fakeTx({
        async sign() {
          throw new Error("User declined");
        },
      }),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(EscrowError);
    expect(err.method).toBe("fund");
  });
});

describe("checkEscrow", () => {
  const good: Config = { admin: PAYOUT, payout: PAYOUT, token: USDC_SAC };
  const env = { ESCROW_CONTRACT_ID: CONTRACT, STELLAR_PLATFORM_ACCOUNT: PAYOUT };

  it("is unconfigured without a contract ID", async () => {
    await expect(checkEscrow({ env: {} })).resolves.toEqual({ status: "unconfigured" });
  });

  it("is ok when the contract holds USDC and answers to the payout account", async () => {
    await expect(checkEscrow({ env, readConfig: async () => good })).resolves.toEqual({
      status: "ok",
      contractId: CONTRACT,
      token: USDC_SAC,
      admin: PAYOUT,
      payout: PAYOUT,
    });
  });

  it("flags the wrong token, the wrong admin, a bad ID and an unreachable contract", async () => {
    const other = "GAA5PXCRLLE4I226FNA7NZ43IY3A5MC54OXQK52B4TM56KM7JTKAQD6L";
    await expect(checkEscrow({ env, readConfig: async () => ({ ...good, token: CONTRACT }) })).resolves.toMatchObject({
      problem: "wrong_token",
    });
    await expect(checkEscrow({ env, readConfig: async () => ({ ...good, admin: other }) })).resolves.toMatchObject({
      problem: "wrong_admin",
    });
    await expect(checkEscrow({ env: { ESCROW_CONTRACT_ID: "nope" } })).resolves.toEqual({
      status: "error",
      problem: "config",
    });
    for (const platform of [undefined, "", "not-an-account"]) {
      const readConfig = vi.fn(async () => good);
      await expect(
        checkEscrow({ env: { ESCROW_CONTRACT_ID: CONTRACT, STELLAR_PLATFORM_ACCOUNT: platform }, readConfig }),
      ).resolves.toEqual({ status: "error", contractId: CONTRACT, problem: "config" });
      expect(readConfig).not.toHaveBeenCalled();
    }
    await expect(
      checkEscrow({
        env,
        readConfig: async () => {
          throw new Error("timeout");
        },
      }),
    ).resolves.toEqual({ status: "error", contractId: CONTRACT, problem: "unreachable" });
  });
});
