export async function guard(context, url, origins = []) {
  const allowed = new Set([new URL(url).origin, ...origins]);
  await context.route("**/*", (route) => {
    const req = route.request();
    return allowed.has(new URL(req.url()).origin)
      ? route.continue()
      : route.abort();
  });
  await context.routeWebSocket("**/*", (ws) => {
    if (allowed.has(new URL(ws.url().replace(/^ws/, "http")).origin))
      ws.connectToServer();
    else ws.close();
  });
}
export function action(step) {
  const { op, by, name, value } = step;
  if (
    !["text", "label", "role", "testId", "placeholder"].includes(by) ||
    typeof name !== "string" ||
    !name.trim() ||
    ![
      "click",
      "fill",
      "select",
      "check",
      "visible",
      "hidden",
      "equals",
    ].includes(op) ||
    (by === "role" && typeof step.role !== "string") ||
    (["fill", "select", "equals"].includes(op) && typeof value !== "string")
  )
    throw Error("Invalid browser action");
  return step;
}
export function locator(page, s) {
  const exact = { exact: true };
  switch (s.by) {
    case "role":
      return page.getByRole(s.role, { name: s.name, exact: true });
    case "text":
      return page.getByText(s.name, exact);
    case "label":
      return page.getByLabel(s.name, exact);
    case "placeholder":
      return page.getByPlaceholder(s.name, exact);
    case "testId":
      return page.getByTestId(s.name);
  }
}
export const assertion = (s) => ["visible", "hidden", "equals"].includes(s.op);
export async function perform(page, s, expect) {
  const el = locator(page, s);
  switch (s.op) {
    case "click":
      return el.click();
    case "fill":
      return el.fill(s.value);
    case "select":
      return el.selectOption({ label: s.value });
    case "check":
      return el.check();
    case "visible":
      return expect(el).toBeVisible();
    case "hidden":
      return expect(el).toBeHidden();
    case "equals":
      return expect(el).toHaveText(s.value);
    default:
      throw Error("Unsupported operation");
  }
}
