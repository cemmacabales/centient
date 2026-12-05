-- Welcome review: asked once, right after an answered welcome survey (#302).
-- Nullable so existing rows stay valid; a null reviewAt means still pending.
ALTER TABLE "users" ADD COLUMN "reviewRating" INTEGER;
ALTER TABLE "users" ADD COLUMN "reviewText" TEXT;
ALTER TABLE "users" ADD COLUMN "reviewAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "reviewSynthetic" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD CONSTRAINT "users_reviewRating_range" CHECK ("reviewRating" IS NULL OR ("reviewRating" BETWEEN 1 AND 5));
