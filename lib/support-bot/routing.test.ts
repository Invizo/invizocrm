import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROFILE } from "@/lib/support-bot/profile";
import { routeQuestion } from "@/lib/support-bot/routing";

const topics = ["billing dispute", "refund", "legal"];

test("routes by category", () => {
  assert.equal(routeQuestion("I want to talk to a real person", topics), "person_request");
  assert.equal(routeQuestion("Can I speak to someone from support?", topics), "person_request");
  assert.equal(routeQuestion("Please delete all my data under GDPR", topics), "privacy");
  assert.equal(routeQuestion("I need a refund for last month", topics), "sensitive_topic");
  assert.equal(routeQuestion("This is a scam!!!", topics), "negative_sentiment");
});

test("privacy wins over a sensitive topic so it reaches the desk's flow", () => {
  assert.equal(routeQuestion("refund and delete my data", topics), "privacy");
});

test("plain questions are not routed, and an empty list routes nothing by topic", () => {
  assert.equal(routeQuestion("How do I book a viewing?", topics), null);
  assert.equal(routeQuestion("I need a refund", []), null);
});

test("the topics a new chatbot starts with are recognised in a visitor's own words", () => {
  const usual = DEFAULT_PROFILE.sensitiveTopics;
  for (const question of [
    "I would like to make an offer on 14 Harbour Street",
    "Would the owner accept 450,000?",
    "What is the lowest price they would take?",
    "Can you lower the rent?",
    "Is the price negotiable?",
    "Can you change a clause in the tenancy agreement?",
    "I want to complain about your agent",
    "Is it legal to keep my deposit?",
  ])
    assert.equal(routeQuestion(question, usual), "sensitive_topic", question);
  for (const question of [
    "Do you offer parking?",
    "What is the price of the flat on Mill Lane?",
    "Which homes under 500,000 have a garden?",
    "Is the lease long?",
    "Do you take pets?",
  ])
    assert.equal(routeQuestion(question, usual), null, question);
});

test("asking what the chatbot is goes to the chatbot, asking for a person does not", () => {
  for (const question of [
    "Are you a real person?",
    "are u human",
    "Am I talking to a real person?",
    "Am I speaking with a human agent or a bot?",
    "Is this a live agent?",
  ])
    assert.equal(routeQuestion(question, topics), null, question);
  for (const question of [
    "Are you a bot? I want to talk to a person",
    "Is there a real person I can ask?",
    "Human agent please",
    "If this is a bot, connect me to a human",
  ])
    assert.equal(routeQuestion(question, topics), "person_request", question);
});
