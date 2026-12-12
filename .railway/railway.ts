import { defineRailway, github, image, postgres, preserve, project, redis, service, volume } from "railway/iac";

// The whole centient-work project, imported with `railway config pull` (#218).
// Railway doesn't read this file during deploys: changes reach the project only
// through `railway config plan` then `railway config apply`. An apply deletes any
// resource this file leaves out, so every service, database and volume stays
// listed here, including the neutralized payout-reconcile-cron.
// Secrets stay in Railway: preserve() keeps each existing value untouched.

export default defineRailway(() => {
  const Postgres = postgres("Postgres", { region: "asia-southeast1-eqsg3a" });
  // No public TCP proxy (#217): every service reaches Postgres on the private
  // network. Leaving `tcpProxies` out doesn't delete a proxy (the plan ignores it),
  // so the old one was removed with Railway's delete-tcp-proxy. For operator
  // access, add `tcpProxies: { "5432": {} }`, plan and apply, do the work, then
  // delete that proxy again and drop the line. Its host and port change each time.
  Postgres.networking = { privateNetworkEndpoint: "postgres" };
  const Redis = redis("Redis", { region: "asia-southeast1-eqsg3a" });
  Redis.deploy = { startCommand: "/bin/sh -c \"rm -rf $RAILWAY_VOLUME_MOUNT_PATH/lost+found/ && exec docker-entrypoint.sh redis-server --requirepass $REDIS_PASSWORD --save 60 1 --dir $RAILWAY_VOLUME_MOUNT_PATH\"" };
  Redis.networking = { privateNetworkEndpoint: "redis" };
  const redisVolume = volume("redis-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "asia-southeast1-eqsg3a", sizeMB: 50000 });
  const postgresVolume = volume("postgres-volume", { alerts: { usage: { "100": {}, "80": {}, "95": {} } }, allowOnlineResize: true, region: "asia-southeast1-eqsg3a", sizeMB: 50000 });
  // No preDeploy: the co-signer must never run migrations (ADR-0001,
  // docs/cosigner-deployment.md).
  const cosigner = service("cosigner", {
    source: github("webnxt-2030/Centient", { branch: "staging", checkSuites: false }),
    build: { buildCommand: "npx prisma generate", buildEnvironment: "V3", builder: "RAILPACK", watchPatterns: ["services/cosigner/**", "lib/stellar/**", "lib/dataset-export/merkle.ts", "prisma/**", "package.json"] },
    start: "npm run cosign",
    healthcheck: "/health",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    // #253: the co-signer reads the escrow through RPC before signing a tranche or refund.
    env: { COSIGNER_DAILY_CAP_UNITS: preserve(), COSIGNER_DATABASE_URL: preserve(), COSIGNER_ISOLATION_LEVEL: preserve(), COSIGNER_SHARED_SECRET: preserve(), DATABASE_URL: preserve(), ESCROW_CONTRACT_ID: "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU", STELLAR_NETWORK: preserve(), STELLAR_POLICY_SIGNER_SECRET: preserve(), STELLAR_RPC_URL: "https://soroban-testnet.stellar.org", STELLAR_USDC_CODE: preserve(), STELLAR_USDC_ISSUER: preserve() },
  });
  const payoutReconcileCron = service("payout-reconcile-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'echo \"DISABLED: redundant with the in-process reconciler (lib/reconciler.ts). Delete this service.\"; exit 0'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { restartPolicyType: "NEVER" },
    env: { CRON_SECRET: preserve(), WEB_DOMAIN: preserve() },
  });
  // Both settings used to come from railway.json. Railpack installs the Node in
  // .node-version (#214); the pre-deploy migrates, then seeds when SEED_ON_DEPLOY=true.
  // .node-version is the only Node pin: don't add NODE_VERSION (or the Nixpacks-era
  // NIXPKGS_COMMIT) back to web's env.
  // STELLAR_RPC_URL (#244) is a literal, not a secret: Soroban reads go to SDF's
  // testnet RPC (D-7). /api/health/rpc shows whether web reaches it.
  // ESCROW_CONTRACT_ID (#247) is public too: the live campaign escrow from
  // docs/escrow-runbook.md. A fresh deployment (scripts/escrow/deploy.sh) moves it.
  // /api/health/escrow checks it holds the USDC SAC and answers to the payout account.
  // ESCROW_INDEX_START_LEDGER (#252): where the indexer's first run starts, before
  // the live escrow's first event (the #247 test fund, ledger 5998940).
  // SEP10_SIGNING_SECRET / SEP7_SIGNING_SECRET (#245) are fresh keys of their own,
  // set in the Railway dashboard: the app refuses to start if either is a payout
  // or reserve signer. Their public keys are in /.well-known/stellar.toml.
  // ESCROW_PARTNER_FUNDING (#254) gates "Fund with Varial": on since M2-T1 (#250),
  // the authorization-path suite, closed on 30 Nov.
  const web = service("web", {
    source: github("webnxt-2030/Centient", { branch: "staging", checkSuites: true }),
    build: { builder: "RAILPACK" },
    preDeploy: "npx prisma migrate deploy && if [ \"$SEED_ON_DEPLOY\" = \"true\" ]; then npx prisma db seed; else echo 'SEED_ON_DEPLOY not set — skipping seed'; fi",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    domains: ["beta.centient.work", "centient.work"],
    env: { ADMIN_JWT_SECRET: preserve(), ADMIN_SESSION_PASSWORD: preserve(), COSIGNER_ISOLATION_LEVEL: preserve(), COSIGNER_SHARED_SECRET: preserve(), COSIGNER_URL: preserve(), CRON_SECRET: preserve(), DAILY_PAYOUT_CAP_UNITS: preserve(), DATABASE_URL: preserve(), DISCORD_WEBHOOK_URL: preserve(), EMAIL_FROM: "Centient <centient@artisam.xyz>", ESCROW_CONTRACT_ID: "CDR5R7WRYSOTL5SWFL66L3N5ZRKODU6K3NFRX4V4TNCXPTFDNLDNIXUU", ESCROW_INDEX_START_LEDGER: "5998000", ESCROW_PARTNER_FUNDING: "on", ESCROW_UPKEEP_SECRET: preserve(), HEALTH_ALERT_COOLDOWN_MS: preserve(), NEXT_PUBLIC_APP_URL: preserve(), NEXT_PUBLIC_EXPLORER_URL: preserve(), NEXT_PUBLIC_GAMIFICATION: preserve(), NEXT_PUBLIC_LANTERN_ORIGINS: preserve(), NEXT_PUBLIC_POSTHOG_KEY: preserve(), NEXT_PUBLIC_REWARD_AMOUNT: preserve(), NEXT_PUBLIC_REWARD_TOKEN_DECIMALS: preserve(), NEXT_PUBLIC_REWARD_TOKEN_SYMBOL: preserve(), NEXT_PUBLIC_STELLAR_NETWORK: preserve(), NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: preserve(), PLATFORM_FEE_UNITS: "1500000", REDIS_URL: preserve(), RESEND_API_KEY: preserve(), RESEND_EMAIL_FROM: preserve(), SEED_ON_DEPLOY: preserve(), SEP10_SIGNING_SECRET: preserve(), SEP7_SIGNING_SECRET: preserve(), STELLAR_COLD_MIN_RETAIN_UNITS: preserve(), STELLAR_COLD_OPS_SIGNER_PUBLIC: preserve(), STELLAR_COLD_POLICY_SIGNER_PUBLIC: preserve(), STELLAR_COLD_RESERVE_ACCOUNT: preserve(), STELLAR_HOT_FLOAT_TARGET_UNITS: preserve(), STELLAR_HOT_FLOAT_TRIGGER_UNITS: preserve(), STELLAR_NETWORK: preserve(), STELLAR_OPS_SIGNER_SECRET: preserve(), STELLAR_PLATFORM_ACCOUNT: preserve(), STELLAR_POLICY_SIGNER_PUBLIC: preserve(), STELLAR_RPC_URL: "https://soroban-testnet.stellar.org", STELLAR_SPONSOR_SECRET: preserve(), STELLAR_USDC_CODE: preserve(), STELLAR_USDC_ISSUER: preserve(), ZENDER_API_KEY: preserve(), ZENDER_API_URL: "https://zender.artisam.xyz/api/v1" },
  });
  // Cron callers for the authenticated /api/cron/* routes (#222). Railway cron
  // runs at most every 5 minutes, so each wallet-health run calls the route five
  // times, starting each call 60 s after the last one started (the sleep runs
  // alongside the request): the runbook asks for at least one check per minute. All
  // of them read web's CRON_SECRET, so rotating it means changing only web.
  const cronSecret = web.env.CRON_SECRET;
  const walletHealthCron = service("wallet-health-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'fail=0; for i in 1 2 3 4 5; do [ $i -lt 5 ] && { sleep 60 & tick=$!; }; wget -q -T 20 -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/wallet-health\" || fail=1; echo; [ $i -lt 5 ] && wait $tick; done; exit $fail'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "*/5 * * * *", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: preserve() },
  });
  const payoutRetryCron = service("payout-retry-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'wget -q -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/payout-retry\"'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "*/5 * * * *", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: preserve() },
  });
  // Hourly, as the cold-reserve runbook suggests. The route only reports a refill
  // plan and never moves funds; a 503 or 500 fails the run in Railway.
  const reserveRefillCron = service("reserve-refill-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'wget -q -T 30 -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/reserve-refill\"'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "0 * * * *", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: "centient.work" },
  });
  // Monday 00:05 Asia/Manila (Sunday 16:05 UTC), just after a board week ends.
  // A backstop: the first board read of a new week closes the old one anyway.
  const weeklyBoardCron = service("weekly-board-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'wget -q -T 30 -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/weekly-board\"'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "5 16 * * 0", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: "centient.work" },
  });
  // Every 10 minutes (#260, ADR-0013): queue due unfinished-task reminders and
  // send due notices. Quiet hours and the daily limit live in the route, so a
  // run at night only pushes due rows to 08:00 Manila.
  const emailQueueCron = service("email-queue-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'wget -q -T 60 -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/email-queue\"'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "*/10 * * * *", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: "centient.work" },
  });

  // #252: index the campaign escrow's events from Stellar RPC every 5 minutes,
  // each exactly once. RPC keeps about 7 days, so a stopped indexer has days,
  // not minutes, before it would lose events; past that it alerts and stops.
  const escrowIndexCron = service("escrow-index-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'wget -q -T 60 -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/escrow-index\"'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "*/5 * * * *", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: "centient.work" },
  });

  // #263: hourly contract upkeep — execute due tranches, extend TTLs, alert on indexer lag.
  const escrowUpkeepCron = service("escrow-upkeep-cron", {
    source: image("alpine:3.21"),
    start: "sh -c 'wget -q -T 280 -O - --header=\"Authorization: Bearer $CRON_SECRET\" --post-data=\"\" \"https://$WEB_DOMAIN/api/cron/escrow-upkeep\"'",
    replicas: { "asia-southeast1-eqsg3a": 1 },
    deploy: { cronSchedule: "7 * * * *", restartPolicyType: "NEVER" },
    env: { CRON_SECRET: cronSecret, WEB_DOMAIN: "centient.work" },
  });

  return project("centient-work", {
    resources: [walletHealthCron, Postgres, Redis, cosigner, payoutReconcileCron, web, payoutRetryCron, reserveRefillCron, weeklyBoardCron, emailQueueCron, escrowIndexCron, escrowUpkeepCron, redisVolume, postgresVolume],
  });
});
