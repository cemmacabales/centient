import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCheck } = vi.hoisted(() => ({ mockCheck: vi.fn() }));

vi.mock("@/lib/stellar/escrow", () => ({ checkEscrow: mockCheck }));

import { GET } from "../route";

beforeEach(() => {
  mockCheck.mockReset();
});

describe("GET /api/health/escrow", () => {
  it("answers 200 with the escrow's settings when they check out", async () => {
    const check = {
      status: "ok",
      contractId: "C1",
      token: "C2",
      admin: "G1",
      payout: "G1",
    };
    mockCheck.mockResolvedValue(check);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual(check);
  });

  it("answers 200 where no escrow is configured", async () => {
    mockCheck.mockResolvedValue({ status: "unconfigured" });
    expect((await GET()).status).toBe(200);
  });

  it("answers 503 when the escrow is wrong or unreachable", async () => {
    mockCheck.mockResolvedValue({ status: "error", contractId: "C1", problem: "wrong_token" });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ problem: "wrong_token" });
  });
});
