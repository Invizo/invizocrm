import { workspaceDb } from "@/lib/db";
import { createArticle, createCollection, setArticleStatus } from "@/lib/support/help";
import { sendChatMessage } from "@/lib/support/chat";
import { appendMessage } from "@/lib/support/tickets";
import * as profile from "@/lib/support-bot/profile";
import { createTextSource } from "@/lib/support-bot/sources";
import { giveProvider } from "@/tests/support/ai";
import { looksRight, PHONE, visit } from "./support/look";
import { ALWAYS, expect, test } from "./support/world";

test("every support screen reads well on a laptop and a phone, in both themes", async ({ world }) => {
  test.setTimeout(400_000);
  await world.hours(ALWAYS);
  const { tenant, websiteId } = world;
  const dana = await world.person("Dana Admin", "admin");
  const mona = await world.person("Mona Manager", "manager");
  await world.person("Sam Agent", "agent");
  await world.person("Alex Assistant", "junior");
  const buying = await createCollection(tenant, { title: "Buying a home" });
  for (const title of ["What does it cost to buy a home?", "How do viewings work?", "Which papers do I need?"]) {
    const article = await createArticle(tenant, {
      title,
      collectionId: buying.id,
      body: `## ${title}\n\nBring a photo ID and proof of address.\n\n- Fees\n- Dates`,
    });
    if (title !== "Which papers do I need?") await setArticleStatus(tenant, article.id, "PUBLISHED");
  }
  await createTextSource(tenant, {
    title: "Viewings",
    content: "## Viewings\n\nHomes at the harbour can be seen on Friday and Saturday.",
  });
  await giveProvider(world.workspaceId);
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
    "Is parking included at 14 Harbour Street?",
    "When can I move in?",
    "Are pets allowed in the building?",
    "What is the yearly service charge?",
    "Can I bring my parents to the viewing?",
  ];
  let first = "";
  for (const [index, message] of asked.entries()) {
    const { ticketId } = await sendChatMessage(
      tenant,
      `visitor-${index}`,
      { message },
      {
        skipBot: true,
        requester:
          index % 2
            ? {}
            : {
                name: ["Priya Raman", "", "Tomas Weber", "", "Omar Haddad"][index],
                email: `v${index}@example.com`,
                page: "https://harbour-homes.example/homes/14-harbour-street",
              },
      },
    );
    if (index === 0) {
      first = ticketId;
      await appendMessage(tenant, ticketId, {
        authorType: "AGENT",
        authorUserId: mona.id,
        body: "Yes. One place in the courtyard comes with the flat, and a second one can be **rented for 90 a month**.",
      });
      await appendMessage(tenant, ticketId, {
        authorType: "NOTE",
        authorUserId: mona.id,
        body: "The owner may include the second place for a quick sale.",
      });
      await sendChatMessage(
        tenant,
        "visitor-0",
        { ticketId, message: "Good to know. Could I see it on Saturday at 11?" },
        { skipBot: true },
      );
    }
  }
  await workspaceDb(world.workspaceId).supportTicket.update({
    where: { id: first },
    data: { assigneeId: dana.id, tags: ["parking", "viewing"], priority: "HIGH" },
  });
  const site = `/support/websites/${websiteId}`;
  const screens = {
    inbox: "/support/inbox",
    conversation: `/support/inbox?ticket=${first}`,
    "no match": "/support/inbox?q=nothing-like-this",
    websites: "/support/websites",
    overview: site,
    people: `${site}/people`,
    chatbot: `${site}/bot`,
    "help center": `${site}/help`,
    "chat window": `${site}/widget`,
    "website settings": `${site}/settings`,
    team: "/support/team",
    results: "/results",
    "support settings": "/settings/support",
  };
  const laptop = { viewport: { width: 1280, height: 900 } };
  for (const [size, options] of Object.entries({ laptop, phone: PHONE })) {
    for (const theme of ["light", "dark"]) {
      const page = await world.signIn(dana, { ...options, colorScheme: theme as "light" | "dark" });
      for (const [name, path] of Object.entries(screens)) {
        await visit(page, path);
        await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
        await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
        await looksRight(page, `${name}, ${size}, ${theme}`);
      }
      await page.context().close();
    }
  }
});
