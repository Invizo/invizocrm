"use client";

import { TwoStepSetup, type TwoStepWays } from "@/components/auth/two-step-setup";

export const RequiredTwoStep = (props: { email: string; ways: TwoStepWays; hasPassword: boolean }) => (
  <TwoStepSetup {...props} onDone={() => window.location.assign("/today")} />
);
