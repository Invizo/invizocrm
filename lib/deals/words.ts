// Browser safe. The fixed words of deals and offers.

/** What a contact is in a deal. */
export const PARTS = ["buyer", "seller", "landlord", "tenant", "lawyer", "lender"] as const;
export type Part = (typeof PARTS)[number];

export const OUTCOMES = ["OPEN", "WON", "LOST"] as const;

export const OFFER_STATUSES = ["DRAFT", "SUBMITTED", "COUNTERED", "ACCEPTED", "REJECTED", "WITHDRAWN", "EXPIRED"] as const;
export const SIDES = ["buyer", "seller"] as const;
export const SHARE_KINDS = ["agency", "agent", "partner"] as const;

export type ChecklistStep = {
  name: string;
  /** Days after the offer was accepted. */
  days: number;
  /** Who does it. Without a person it is the agent of the deal. */
  personId: string | null;
};
