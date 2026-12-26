-- The privacy wording above a visitor's details, and whether the chat asks for them.
ALTER TABLE "SupportWidget" ADD COLUMN "askDetails" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "privacyText" TEXT,
ADD COLUMN "privacyUrl" TEXT;
