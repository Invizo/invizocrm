import { api, readBody } from "@/lib/http/api";
import { portalsOfHome, setHomeOnPortal } from "@/lib/portals/home";
import { homeOnPortal } from "@/lib/portals/shape";

type Params = { id: string };
export const GET = api<Params>(async ({ context, params }) => ({ portals: await portalsOfHome(context, params.id) }));
export const POST = api<Params>(async ({ request, context, params }) => {
  await setHomeOnPortal(context, params.id, await readBody(request, homeOnPortal));
});
