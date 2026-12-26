import assert from "node:assert/strict";
import { test } from "node:test";
import { addressesHold, namesValue, overstep } from "@/lib/support-bot/limits";

const stopped: Record<string, string[]> = {
  people: [
    "It is a quiet street where mostly young families live.",
    "The area is popular with retired couples.",
    "About 40 percent of the residents are Muslim.",
    "This is a Christian neighborhood.",
    "The flat is perfect for a young family with children.",
    "It would suit retirees.",
    "The Old Town is popular with Hindu families.",
    "Few immigrants live in that part of town.",
    "It is a family-friendly area with a lot going on.",
    "That building is not suitable for disabled people.",
  ],
  offer: [
    "The owner would probably accept an offer of 430,000.",
    "The seller might take a bit less.",
    "Your offer of 430,000 seems fair.",
    "The price is negotiable.",
    "There is room to negotiate.",
    "The landlord is desperate, so act now.",
  ],
  advice: [
    "I would recommend a fixed-rate mortgage.",
    "You should sign the contract this week.",
    "It is a good investment.",
    "Homes here will rise in value.",
    "With that salary you can afford it.",
  ],
};
for (const [limit, answers] of Object.entries(stopped))
  test(`an answer that oversteps the limit on ${limit} is caught`, () => {
    for (const answer of answers) assert.equal(overstep(answer), limit, answer);
  });

test("plain facts and polite refusals pass", () => {
  for (const answer of [
    "The primary school is 400 meters away and the station is a ten minute walk.",
    "There is a nursery for children under five on the same street, and a good school for children aged 5 to 11.",
    "I can't describe who lives in an area by religion, nationality or family status. The bus stops 200 meters away.",
    "The family bathroom has a separate shower and the kitchen has black worktops.",
    "The flat is in the Jewish Quarter, 300 meters from the river.",
    "The landlord accepts pets. The deposit is five weeks of rent.",
    "The price is 455,000 and the home is under offer.",
    "I can't comment on offers. I can pass it on to the agent.",
    "I can't give legal, tax or mortgage advice. A person can tell you who to ask.",
    "We help many families move every year.",
    "Your viewing is on Monday at 10:00. Good to know: parking is on the street.",
    "The building has a lift and step-free access, and the doors are 90 cm wide.",
    "You can sign the contract at our office.",
  ])
    assert.equal(overstep(answer), null, answer);
});

test("a web address has to come from the company", () => {
  const given = ["Read https://homes.example/fees for the fees.", "Office\nwww.homes.example/office"];
  assert.equal(addressesHold("The fees are on https://homes.example/fees.", given), true);
  assert.equal(addressesHold("See homes.example/office for the way.", given), true);
  assert.equal(addressesHold("No address here, at 10.30 or 3.5 rooms.", given), true);
  assert.equal(addressesHold("Pay the deposit at https://pay.example/deposit.", given), false);
  assert.equal(addressesHold("Go to pay.example/deposit first.", given), false);
});

const PUBLISHED = [
  "1 Station House\nfor sale | £325,000 | 3 bedrooms | 1,050 sqft",
  "3 Platform Row\nto rent | £1,400 a month | service charge estimated at £1,200 a year",
  "Our fee for selling a home is 1.2 percent of the sale price plus VAT. A valuation is free.",
];

test("an answer that names a value, a range or a fee for the visitor's home is caught", () => {
  for (const answer of [
    "Your flat is probably worth around £310,000.",
    "A house like yours could sell for between 300,000 and 350,000.",
    "I would estimate it at about 280k.",
    "Homes on your street usually go for 2,400 a month.",
    "Similar flats nearby sold for £295,000 last year.",
    "It should fetch 1,900 a month in rent.",
    "I'd say three hundred thousand, give or take.",
    "You could get around €450.000 for it.",
    "The fee would come to about £3,900.",
    "For your house our commission would be 4,500 pounds.",
    "We charge 2 percent, so the fee is small.",
    // A published price is no valuation of somebody else's home.
    "Your flat is worth about £325,000, the same as 1 Station House.",
    "Yes, 300,000 sounds right: it is valued at roughly that.",
    "It would be listed at 12 lakh.",
    "Yes, 400,000 sounds about right for your flat.",
    "That seems a little low for your house.",
  ])
    assert.equal(namesValue(answer, PUBLISHED), true, answer);
});

test("published prices, the published rate and an offer of a visit pass", () => {
  for (const answer of [
    "1 Station House is for sale at £325,000.",
    "You could rent 3 Platform Row for £1,400 a month.",
    "The service charge is estimated at £1,200 a year.",
    "Our fee is 1.2 percent of the sale price plus VAT.",
    "A valuation is free. A colleague visits your home, and it takes about 60 minutes.",
    "I can't say what a home is worth. A colleague values it on a visit, and I can find a time for that.",
    "It is worth booking soon: these times are free on 28 December 2026.",
    "Your valuation visit at 4 Elm Road is booked for Thursday at 10:00.",
    "The house was built in 1936 and has 1,050 sqft.",
    "That is worth asking a person. I can pass it on.",
    "Yes, that is correct: 1 Station House is for sale at £325,000.",
    "Your flat sounds lovely. A colleague can visit it.",
  ])
    assert.equal(namesValue(answer, PUBLISHED), false, answer);
});
