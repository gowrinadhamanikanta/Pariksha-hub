-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Projection" (
    "applicationId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "applicantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dob" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "preferences" JSONB NOT NULL,
    "needsGroundFloor" BOOLEAN NOT NULL,
    "needsScribe" BOOLEAN NOT NULL,
    "photoKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Projection_pkey" PRIMARY KEY ("applicationId")
);

-- CreateTable
CREATE TABLE "Centre" (
    "key" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "centreId" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "seats" INTEGER NOT NULL,
    "groundFloorSeats" INTEGER NOT NULL,
    "scribeSlots" INTEGER NOT NULL,

    CONSTRAINT "Centre_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Shift" (
    "key" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "startsAt" TEXT NOT NULL,

    CONSTRAINT "Shift_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AllocationRun" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AllocationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Seat" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "centreId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "seatNo" INTEGER NOT NULL,
    "groundFloor" BOOLEAN NOT NULL,
    "scribe" BOOLEAN NOT NULL,

    CONSTRAINT "Seat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdmitCard" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "qrToken" TEXT NOT NULL,
    "centreId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "seatNo" INTEGER NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdmitCard_pkey" PRIMARY KEY ("id")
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
CREATE INDEX "Projection_examId_idx" ON "Projection"("examId");

-- CreateIndex
CREATE INDEX "Centre_examId_idx" ON "Centre"("examId");

-- CreateIndex
CREATE UNIQUE INDEX "Centre_examId_centreId_key" ON "Centre"("examId", "centreId");

-- CreateIndex
CREATE INDEX "Shift_examId_idx" ON "Shift"("examId");

-- CreateIndex
CREATE UNIQUE INDEX "Shift_examId_shiftId_key" ON "Shift"("examId", "shiftId");

-- CreateIndex
CREATE INDEX "AllocationRun_examId_idx" ON "AllocationRun"("examId");

-- CreateIndex
CREATE INDEX "Seat_examId_applicationId_idx" ON "Seat"("examId", "applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "Seat_runId_applicationId_key" ON "Seat"("runId", "applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "Seat_runId_centreId_shiftId_seatNo_key" ON "Seat"("runId", "centreId", "shiftId", "seatNo");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_jobId_key" ON "AdmitCard"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_qrToken_key" ON "AdmitCard"("qrToken");

-- CreateIndex
CREATE INDEX "AdmitCard_applicationId_status_idx" ON "AdmitCard"("applicationId", "status");

-- CreateIndex
CREATE INDEX "AdmitCard_examId_idx" ON "AdmitCard"("examId");

-- CreateIndex
CREATE INDEX "Outbox_publishedAt_idx" ON "Outbox"("publishedAt");

