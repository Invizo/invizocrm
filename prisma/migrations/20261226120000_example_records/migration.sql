-- CreateTable
CREATE TABLE "ExampleRecord" (
    "workspaceId" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,

    CONSTRAINT "ExampleRecord_pkey" PRIMARY KEY ("workspaceId","recordType","recordId")
);

-- AddForeignKey
ALTER TABLE "ExampleRecord" ADD CONSTRAINT "ExampleRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT separate_workspaces();
