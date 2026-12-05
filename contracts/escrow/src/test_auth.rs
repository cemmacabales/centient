#![cfg(test)]
// Amounts are whole USDC, then its 7 decimal places: 100_0000000 is 100 USDC.
#![allow(clippy::inconsistent_digit_grouping)]
//! M2-T1 (#250): the authorization-path and limits suite, the gate before any
//! partner funds the escrow (SOW §3.8).
//!
//! Unlike `test.rs`, nothing here uses `mock_all_auths` once setup is done.
//! Every call carries exactly the authorizations named in it, so a test that
//! passes proves who may, and who may NOT, call each entry point.
//!
//! What a unit test can't show is the payout account's own 2-of-3 threshold:
//! the host checks that against the classic account's signers on the network.
//! `scripts/escrow/auth-paths.ts` runs that part on testnet (one signature
//! refused, two accepted) against a throwaway 2-of-3 admin.

extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Ledger, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    xdr::{ScErrorCode, ScErrorType},
    Address, BytesN, Env, IntoVal, String, Symbol, Val, Vec,
};

const DAY: u64 = RELEASE_DELAY_SECS;

struct Setup<'a> {
    env: Env,
    escrow: CampaignEscrowClient<'a>,
    usdc: TokenClient<'a>,
    admin: Address,
    payout: Address,
    funder: Address,
    stranger: Address,
    campaign: String,
}

/// The escrow with a funded campaign (100 USDC, cap 25), and auth enforced
/// from here on: no call is authorized unless the test says by whom.
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_800_000_000);

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let admin = Address::generate(&env);
    let payout = Address::generate(&env);
    let funder = Address::generate(&env);
    let stranger = Address::generate(&env);
    let mint = StellarAssetClient::new(&env, &sac.address());
    mint.mint(&funder, &1_000_0000000);
    mint.mint(&stranger, &1_000_0000000);

    let id = env.register(CampaignEscrow, (&admin, &sac.address(), &payout));
    let s = Setup {
        escrow: CampaignEscrowClient::new(&env, &id),
        usdc: TokenClient::new(&env, &sac.address()),
        campaign: String::from_str(&env, "8a6f2c1e-4b7d-4e2a-9c3f-1d5e6f7a8b9c"),
        env,
        admin,
        payout,
        funder,
        stranger,
    };
    s.env.set_auths(&[]);
    fund_as(&s, &s.funder, 100_0000000, 25_0000000);
    s
}

/// The host's answer to a call nobody with the right key authorized. The
/// failed `require_auth` (`Error(Auth, InvalidAction)`) reaches the caller as a
/// context error; every test pairs it with the same call succeeding once the
/// right address signs, so it can't be some other failure.
fn auth_denied() -> soroban_sdk::Error {
    soroban_sdk::Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
}

fn err(e: Error) -> soroban_sdk::Error {
    e.into()
}

/// Authorize exactly one call to the escrow, by `who`, and nothing else.
fn sign(s: &Setup, who: &Address, fn_name: &str, args: Vec<Val>) {
    s.env.mock_auths(&[MockAuth {
        address: who,
        invoke: &MockAuthInvoke {
            contract: &s.escrow.address,
            fn_name,
            args,
            sub_invokes: &[],
        },
    }]);
}

/// `fund` as `who`: their authorization covers the call and the USDC transfer
/// it makes from them.
fn fund_as(s: &Setup, who: &Address, amount: i128, cap: i128) {
    s.env.mock_auths(&[MockAuth {
        address: who,
        invoke: &MockAuthInvoke {
            contract: &s.escrow.address,
            fn_name: "fund",
            args: (s.campaign.clone(), who.clone(), amount, cap).into_val(&s.env),
            sub_invokes: &[MockAuthInvoke {
                contract: &s.usdc.address,
                fn_name: "transfer",
                args: (who.clone(), s.escrow.address.clone(), amount).into_val(&s.env),
                sub_invokes: &[],
            }],
        },
    }]);
    s.escrow.fund(&s.campaign, who, &amount, &cap);
}

/// Everyone who is not the payout account. (The escrow's own address can't be
/// listed: mocking a contract's auth replaces that contract in the test host.)
fn not_admin(s: &Setup) -> [(&'static str, Address); 3] {
    [
        ("funder", s.funder.clone()),
        ("payout destination", s.payout.clone()),
        ("stranger", s.stranger.clone()),
    ]
}

/// Whose authorizations the last call actually used.
fn authorized_by(s: &Setup) -> std::vec::Vec<Address> {
    s.env.auths().into_iter().map(|(a, _)| a).collect()
}

fn later(env: &Env, secs: u64) {
    env.ledger().set_timestamp(env.ledger().timestamp() + secs);
}

fn root(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[7; 32])
}

// ---- privileged calls: queue_release, refund, anchor ------------------------------

#[test]
fn queue_release_needs_the_payout_account_and_no_one_else() {
    let s = setup();
    let args: Vec<Val> = (s.campaign.clone(), 10_0000000_i128).into_val(&s.env);

    s.env.set_auths(&[]);
    assert_eq!(
        s.escrow.try_queue_release(&s.campaign, &10_0000000),
        Err(Ok(auth_denied())),
        "with no signature"
    );
    for (who, address) in not_admin(&s) {
        sign(&s, &address, "queue_release", args.clone());
        assert_eq!(
            s.escrow.try_queue_release(&s.campaign, &10_0000000),
            Err(Ok(auth_denied())),
            "signed by the {who}"
        );
    }
    // The admin's signature on different arguments doesn't carry over.
    sign(
        &s,
        &s.admin,
        "queue_release",
        (s.campaign.clone(), 1_i128).into_val(&s.env),
    );
    assert_eq!(
        s.escrow.try_queue_release(&s.campaign, &10_0000000),
        Err(Ok(auth_denied())),
        "admin signed another amount"
    );
    assert_eq!(s.escrow.campaign(&s.campaign).queued, 0);

    sign(&s, &s.admin, "queue_release", args);
    s.escrow.queue_release(&s.campaign, &10_0000000);
    assert_eq!(authorized_by(&s), std::vec![s.admin.clone()]);
    assert_eq!(s.escrow.campaign(&s.campaign).queued, 10_0000000);
}

#[test]
fn refund_needs_the_payout_account_and_no_one_else() {
    let s = setup();
    let args: Vec<Val> = (s.campaign.clone(),).into_val(&s.env);

    s.env.set_auths(&[]);
    assert_eq!(
        s.escrow.try_refund(&s.campaign),
        Err(Ok(auth_denied())),
        "with no signature"
    );
    for (who, address) in not_admin(&s) {
        sign(&s, &address, "refund", args.clone());
        assert_eq!(
            s.escrow.try_refund(&s.campaign),
            Err(Ok(auth_denied())),
            "signed by the {who}"
        );
    }
    assert!(!s.escrow.campaign(&s.campaign).closed);
    assert_eq!(s.usdc.balance(&s.escrow.address), 100_0000000);

    sign(&s, &s.admin, "refund", args);
    assert_eq!(s.escrow.refund(&s.campaign), 100_0000000);
    assert_eq!(authorized_by(&s), std::vec![s.admin.clone()]);
}

#[test]
fn anchor_needs_the_payout_account_and_no_one_else() {
    let s = setup();
    let export = String::from_str(&s.env, "c0ffee00-0000-4000-8000-000000000001");
    let args: Vec<Val> = (s.campaign.clone(), export.clone(), root(&s.env)).into_val(&s.env);

    s.env.set_auths(&[]);
    assert_eq!(
        s.escrow.try_anchor(&s.campaign, &export, &root(&s.env)),
        Err(Ok(auth_denied())),
        "with no signature"
    );
    for (who, address) in not_admin(&s) {
        sign(&s, &address, "anchor", args.clone());
        assert_eq!(
            s.escrow.try_anchor(&s.campaign, &export, &root(&s.env)),
            Err(Ok(auth_denied())),
            "signed by the {who}"
        );
    }
    assert_eq!(
        s.escrow.try_anchored(&s.campaign, &export),
        Err(Ok(err(Error::NotAnchored)))
    );

    sign(&s, &s.admin, "anchor", args);
    s.escrow.anchor(&s.campaign, &export, &root(&s.env));
    assert_eq!(authorized_by(&s), std::vec![s.admin.clone()]);
    assert_eq!(s.escrow.anchored(&s.campaign, &export), root(&s.env));
}

// ---- the funder's calls: fund, reclaim ----------------------------------------------

#[test]
fn only_the_funder_can_fund_from_their_wallet() {
    let s = setup();
    let amount = 5_0000000_i128;
    let args: Vec<Val> = (
        s.campaign.clone(),
        s.funder.clone(),
        amount,
        25_0000000_i128,
    )
        .into_val(&s.env);

    // Naming the funder doesn't let anyone else move their USDC.
    for (who, address) in [
        ("payout account", s.admin.clone()),
        ("stranger", s.stranger.clone()),
    ] {
        sign(&s, &address, "fund", args.clone());
        assert_eq!(
            s.escrow
                .try_fund(&s.campaign, &s.funder, &amount, &25_0000000),
            Err(Ok(auth_denied())),
            "signed by the {who}"
        );
    }
    assert_eq!(s.usdc.balance(&s.funder), 900_0000000);

    // A stranger funding with their own money can't join someone else's campaign.
    s.env.mock_auths(&[MockAuth {
        address: &s.stranger,
        invoke: &MockAuthInvoke {
            contract: &s.escrow.address,
            fn_name: "fund",
            args: (
                s.campaign.clone(),
                s.stranger.clone(),
                amount,
                25_0000000_i128,
            )
                .into_val(&s.env),
            sub_invokes: &[MockAuthInvoke {
                contract: &s.usdc.address,
                fn_name: "transfer",
                args: (s.stranger.clone(), s.escrow.address.clone(), amount).into_val(&s.env),
                sub_invokes: &[],
            }],
        },
    }]);
    assert_eq!(
        s.escrow
            .try_fund(&s.campaign, &s.stranger, &amount, &25_0000000),
        Err(Ok(err(Error::WrongFunder)))
    );

    fund_as(&s, &s.funder, amount, 25_0000000);
    assert_eq!(authorized_by(&s), std::vec![s.funder.clone()]);
    assert_eq!(s.escrow.campaign(&s.campaign).funded, 105_0000000);
}

#[test]
fn reclaim_is_the_funder_alone_with_no_centient_key() {
    let s = setup();
    sign(
        &s,
        &s.admin,
        "queue_release",
        (s.campaign.clone(), 25_0000000_i128).into_val(&s.env),
    );
    s.escrow.queue_release(&s.campaign, &25_0000000);
    let args: Vec<Val> = (s.campaign.clone(),).into_val(&s.env);

    s.env.set_auths(&[]);
    assert_eq!(
        s.escrow.try_reclaim(&s.campaign),
        Err(Ok(auth_denied())),
        "with no signature"
    );
    for (who, address) in [
        ("payout account", s.admin.clone()),
        ("payout destination", s.payout.clone()),
        ("stranger", s.stranger.clone()),
    ] {
        sign(&s, &address, "reclaim", args.clone());
        assert_eq!(
            s.escrow.try_reclaim(&s.campaign),
            Err(Ok(auth_denied())),
            "signed by the {who}"
        );
    }

    sign(&s, &s.funder, "reclaim", args);
    assert_eq!(s.escrow.reclaim(&s.campaign), 100_0000000);
    // The funder's signature is the only one used: no Centient key took part.
    assert_eq!(authorized_by(&s), std::vec![s.funder.clone()]);
    assert_eq!(s.usdc.balance(&s.funder), 1_000_0000000);
    assert_eq!(s.usdc.balance(&s.escrow.address), 0);
}

#[test]
fn refund_pays_only_the_recorded_funder() {
    let s = setup();
    let before = [
        s.usdc.balance(&s.admin),
        s.usdc.balance(&s.payout),
        s.usdc.balance(&s.stranger),
    ];
    sign(
        &s,
        &s.admin,
        "refund",
        (s.campaign.clone(),).into_val(&s.env),
    );
    assert_eq!(s.escrow.refund(&s.campaign), 100_0000000);

    assert_eq!(s.usdc.balance(&s.funder), 1_000_0000000);
    assert_eq!(s.usdc.balance(&s.escrow.address), 0);
    assert_eq!(
        [
            s.usdc.balance(&s.admin),
            s.usdc.balance(&s.payout),
            s.usdc.balance(&s.stranger),
        ],
        before,
        "nobody but the funder was paid"
    );
    // A second refund finds the campaign closed and pays nothing.
    sign(
        &s,
        &s.admin,
        "refund",
        (s.campaign.clone(),).into_val(&s.env),
    );
    assert_eq!(
        s.escrow.try_refund(&s.campaign),
        Err(Ok(err(Error::CampaignClosed)))
    );
}

// ---- execute_release: anyone, but only after 24 h and only what's queued -----------

#[test]
fn execute_release_needs_no_key_but_waits_24_hours() {
    let s = setup();
    sign(
        &s,
        &s.admin,
        "queue_release",
        (s.campaign.clone(), 25_0000000_i128).into_val(&s.env),
    );
    s.escrow.queue_release(&s.campaign, &25_0000000);

    s.env.set_auths(&[]);
    for wait in [0, 1, DAY / 2, DAY - 1] {
        let at = 1_800_000_000 + wait;
        s.env.ledger().set_timestamp(at);
        assert_eq!(
            s.escrow.try_execute_release(&s.campaign),
            Err(Ok(err(Error::StillLocked))),
            "{wait} s after queueing"
        );
    }
    assert_eq!(s.usdc.balance(&s.payout), 0);

    s.env.ledger().set_timestamp(1_800_000_000 + DAY);
    s.escrow.execute_release(&s.campaign);
    assert!(
        s.env.auths().is_empty(),
        "execute_release asks for no signature"
    );
    assert_eq!(s.usdc.balance(&s.payout), 25_0000000);
}

#[test]
fn execute_release_pays_nothing_after_a_reclaim_or_a_refund() {
    for close in ["reclaim", "refund"] {
        let s = setup();
        sign(
            &s,
            &s.admin,
            "queue_release",
            (s.campaign.clone(), 25_0000000_i128).into_val(&s.env),
        );
        s.escrow.queue_release(&s.campaign, &25_0000000);

        let closer = if close == "reclaim" {
            &s.funder
        } else {
            &s.admin
        };
        sign(&s, closer, close, (s.campaign.clone(),).into_val(&s.env));
        if close == "reclaim" {
            s.escrow.reclaim(&s.campaign);
        } else {
            s.escrow.refund(&s.campaign);
        }

        later(&s.env, 2 * DAY);
        s.env.set_auths(&[]);
        assert_eq!(
            s.escrow.try_execute_release(&s.campaign),
            Err(Ok(err(Error::NothingQueued))),
            "after a {close}"
        );
        assert_eq!(s.usdc.balance(&s.payout), 0, "after a {close}");

        // And the payout account can't queue a new tranche on the closed campaign.
        sign(
            &s,
            &s.admin,
            "queue_release",
            (s.campaign.clone(), 1_i128).into_val(&s.env),
        );
        assert_eq!(
            s.escrow.try_queue_release(&s.campaign, &1),
            Err(Ok(err(Error::CampaignClosed))),
            "after a {close}"
        );
    }
}

// ---- limits on queue_release ---------------------------------------------------------

#[test]
fn queue_release_refuses_above_the_cap_above_the_balance_and_twice_a_day() {
    let s = setup();
    let queue = |amount: i128| {
        sign(
            &s,
            &s.admin,
            "queue_release",
            (s.campaign.clone(), amount).into_val(&s.env),
        );
        s.escrow.try_queue_release(&s.campaign, &amount)
    };

    // Above the funder's cap (25), even by one unit.
    assert_eq!(queue(25_0000001), Err(Ok(err(Error::AboveTrancheCap))));
    assert_eq!(queue(0), Err(Ok(err(Error::InvalidAmount))));
    assert_eq!(queue(-1), Err(Ok(err(Error::InvalidAmount))));

    // Twice in a day: the second waits behind the first.
    assert!(queue(25_0000000).is_ok());
    for wait in [0, DAY - 1] {
        s.env.ledger().set_timestamp(1_800_000_000 + wait);
        assert_eq!(queue(1), Err(Ok(err(Error::ReleasePending))), "{wait} s in");
    }

    // Execute three tranches a day apart: 25 left of 100.
    for day in 1..=3 {
        s.env.ledger().set_timestamp(1_800_000_000 + day * DAY);
        s.env.set_auths(&[]);
        s.escrow.execute_release(&s.campaign);
        if day < 3 {
            assert!(queue(25_0000000).is_ok());
        }
    }
    assert_eq!(s.escrow.balance(&s.campaign).escrowed, 25_0000000);

    // Above the balance, under the cap: refuse 25 + 1 unit once only 25 is left.
    sign(
        &s,
        &s.funder,
        "fund",
        (s.campaign.clone(),).into_val(&s.env),
    );
    fund_as(&s, &s.funder, 1, 30_0000000);
    assert_eq!(queue(25_0000002), Err(Ok(err(Error::AboveBalance))));
    assert!(queue(25_0000001).is_ok());
    assert_eq!(s.usdc.balance(&s.payout), 75_0000000);
}

// ---- fixed settings, no upgrade path -----------------------------------------------

#[test]
fn the_constructor_cannot_run_again() {
    let s = setup();
    let other = Address::generate(&s.env);
    s.env.mock_all_auths();
    let rerun = s.env.try_invoke_contract::<(), soroban_sdk::Error>(
        &s.escrow.address,
        &Symbol::new(&s.env, "__constructor"),
        (other.clone(), other.clone(), other.clone()).into_val(&s.env),
    );
    assert!(rerun.is_err(), "__constructor ran a second time");
    let config = s.escrow.config();
    assert_eq!(
        (config.admin, config.token, config.payout),
        (s.admin.clone(), s.usdc.address.clone(), s.payout.clone())
    );
}

#[test]
fn no_entry_point_changes_the_settings() {
    let s = setup();
    let before = s.escrow.config();
    s.env.mock_all_auths();
    let export = String::from_str(&s.env, "c0ffee00-0000-4000-8000-000000000002");
    s.escrow.queue_release(&s.campaign, &25_0000000);
    later(&s.env, DAY);
    s.escrow.execute_release(&s.campaign);
    s.escrow.anchor(&s.campaign, &export, &root(&s.env));
    s.escrow
        .fund(&s.campaign, &s.funder, &1_0000000, &1_0000000);
    s.escrow.refund(&s.campaign);
    let second = String::from_str(&s.env, "second-campaign");
    s.escrow.fund(&second, &s.stranger, &1_0000000, &1_0000000);
    s.escrow.reclaim(&second);
    assert_eq!(s.escrow.config(), before);
}

#[test]
fn the_source_has_no_upgrade_or_admin_change_path() {
    let src = include_str!("lib.rs");
    let code: std::string::String = src
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .collect::<std::vec::Vec<_>>()
        .join("\n");
    assert!(
        !code.contains("update_current_contract_wasm"),
        "the contract can replace its own code"
    );
    for name in [
        "fn upgrade",
        "fn set_admin",
        "fn transfer_ownership",
        "fn set_config",
        "fn set_payout",
    ] {
        assert!(!code.contains(name), "found `{name}`");
    }
    // Config is written once, by the constructor, and nowhere else.
    assert_eq!(
        code.matches("set(&DataKey::Config").count(),
        1,
        "DataKey::Config is written outside the constructor"
    );
    let ctor = code.find("fn __constructor").unwrap();
    let write = code.find("set(&DataKey::Config").unwrap();
    let next_fn = code[ctor + 1..].find("pub fn ").unwrap() + ctor + 1;
    assert!(
        write > ctor && write < next_fn,
        "the Config write isn't inside __constructor"
    );
}

// ---- every write extends the TTL of what it touches ---------------------------------

/// Advance the ledger so every entry's TTL falls under the threshold.
fn age(s: &Setup) {
    s.env
        .ledger()
        .with_mut(|l| l.sequence_number += TTL_EXTEND_TO - TTL_THRESHOLD + 1);
}

fn campaign_ttl(s: &Setup, campaign: &String) -> u32 {
    s.env.as_contract(&s.escrow.address, || {
        s.env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Campaign(campaign.clone()))
    })
}

fn instance_ttl(s: &Setup) -> u32 {
    s.env
        .as_contract(&s.escrow.address, || s.env.storage().instance().get_ttl())
}

fn assert_extended(s: &Setup, call: &str) {
    let to = TTL_EXTEND_TO.min(s.env.storage().max_ttl());
    assert_eq!(campaign_ttl(s, &s.campaign), to, "{call}: campaign entry");
    assert_eq!(instance_ttl(s), to, "{call}: contract instance");
}

#[test]
fn every_write_extends_the_ttl_of_what_it_touches() {
    let s = setup();
    s.env.mock_all_auths();
    let to = TTL_EXTEND_TO.min(s.env.storage().max_ttl());
    assert_extended(&s, "fund (first)");

    age(&s);
    assert!(
        campaign_ttl(&s, &s.campaign) < TTL_THRESHOLD,
        "aging didn't drop the TTL"
    );
    s.escrow
        .fund(&s.campaign, &s.funder, &1_0000000, &25_0000000);
    assert_extended(&s, "fund (again)");

    age(&s);
    s.escrow.queue_release(&s.campaign, &25_0000000);
    assert_extended(&s, "queue_release");

    // execute_release needs a day of wall-clock time; ledgers are aged separately.
    later(&s.env, DAY);
    age(&s);
    s.escrow.execute_release(&s.campaign);
    assert_extended(&s, "execute_release");

    age(&s);
    let export = String::from_str(&s.env, "c0ffee00-0000-4000-8000-000000000003");
    s.escrow.anchor(&s.campaign, &export, &root(&s.env));
    assert_extended(&s, "anchor");
    let anchor_ttl = s.env.as_contract(&s.escrow.address, || {
        s.env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Anchor(s.campaign.clone(), export.clone()))
    });
    assert_eq!(anchor_ttl, to, "anchor: the anchor entry");

    age(&s);
    s.escrow.refund(&s.campaign);
    assert_extended(&s, "refund");

    let second = String::from_str(&s.env, "second-campaign");
    s.escrow.fund(&second, &s.stranger, &1_0000000, &1_0000000);
    age(&s);
    s.escrow.reclaim(&second);
    assert_eq!(campaign_ttl(&s, &second), to, "reclaim: campaign entry");
    assert_eq!(instance_ttl(&s), to, "reclaim: contract instance");
}
