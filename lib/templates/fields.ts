// Browser safe. The only names a template may use; each has a text `field_<name with _>` in messages/en/templates.
export const FIELD_NAMES = [
  "contact.name",
  "contact.first_name",
  "contact.email",
  "contact.phone",
  "property.name",
  "property.area",
  "property.city",
  "property.price",
  "property.link",
  "viewing.date",
  "viewing.time",
  "viewing.place",
  "deal.name",
  "deal.stage",
  "deal.value",
  "agent.name",
  "agent.first_name",
  "agent.email",
  "agent.phone",
  "agency.name",
] as const;
export type FieldName = (typeof FIELD_NAMES)[number];
