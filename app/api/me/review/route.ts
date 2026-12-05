import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getLabelerSession, requireLabelerSession } from "@/lib/labeler-auth";

const REVIEW_TEXT_MAX = 500;

/**
 * The welcome review: a 1–5 rating and an optional comment, asked once, right
 * after the welcome survey (#302) is answered. It can be skipped; a skip is
 * recorded (reviewAt with no rating) so it is asked only once either way.
 */
export async function POST(req: NextRequest) {
  const userId = await getLabelerSession(req);
  const unauthorized = requireLabelerSession(userId);
  if (unauthorized) return unauthorized;

  let body: { skip?: unknown; rating?: unknown; text?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (body.skip === true) return save(userId!, { reviewAt: new Date() });

  const { rating } = body;
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ error: "invalid_rating", message: "Pick a rating from 1 to 5." }, { status: 400 });
  }
  if (body.text !== undefined && body.text !== null && typeof body.text !== "string") {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text.length > REVIEW_TEXT_MAX) {
    return NextResponse.json(
      { error: "text_too_long", message: `Keep it under ${REVIEW_TEXT_MAX} characters.` },
      { status: 400 },
    );
  }

  return save(userId!, { reviewRating: rating, reviewText: text || null, reviewAt: new Date() });
}

// Asked only after an answered survey, and only the first answer (or skip)
// counts: the write is conditional, so two tabs can't overwrite each other.
async function save(userId: string, data: { reviewRating?: number; reviewText?: string | null; reviewAt: Date }) {
  const saved = await prisma.user.updateMany({
    where: { id: userId, reviewAt: null, welcomeSurveyAt: { not: null }, surveyName: { not: null } },
    data,
  });
  if (saved.count === 0) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { reviewAt: true } });
    if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (user.reviewAt) return NextResponse.json({ error: "review_already_answered" }, { status: 409 });
    return NextResponse.json({ error: "review_not_open" }, { status: 409 });
  }
  return NextResponse.json({ success: true });
}
