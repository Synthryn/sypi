export const PEOPLE = [
  "id,name,age,city,joined,active,score",
  "1,Ann Lee,34,Paris,2021-03-04,true,9.5",
  "2,Bob,28,Berlin,2020-11-30,false,7",
  '3,"Carol, Jr.",41,Paris,2019-01-15,true,',
  "4,Dan,,Rome,2022-07-01,true,8.25",
  '5,"Eve ""E"" Stone",23,Berlin,2023-02-20,false,6',
  "",
].join("\n");

export const ORDERS = JSON.stringify([
  { id: 1, customer: "ann", total: 12.5, tags: ["a", "b"], ship: { city: "Paris", zip: "75001" } },
  { id: 2, customer: "bob", total: 99, tags: [], ship: { city: "Rome", zip: "00100" } },
  { id: 3, customer: "ann", total: 40, ship: { city: "Paris", zip: "75002" } },
]);

export const EVENTS = [
  '{"at":"2024-01-01","kind":"login","user":"ann"}',
  '{"at":"2024-01-02","kind":"logout","user":"ann"}',
  "",
  '{"at":"2024-01-03","kind":"login","user":"bob","ip":"10.0.0.1"}',
].join("\n");

export const CATALOG = JSON.stringify({
  meta: { version: 3 },
  items: [
    { sku: "a1", price: 5, stock: { eu: 1, us: 0 } },
    { sku: "b2", price: 15, stock: { eu: 4, us: 2 } },
    { sku: "c3", price: 25, stock: { eu: 0, us: 9 } },
  ],
});
