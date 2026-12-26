# Portals

InvizoCRM can send homes to a property portal, take them off again and check every day that both sides still agree. This is done through an adapter, a small file that knows how one portal wants to be spoken to.

**No real portal has accepted InvizoCRM yet.** The mechanism was built and tested against two made-up portals. A portal such as Rightmove or Zoopla only gives access to software it has approved. Until an adapter has been accepted, Settings, Portals says so and offers none. A portal that collects a file can be used today: make an outgoing feed as described in [Listing feeds](listing-feeds.md).

## How it works once a portal is offered

1. An admin connects a team with the branch number and key the portal gave that team.
2. The first thing to go out is a test listing, which is taken off straight away. Homes follow only after the portal accepted it.
3. Published homes of the team go out when they are for sale or to let, or under offer. A home that lacks something the portal needs stays here, and its page names each missing field.
4. A change is sent within a few minutes. When the portal is down, only the latest state is sent once it is back.
5. A home that is sold, withdrawn or deleted is taken off.
6. Once a day the portal's list is compared with yours. Differences show on the property. A home that is still public although it should not be is taken off again, and its agent is told.

Listings on the portal that InvizoCRM did not send are counted and never touched. Homes that came in through a listing feed are left out unless you tick the box that allows them.

What is sent is what your own property page shows: no owner, no notes, and no street, postcode or position when the address is hidden.

Ending a connection takes the homes off first. "End without taking homes off" leaves them on the portal, for when the portal no longer lets you in. Deleting a whole workspace does not take its homes off: end the connections first.

## Writing an adapter

An adapter is one object of the type `PortalAdapter` in `lib/portals/types.ts`. It names the sign-in details to ask for, the countries, the fields it needs, and three calls: send, withdraw and list. `lib/portals/examples.ts` has two complete ones. Add yours to the list in `lib/portals/adapters.ts`. Set `accepted` only when the portal has approved the connection. `lib/portals/portals.test.ts` shows what a stand-in for the portal has to answer.
