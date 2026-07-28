-- AlterTable
ALTER TABLE "Incident" ADD COLUMN     "aiGeneratedAt" TIMESTAMP(3),
ADD COLUMN     "aiModel" TEXT,
ADD COLUMN     "aiProbableRootCause" TEXT,
ADD COLUMN     "aiSuggestedActions" TEXT[],
ADD COLUMN     "aiSummary" TEXT;
