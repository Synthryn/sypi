/**
 * Answers shaped as Airtable's Web API documents them: `/meta/bases` answers `{bases}`, a base's tables answer
 * `{tables: [{id, name, primaryFieldId, fields}]}`, records are `{id, createdTime, fields}` where empty fields are
 * absent, lists page by an `offset` token (`itrXXXX/recXXXX`) and errors are `{error: {type, message}}`.
 */
export const ACME = { id: "appAcmeCRM0000A1", name: "Acme CRM", permissionLevel: "create" };
export const SIDE = { id: "appSideProj0000B2", name: "Side project", permissionLevel: "read" };

const field = (id: string, name: string, type: string) => ({ id, name, type });
export const CONTACTS = {
  id: "tblContacts00001",
  name: "Contacts",
  primaryFieldId: "fldName00000001",
  fields: [
    field("fldEmail0000002", "Email", "email"),
    field("fldName00000001", "Name", "singleLineText"),
    field("fldCompany00003", "Company", "singleLineText"),
    field("fldStatus000004", "Status", "singleSelect"),
    field("fldScore0000005", "Score", "number"),
    field("fldActive000006", "Active", "checkbox"),
    field("fldTags00000007", "Tags", "multipleSelects"),
    field("fldNotes000008", "Notes", "multilineText"),
    field("fldCreated00009", "Created", "createdTime"),
  ],
};
export const DEALS = {
  id: "tblDeals0000002",
  name: "Deals",
  primaryFieldId: "fldDeal000000001",
  fields: [
    field("fldDeal000000001", "Deal", "singleLineText"),
    field("fldValue00000002", "Value", "currency"),
    field("fldContact00003", "Contact", "multipleRecordLinks"),
  ],
};
export const TABLES = [CONTACTS, DEALS];

export const ANA = {
  id: "recAna00000000A1",
  createdTime: "2025-11-18T09:00:00.000Z",
  fields: {
    Name: "Ana Lindqvist",
    Email: "ana@acme.test",
    Company: "Northwind",
    Status: "Customer",
    Score: 82,
    Active: true,
    Tags: ["vip", "emea"],
    Notes: "Prefers email.\nRenewal in March.",
    Created: "2025-11-18T09:00:00.000Z",
  },
};
export const BO = {
  id: "recBo000000000B2",
  createdTime: "2025-11-19T10:30:00.000Z",
  fields: { Name: "Bo Chen", Email: "bo@acme.test", Company: "Contoso", Status: "Lead", Score: 40 },
};
export const CY = {
  id: "recCy000000000C3",
  createdTime: "2025-11-20T11:00:00.000Z",
  // A person with only a name: Airtable leaves out every empty field.
  fields: { Name: "Cy Okafor" },
};
export const RECORDS = [ANA, BO, CY];
