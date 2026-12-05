-- #302: the one-time welcome survey. All nullable, so existing rows stay valid
-- and a null welcomeSurveyAt means the survey is still pending.
ALTER TABLE "users" ADD COLUMN "surveyName" TEXT;
ALTER TABLE "users" ADD COLUMN "referredBy" TEXT;
ALTER TABLE "users" ADD COLUMN "firstTimeStellar" BOOLEAN;
ALTER TABLE "users" ADD COLUMN "firstTimeBlockchain" BOOLEAN;
ALTER TABLE "users" ADD COLUMN "welcomeSurveyAt" TIMESTAMP(3);
