-- AlterTable
ALTER TABLE "ServiceHealth" ADD COLUMN     "lastError" TEXT;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "keepConversationsDays" INTEGER,
ADD COLUMN     "keepLeadsDays" INTEGER,
ADD COLUMN     "keepLogsDays" INTEGER,
ADD COLUMN     "sendingPausedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PartHealth" (
    "name" TEXT NOT NULL,
    "lastOkAt" TIMESTAMP(3),
    "lastErrorAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "PartHealth_pkey" PRIMARY KEY ("name")
);

SELECT separate_workspaces();

REVOKE ALL ON "PartHealth" FROM invizo_app;

-- Old history may be forgotten when an admin set a period, never less than a year back.
CREATE FUNCTION forget_history(before timestamp) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE gone integer;
BEGIN
  IF current_workspace() IS NULL THEN RAISE EXCEPTION 'no workspace set'; END IF;
  IF before > (now() AT TIME ZONE 'UTC') - interval '365 days' THEN RAISE EXCEPTION 'history is kept for at least a year'; END IF;
  DELETE FROM "ChangeEntry" WHERE "workspaceId" = current_workspace() AND "createdAt" < before;
  GET DIAGNOSTICS gone = ROW_COUNT;
  RETURN gone;
END $$;
REVOKE ALL ON FUNCTION forget_history(timestamp) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION forget_history(timestamp) TO invizo_app;
