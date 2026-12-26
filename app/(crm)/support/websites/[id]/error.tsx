"use client";

import { PageFailed } from "@/components/invizo/support/layout/route-states";

export default function Error({ unstable_retry }: { unstable_retry: () => void }) {
  return <PageFailed label="this section" onRetry={() => unstable_retry()} />;
}
