CREATE SEQUENCE IF NOT EXISTS "application_no_seq";

ALTER TABLE "Application" ADD COLUMN "applicationNo" TEXT;

WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY "createdAt", id) AS n
  FROM "Application"
)
UPDATE "Application" AS a
SET "applicationNo" = 'APP' || LPAD(numbered.n::text, 6, '0')
FROM numbered
WHERE a.id = numbered.id;

SELECT setval(
  'application_no_seq',
  GREATEST((SELECT COUNT(*) FROM "Application"), 1),
  (SELECT COUNT(*) FROM "Application") > 0
);

ALTER TABLE "Application" ALTER COLUMN "applicationNo" SET NOT NULL;

CREATE UNIQUE INDEX "Application_applicationNo_key" ON "Application"("applicationNo");
