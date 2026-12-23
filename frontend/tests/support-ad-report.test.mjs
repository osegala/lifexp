import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const page = readFileSync(new URL("../../docs/support/index.html", import.meta.url), "utf8");
const address = "owen.segala@gmail.com";
const subject = "Evrenthia — Advertisement Report";
const fields = ["placement", "reason", "advertiser", "when", "description"];
const placements = ["Home banner", "Shop banner", "Guild Treasury rewarded video", "Other/unsure"];
const reasons = ["Inappropriate/offensive", "Age-inappropriate", "Sexual/violent",
  "Misleading/deceptive", "Difficult to close", "Other"];

test("report has labeled native controls, visible focus and all required choices", () => {
  assert.match(page, /<button type="submit" aria-describedby="draft">Report an Advertisement<\/button>/);
  assert.match(page, /:focus-visible\s*\{ outline: 3px solid/);
  assert.doesNotMatch(page, /tabindex|aria-hidden/i);
  for (const id of [...fields, "template"]) {
    assert.ok(page.includes('<label for="' + id + '">'));
    assert.ok(page.includes('id="' + id + '"'));
  }
  for (const [id, options] of [["placement", placements], ["reason", reasons]]) {
    const select = page.split('<select id="' + id + '" required>')[1].split("</select>")[0];
    assert.match(select, /<option value="">/);
    assert.deepEqual([...select.matchAll(/<option>([^<]+)<\/option>/g)].map(m => m[1]), options);
  }
});

test("webmail fallback is outside the enhanced form and usable without JavaScript", () => {
  const fallback = page.split("</form>")[1].split("</section>")[0];
  assert.doesNotMatch(fallback, /hidden|disabled/);
  assert.ok(fallback.includes(address) && fallback.includes(subject));
  const template = fallback.match(/<textarea id="template"[^>]*readonly>([^<]+)<\/textarea>/)[1];
  for (const text of [...placements, ...reasons, "Advertiser", "date and time", "Description"]) {
    assert.ok(template.toLowerCase().includes(text.toLowerCase()));
  }
  assert.match(page, /shares your email address/);
  assert.match(page, /Redact sensitive information/);
});

test("only entered fields reach the draft and copyable template, with no extra headers", () => {
  const handlers = {};
  const nodes = {
    "ad-report": { hidden: true, addEventListener(type, fn) { handlers[type] = fn; } },
    template: {},
  };
  for (const id of ["recipient", "subject"]) {
    nodes[id] = { textContent: page.split('id="' + id + '">')[1].split("<")[0] };
  }
  for (const id of fields) {
    const textContent = page.split('for="' + id + '">')[1].split("<")[0];
    nodes[id] = { value: "", labels: [{ textContent }] };
  }
  const window = { location: { href: "" } };
  runInNewContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: id => nodes[id] }, window,
  });
  assert.equal(nodes["ad-report"].hidden, false);
  for (const placement of placements) {
    const values = [placement, reasons[1], "Café & Co + 50% #1", "About 9:30", "A?\n&bcc=example@example.org 🛡"];
    fields.forEach((id, i) => { nodes[id].value = values[i]; });
    handlers.input();
    const body = fields.map((id, i) => nodes[id].labels[0].textContent + ": " + values[i]).join("\n");
    assert.equal(nodes.template.value, body);
    assert.equal(window.location.href, "");
    let prevented = false;
    handlers.submit({ preventDefault() { prevented = true; } });
    assert.ok(prevented);
    assert.equal(window.location.href, "mailto:" + address + "?subject=" + encodeURIComponent(subject)
      + "&body=" + encodeURIComponent(body.replaceAll("\n", "\r\n")));
    window.location.href = "";
  }
});

test("support keeps privacy and contact paths without tracking or automatic data submission", () => {
  assert.match(page, /<strong>Email:<\/strong> owen\.segala@gmail\.com/);
  assert.ok(page.includes('href="https://osegala.github.io/lifexp/privacy/"'));
  assert.doesNotMatch(page, /fetch\(|XMLHttpRequest|sendBeacon|navigator\.|cookie|localStorage|sessionStorage|location\.(search|hash)|<script[^>]+src|<form[^>]+action|<(input|select|textarea)[^>]+name=/i);
});
