/**
 * Stands in for an EspoCRM installation in tests. It answers as the public API description says, with generated data,
 * and holds nothing of the real program.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Entry = Record<string, unknown> & { id: string };
export const ESPO_KEY = "test-espo-key";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const day = (index: number) => new Date(Date.UTC(2024, 0, 1 + index, 9)).toISOString().slice(0, 19).replace("T", " ");

export async function fakeEspo(people = 0) {
  const data: Record<string, Entry[]> = {};
  const links: Record<string, Entry[]> = {};
  const closed = new Set<string>();
  const asked: { method: string; path: string }[] = [];
  let left = Infinity;
  let made = 0;
  const add = (type: string, id: string, values: Record<string, unknown> = {}) => {
    const entry: Entry = { id, createdAt: day(made), modifiedAt: day(made), assignedUserId: "u1", teamsIds: [], ...values };
    made += 1;
    (data[type] ??= []).push(entry);
    return entry;
  };
  const mail = (address: string, optOut = false) => ({
    emailAddress: address,
    emailAddressData: [{ emailAddress: address, primary: true, optOut, invalid: false }],
  });
  const phone = (number: string) => ({
    phoneNumber: number,
    phoneNumberData: [{ phoneNumber: number, primary: true, type: "Mobile", optOut: false, invalid: false }],
  });

  data.User = [
    { id: "u1", name: "Olga Old", userName: "olga", type: "regular", emailAddress: "olga@old.example" },
    { id: "u2", name: "Import key", userName: "import", type: "api" },
  ];
  data.Team = [{ id: "t1", name: "Sales" }];
  add("Account", "a1", {
    name: "Mill Partners",
    website: "https://mill.example",
    ...mail("office@mill.example"),
    industry: "Finance",
  });
  add("Contact", "c1", {
    ...{ firstName: "Nora", lastName: "Reed", name: "Nora Reed", ...mail("nora@old.example"), ...phone("+13055550101") },
    ...{ accountId: "a1", accountsIds: ["a1"], teamsIds: ["t1"], description: "Prefers mornings", cShoeSize: "39" },
    ...{ cAgreed: "I agree to get offers by email.", cAgreedDay: "2024-05-01" },
  });
  add("Contact", "c2", {
    firstName: "Sam",
    lastName: "Quiet",
    name: "Sam Quiet",
    ...mail("sam@old.example", true),
    ...phone("+13055550102"),
    doNotCall: true,
  });
  add("Lead", "l1", {
    name: "Lee Fresh",
    ...mail("lee@old.example"),
    status: "In Process",
    source: "Web Site",
    description: "Looks for a flat",
  });
  add("Lead", "l2", { name: "No Address", status: "New" });
  add("Target", "g1", { name: "Tara Get", ...mail("tara@old.example", true) });
  add("RealEstateProperty", "p1", {
    ...{ name: "Listing 12", addressStreet: "12 Mill Lane", addressCity: "Porto", price: 250000.5, priceCurrency: "EUR" },
    ...{ bedroomCount: 3, square: 88.4, requestType: "Sale", ownerId: "c1", number: "12" },
  });
  add("RealEstateRequest", "r1", { contactId: "c1", requestType: "Sale", propertyType: ["Apartment"], toPrice: 300000 });
  add("Opportunity", "o1", {
    ...{ name: "Mill Lane sale", stage: "Closed Won", amount: 250000, amountCurrency: "EUR", closeDate: "2024-06-01" },
    ...{ contactsIds: ["c1"], accountId: "a1", accountName: "Mill Partners" },
  });
  add("Meeting", "m1", {
    ...{ name: "First visit", status: "Planned", dateStart: "2031-02-03 10:00:00", dateEnd: "2031-02-03 11:00:00" },
    ...{ contactsIds: ["c1"], usersIds: ["u1"] },
  });
  add("Call", "k1", {
    name: "Call Nora",
    status: "Planned",
    dateStart: "2031-02-03 09:00:00",
    contactsIds: ["c1"],
    direction: "Outbound",
  });
  add("Task", "s1", {
    name: "Send papers",
    status: "Not Started",
    priority: "High",
    parentType: "Contact",
    parentId: "c1",
    dateEnd: "2024-03-01 09:00:00",
  });
  add("Case", "e1", { name: "Broken lock", number: 7, status: "New", contactId: "c1" });
  add("Document", "d1", { name: "Contract", fileId: "f1", fileName: "contract.pdf" });
  links["Document/d1/contacts"] = [{ id: "c1" }];
  links["Contact/c1/stream"] = [
    {
      id: "n1",
      type: "Post",
      post: "Asked about schools",
      createdAt: day(3),
      createdById: "u1",
      createdByName: "Olga Old",
      parentId: "c1",
      attachmentsIds: ["f2"],
      attachmentsNames: { f2: "plan.pdf" },
    },
    { id: "n2", type: "Update", parentId: "c1" },
  ];
  for (let index = 0; index < people; index++) {
    const id = `x${String(index).padStart(5, "0")}`;
    add("Contact", id, { name: `Person ${index}`, firstName: "Person", lastName: String(index), ...mail(`${id}@old.example`) });
  }

  const varchar = (...names: string[]) => Object.fromEntries(names.map((name) => [name, { type: "varchar" }]));
  const fields: Record<string, object> = {
    Account: { ...varchar("name", "website", "industry"), description: { type: "text" }, emailAddress: { type: "email" } },
    Contact: {
      ...varchar("cShoeSize", "cAgreed"),
      cAgreedDay: { type: "date" },
      description: { type: "text" },
      account: { type: "link" },
    },
    Lead: { ...varchar("status", "source"), description: { type: "text" } },
    Opportunity: {
      stage: { type: "enum", options: ["Prospecting", "Closed Won", "Closed Lost"] },
      description: { type: "text" },
    },
    RealEstateProperty: {
      ...{ price: { type: "currency" }, bedroomCount: { type: "int" }, square: { type: "float" }, requestType: { type: "enum" } },
      ...varchar("number"),
    },
    RealEstateRequest: { requestType: { type: "enum" }, propertyType: { type: "multiEnum" }, toPrice: { type: "currency" } },
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://local");
    const path = decodeURIComponent(url.pathname.replace(/^\/crm\/api\/v1\//, ""));
    asked.push({ method: request.method!, path });
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers["x-api-key"] !== ESPO_KEY) return send(401, {});
    if (left-- <= 0) return void request.socket.destroy();
    const page = (list: Entry[]) => {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return send(200, { total: list.length, list: list.slice(offset, offset + Number(url.searchParams.get("maxSize") ?? 20)) });
    };
    if (path === "Metadata") return send(200, fields[url.searchParams.get("key")!.split(".")[1]] ?? {});
    if (path.startsWith("Attachment/file/")) {
      response.writeHead(200, { "content-type": "application/pdf" });
      return void response.end(PDF);
    }
    const [type, id, link] = path.split("/");
    if (closed.has(type)) return send(403, {});
    if (!data[type]) return send(404, {});
    if (!id) return page(data[type]);
    if (link) return page(links[path] ?? []);
    const entry = data[type].find((row) => row.id === id);
    return entry ? send(200, entry) : send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/crm`,
    ...{ data, links, closed, asked, add, mail },
    /** After so many more answers the line is dead. */
    cutAfter: (count: number) => void (left = count),
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))),
  };
}
