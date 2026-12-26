import { auth } from "@/lib/auth/server";

/**
 * Where an AI app reads how this installation signs people in for the address /mcp (RFC 8414): where to send the
 * person, where to fetch tokens, which keys sign them. Public, and says nothing about a workspace. Without the
 * browser sign-in (an address with plain http on a network) the answer is "not found".
 */
export const dynamic = "force-dynamic";
export const GET = (request: Request) => auth().handler(request);
