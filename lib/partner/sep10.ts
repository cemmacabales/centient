// SEP-10 partner sign-in (#245, SOW feature 1).
//
// A partner proves control of the wallet it will fund from by signing a
// challenge transaction with Varial. Centient builds the challenge with its
// SEP-10 signing key (published as SIGNING_KEY in /.well-known/stellar.toml),
// the partner signs it, and the verified challenge becomes a partner session.
// There are no passwords. Contributor sign-in (SEP-53, lib/stellar/auth-challenge)
// is separate and unchanged.
//
// A challenge is single-use. Its random nonce is stored in `wallet_nonces`
// under its own action, consumed only by an accepted proof: a refused proof
// leaves it for the real signer, the same reasoning as the SEP-53 flow.
import { Keypair, StrKey, TransactionBuilder, WebAuth, type Horizon } from "@stellar/stellar-sdk";
import prisma from "@/lib/prisma";
import { Prisma } from "@/app/generated/prisma/client";
import { networkPassphrase, server } from "@/lib/stellar/config";
import { assertPartnerKeysNotPayoutSigners, type CustodyEnvironment } from "@/lib/stellar/key-custody";

/** `wallet_nonces.action` for SEP-10 partner challenges. No other flow reads it. */
export const SEP10_ACTION = "sep10-partner-sign-in";

/** How long a challenge can be signed for. SEP-10 recommends 15 minutes at most. */
export const CHALLENGE_TIMEOUT_SECONDS = 300;

/** A live challenge is handed out again only while it has at least this long left. */
export const REUSE_MARGIN_MS = 60_000;

export class Sep10ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Sep10ConfigError";
  }
}

export interface Sep10Config {
  /** Signs challenges. Its public key is stellar.toml's SIGNING_KEY. */
  keypair: Keypair;
  /** The home domain the challenge names (`<homeDomain> auth`). */
  homeDomain: string;
  /** The host serving WEB_AUTH_ENDPOINT. */
  webAuthDomain: string;
  /** stellar.toml's WEB_AUTH_ENDPOINT. */
  endpoint: string;
}

/**
 * This deployment's SEP-10 settings, or null when partner sign-in isn't set up
 * (`SEP10_SIGNING_SECRET` unset). Refuses a signing key that is a payout or
 * reserve signer (SOW §3.6).
 */
export function sep10Config(env: CustodyEnvironment = process.env): Sep10Config | null {
  const secret = env.SEP10_SIGNING_SECRET?.trim();
  if (!secret) return null;
  let keypair: Keypair;
  try {
    keypair = Keypair.fromSecret(secret);
  } catch {
    throw new Sep10ConfigError("SEP10_SIGNING_SECRET must be a valid Stellar secret seed (S…)");
  }
  assertPartnerKeysNotPayoutSigners(env);

  const appUrl = new URL(env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000");
  const homeDomain = env.SEP10_HOME_DOMAIN?.trim() || appUrl.host;
  return {
    keypair,
    homeDomain,
    webAuthDomain: appUrl.host,
    endpoint: `${appUrl.origin}/api/partner/auth`,
  };
}

/** A plain `G…` account. Muxed (`M…`) and contract (`C…`) addresses can't sign in. */
export function isPartnerAccount(account: unknown): account is string {
  return typeof account === "string" && StrKey.isValidEd25519PublicKey(account);
}

export interface IssuedChallenge {
  transaction: string;
  network_passphrase: string;
}

function challengeNonce(transaction: string, passphrase: string): string {
  const tx = TransactionBuilder.fromXDR(transaction, passphrase);
  if ("innerTransaction" in tx) throw new Error("fee-bump transactions are not challenges");
  const op = tx.operations[0];
  if (op?.type !== "manageData" || !op.value) throw new Error("challenge has no nonce");
  return op.value.toString("base64");
}

/**
 * The SEP-10 challenge for `account`: the live one if there is one, else a new
 * one. Handing out the same live challenge, instead of replacing it, means a
 * stranger requesting a challenge for a public account can't void the one the
 * partner is signing right now.
 */
export async function issueChallenge(config: Sep10Config, account: string): Promise<IssuedChallenge> {
  if (!isPartnerAccount(account)) throw new Error("issueChallenge: not a G… account");
  const passphrase = networkPassphrase();
  const now = new Date();
  // Leave at least a minute to sign; an older one is replaced.
  const usableUntil = new Date(now.getTime() + REUSE_MARGIN_MS);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const live = await prisma.walletNonce.findFirst({
      where: {
        walletAddress: account,
        action: SEP10_ACTION,
        networkPassphrase: passphrase,
        expiresAt: { gt: usableUntil },
        payload: { not: null },
      },
    });
    if (live?.payload) return { transaction: live.payload, network_passphrase: passphrase };

    const transaction = WebAuth.buildChallengeTx(
      config.keypair,
      account,
      config.homeDomain,
      CHALLENGE_TIMEOUT_SECONDS,
      passphrase,
      config.webAuthDomain,
    );
    await prisma.walletNonce.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: now } },
          { walletAddress: account, action: SEP10_ACTION, expiresAt: { lte: usableUntil } },
          { walletAddress: account, action: SEP10_ACTION, NOT: { networkPassphrase: passphrase } },
        ],
      },
    });
    try {
      await prisma.walletNonce.create({
        data: {
          walletAddress: account,
          action: SEP10_ACTION,
          networkPassphrase: passphrase,
          nonce: challengeNonce(transaction, passphrase),
          payload: transaction,
          issuedAt: now,
          expiresAt: new Date(now.getTime() + CHALLENGE_TIMEOUT_SECONDS * 1000),
        },
      });
      return { transaction, network_passphrase: passphrase };
    } catch (error) {
      // A concurrent request stored one first: hand that one out instead.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    }
  }
  throw new Error("issueChallenge: could not store a challenge");
}

export type ChallengeRejection =
  | "invalid_challenge"
  | "expired"
  | "bad_signature"
  | "challenge_not_found"
  | "rate_limited";

export type ChallengeResult =
  | { ok: true; account: string; nonce: string }
  | { ok: false; reason: ChallengeRejection };

/** The signers and medium threshold of `account`, or null when it doesn't exist on-chain. */
export type LoadSigners = (
  account: string,
) => Promise<{ signers: Horizon.ServerApi.AccountRecordSigners[]; threshold: number } | null>;

export const horizonSigners: LoadSigners = async (account) => {
  try {
    const record = await server().loadAccount(account);
    return { signers: record.signers, threshold: record.thresholds.med_threshold };
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) return null;
    throw error;
  }
};

/**
 * Verify a signed challenge and consume it.
 *
 * Refused: a challenge not built by this server's key for this network, home
 * domain and auth domain (`invalid_challenge`, which is also what a challenge
 * from, or signed for, another network gets); one past its time bounds
 * (`expired`); one the account's signers didn't sign to its medium threshold,
 * or for an account that doesn't exist, that its own key didn't sign
 * (`bad_signature`); and one already used, replaced, or never issued
 * (`challenge_not_found`).
 */
export async function verifyChallenge(
  config: Sep10Config,
  transaction: string,
  options: {
    loadSigners?: LoadSigners;
    now?: Date;
    /** Asked before any Horizon lookup: false refuses as `rate_limited`. */
    allow?: (account: string) => Promise<boolean>;
  } = {},
): Promise<ChallengeResult> {
  const passphrase = networkPassphrase();
  const serverAccount = config.keypair.publicKey();
  const now = options.now ?? new Date();

  let account: string;
  let nonce: string;
  try {
    const read = WebAuth.readChallengeTx(transaction, serverAccount, passphrase, config.homeDomain, config.webAuthDomain);
    account = read.clientAccountID;
    nonce = challengeNonce(transaction, passphrase);
    // readChallengeTx allows five minutes' grace past the time bounds; we don't.
    const max = Number(read.tx.timeBounds?.maxTime ?? 0);
    if (!max || now.getTime() / 1000 > max) return { ok: false, reason: "expired" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: /expired|timebounds/i.test(message) ? "expired" : "invalid_challenge" };
  }
  if (!isPartnerAccount(account)) return { ok: false, reason: "invalid_challenge" };

  // Nothing reaches Horizon for a challenge we don't hold (unissued, replayed,
  // replaced) or past the caller's verification budget.
  const held = await prisma.walletNonce.findFirst({
    where: { walletAddress: account, action: SEP10_ACTION, nonce, networkPassphrase: passphrase, expiresAt: { gt: now } },
    select: { id: true },
  });
  if (!held) return { ok: false, reason: "challenge_not_found" };
  if (options.allow && !(await options.allow(account))) return { ok: false, reason: "rate_limited" };

  try {
    const onChain = await (options.loadSigners ?? horizonSigners)(account);
    if (onChain) {
      WebAuth.verifyChallengeTxThreshold(
        transaction,
        serverAccount,
        passphrase,
        Math.max(1, onChain.threshold),
        onChain.signers,
        config.homeDomain,
        config.webAuthDomain,
      );
    } else {
      WebAuth.verifyChallengeTxSigners(transaction, serverAccount, passphrase, [account], config.homeDomain, config.webAuthDomain);
    }
  } catch (error) {
    if (error instanceof WebAuth.InvalidChallengeError) return { ok: false, reason: "bad_signature" };
    throw error;
  }

  // Single use: only the stored, unexpired challenge for this account counts,
  // and only one request can delete it.
  const consumed = await prisma.walletNonce.deleteMany({
    where: {
      walletAddress: account,
      action: SEP10_ACTION,
      nonce,
      networkPassphrase: passphrase,
      expiresAt: { gt: now },
    },
  });
  if (consumed.count !== 1) return { ok: false, reason: "challenge_not_found" };
  return { ok: true, account, nonce };
}
