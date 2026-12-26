import { whoAmI } from "@/lib/api/http";

/** What the key is called and what it may use. */
export const GET = (request: Request) => whoAmI(request);
