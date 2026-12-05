DROP INDEX "AnswerKey_shiftId_version_key";

CREATE UNIQUE INDEX "AnswerKey_examId_shiftId_version_key" ON "AnswerKey"("examId", "shiftId", "version");
