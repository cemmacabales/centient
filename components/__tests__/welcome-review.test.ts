// The welcome review renders as a modal with five labelled stars, an optional
// comment and a skip. Static markup, as in the other component smoke tests.
import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import WelcomeReview from "@/components/WelcomeReview";

const html = renderToStaticMarkup(createElement(WelcomeReview, { onDone: () => {} }));

describe("WelcomeReview", () => {
  it("is a labelled modal dialog", () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toMatch(/aria-labelledby="[^"]+-title"/);
  });

  it("offers five labelled stars", () => {
    for (let n = 1; n <= 5; n++) expect(html).toContain(`aria-label="${n} out of 5`);
  });

  it("ties the comment box to its label", () => {
    const id = /id="([^"]+-text)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`for="${id}"`);
  });

  it("starts with Send disabled and offers a skip", () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*Send review/);
    expect(html).toContain("Maybe later");
  });
});
