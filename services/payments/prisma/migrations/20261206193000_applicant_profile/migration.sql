ALTER TABLE "Applicant" ADD COLUMN "gender" TEXT NOT NULL DEFAULT 'unspecified';
ALTER TABLE "Applicant" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'general';
ALTER TABLE "Applicant" ADD COLUMN "annualIncome" INTEGER NOT NULL DEFAULT 0;
