import sharp from "sharp";
import { newToken } from "@/lib/auth/tokens";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { addStarter } from "@/lib/automation/store";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { finishUpload, processFile } from "@/lib/files/upload";
import { saveOutgoing } from "@/lib/listings/outgoing";
import { usualLayout } from "@/lib/listings/outgoing-shape";
import { startPhoto } from "@/lib/properties/photos";
import { createArticle, createCollection, setArticleStatus } from "@/lib/support/help";
import { sendChatMessage } from "@/lib/support/chat";
import { appendMessage } from "@/lib/support/tickets";
import * as profile from "@/lib/support-bot/profile";
import { createTextSource } from "@/lib/support-bot/sources";
import { addExamples } from "@/lib/workspace/examples";
import { giveProvider } from "@/tests/support/ai";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makeRole, makeTeam } from "@/tests/support/people";
import { ALWAYS, type World } from "./world";

const house = (sky: string, wall: string) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1067" viewBox="0 0 1600 1067">
      <rect width="1600" height="1067" fill="${sky}"/><rect y="820" width="1600" height="247" fill="#6f8f5f"/>
      <rect x="420" y="430" width="760" height="420" fill="${wall}"/><path d="M360 440 800 170l440 270z" fill="#5b4a42"/>
      <g fill="#33475b"><rect x="500" y="520" width="150" height="130"/><rect x="950" y="520" width="150" height="130"/></g>
      <rect x="735" y="590" width="130" height="260" fill="#8a4f3a"/></svg>`),
  )
    .png()
    .toBuffer();

/** A workspace in use: records that belong together, a published home with photos, conversations, articles and people. */
export async function fillWorkspace(world: World) {
  const { tenant, websiteId, workspaceId } = world;
  const db = workspaceDb(workspaceId);
  await world.hours(ALWAYS);
  await db.workspace.update({
    where: { id: workspaceId },
    data: { country: "US", currency: "USD", timeZone: "America/New_York" },
  });
  await workspaceTx(workspaceId, (tx) => addStartingPipelines(tx, workspaceId));
  const dana = await world.person("Dana Admin", "admin");
  const mona = await world.person("Mona Manager", "manager");
  const roleId = await makeRole(workspaceId, "Agent");
  const sam = await world.person("Sam Agent", "agent", { roleIds: [roleId] });
  await world.person("Alex Assistant", "junior");
  await makeTeam(workspaceId, "Old Town");
  const boss = await contextOf(dana.id, workspaceId);
  await openAllWeek(boss, sam.id, "America/New_York");
  await addExamples(boss);

  const home = await makeHome(workspaceId, "14 Harbour Street", {
    ...{ assignedToId: sam.id, city: "Riverton", area: "Harbor", price: 465_000 },
    ...{
      bedrooms: 3,
      bathrooms: 2,
      interiorSize: 1420,
      latitude: 25.7742,
      longitude: -80.1937,
      features: ["Balcony", "Parking"],
    },
    description:
      "Third floor flat with a balcony over the harbor and one parking place in the courtyard.\n\nThe kitchen was renewed.",
  });
  for (const [index, colours] of [
    ["#a9c7dc", "#e9e1d3"],
    ["#c9d6df", "#d8b99a"],
    ["#e7d3b8", "#f1ede4"],
  ].entries()) {
    const bytes = await house(colours[0], colours[1]);
    const { fileId, uploadUrl } = await startPhoto(boss, home.id, { name: `front-${index + 1}.png`, size: bytes.length });
    const sent = await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(bytes) });
    if (!sent.ok) throw new Error(`The photo was refused: ${sent.status}`);
    await finishUpload(workspaceId, fileId);
    await processFile(workspaceId, fileId);
  }

  const buying = await createCollection(tenant, { title: "Buying a home" });
  let article = { id: "", slug: "" };
  for (const title of ["Which papers do I need?", "How do viewings work?", "What does it cost to buy a home?"]) {
    article = await createArticle(tenant, {
      title,
      collectionId: buying.id,
      body: `## ${title}\n\nBring a photo ID and proof of address.\n\n- Fees\n- Dates`,
    });
    if (title !== "Which papers do I need?") await setArticleStatus(tenant, article.id, "PUBLISHED");
  }
  await createTextSource(tenant, {
    title: "Viewings",
    content: "## Viewings\n\nHomes at the harbor can be seen on Friday and Saturday.",
  });
  await giveProvider(workspaceId);
  await profile.saveProfile(tenant, {
    name: "Harbour Homes assistant",
    greeting: "Hello. Ask about a home, an area or a viewing.",
    tone: "friendly and concise",
    topics: [],
    sensitiveTopics: ["complaint", "price negotiation"],
    minConfidence: 0.6,
    accentColor: null,
  });

  const asked = [
    ["Is parking included at 14 Harbour Street?", "Priya Raman"],
    ["When can I move in?", ""],
    ["Are pets allowed in the building?", "Tomas Weber"],
    ["What is the yearly service charge?", ""],
    ["Can I bring my parents to the viewing?", "Omar Haddad"],
  ];
  let conversation = "";
  for (const [index, [message, name]] of asked.entries()) {
    const page = "https://harbour-homes.example/homes/14-harbour-street";
    const requester = name ? { name, email: `v${index}@example.com`, page } : {};
    const { ticketId } = await sendChatMessage(tenant, `visitor-${index}`, { message }, { skipBot: true, requester });
    if (index) continue;
    conversation = ticketId;
    const from = { authorUserId: mona.id };
    await appendMessage(tenant, ticketId, {
      ...{ ...from, authorType: "AGENT" as const },
      body: "Yes. One place in the courtyard comes with the flat, and a second one can be **rented for 90 a month**.",
    });
    await appendMessage(tenant, ticketId, {
      ...{ ...from, authorType: "NOTE" as const },
      body: "The owner may include the second place for a quick sale.",
    });
    const more = { ticketId, message: "Good to know. Could I see it on Saturday at 11?" };
    await sendChatMessage(tenant, "visitor-0", more, { skipBot: true });
  }
  await db.supportTicket.update({
    where: { id: conversation },
    data: { assigneeId: dana.id, tags: ["parking", "viewing"], priority: "HIGH" },
  });

  // One conversation that waits for the weekly review, one that was judged wrong and keeps its question.
  for (const judged of [false, true]) {
    const { ticketId } = await sendChatMessage(tenant, `review-${judged}`, { message: "Do you allow pets?" }, { skipBot: true });
    const turn = await db.botTurn.create({
      data: {
        ...tenant,
        ticketId,
        question: "Do you allow pets?",
        answer: "Yes, all pets.",
        outcome: "ANSWERED",
        feedback: false,
      },
    });
    const review = await db.botReview.create({
      data: {
        ...{ ...tenant, ticketId, signs: ["bad_rating"] },
        ...(judged && {
          verdict: "wrong",
          turnId: turn.id,
          note: "Only cats.",
          reviewedBy: "Mona Manager",
          reviewedAt: new Date(),
        }),
      },
    });
    if (judged)
      await db.botCheck.create({
        data: { ...tenant, ticketId, reviewId: review.id, question: turn.question, before: turn.answer },
      });
  }

  const first = async (name: "contact" | "company" | "lead" | "deal" | "request" | "pipeline" | "event") => {
    const table = db[name] as unknown as { findFirstOrThrow: (query: object) => Promise<{ id: string }> };
    return (await table.findFirstOrThrow({ orderBy: { id: "asc" }, select: { id: true } })).id;
  };
  const rule = await addStarter(boss, "viewing_reminder");
  await saveOutgoing(boss, null, {
    ...{ name: "Portal of the region", layout: usualLayout("xml") },
    chosen: { statuses: ["ACTIVE"], purposes: ["SALE", "RENT"], teamIds: [], sourced: false },
  });
  const template = await db.messageTemplate.findFirstOrThrow({ select: { id: true } });
  const contactId = await first("contact");
  const { token, tokenHash } = newToken();
  const eventId = await first("event");
  await db.eventLink.create({ data: { workspaceId, eventId, contactId, tokenHash } });
  const { slug: agency } = await db.workspace.findFirstOrThrow({ select: { slug: true } });
  const website = await db.website.findFirstOrThrow({ where: { id: websiteId }, select: { slug: true } });
  const { key } = await db.supportWidget.findFirstOrThrow({ select: { key: true } });
  const site = `/support/websites/${websiteId}`;
  const help = `/help/${agency}/${website.slug}`;

  return {
    people: { dana, mona, sam },
    screens: {
      today: "/today",
      leads: "/leads",
      lead: `/leads/${await first("lead")}`,
      contacts: "/contacts",
      contact: `/contacts/${contactId}`,
      companies: "/companies",
      company: `/companies/${await first("company")}`,
      properties: "/properties",
      property: `/properties/${home.id}`,
      requests: "/requests",
      request: `/requests/${await first("request")}`,
      deals: "/deals",
      deal: `/deals/${(await db.deal.findFirstOrThrow({ where: { name: { contains: "Harbor View" } } })).id}`,
      offers: "/offers",
      calendar: "/calendar",
      tasks: "/tasks",
      import: "/import",
      inbox: "/support/inbox",
      conversation: `/support/inbox?ticket=${conversation}`,
      "no match": "/support/inbox?q=nothing-like-this",
      websites: "/support/websites",
      website: site,
      "website people": `${site}/people`,
      chatbot: `${site}/bot`,
      "help center": `${site}/help`,
      article: `${site}/help/${article.id}`,
      "new article": `${site}/help/new`,
      "chat window": `${site}/widget`,
      "website settings": `${site}/settings`,
      "chatbots of all websites": "/support/chatbot",
      "help of all websites": "/support/help",
      review: "/support/review",
      "support team": "/support/team",
      results: "/results",
      "enquiries to review": "/leads/enquiries",
      developers: "/developers",
      api: "/developers/api",
      "api description": "/developers/api/docs",
      integrations: "/developers/integrations",
      "integrations guide": "/developers/integrations/guide",
      mcp: "/developers/mcp",
      "mcp of the workspace": "/developers/mcp/workspace",
      settings: "/settings",
      about: "/settings/about",
      automation: "/settings/automation",
      rule: `/settings/automation?rule=${rule.id}`,
      calendars: "/settings/calendars",
      mailboxes: "/settings/mailboxes",
      mail: "/mail",
      channels: "/settings/channels",
      data: "/settings/data",
      email: "/settings/email",
      enquiries: "/settings/enquiries",
      health: "/settings/health",
      listings: "/settings/listings",
      move: "/settings/move",
      outbox: "/settings/outbox",
      templates: "/settings/templates",
      template: `/settings/templates/${template.id}`,
      account: "/settings/account",
      hours: "/settings/hours",
      history: "/settings/history",
      jobs: "/settings/jobs",
      "lead rules": "/settings/leads",
      people: "/settings/people",
      pipelines: "/settings/pipelines",
      pipeline: `/settings/pipelines/${await first("pipeline")}`,
      roles: "/settings/roles",
      role: `/settings/roles/${roleId}`,
      sessions: "/settings/sessions",
      "sign-in log": "/settings/sessions/log",
      "sign-in rules": "/settings/sign-in",
      "company sign-in": "/settings/sign-in/company",
      "support settings": "/settings/support",
      teams: "/settings/teams",
      workspace: "/settings/workspace",
      "not there": "/contacts/not-there",
    },
    open: {
      "sign in": "/sign-in",
      "forgot password": "/forgot-password",
      "reset password, old link": "/reset-password?token=old",
      "invitation, old link": "/invitation?token=old",
      "setup, old link": "/setup?token=old",
      "second step": "/two-step",
      "second step by app": "/two-step?way=app",
      "sign up": "/sign-up",
      appointment: `/appointment?token=${token}`,
      "appointment, old link": "/appointment?token=old",
      "public home": `/homes/${home.publicSlug}`,
      "public home, gone": "/homes/not-there",
      "public help": help,
      "public help, no match": `${help}?q=zzzz`,
      "public article": `${help}/articles/${article.slug}`,
      "public collection": `${help}/collections/${buying.slug}`,
      "chat by email link": `/widget/continue/${key}`,
    },
  };
}
