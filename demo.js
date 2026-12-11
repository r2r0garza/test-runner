export const apps = ["Storefront", "Member portal", "Operations"].map(
  (name, i) => ({
    name,
    id: ["store", "members", "ops"][i],
    provider: { type: "demo" },
  }),
);
export const samples = [
  ["store", 1842, "Show free shipping on eligible orders", "Free shipping"],
  [
    "members",
    1839,
    "Display the renewal date on member profiles",
    "Renews May 5",
  ],
  ["ops", 1836, "Filter shipments by delivery status", "In transit"],
  [
    "store",
    1831,
    "Show a confirmation after saving an address",
    "Address saved",
  ],
  ["members", 1828, "Show the updated loyalty balance", "240 points"],
  ["ops", 1824, "Display the warehouse pickup window", "Pickup at noon"],
].map(([app, id, title, expected], i) => ({
  app,
  id,
  title,
  expected,
  rev: 1,
  state: i % 2 ? "Ready to Test QA/UAT" : "Ready to Test",
}));
export const demoTickets = [
  ...samples,
  {
    app: "store",
    id: 1900,
    title: "Show order tracking details",
    expected: "Out for delivery",
    state: "Active",
    rev: 1,
  },
];
export function demoPage(id) {
  const s = demoTickets.find((x) => x.id === Number(id));
  if (!s) return "";
  return (
    "<style>body{font:20px system-ui;margin:10%;color:#172d36}button{padding:12px;background:#075849;color:white;border:0}</style><small>TESTLANE / SAMPLE</small><h1>" +
    s.title +
    "</h1><button onclick=\"document.querySelector('p').hidden=false\">Show details</button><p hidden>" +
    (s.id === 1839 ? "Renews May 1" : s.expected) +
    "</p>"
  );
}
export function fixture(item) {
  const commentOnly = item.id === 1900;
  const original = commentOnly ? "In transit" : "Standard shipping";
  const quote = "Change the label to " + item.expected;
  const link = "example/store/pull/42";
  const added = 'label = "Free shipping"';
  const change = item.id === 1842 || commentOnly;
  const ticket = {
    title: item.title,
    description: "Open details",
    criteria: change ? original : item.expected,
    comments: change ? [{ id: 3, text: quote }] : [],
    prs:
      change && !commentOnly
        ? [{ link, diff: '-label = "Standard shipping"\n+' + added }]
        : [],
  };
  return {
    ticket,
    plan: {
      requirements: [item.expected],
      superseded: change
        ? [
            {
              original,
              commentId: 3,
              quote,
              ...(commentOnly ? {} : { link, added }),
            },
          ]
        : [],
      unresolved: [],
    },
  };
}
