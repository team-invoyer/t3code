// Runs inside the page via chrome.scripting.executeScript, which serialises the
// function source: it must not reference anything outside its own body.
// Values live only in `fields` for the duration of this call; nothing is logged,
// stored or returned except the kinds that were written.
export function fillLoginForm(expectedOrigin, fields) {
  if (location.origin !== expectedOrigin) return { status: "origin_mismatch", filled: [] };

  const usable = (el) => {
    if (!(el instanceof HTMLInputElement)) return false;
    if (el.disabled || el.readOnly || el.type === "hidden" || el.hidden) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  };
  const inputs = Array.from(document.querySelectorAll("input")).filter(usable);
  const tokens = (el) => (el.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
  const named = (el, pattern) => pattern.test(`${el.name} ${el.id}`);
  const textLike = (el) => ["text", "email", "tel", ""].includes(el.type);

  const password =
    inputs.find((el) => tokens(el).includes("current-password")) ||
    inputs.find((el) => el.type === "password" && !tokens(el).includes("new-password"));

  const finders = {
    username: () =>
      inputs.find((el) => tokens(el).includes("username")) ||
      inputs.find((el) => el.type === "email") ||
      inputs.find((el) => textLike(el) && named(el, /user|login|email|account/i)) ||
      (password
        ? inputs
            .filter(
              (el) =>
                textLike(el) &&
                el.form === password.form &&
                el.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING,
            )
            .pop()
        : undefined),
    password: () => password,
    otp: () =>
      inputs.find((el) => tokens(el).includes("one-time-code")) ||
      inputs.find(
        (el) =>
          el.type !== "password" &&
          named(el, /otp|totp|2fa|mfa|one.?time|verification|auth.?code/i),
      ),
  };

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const filled = [];
  const used = new Set();
  for (const field of fields) {
    const find = finders[field.kind];
    const el = find && find();
    if (!el || used.has(el) || filled.includes(field.kind)) continue;
    used.add(el);
    el.focus();
    setValue.call(el, field.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    filled.push(field.kind);
  }
  return filled.length > 0
    ? { status: "filled", filled }
    : { status: "field_not_found", filled: [] };
}
