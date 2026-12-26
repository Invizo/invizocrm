import { ReviewView } from "@/components/invizo/support/review-view";
import { getT } from "@/lib/i18n/server";
import { supportPage } from "@/lib/support/manage";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("reviewTitle") };
}

export default async function Page() {
  await supportPage("/support/review");
  return <ReviewView />;
}
