-- Websites, conversations, help center, chatbot and chat flows.
-- CreateEnum
CREATE TYPE "SupportLevel" AS ENUM ('manager', 'agent', 'junior');

-- CreateEnum
CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'PENDING', 'SOLVED');

-- CreateEnum
CREATE TYPE "SupportTicketPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "SupportTicketChannel" AS ENUM ('CHAT');

-- CreateEnum
CREATE TYPE "SupportAuthorType" AS ENUM ('VISITOR', 'AGENT', 'NOTE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "HelpArticleStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "BotSourceKind" AS ENUM ('ARTICLES', 'TEXT', 'URL');

-- CreateEnum
CREATE TYPE "BotSourceStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "BotTurnOutcome" AS ENUM ('ANSWERED', 'REFUSED', 'ROUTED');

-- AlterTable
ALTER TABLE "Membership" ADD COLUMN     "supportLevel" "SupportLevel";

-- CreateTable
CREATE TABLE "Website" (
    "id" SERIAL NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "url" TEXT,
    "logo" TEXT,
    "supportCode" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Website_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportWorkspaceSettings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "firstReplyMinutes" JSONB NOT NULL DEFAULT '{"LOW":1440,"NORMAL":480,"HIGH":120,"URGENT":60}',
    "businessHours" JSONB NOT NULL DEFAULT '{"timezone":"UTC","days":{"mon":[540,1020],"tue":[540,1020],"wed":[540,1020],"thu":[540,1020],"fri":[540,1020],"sat":null,"sun":null}}',
    "topicRouting" JSONB NOT NULL DEFAULT '{}',
    "agentOnlyTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resolutionMinutes" JSONB NOT NULL DEFAULT '{"LOW":4320,"NORMAL":1440,"HIGH":480,"URGENT":240}',
    "translateEnabled" BOOLEAN NOT NULL DEFAULT false,
    "teamLanguage" TEXT NOT NULL DEFAULT 'en',
    "translateReview" BOOLEAN NOT NULL DEFAULT true,
    "translateMark" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportWorkspaceSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportSettings" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "firstReplyMinutes" JSONB,
    "resolutionMinutes" JSONB,
    "businessHours" JSONB,
    "translateCustom" BOOLEAN NOT NULL DEFAULT false,
    "nextTicketNumber" INTEGER NOT NULL DEFAULT 1,
    "translateEnabled" BOOLEAN NOT NULL DEFAULT false,
    "teamLanguage" TEXT NOT NULL DEFAULT 'en',
    "translateReview" BOOLEAN NOT NULL DEFAULT true,
    "translateMark" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportTag" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportMacro" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER,
    "name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportMacro_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportTicket" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "visitorKey" TEXT,
    "visitorId" TEXT,
    "contactId" TEXT,
    "leadId" TEXT,
    "propertyId" TEXT,
    "page" TEXT,
    "requesterEmail" TEXT,
    "requesterName" TEXT,
    "requesterPhone" TEXT,
    "awayEmailAt" TIMESTAMP(3),
    "awayEmailState" TEXT,
    "subject" TEXT NOT NULL,
    "status" "SupportTicketStatus" NOT NULL DEFAULT 'OPEN',
    "priority" "SupportTicketPriority" NOT NULL DEFAULT 'NORMAL',
    "channel" "SupportTicketChannel" NOT NULL,
    "assigneeId" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isSpam" BOOLEAN NOT NULL DEFAULT false,
    "visitorLanguage" TEXT,
    "translateOff" BOOLEAN NOT NULL DEFAULT false,
    "translatedSubject" TEXT,
    "dueAt" TIMESTAMP(3),
    "firstResponseAt" TIMESTAMP(3),
    "solvedAt" TIMESTAMP(3),
    "snoozedUntil" TIMESTAMP(3),
    "snoozedById" TEXT,
    "summary" JSONB,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessageAuthor" "SupportAuthorType",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportEventEndpoint" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "urlEncrypted" TEXT NOT NULL,
    "urlHint" TEXT NOT NULL,
    "secretEncrypted" TEXT,
    "events" TEXT[],
    "includePreview" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "pausedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportEventEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportEventDelivery" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "endpointId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastStatusCode" INTEGER,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportEventDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportMessage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "ticketId" TEXT NOT NULL,
    "authorType" "SupportAuthorType" NOT NULL,
    "authorUserId" TEXT,
    "body" TEXT NOT NULL,
    "attachments" JSONB,
    "translation" JSONB,
    "threadId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportMention" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "ticketId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "byUserId" TEXT,
    "snippet" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "SupportMention_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportNotificationState" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "ticketId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "SupportNotificationState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportReadState" (
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "favorite" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SupportReadState_pkey" PRIMARY KEY ("userId","ticketId")
);

-- CreateTable
CREATE TABLE "SupportCounter" (
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SupportCounter_pkey" PRIMARY KEY ("workspaceId","websiteId","key","period")
);

-- CreateTable
CREATE TABLE "HelpCollection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HelpCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HelpArticle" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "collectionId" TEXT,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "HelpArticleStatus" NOT NULL DEFAULT 'DRAFT',
    "botEnabled" BOOLEAN NOT NULL DEFAULT true,
    "searchVector" tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
        setweight(to_tsvector('english', coalesce("body", '')), 'B')
    ) STORED,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HelpArticle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HelpArticleFeedback" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "articleId" TEXT NOT NULL,
    "helpful" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HelpArticleFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HelpSearchLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "query" TEXT NOT NULL,
    "resultCount" INTEGER NOT NULL,
    "clickedArticle" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HelpSearchLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportAgentProfile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "maxOpenChats" INTEGER,
    "notifyInBrowser" BOOLEAN NOT NULL DEFAULT false,
    "notifyWithPreview" BOOLEAN NOT NULL DEFAULT false,
    "notifyByEmail" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportAgentProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportRoleSetting" (
    "workspaceId" TEXT NOT NULL,
    "level" "SupportLevel" NOT NULL,
    "overrides" JSONB NOT NULL DEFAULT '{}',
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportRoleSetting_pkey" PRIMARY KEY ("workspaceId","level")
);

-- CreateTable
CREATE TABLE "SupportPresence" (
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'ONLINE',

    CONSTRAINT "SupportPresence_pkey" PRIMARY KEY ("workspaceId","userId")
);

-- CreateTable
CREATE TABLE "SupportWebsiteMember" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportWebsiteMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportBot" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "answerMode" TEXT NOT NULL DEFAULT 'assist',
    "name" TEXT NOT NULL DEFAULT 'Assistant',
    "greeting" TEXT NOT NULL DEFAULT 'Hello. Ask about a home, an area or a viewing.',
    "tone" TEXT NOT NULL DEFAULT 'friendly and concise',
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sensitiveTopics" TEXT[] DEFAULT ARRAY['complaint', 'offer or price negotiation', 'contract terms', 'legal', 'privacy']::TEXT[],
    "minConfidence" DOUBLE PRECISION NOT NULL DEFAULT 0.6,
    "testPassedAt" TIMESTAMP(3),
    "accentColor" TEXT,
    "modelConsent" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportBot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotSource" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "kind" "BotSourceKind" NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT,
    "url" TEXT,
    "status" "BotSourceStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "passageCount" INTEGER NOT NULL DEFAULT 0,
    "lastReadAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shared" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "BotSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotPassage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "sourceId" TEXT NOT NULL,
    "articleId" TEXT,
    "heading" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "link" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "searchVector" tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce("heading", '')), 'B') ||
        setweight(to_tsvector('english', coalesce("body", '')), 'A')
    ) STORED,

    CONSTRAINT "BotPassage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotTurn" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "ticketId" TEXT,
    "question" TEXT NOT NULL,
    "answer" TEXT,
    "passageIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "confidence" DOUBLE PRECISION,
    "outcome" "BotTurnOutcome" NOT NULL,
    "reason" TEXT,
    "feedback" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotTurn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotUnanswered" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "normalized" TEXT NOT NULL,
    "sample" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotUnanswered_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportWidget" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "allowedDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "prechatFields" JSONB NOT NULL DEFAULT '[]',
    "autoMessages" JSONB NOT NULL DEFAULT '{}',
    "quickReplies" JSONB NOT NULL DEFAULT '[]',
    "autoCloseDays" INTEGER,
    "botFirst" BOOLEAN NOT NULL DEFAULT true,
    "platform" TEXT NOT NULL DEFAULT 'html',
    "accentColor" TEXT,
    "launcher" TEXT NOT NULL DEFAULT 'bubble',
    "side" TEXT NOT NULL DEFAULT 'right',
    "languages" TEXT[] DEFAULT ARRAY['en']::TEXT[],
    "offlineMode" TEXT NOT NULL DEFAULT 'form',
    "greetingSeconds" INTEGER,
    "pathRules" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "secureMode" BOOLEAN NOT NULL DEFAULT false,
    "requireIdentity" BOOLEAN NOT NULL DEFAULT false,
    "identitySecretEncrypted" TEXT,
    "headerTitle" TEXT,
    "showTeam" BOOLEAN NOT NULL DEFAULT false,
    "headerPattern" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportWidget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportFlow" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "draft" JSONB NOT NULL,
    "publishedVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportFlow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportFlowVersion" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "flowId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportFlowVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportFlowRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "flowId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "state" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "SupportFlowRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportTyping" (
    "workspaceId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportTyping_pkey" PRIMARY KEY ("ticketId","side")
);

-- CreateTable
CREATE TABLE "SupportEarlyTyping" (
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "visitorHash" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportEarlyTyping_pkey" PRIMARY KEY ("websiteId","visitorHash")
);

-- CreateTable
CREATE TABLE "SupportRating" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "ticketId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportRating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportIdentity" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "userKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT,
    "name" TEXT,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportVisitor" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "consentText" TEXT,
    "consentAt" TIMESTAMP(3),
    "wantsCall" BOOLEAN NOT NULL DEFAULT false,
    "fields" JSONB NOT NULL DEFAULT '{}',
    "page" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportVisitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotSourceOff" (
    "workspaceId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,

    CONSTRAINT "BotSourceOff_pkey" PRIMARY KEY ("sourceId","websiteId")
);

-- CreateTable
CREATE TABLE "BotAction" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'READ',
    "parameters" JSONB NOT NULL DEFAULT '[]',
    "urlEncrypted" TEXT NOT NULL,
    "urlHint" TEXT NOT NULL,
    "secretEncrypted" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "pausedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BotAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotActionRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "websiteId" INTEGER NOT NULL,
    "actionId" TEXT,
    "actionKey" TEXT NOT NULL,
    "ticketId" TEXT,
    "status" TEXT NOT NULL,
    "arguments" JSONB NOT NULL DEFAULT '{}',
    "result" TEXT,
    "statusCode" INTEGER,
    "error" TEXT,
    "durationMs" INTEGER,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "BotActionRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Website_workspaceId_slug_key" ON "Website"("workspaceId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Website_workspaceId_supportCode_key" ON "Website"("workspaceId", "supportCode");

-- CreateIndex
CREATE UNIQUE INDEX "SupportWorkspaceSettings_workspaceId_key" ON "SupportWorkspaceSettings"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportSettings_websiteId_key" ON "SupportSettings"("websiteId");

-- CreateIndex
CREATE INDEX "SupportSettings_workspaceId_idx" ON "SupportSettings"("workspaceId");

-- CreateIndex
CREATE INDEX "SupportTag_workspaceId_websiteId_idx" ON "SupportTag"("workspaceId", "websiteId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportTag_websiteId_name_key" ON "SupportTag"("websiteId", "name");

-- CreateIndex
CREATE INDEX "SupportMacro_workspaceId_websiteId_idx" ON "SupportMacro"("workspaceId", "websiteId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportMacro_websiteId_name_key" ON "SupportMacro"("websiteId", "name");

-- CreateIndex
CREATE INDEX "SupportTicket_workspaceId_websiteId_status_lastActivityAt_idx" ON "SupportTicket"("workspaceId", "websiteId", "status", "lastActivityAt" DESC);

-- CreateIndex
CREATE INDEX "SupportTicket_workspaceId_websiteId_assigneeId_status_idx" ON "SupportTicket"("workspaceId", "websiteId", "assigneeId", "status");

-- CreateIndex
CREATE INDEX "SupportTicket_workspaceId_websiteId_visitorKey_idx" ON "SupportTicket"("workspaceId", "websiteId", "visitorKey");

-- CreateIndex
CREATE INDEX "SupportTicket_workspaceId_contactId_idx" ON "SupportTicket"("workspaceId", "contactId");

-- CreateIndex
CREATE INDEX "SupportTicket_workspaceId_leadId_idx" ON "SupportTicket"("workspaceId", "leadId");

-- CreateIndex
CREATE INDEX "SupportTicket_workspaceId_propertyId_idx" ON "SupportTicket"("workspaceId", "propertyId");

-- CreateIndex
CREATE INDEX "SupportTicket_snoozedUntil_idx" ON "SupportTicket"("snoozedUntil");

-- CreateIndex
CREATE UNIQUE INDEX "SupportTicket_websiteId_number_key" ON "SupportTicket"("websiteId", "number");

-- CreateIndex
CREATE INDEX "SupportEventEndpoint_workspaceId_idx" ON "SupportEventEndpoint"("workspaceId");

-- CreateIndex
CREATE INDEX "SupportEventDelivery_endpointId_createdAt_idx" ON "SupportEventDelivery"("endpointId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SupportEventDelivery_createdAt_idx" ON "SupportEventDelivery"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportEventDelivery_endpointId_eventId_key" ON "SupportEventDelivery"("endpointId", "eventId");

-- CreateIndex
CREATE INDEX "SupportMessage_workspaceId_ticketId_createdAt_idx" ON "SupportMessage"("workspaceId", "ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportMention_userId_readAt_idx" ON "SupportMention"("userId", "readAt");

-- CreateIndex
CREATE INDEX "SupportMention_workspaceId_websiteId_ticketId_idx" ON "SupportMention"("workspaceId", "websiteId", "ticketId");

-- CreateIndex
CREATE INDEX "SupportNotificationState_userId_readAt_idx" ON "SupportNotificationState"("userId", "readAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportNotificationState_userId_ticketId_kind_key" ON "SupportNotificationState"("userId", "ticketId", "kind");

-- CreateIndex
CREATE INDEX "SupportReadState_workspaceId_websiteId_userId_idx" ON "SupportReadState"("workspaceId", "websiteId", "userId");

-- CreateIndex
CREATE INDEX "HelpCollection_workspaceId_websiteId_idx" ON "HelpCollection"("workspaceId", "websiteId");

-- CreateIndex
CREATE UNIQUE INDEX "HelpCollection_websiteId_slug_key" ON "HelpCollection"("websiteId", "slug");

-- CreateIndex
CREATE INDEX "HelpArticle_workspaceId_websiteId_status_idx" ON "HelpArticle"("workspaceId", "websiteId", "status");

-- CreateIndex
CREATE INDEX "HelpArticle_searchVector_idx" ON "HelpArticle" USING GIN ("searchVector");

-- CreateIndex
CREATE UNIQUE INDEX "HelpArticle_websiteId_slug_key" ON "HelpArticle"("websiteId", "slug");

-- CreateIndex
CREATE INDEX "HelpArticleFeedback_workspaceId_websiteId_articleId_idx" ON "HelpArticleFeedback"("workspaceId", "websiteId", "articleId");

-- CreateIndex
CREATE INDEX "HelpSearchLog_workspaceId_websiteId_createdAt_idx" ON "HelpSearchLog"("workspaceId", "websiteId", "createdAt");

-- CreateIndex
CREATE INDEX "HelpSearchLog_createdAt_idx" ON "HelpSearchLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportAgentProfile_workspaceId_userId_key" ON "SupportAgentProfile"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "SupportWebsiteMember_workspaceId_userId_idx" ON "SupportWebsiteMember"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportWebsiteMember_websiteId_userId_key" ON "SupportWebsiteMember"("websiteId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportBot_websiteId_key" ON "SupportBot"("websiteId");

-- CreateIndex
CREATE INDEX "SupportBot_workspaceId_idx" ON "SupportBot"("workspaceId");

-- CreateIndex
CREATE INDEX "BotSource_workspaceId_websiteId_idx" ON "BotSource"("workspaceId", "websiteId");

-- CreateIndex
CREATE INDEX "BotPassage_workspaceId_websiteId_sourceId_idx" ON "BotPassage"("workspaceId", "websiteId", "sourceId");

-- CreateIndex
CREATE INDEX "BotPassage_websiteId_articleId_idx" ON "BotPassage"("websiteId", "articleId");

-- CreateIndex
CREATE INDEX "BotPassage_searchVector_idx" ON "BotPassage" USING GIN ("searchVector");

-- CreateIndex
CREATE INDEX "BotTurn_workspaceId_websiteId_createdAt_idx" ON "BotTurn"("workspaceId", "websiteId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "BotTurn_createdAt_idx" ON "BotTurn"("createdAt");

-- CreateIndex
CREATE INDEX "BotUnanswered_workspaceId_websiteId_lastAt_idx" ON "BotUnanswered"("workspaceId", "websiteId", "lastAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "BotUnanswered_websiteId_normalized_key" ON "BotUnanswered"("websiteId", "normalized");

-- CreateIndex
CREATE UNIQUE INDEX "SupportWidget_websiteId_key" ON "SupportWidget"("websiteId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportWidget_key_key" ON "SupportWidget"("key");

-- CreateIndex
CREATE INDEX "SupportFlow_workspaceId_websiteId_idx" ON "SupportFlow"("workspaceId", "websiteId");

-- CreateIndex
CREATE INDEX "SupportFlowVersion_workspaceId_websiteId_idx" ON "SupportFlowVersion"("workspaceId", "websiteId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportFlowVersion_flowId_number_key" ON "SupportFlowVersion"("flowId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "SupportFlowRun_ticketId_key" ON "SupportFlowRun"("ticketId");

-- CreateIndex
CREATE INDEX "SupportFlowRun_workspaceId_flowId_startedAt_idx" ON "SupportFlowRun"("workspaceId", "flowId", "startedAt");

-- CreateIndex
CREATE INDEX "SupportEarlyTyping_workspaceId_at_idx" ON "SupportEarlyTyping"("workspaceId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "SupportRating_ticketId_key" ON "SupportRating"("ticketId");

-- CreateIndex
CREATE INDEX "SupportRating_workspaceId_websiteId_createdAt_idx" ON "SupportRating"("workspaceId", "websiteId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportIdentity_websiteId_userKey_key" ON "SupportIdentity"("websiteId", "userKey");

-- CreateIndex
CREATE INDEX "SupportVisitor_workspaceId_websiteId_createdAt_idx" ON "SupportVisitor"("workspaceId", "websiteId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "BotAction_workspaceId_idx" ON "BotAction"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "BotAction_websiteId_key_key" ON "BotAction"("websiteId", "key");

-- CreateIndex
CREATE INDEX "BotActionRun_actionId_createdAt_idx" ON "BotActionRun"("actionId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "BotActionRun_workspaceId_ticketId_createdAt_idx" ON "BotActionRun"("workspaceId", "ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "BotActionRun_createdAt_idx" ON "BotActionRun"("createdAt");

-- AddForeignKey
ALTER TABLE "Website" ADD CONSTRAINT "Website_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportWorkspaceSettings" ADD CONSTRAINT "SupportWorkspaceSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportSettings" ADD CONSTRAINT "SupportSettings_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTag" ADD CONSTRAINT "SupportTag_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMacro" ADD CONSTRAINT "SupportMacro_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "SupportVisitor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportEventEndpoint" ADD CONSTRAINT "SupportEventEndpoint_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportEventDelivery" ADD CONSTRAINT "SupportEventDelivery_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "SupportEventEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMention" ADD CONSTRAINT "SupportMention_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportNotificationState" ADD CONSTRAINT "SupportNotificationState_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportReadState" ADD CONSTRAINT "SupportReadState_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCounter" ADD CONSTRAINT "SupportCounter_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HelpCollection" ADD CONSTRAINT "HelpCollection_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HelpArticle" ADD CONSTRAINT "HelpArticle_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HelpArticle" ADD CONSTRAINT "HelpArticle_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "HelpCollection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HelpArticleFeedback" ADD CONSTRAINT "HelpArticleFeedback_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "HelpArticle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HelpSearchLog" ADD CONSTRAINT "HelpSearchLog_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportAgentProfile" ADD CONSTRAINT "SupportAgentProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportRoleSetting" ADD CONSTRAINT "SupportRoleSetting_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportPresence" ADD CONSTRAINT "SupportPresence_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportWebsiteMember" ADD CONSTRAINT "SupportWebsiteMember_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportWebsiteMember" ADD CONSTRAINT "SupportWebsiteMember_workspaceId_userId_fkey" FOREIGN KEY ("workspaceId", "userId") REFERENCES "Membership"("workspaceId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportBot" ADD CONSTRAINT "SupportBot_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotSource" ADD CONSTRAINT "BotSource_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotPassage" ADD CONSTRAINT "BotPassage_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotPassage" ADD CONSTRAINT "BotPassage_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "BotSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotTurn" ADD CONSTRAINT "BotTurn_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotUnanswered" ADD CONSTRAINT "BotUnanswered_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportWidget" ADD CONSTRAINT "SupportWidget_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportFlow" ADD CONSTRAINT "SupportFlow_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportFlowVersion" ADD CONSTRAINT "SupportFlowVersion_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "SupportFlow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportFlowRun" ADD CONSTRAINT "SupportFlowRun_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "SupportFlow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportFlowRun" ADD CONSTRAINT "SupportFlowRun_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "SupportFlowVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportFlowRun" ADD CONSTRAINT "SupportFlowRun_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTyping" ADD CONSTRAINT "SupportTyping_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportEarlyTyping" ADD CONSTRAINT "SupportEarlyTyping_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportRating" ADD CONSTRAINT "SupportRating_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportIdentity" ADD CONSTRAINT "SupportIdentity_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportVisitor" ADD CONSTRAINT "SupportVisitor_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotSourceOff" ADD CONSTRAINT "BotSourceOff_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "BotSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotAction" ADD CONSTRAINT "BotAction_websiteId_fkey" FOREIGN KEY ("websiteId") REFERENCES "Website"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotActionRun" ADD CONSTRAINT "BotActionRun_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "BotAction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One name per shared saved reply; the generated key only covers replies of one website.
CREATE UNIQUE INDEX "SupportMacro_shared_name_key" ON "SupportMacro"("workspaceId", "name") WHERE "websiteId" IS NULL;

-- Search by meaning is optional: without pgvector the chatbot uses full-text search only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;
    CREATE TABLE "BotPassageEmbedding" (
      "passageId" TEXT NOT NULL,
      "workspaceId" TEXT NOT NULL,
      "model" TEXT NOT NULL,
      "dims" INTEGER NOT NULL,
      "contentHash" TEXT NOT NULL,
      "embedding" vector NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "BotPassageEmbedding_pkey" PRIMARY KEY ("passageId"),
      CONSTRAINT "BotPassageEmbedding_passageId_fkey" FOREIGN KEY ("passageId")
        REFERENCES "BotPassage"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );
    CREATE INDEX "BotPassageEmbedding_workspaceId_model_idx" ON "BotPassageEmbedding"("workspaceId", "model");
  ELSE
    RAISE NOTICE 'pgvector is not available; the chatbot will search by words only.';
  END IF;
END
$$;

SELECT separate_workspaces();
