import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetDailyPayoutCapUnits,
  mockGetPayoutActivitySince,
  mockGetRolling24hPayoutSum,
  mockGetWalletHealth,
  mockLoadReserveRefillStatus,
  mockParseReserveRefillPolicy,
  mockPayoutJobCount,
  mockRedisDel,
  mockRedisGet,
  mockRedisSet,
  mockSendAlert,
  mockCheckSignerSets,
} = vi.hoisted(() => ({
  mockCheckSignerSets: vi.fn(),
  mockGetDailyPayoutCapUnits: vi.fn(),
  mockGetPayoutActivitySince: vi.fn(),
  mockGetRolling24hPayoutSum: vi.fn(),
  mockGetWalletHealth: vi.fn(),
  mockLoadReserveRefillStatus: vi.fn(),
  mockParseReserveRefillPolicy: vi.fn(),
  mockPayoutJobCount: vi.fn(),
  mockRedisDel: vi.fn(),
  mockRedisGet: vi.fn(),
  mockRedisSet: vi.fn(),
  mockSendAlert: vi.fn(),
}));

vi.mock("../prisma", () => ({
  default: {
    payoutJob: { count: mockPayoutJobCount },
  },
}));

// Only the data sources are mocked. The shared cap threshold parser and alert
// builder stay real so this suite exercises the same copy the payout path emits.
vi.mock("../payout-cap", async (importActual) => ({
  ...(await importActual<typeof import("../payout-cap")>()),
  getDailyPayoutCapUnits: mockGetDailyPayoutCapUnits,
  getPayoutActivitySince: mockGetPayoutActivitySince,
  getRolling24hPayoutSum: mockGetRolling24hPayoutSum,
}));

vi.mock("../stellar/balance", () => ({
  getWalletHealth: mockGetWalletHealth,
}));

vi.mock("../stellar/reserve-refill", () => ({
  loadReserveRefillStatus: mockLoadReserveRefillStatus,
  parseReserveRefillPolicy: mockParseReserveRefillPolicy,
}));

vi.mock("../redis", () => ({
  redis: {
    del: mockRedisDel,
    get: mockRedisGet,
    set: mockRedisSet,
  },
}));

// #249: the signer reads are stubbed; the alert mapping stays real.
vi.mock("../stellar/signer-monitor", async (importActual) => ({
  ...(await importActual<typeof import("../stellar/signer-monitor")>()),
  checkSignerSets: mockCheckSignerSets,
}));

vi.mock("../health-alert", () => ({
  sendDedupedDiscordAlert: mockSendAlert,
}));

import {
  evaluateHealthAlerts,
  getHealthMonitorSnapshot,
  parseHealthMonitorThresholds,
  runHealthMonitor,
  type HealthMonitorInput,
  type HealthMonitorThresholds,
} from "../health-monitor";

beforeEach(() => {
  vi.resetAllMocks();
  mockGetWalletHealth.mockResolvedValue(healthyWallet());
  mockGetPayoutActivitySince.mockResolvedValue({ count: 0, volumeUnits: 0n });
  mockPayoutJobCount.mockResolvedValue(0);
  mockGetDailyPayoutCapUnits.mockReturnValue(2_000_000_000n);
  mockGetRolling24hPayoutSum.mockResolvedValue(0n);
  mockParseReserveRefillPolicy.mockReturnValue({});
  mockLoadReserveRefillStatus.mockResolvedValue({
    status: "healthy",
    hotBalanceUnits: 1_000_000_000n,
    coldBalanceUnits: 2_000_000_000n,
  });
  mockRedisDel.mockResolvedValue(1);
  mockSendAlert.mockResolvedValue("sent");
  mockCheckSignerSets.mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const THRESHOLDS: HealthMonitorThresholds = {
  payoutWindowMinutes: 60,
  payoutCountThreshold: 100,
  payoutVolumeUnitsThreshold: 1_000_000_000n,
  failureWindowMinutes: 15,
  failureCountThreshold: 3,
  capPercentThreshold: 80,
  refillOverdueMinutes: 30,
};

function healthyWallet() {
  return {
    address: "GPLATFORM",
    monitoringStatus: "healthy" as const,
    usdcBalance: "500.0000",
    xlmBalance: "20.0000",
    availableXlmBalance: "20.0000",
    baseReserveXlm: "0.5000",
    minimumBalanceXlm: "1.0000",
    nativeSellingLiabilitiesXlm: "0.0000",
    numSubentries: 0,
    numSponsoring: 0,
    numSponsored: 0,
    sponsoredReserveXlm: "0.0000",
    rewardTokenSymbol: "USDC",
    healthy: true,
    warnings: [],
    pages: [],
    assetStatus: { usdc: "healthy" as const, xlm: "healthy" as const },
    thresholds: { warnUsdc: 50, pageUsdc: 10, warnXlm: 5, pageXlm: 2 },
  };
}

function healthyInput(overrides: Partial<HealthMonitorInput> = {}): HealthMonitorInput {
  return {
    wallet: healthyWallet(),
    payoutCount: 10,
    payoutVolumeUnits: 100_000_000n,
    failedPayoutCount: 0,
    dailyCapUnits: 2_000_000_000n,
    dailySpentUnits: 200_000_000n,
    reserveStatus: "healthy",
    refillDueSinceMs: null,
    payoutStatus: "healthy",
    reserveMonitoringStatus: "healthy",
    refillTimerStatus: "healthy",
    nowMs: 1_700_000_000_000,
    ...overrides,
  };
}

describe("parseHealthMonitorThresholds", () => {
  it("reads every anomaly threshold from environment input", () => {
    expect(
      parseHealthMonitorThresholds({
        HEALTH_PAYOUT_WINDOW_MINUTES: "30",
        HEALTH_PAYOUT_COUNT_THRESHOLD: "40",
        HEALTH_PAYOUT_VOLUME_UNITS_THRESHOLD: "500000000",
        HEALTH_FAILURE_WINDOW_MINUTES: "10",
        HEALTH_FAILURE_COUNT_THRESHOLD: "4",
        HEALTH_CAP_PERCENT_THRESHOLD: "85",
        HEALTH_REFILL_OVERDUE_MINUTES: "45",
      }),
    ).toEqual({
      payoutWindowMinutes: 30,
      payoutCountThreshold: 40,
      payoutVolumeUnitsThreshold: 500_000_000n,
      failureWindowMinutes: 10,
      failureCountThreshold: 4,
      capPercentThreshold: 85,
      refillOverdueMinutes: 45,
    });
  });
});

describe("evaluateHealthAlerts", () => {
  it("reports payout-rate and payout-volume spikes independently", () => {
    const alerts = evaluateHealthAlerts(
      healthyInput({ payoutCount: 100, payoutVolumeUnits: 1_000_000_000n }),
      THRESHOLDS,
    );

    expect(alerts.map((alert) => alert.key)).toEqual([
      "payout-rate-spike",
      "payout-volume-spike",
    ]);
  });

  it("reports the daily cap exactly at the configured percentage", () => {
    const alerts = evaluateHealthAlerts(
      healthyInput({ dailySpentUnits: 1_600_000_000n }),
      THRESHOLDS,
    );

    expect(alerts.map((alert) => alert.key)).toContain("payout-cap");
  });

  it("emits the same payout-cap copy the payout path emits", () => {
    const [alert] = evaluateHealthAlerts(
      healthyInput({ dailySpentUnits: 1_600_000_000n }),
      THRESHOLDS,
    ).filter((candidate) => candidate.key === "payout-cap");

    expect(alert).toEqual({
      key: "payout-cap",
      severity: "WARN",
      title: "Daily payout cap is approaching",
      lines: ["80% consumed", "1600000000 of 2000000000 units spent", "400000000 units remain"],
    });
  });

  it("honours a fractional cap threshold the payout path would accept", () => {
    expect(
      parseHealthMonitorThresholds({ HEALTH_CAP_PERCENT_THRESHOLD: "80.5" }).capPercentThreshold,
    ).toBe(80.5);
    expect(
      evaluateHealthAlerts(healthyInput({ dailySpentUnits: 1_600_000_000n }), {
        ...THRESHOLDS,
        capPercentThreshold: 80.5,
      }).map((candidate) => candidate.key),
    ).not.toContain("payout-cap");
  });

  it("reports repeated permanent payout failures", () => {
    const alerts = evaluateHealthAlerts(
      healthyInput({ failedPayoutCount: 3 }),
      THRESHOLDS,
    );

    expect(alerts.map((alert) => alert.key)).toContain("repeated-payout-failures");
  });

  it("reports a refill that remains required beyond the overdue window", () => {
    const nowMs = 1_700_000_000_000;
    const alerts = evaluateHealthAlerts(
      healthyInput({
        reserveStatus: "refill_required",
        refillDueSinceMs: nowMs - 30 * 60 * 1000,
        nowMs,
      }),
      THRESHOLDS,
    );

    expect(alerts.map((alert) => alert.key)).toContain("reserve-refill-overdue");
  });

  it("returns no alerts when every metric is below threshold", () => {
    expect(evaluateHealthAlerts(healthyInput(), THRESHOLDS)).toEqual([]);
  });
});

describe("getHealthMonitorSnapshot", () => {
  it.each(["set", "get", "delete"])("bounds refill-timer %s and blocks newer mutations until a late command settles", async (operation) => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    if (operation !== "delete") mockLoadReserveRefillStatus.mockResolvedValue({
      status: "refill_required", hotBalanceUnits: 100n, coldBalanceUnits: 200n,
    });
    mockRedisSet.mockResolvedValue("OK");
    mockRedisGet.mockResolvedValue("1700000000000");
    const command = operation === "set" ? mockRedisSet : operation === "get" ? mockRedisGet : mockRedisDel;
    let finish!: (value: any) => void;
    command.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let snapshot: Awaited<ReturnType<typeof getHealthMonitorSnapshot>> | undefined;
    const pending = getHealthMonitorSnapshot().then((result) => { snapshot = result; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(snapshot?.metrics.sourceStatus.refillTimer).toBe("error");
    expect(snapshot?.metrics.refillDueSince).toBeNull();
    await pending;
    const calls = mockRedisSet.mock.calls.length + mockRedisGet.mock.calls.length + mockRedisDel.mock.calls.length;
    expect((await getHealthMonitorSnapshot()).metrics.sourceStatus.refillTimer).toBe("error");
    expect(mockRedisSet.mock.calls.length + mockRedisGet.mock.calls.length + mockRedisDel.mock.calls.length).toBe(calls);
    finish(operation === "delete" ? 1 : "1700000000000");
    await Promise.resolve(); await Promise.resolve();
    expect((await getHealthMonitorSnapshot()).metrics.sourceStatus.refillTimer).toBe("healthy");
  });

  it("combines live rail metrics and preserves the first time a refill became due", async () => {
    const nowMs = Date.parse("2026-09-08T00:00:00.000Z");
    const dueSinceMs = nowMs - 31 * 60 * 1000;
    mockGetWalletHealth.mockResolvedValue({
      address: "GPLATFORM",
      monitoringStatus: "healthy",
      usdcBalance: "5.0000",
      xlmBalance: "6.0000",
      availableXlmBalance: "1.0000",
      numSponsoring: 10,
      sponsoredReserveXlm: "5.0000",
      rewardTokenSymbol: "USDC",
      healthy: false,
      warnings: [],
      pages: ["USDC low", "XLM low"],
      assetStatus: { usdc: "page", xlm: "page" },
      thresholds: { warnUsdc: 50, pageUsdc: 10, warnXlm: 5, pageXlm: 2 },
    });
    mockGetPayoutActivitySince.mockResolvedValue({
      count: 100,
      volumeUnits: 1_000_000_000n,
    });
    mockPayoutJobCount.mockResolvedValue(3);
    mockGetDailyPayoutCapUnits.mockReturnValue(2_000_000_000n);
    mockGetRolling24hPayoutSum.mockResolvedValue(1_600_000_000n);
    mockLoadReserveRefillStatus.mockResolvedValue({
      status: "refill_required",
      amountUnits: 750_000_000n,
      hotBalanceUnits: 250_000_000n,
      coldBalanceUnits: 2_000_000_000n,
      coldAfterUnits: 1_250_000_000n,
    });
    mockRedisSet.mockResolvedValue(null);
    mockRedisGet.mockResolvedValue(String(dueSinceMs));

    const snapshot = await getHealthMonitorSnapshot({ nowMs, thresholds: THRESHOLDS });

    expect(snapshot.metrics).toMatchObject({
      payoutCount: 100,
      payoutVolumeUnits: "1000000000",
      failedPayoutCount: 3,
      dailyCapUnits: "2000000000",
      dailySpentUnits: "1600000000",
      dailyCapPercent: 80,
      reserveStatus: "refill_required",
      hotBalanceUnits: "250000000",
      coldBalanceUnits: "2000000000",
      refillDueSince: "2026-09-07T23:29:00.000Z",
      sourceStatus: {
        wallet: "healthy",
        payouts: "healthy",
        reserve: "healthy",
        refillTimer: "healthy",
      },
    });
    expect(snapshot.alerts.map((alert) => alert.key)).toEqual([
      "wallet-usdc-page",
      "wallet-xlm-page",
      "payout-rate-spike",
      "payout-volume-spike",
      "payout-cap",
      "repeated-payout-failures",
      "reserve-refill-overdue",
    ]);
    expect(mockRedisSet).toHaveBeenCalledWith(
      "t2p:reserve-refill:due-since",
      String(nowMs),
      "NX",
    );
  });

  it("clears the refill-due marker after the reserve becomes healthy", async () => {
    const snapshot = await getHealthMonitorSnapshot({
      nowMs: 1_700_000_000_000,
      thresholds: THRESHOLDS,
    });

    expect(snapshot.metrics.refillDueSince).toBeNull();
    expect(snapshot.alerts).toEqual([]);
    expect(mockRedisDel).toHaveBeenCalledWith("t2p:reserve-refill:due-since");
  });

  it("marks every payout metric unavailable when a payout query fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockGetPayoutActivitySince.mockRejectedValueOnce(new Error("database unavailable"));

    const snapshot = await getHealthMonitorSnapshot({
      nowMs: 1_700_000_000_000,
      thresholds: THRESHOLDS,
    });

    expect(snapshot.metrics).toMatchObject({
      payoutCount: null,
      payoutVolumeUnits: null,
      failedPayoutCount: null,
      dailyCapUnits: "2000000000",
      dailySpentUnits: null,
      dailyCapPercent: null,
      sourceStatus: { payouts: "error" },
    });
    expect(snapshot.alerts.map((alert) => alert.key)).toEqual([
      "payout-monitoring-unavailable",
    ]);
    consoleError.mockRestore();
  });

  it("distinguishes missing reserve configuration from a runtime failure", async () => {
    mockParseReserveRefillPolicy.mockImplementationOnce(() => {
      throw new Error("STELLAR_COLD_RESERVE_ACCOUNT is required");
    });

    const snapshot = await getHealthMonitorSnapshot({
      nowMs: 1_700_000_000_000,
      thresholds: THRESHOLDS,
    });

    expect(snapshot.metrics).toMatchObject({
      reserveStatus: "unconfigured",
      hotBalanceUnits: null,
      coldBalanceUnits: null,
      refillDueSince: null,
      sourceStatus: { reserve: "unconfigured", refillTimer: "unconfigured" },
    });
    expect(snapshot.alerts.map((alert) => alert.key)).toEqual([
      "reserve-monitoring-unconfigured",
    ]);
    expect(mockLoadReserveRefillStatus).not.toHaveBeenCalled();
  });

  it("marks reserve metrics unavailable when Horizon lookup fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoadReserveRefillStatus.mockRejectedValueOnce(new Error("Horizon unavailable"));

    const snapshot = await getHealthMonitorSnapshot({
      nowMs: 1_700_000_000_000,
      thresholds: THRESHOLDS,
    });

    expect(snapshot.metrics).toMatchObject({
      reserveStatus: null,
      hotBalanceUnits: null,
      coldBalanceUnits: null,
      refillDueSince: null,
      sourceStatus: { reserve: "error", refillTimer: "unconfigured" },
    });
    expect(snapshot.alerts.map((alert) => alert.key)).toEqual([
      "reserve-monitoring-unavailable",
    ]);
    consoleError.mockRestore();
  });

  it("preserves reserve metrics but marks the refill timer unavailable on Redis failure", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoadReserveRefillStatus.mockResolvedValueOnce({
      status: "refill_required",
      amountUnits: 750_000_000n,
      hotBalanceUnits: 250_000_000n,
      coldBalanceUnits: 2_000_000_000n,
      coldAfterUnits: 1_250_000_000n,
    });
    mockRedisSet.mockRejectedValueOnce(new Error("Redis unavailable"));

    const snapshot = await getHealthMonitorSnapshot({
      nowMs: 1_700_000_000_000,
      thresholds: THRESHOLDS,
    });

    expect(snapshot.metrics).toMatchObject({
      reserveStatus: "refill_required",
      hotBalanceUnits: "250000000",
      coldBalanceUnits: "2000000000",
      refillDueSince: null,
      sourceStatus: { reserve: "healthy", refillTimer: "error" },
    });
    expect(snapshot.alerts.map((alert) => alert.key)).toEqual([
      "refill-timer-unavailable",
    ]);
    consoleError.mockRestore();
  });
});

describe("runHealthMonitor", () => {
  it("delivers every active alert through the shared dedupe boundary", async () => {
    mockGetWalletHealth.mockResolvedValue({
      address: "GPLATFORM",
      monitoringStatus: "healthy",
      usdcBalance: "5.0000",
      xlmBalance: "20.0000",
      availableXlmBalance: "20.0000",
      numSponsoring: 0,
      sponsoredReserveXlm: "0.0000",
      rewardTokenSymbol: "USDC",
      healthy: false,
      warnings: [],
      pages: ["USDC low"],
      assetStatus: { usdc: "page", xlm: "healthy" },
      thresholds: { warnUsdc: 50, pageUsdc: 10, warnXlm: 5, pageXlm: 2 },
    });
    mockRedisDel.mockResolvedValue(0);

    const result = await runHealthMonitor({
      nowMs: 1_700_000_000_000,
      thresholds: THRESHOLDS,
    });

    expect(result.deliveries).toEqual([{ key: "wallet-usdc-page", status: "sent" }]);
    expect(mockSendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ key: "wallet-usdc-page" }),
    );
  });

  it("pages through the alert channel when a signer set changes (#249)", async () => {
    mockRedisDel.mockResolvedValue(0);
    const change = {
      role: "payout",
      account: "GPLATFORM",
      status: "changed",
      differences: ["signer added GATTAC…KKKK (weight 1)"],
      current: null,
      baseline: { approvedBy: "owner", approvedAt: "2026-12-14T00:00:00.000Z" },
      latestLedger: 1,
      reason: null,
    };
    mockCheckSignerSets.mockResolvedValue([change]);

    const result = await runHealthMonitor({ nowMs: 1_700_000_000_000, thresholds: THRESHOLDS });

    expect(result.signers).toEqual([change]);
    expect(result.deliveries).toContainEqual({ key: "signer-set-changed:payout", status: "sent" });
    expect(mockSendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ key: "signer-set-changed:payout", severity: "PAGE" }),
    );
  });

  it("attempts a monitoring page before rethrowing an unexpected snapshot failure", async () => {
    mockGetDailyPayoutCapUnits.mockImplementationOnce(() => {
      throw new Error("unexpected assembly failure");
    });

    await expect(
      runHealthMonitor({ nowMs: 1_700_000_000_000, thresholds: THRESHOLDS }),
    ).rejects.toThrow("unexpected assembly failure");
    expect(mockSendAlert).toHaveBeenCalledTimes(1);
    expect(mockSendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "health-monitor-unavailable",
        severity: "PAGE",
      }),
    );
  });
});
