import { resourceMetadata } from "@/lib/apps/discovery";

/** Where an AI app reads how to sign in to the address /mcp (RFC 9728). Public, and says nothing about a workspace. */
export const dynamic = "force-dynamic";
export const GET = () => resourceMetadata();
