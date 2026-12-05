-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Batch" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "received" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sheet" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL DEFAULT '',
    "shiftId" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "imageKey" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "dob" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerKey" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "questions" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoreRow" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "normVersion" INTEGER NOT NULL DEFAULT 0,
    "rawQuarters" INTEGER NOT NULL,
    "wrongCount" INTEGER NOT NULL,
    "normalised" TEXT NOT NULL DEFAULT '0.00',
    "details" JSONB NOT NULL,
    "dob" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScoreRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NormVersion" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "triggerKeyId" TEXT NOT NULL,
    "shiftStats" JSONB NOT NULL,
    "overallMean" TEXT NOT NULL,
    "overallSd" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NormVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Publication" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "publishAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Publication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Inbox" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Inbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Outbox" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "traceId" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Batch_hubId_batchId_key" ON "Batch"("hubId", "batchId");

-- CreateIndex
CREATE INDEX "Sheet_examId_shiftId_idx" ON "Sheet"("examId", "shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "Sheet_hubId_batchId_seq_key" ON "Sheet"("hubId", "batchId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "Sheet_applicationId_shiftId_key" ON "Sheet"("applicationId", "shiftId");

-- CreateIndex
CREATE INDEX "AnswerKey_examId_idx" ON "AnswerKey"("examId");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKey_shiftId_version_key" ON "AnswerKey"("shiftId", "version");

-- CreateIndex
CREATE INDEX "ScoreRow_applicationId_idx" ON "ScoreRow"("applicationId");

-- CreateIndex
CREATE INDEX "ScoreRow_examId_keyVersion_idx" ON "ScoreRow"("examId", "keyVersion");

-- CreateIndex
CREATE UNIQUE INDEX "ScoreRow_sheetId_keyVersion_key" ON "ScoreRow"("sheetId", "keyVersion");

-- CreateIndex
CREATE UNIQUE INDEX "NormVersion_triggerKeyId_key" ON "NormVersion"("triggerKeyId");

-- CreateIndex
CREATE UNIQUE INDEX "NormVersion_examId_version_key" ON "NormVersion"("examId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Publication_examId_revision_key" ON "Publication"("examId", "revision");

-- CreateIndex
CREATE INDEX "Outbox_publishedAt_idx" ON "Outbox"("publishedAt");

