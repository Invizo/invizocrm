import type { Prisma } from "@prisma/client";
import { mayField, permission, readableWhere } from "@/lib/access/permissions";
import { localTime, type Day } from "@/lib/calendar/time";
import { workspaceTx } from "@/lib/db";
import { stageView } from "@/lib/records/engine";
import type { Span } from "@/lib/results/periods";
import { assignedWithin, type Scope, type Viewer } from "@/lib/results/scope";

export type OpenDeal = {
  id: string;
  /** The property, or the name of the deal while it has none. */
  home: string;
  propertyId: string | null;
  client: string | null;
  stage: { id: string; name: string; position: number; limit: number | null };
  /** Full days in this stage. */
  days: number;
  stuck: boolean;
  /** Null without the right to see commission, or while the deal has none. */
  fee: number | null;
  currency: string;
  agentIds: string[];
  href: string;
};

export type Payment = {
  id: string;
  state: "paid" | "owed" | "hope";
  /** "2026-12" */
  month: string;
  amount: number;
  currency: string;
  agentId: string | null;
  home: string;
  href: string;
};

export type ClosedHome = {
  id: string;
  home: string;
  purpose: "SALE" | "RENT";
  on: Day;
  /** Days from the listing until it was signed, and until an offer was accepted. */
  days: number;
  offer: number | null;
  agentId: string | null;
  href: string;
};

export type DealResults = {
  open: OpenDeal[];
  payments: Payment[];
  homes: ClosedHome[];
  /** Two months back, this month, two ahead. */
  months: string[];
  /** Expected commission that has no month, because the deal has no closing date. */
  undated: number;
  /** The viewer may see commission, at least their own. */
  commission: boolean;
};

const DAY = 86_400_000;
const dayOf = (date: Date): Day => date.toISOString().slice(0, 10);
export const monthsAround = (today: Day, back = 2, ahead = 2): string[] =>
  Array.from({ length: back + ahead + 1 }, (_, index) =>
    new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - back + index, 1)).toISOString().slice(0, 7),
  );

/** Open deals and their stages, the commission around this month, and the homes that were sold or rented out. */
export async function readDealResults(viewer: Viewer, scope: Scope, span: Span, now = new Date()): Promise<DealResults> {
  const { access } = viewer;
  const { timeZone } = viewer.workspace;
  const today = localTime(now, timeZone).day;
  const months = monthsAround(today);
  const month = today.slice(0, 7);
  const allShares = permission(access, "commission");
  const mine: Prisma.DealWhereInput = {
    AND: [
      scope.all ? {} : { OR: [{ assignedToId: { in: scope.ids } }, { agentIds: { hasSome: scope.ids } }] },
      ...(scope.branch ? [scope.branch.records] : []),
    ],
  };
  const reads = (field: string) => mayField(access, "deal", field, "read");
  return workspaceTx(
    viewer.workspaceId,
    async (db) => {
      const readable = readableWhere(access, "deal") as Prisma.DealWhereInput;
      const [deals, homes] = await Promise.all([
        db.deal.findMany({
          where: { AND: [readable, mine, { stage: { is: { outcome: { in: ["OPEN", "WON"] } } } }] },
          include: {
            stage: true,
            property: { select: { name: true } },
            contacts: { select: { contactId: true }, take: 1 },
            commission: { include: { shares: allShares ? true : { where: { userId: access.userId } } } },
          },
          take: 5000,
        }),
        db.property.findMany({
          where: {
            AND: [
              readableWhere(access, "property"),
              assignedWithin(scope),
              {
                status: { in: ["SOLD", "RENTED"] },
                closedOn: { gte: new Date(span.from), lt: new Date(span.to) },
              },
            ],
          },
          select: { id: true, name: true, purpose: true, closedOn: true, publishedAt: true, createdAt: true, assignedToId: true },
        }),
      ]);
      const clients = new Map(
        (
          await db.contact.findMany({
            where: {
              AND: [{ id: { in: deals.flatMap((deal) => deal.contacts[0]?.contactId ?? []) } }, readableWhere(access, "contact")],
            },
            select: { id: true, name: true },
          })
        ).map((contact) => [contact.id, contact.name]),
      );
      const accepted = await db.offer.findMany({
        where: {
          status: "ACCEPTED",
          decidedAt: { not: null },
          deal: { is: { AND: [readable, { propertyId: { in: homes.map((home) => home.id) } }] } },
        },
        orderBy: { decidedAt: "asc" },
        select: { decidedAt: true, deal: { select: { propertyId: true } } },
      });

      const open: OpenDeal[] = [];
      const payments: Payment[] = [];
      let undated = 0;
      for (const deal of deals) {
        const home = (reads("propertyId") && deal.property?.name) || deal.name;
        const href = `/deals/${deal.id}`;
        const price = deal.finalPrice ?? deal.value;
        const { commission } = deal;
        const total =
          commission?.amount ?? (commission?.rate && price ? price.mul(commission.rate).div(100).toDecimalPlaces(2) : null);
        if (deal.stage.outcome === "OPEN") {
          const view = stageView(deal.stage, deal.stageSince, now.getTime());
          open.push({
            ...{ id: deal.id, home, href, currency: deal.currency },
            propertyId: reads("propertyId") ? deal.propertyId : null,
            client: clients.get(deal.contacts[0]?.contactId ?? "") ?? null,
            stage: { id: deal.stageId, name: deal.stage.name, position: deal.stage.position, limit: deal.stage.stuckAfterDays },
            ...{ days: view.days, stuck: view.stuck },
            fee: allShares && total ? total.toNumber() : null,
            agentIds: [...new Set([...deal.agentIds, ...(deal.assignedToId ? [deal.assignedToId] : [])])],
          });
        }
        for (const share of commission?.shares ?? []) {
          // What a partner gets does not come in, it goes out.
          if (share.kind === "partner") continue;
          // With only some of the team in view, only their shares are.
          if (!scope.all && !(share.userId && scope.ids.includes(share.userId))) continue;
          const add = (state: Payment["state"], when: string, amount: Prisma.Decimal) =>
            payments.push({
              ...{ id: `${share.id}:${state}`, state, month: when, amount: amount.toNumber() },
              ...{ currency: deal.currency, agentId: share.userId, home, href },
            });
          if (share.paidAmount.gt(0)) add("paid", dayOf(share.paidOn ?? deal.closedOn ?? now).slice(0, 7), share.paidAmount);
          const left = total?.mul(share.percent).div(100).toDecimalPlaces(2).sub(share.paidAmount);
          if (!left?.gt(0)) continue;
          if (deal.stage.outcome === "WON") add("owed", month, left);
          else if (!deal.closeOn) undated++;
          else {
            const expected = dayOf(deal.closeOn).slice(0, 7);
            add("hope", expected < month ? month : expected, left);
          }
        }
      }
      return {
        open: open.sort((a, b) => a.stage.position - b.stage.position || b.days - a.days),
        payments,
        homes: homes
          .map((home) => {
            const listed = home.publishedAt ?? home.createdAt;
            const offer = accepted.find((entry) => entry.deal.propertyId === home.id && entry.decidedAt! >= listed);
            const since = (date: Date) => Math.max(0, Math.round((date.getTime() - listed.getTime()) / DAY));
            return {
              ...{ id: home.id, home: home.name, purpose: home.purpose, on: dayOf(home.closedOn!), agentId: home.assignedToId },
              ...{ days: since(home.closedOn!), offer: offer ? since(offer.decidedAt!) : null, href: `/properties/${home.id}` },
            };
          })
          .sort((a, b) => b.days - a.days),
        months,
        undated,
        commission: allShares || payments.length > 0,
      };
    },
    { timeout: 30_000 },
  );
}
