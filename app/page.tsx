import { redirect } from "next/navigation";
import { readContext } from "@/lib/access/context";

export default async function Home() {
  redirect((await readContext()).state === "signed_out" ? "/sign-in" : "/today");
}
