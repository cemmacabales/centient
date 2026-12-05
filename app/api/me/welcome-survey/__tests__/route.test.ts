import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/labeler-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/labeler-auth")>();
  return { ...actual, getLabelerSession: vi.fn() };
});

import { POST } from "@/app/api/me/welcome-survey/route";
import { getLabelerSession } from "@/lib/labeler-auth";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createUser } from "@/tests/helpers/factories";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/me/welcome-survey", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const SOME_SESSION = "11111111-1111-1111-1111-111111111111";
const ANSWERS = { name: "  Ana   Reyes ", referredBy: "A friend from school", firstTimeStellar: true, firstTimeBlockchain: false };

beforeEach(async () => {
  await truncateAll();
  vi.mocked(getLabelerSession).mockReset();
});

describe("POST /api/me/welcome-survey", () => {
  it("returns 401 without a session", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(null);
    const res = await POST(makeReq(ANSWERS));
    expect(res.status).toBe(401);
  });

  it("returns 400 for a body that is not JSON", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    const res = await POST(makeReq("not json"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_body" });
  });

  it.each([["null", "null"], ["an array", "[]"], ["a number", "5"]])("returns 400 for a JSON body that is %s", async (_label, raw) => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    const res = await POST(makeReq(raw));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_body" });
  });

  it.each([
    ["a blank name", { ...ANSWERS, name: "   " }],
    ["no referral", { ...ANSWERS, referredBy: undefined }],
    ["a non-boolean Stellar answer", { ...ANSWERS, firstTimeStellar: "yes" }],
    ["no blockchain answer", { ...ANSWERS, firstTimeBlockchain: undefined }],
  ])("returns 400 for %s", async (_label, body) => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    const res = await POST(makeReq(body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("missing_required_fields");
  });

  it("returns 400 for answers that are too long", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    expect((await POST(makeReq({ ...ANSWERS, name: "x".repeat(81) }))).status).toBe(400);
    expect((await POST(makeReq({ ...ANSWERS, referredBy: "x".repeat(121) }))).status).toBe(400);
  });

  it("saves the answers once, tidying the whitespace", async () => {
    const user = await createUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);

    const res = await POST(makeReq(ANSWERS));
    expect(res.status).toBe(200);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.surveyName).toBe("Ana Reyes");
    expect(row.referredBy).toBe("A friend from school");
    expect(row.firstTimeStellar).toBe(true);
    expect(row.firstTimeBlockchain).toBe(false);
    expect(row.welcomeSurveyAt).toBeInstanceOf(Date);
    // The board name is a separate, opt-in field and stays untouched.
    expect(row.displayName).toBeNull();
  });

  it("refuses a second answer and keeps the first", async () => {
    const user = await createUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);
    await POST(makeReq(ANSWERS));

    const again = await POST(makeReq({ ...ANSWERS, name: "Someone Else" }));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "survey_already_answered" });
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.surveyName).toBe("Ana Reyes");
  });

  it("records a skip, after which the survey is closed", async () => {
    const user = await createUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);

    const res = await POST(makeReq({ skip: true }));
    expect(res.status).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.welcomeSurveyAt).toBeInstanceOf(Date);
    expect(row.surveyName).toBeNull();
    expect(row.referredBy).toBeNull();

    // A skip counts as the one time it's asked.
    expect((await POST(makeReq(ANSWERS))).status).toBe(409);
  });

  it("returns 401 for a session whose user no longer exists", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    const res = await POST(makeReq(ANSWERS));
    expect(res.status).toBe(401);
  });
});
