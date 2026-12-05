import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getLabelerSession, requireLabelerSession } from "@/lib/labeler-auth";

const NAME_MAX = 80;
const REFERRAL_MAX = 120;

/**
 * #302: the one-time welcome survey, asked after onboarding. It can be skipped;
 * a skip is recorded too (welcomeSurveyAt with no answers), so it is asked only
 * once either way. The answers are private to admins; `surveyName` is never the
 * board display name.
 */
export async function POST(req: NextRequest) {
  const userId = await getLabelerSession(req);
  const unauthorized = requireLabelerSession(userId);
  if (unauthorized) return unauthorized;

  let body: { skip?: unknown; name?: unknown; referredBy?: unknown; firstTimeStellar?: unknown; firstTimeBlockchain?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  // Valid JSON can still be null, an array or a scalar.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (body.skip === true) return save(userId!, { welcomeSurveyAt: new Date() });

  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
  const referredBy = typeof body.referredBy === "string" ? body.referredBy.trim().replace(/\s+/g, " ") : "";
  const { firstTimeStellar, firstTimeBlockchain } = body;

  if (!name || !referredBy || typeof firstTimeStellar !== "boolean" || typeof firstTimeBlockchain !== "boolean") {
    return NextResponse.json(
      { error: "missing_required_fields", message: "Please answer every question." },
      { status: 400 },
    );
  }
  if (name.length > NAME_MAX) {
    return NextResponse.json({ error: "name_too_long", message: `Keep your name under ${NAME_MAX} characters.` }, { status: 400 });
  }
  if (referredBy.length > REFERRAL_MAX) {
    return NextResponse.json(
      { error: "referral_too_long", message: `Keep this under ${REFERRAL_MAX} characters.` },
      { status: 400 },
    );
  }

  return save(userId!, { surveyName: name, referredBy, firstTimeStellar, firstTimeBlockchain, welcomeSurveyAt: new Date() });
}

// Only the first answer (or skip) counts: the write is conditional on the survey
// still being pending, so two tabs submitting at once can't overwrite each other.
async function save(
  userId: string,
  data: {
    surveyName?: string;
    referredBy?: string;
    firstTimeStellar?: boolean;
    firstTimeBlockchain?: boolean;
    welcomeSurveyAt: Date;
  },
) {
  const saved = await prisma.user.updateMany({ where: { id: userId, welcomeSurveyAt: null }, data });
  if (saved.count === 0) {
    const exists = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!exists) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return NextResponse.json({ error: "survey_already_answered" }, { status: 409 });
  }
  return NextResponse.json({ success: true });
}
