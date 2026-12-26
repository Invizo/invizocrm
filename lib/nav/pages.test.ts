import assert from "node:assert/strict";
import { test } from "node:test";
import { shell } from "@/messages/en/shell";
import { currentPage, NAV_SECTIONS, visibleSections, type NavPage } from "./pages";

test("the sidebar's groups come in the order of the spec", () => {
  assert.deepEqual(
    NAV_SECTIONS.map((section) => section.id),
    ["today", "people", "properties", "deals", "calendar", "support", "calls", "developers"],
  );
  assert.deepEqual(
    NAV_SECTIONS.flatMap((section) => (section.label ? [shell[section.label]] : [])),
    ["People", "Properties", "Deals", "Support", "Developers"],
  );
});

test("a group without a page a person may open is not shown", () => {
  const shown = visibleSections({ settings: [], supportPages: [] });
  // Everybody may connect a mailbox of their own, and Results shows each person what they may see.
  assert.deepEqual(
    shown.map((section) => [section.id, section.pages.map((page) => page.href)]),
    [
      ["today", ["/today", "/results"]],
      ["people", ["/mail"]],
    ],
  );
});

test("a record's page marks its list", () => {
  const pages: NavPage[] = [
    { href: "/contacts", label: "navContacts", icon: "contacts" },
    { href: "/support", label: "navInbox", icon: "inbox" },
    { href: "/support/help", label: "navHelp", icon: "help" },
  ];
  assert.equal(currentPage("/contacts/abc", pages)?.href, "/contacts");
  assert.equal(currentPage("/support/help/new", pages)?.href, "/support/help");
  assert.equal(currentPage("/contactsheet", pages), undefined);
});

test("a website's chatbot page marks Chatbot, its other pages mark Websites", () => {
  const pages = NAV_SECTIONS.find((section) => section.id === "support")!.pages;
  assert.equal(currentPage("/support/websites/7/bot", pages)?.href, "/support/chatbot");
  assert.equal(currentPage("/support/websites/7/help/new", pages)?.href, "/support/help");
  assert.equal(currentPage("/support/websites/7/widget", pages)?.href, "/support/websites");
  assert.equal(currentPage("/support/websites", pages)?.href, "/support/websites");
});
