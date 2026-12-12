-- Marks automated and team test accounts, whose judgments stay out of dataset
-- exports and the quality report. Existing accounts start unmarked.
ALTER TABLE "users" ADD COLUMN "isTestAccount" BOOLEAN NOT NULL DEFAULT false;
