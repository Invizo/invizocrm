# InvizoCRM design direction

Design Read: signed-in work tool for real estate agents who switch between a laptop and a phone on the street, in the visual language of the owner's AppCycle dashboard, dial ENERGY 1 / RHYTHM 2 / MOTION 1.

- ENERGY 1: people use it all day, so it stays quiet. Photos of homes bring the color.
- RHYTHM 2: lists share one pattern; Today, the property page, the inbox and the board each have their own composition because the work differs.
- MOTION 1: hover, focus, drag and panel transitions only.

## What is taken from AppCycle

The owner asked for this style. The shell (white sidebar with grouped sections, search with Cmd K, white top bar, 1px borders), tokens, buttons, inputs, tables, tabs, empty states and confirmation dialogs come from there. Colors and fonts keep the same names and values so both products can share fixes.

Not taken: the App Store, Shopify and billing screens, the logo, and "New" tags.

## What makes it InvizoCRM

**The address plate.** Every property appears everywhere in the same small form: photo, street, area, one status word, price. It is used on deal cards, viewings, conversations, calls, offers and the visitor's chat. Agents think in addresses, so an address, not a record title, leads every screen that has one.

**Waiting time in words.** "Waiting 3 hours" is how urgency is shown, on Today, in the inbox and on the board. No colored dots or pulses.

## One decision per screen

| Screen | The question it answers | Leads with |
|---|---|---|
| Today | Who needs me now? | People waiting, longest first, then widgets that each lead to work |
| Leads | Whom do I call next? | Waiting time and what they want |
| Contact | What did we last say? | Last exchange and next step |
| Property | Can I show it, and to whom? | Photo, status, matching buyers |
| Deal board | What is stuck? | Days in stage |
| Calendar | Where do I have to be? | The day in order, with addresses |
| Inbox | What do I answer? | The conversation; the person beside it |
| Chatbot | Is it answering well? | Unanswered questions |
| Calls | Which calls need a person? | Missed, failed and handed over calls |

No screen opens with a row of statistics cards. Analytics pages state the question in each chart title.

## Color

One accent, brand indigo, for the primary action, the current page and links. Status colors only where they carry a status, always with a word. No gradients, no glass, no glow.

| Role | Light | Dark | Contrast, light / dark |
|---|---|---|---|
| Page | `#FAFAFA` | `#0F0F11` | |
| Surface | `#FFFFFF` | `#18181B` | |
| Subtle surface | `#F4F4F5` | `#27272A` | |
| Text | `#18181B` | `#F4F4F5` | 17.72 / 16.12 on surface |
| Second text | `#3F3F46` | `#D4D4D8` | 10.01 on page / 11.99 on surface |
| Muted text | `#52525B` | `#A1A1AA` | 7.03 / 5.81 on subtle |
| Control border | `#8E8E96` | `#71717A` | 3.25 / 3.67 on surface |
| Primary button | white on `#4F46E5` | `#1E1B4B` on `#A5B4FC` | 6.29 / 8.02 |
| Link, current page | `#4338CA` on `#EEF2FF` | `#C7D2FE` on `#26244A` | 7.07 / 9.82 |
| Success | `#047857` on `#ECFDF5` | `#6EE7B7` on `#0B2E24` | 5.21 / 9.63 |
| Warning | `#B45309` on `#FFFBEB` | `#FCD34D` on `#33240A` | 4.84 / 10.42 |
| Danger | `#BE123C` on `#FFF1F2` | `#FDA4AF` on `#3A1220` | 5.72 / 8.63 |
| Info | `#1D4ED8` on `#EFF6FF` | `#93C5FD` on `#14264A` | 6.16 / 8.28 |

AppCycle's label gray `#71717A` reaches only 4.40 on the subtle surface, so InvizoCRM uses it on white only. AppCycle has no dark theme; the dark column is new.

Light is the default for everyone, also on a device set to dark. A signed-in person can choose dark or their device's setting.

The chat widget uses each agency's own accent color, with text color chosen for contrast.

## Type, shape and icons

- Inter for the interface and Bricolage Grotesque for page titles, as in AppCycle. Both are open licensed and served from the app itself. Prices, sizes and dates use equal-width figures.
- Sentence case. No letter-spaced capitals.
- Radii: controls 8, cards 12, panels 16. Pills only for filter chips and avatars.
- Shadow only on things that float: menus, dialogs, a card being dragged.
- Icons from Lucide, because AppCycle's shell uses them and the license allows it. An icon appears in navigation and on icon buttons with a name, not as decoration beside headings.
- Logo: the name "InvizoCRM" as text until the owner supplies one.

## Words

Plain and specific: "Book viewing", "Send 3 properties", "Call back". No exclamation marks, no em dashes, no emoji in the interface, no praise for features.

## Check before a screen is called done

1. The antislop delivery gate, with evidence per line.
2. The unslop-anything detector on changed files, if you have it, each hit checked in context.
3. Seen running at 375, 768, 1280 and 1920 wide, light and dark, 200% zoom, keyboard only.
4. Loading, empty, filtered to nothing, no permission and failed states seen, not assumed.
