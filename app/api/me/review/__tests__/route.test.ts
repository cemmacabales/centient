import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/labeler-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/labeler-auth")>();
  return { ...actual, getLabelerSession: vi.fn() };
});

import { POST } from "@/app/api/me/review/route";
import { getLabelerSession } from "@/lib/labeler-auth";
import { getReviewSummary } from "@/lib/admin-data";
import { prisma, truncateAll } from "@/tests/helpers/db";
import { createUser } from "@/tests/helpers/factories";

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/me/review", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const SOME_SESSION = "11111111-1111-1111-1111-111111111111";

/** A user who has answered the welcome survey, so the review is open. */
async function surveyedUser() {
  const user = await createUser();
  await prisma.user.update({
    where: { id: user.id },
    data: { onboardingCompleted: true, surveyName: "Ana Reyes", referredBy: "a friend", welcomeSurveyAt: new Date() },
  });
  return user;
}

beforeEach(async () => {
  await truncateAll();
  vi.mocked(getLabelerSession).mockReset();
});

describe("POST /api/me/review", () => {
  it("returns 401 without a session", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(null);
    expect((await POST(makeReq({ rating: 4 }))).status).toBe(401);
  });

  it.each([["not JSON", "nope"], ["null", "null"], ["an array", "[]"]])("returns 400 for a body that is %s", async (_l, raw) => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    const res = await POST(makeReq(raw));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_body" });
  });

  it.each([["no rating", {}], ["0", { rating: 0 }], ["6", { rating: 6 }], ["3.5", { rating: 3.5 }], ['"4"', { rating: "4" }]])(
    "returns 400 for a rating of %s",
    async (_l, body) => {
      vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
      const res = await POST(makeReq(body));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_rating");
    },
  );

  it("returns 400 for a comment that is too long or not text", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    expect((await POST(makeReq({ rating: 4, text: "x".repeat(501) }))).status).toBe(400);
    expect((await POST(makeReq({ rating: 4, text: 12 }))).status).toBe(400);
  });

  it("is closed until the welcome survey closes, then open even after a skipped survey", async () => {
    const user = await createUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);
    const res = await POST(makeReq({ rating: 5 }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "review_not_open" });

    // A skipped survey (no name) still opens it.
    await prisma.user.update({ where: { id: user.id }, data: { welcomeSurveyAt: new Date() } });
    expect((await POST(makeReq({ rating: 5 }))).status).toBe(200);
  });

  it("saves the review once, trimming the comment", async () => {
    const user = await surveyedUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);

    expect((await POST(makeReq({ rating: 4, text: "  smooth so far  " }))).status).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.reviewRating).toBe(4);
    expect(row.reviewText).toBe("smooth so far");
    expect(row.reviewAt).toBeInstanceOf(Date);
    expect(row.reviewSynthetic).toBe(false);

    const again = await POST(makeReq({ rating: 1 }));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "review_already_answered" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).reviewRating).toBe(4);
  });

  it("stores an empty comment as null", async () => {
    const user = await surveyedUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);
    await POST(makeReq({ rating: 3, text: "   " }));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).reviewText).toBeNull();
  });

  it("records a skip, after which the review is closed", async () => {
    const user = await surveyedUser();
    vi.mocked(getLabelerSession).mockResolvedValue(user.id);
    expect((await POST(makeReq({ skip: true }))).status).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.reviewAt).toBeInstanceOf(Date);
    expect(row.reviewRating).toBeNull();
    expect((await POST(makeReq({ rating: 5 }))).status).toBe(409);
  });

  it("returns 401 for a session whose user no longer exists", async () => {
    vi.mocked(getLabelerSession).mockResolvedValue(SOME_SESSION);
    expect((await POST(makeReq({ rating: 4 }))).status).toBe(401);
  });
});

describe("getReviewSummary", () => {
  it("counts real reviews and leaves synthetic ones out", async () => {
    for (const [rating, synthetic] of [[5, false], [3, false], [1, true], [2, true]] as const) {
      const u = await surveyedUser();
      await prisma.user.update({
        where: { id: u.id },
        data: { reviewRating: rating, reviewAt: new Date(), reviewSynthetic: synthetic },
      });
    }
    const skipper = await surveyedUser();
    await prisma.user.update({ where: { id: skipper.id }, data: { reviewAt: new Date() } });

    expect(await getReviewSummary()).toEqual({ count: 2, skipped: 1, average: 4, byRating: [0, 0, 1, 0, 1] });
  });
});
