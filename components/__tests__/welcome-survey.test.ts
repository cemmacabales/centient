// #302: the welcome survey renders as a modal with a skip, and the four
// questions labelled for screen readers. Static markup, as in the other
// component smoke tests (no jsdom here).
import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import WelcomeSurvey from "@/components/WelcomeSurvey";

const html = renderToStaticMarkup(createElement(WelcomeSurvey, { onDone: () => {} }));

describe("WelcomeSurvey", () => {
  it("is a labelled modal dialog", () => {
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toMatch(/aria-labelledby="[^"]+-title"/);
  });

  it("asks the four questions", () => {
    expect(html).toContain("Your name");
    expect(html).toContain("Who referred you?");
    expect(html).toContain("Is this your first time using Stellar?");
    expect(html).toContain("Is this your first time using blockchain?");
  });

  it("ties each text field to its label", () => {
    for (const field of ["name", "referral"]) {
      const id = new RegExp(`id="([^"]+-${field})"`).exec(html)?.[1];
      expect(id).toBeTruthy();
      expect(html).toContain(`for="${id}"`);
    }
  });

  it("starts with Continue disabled and offers a skip", () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*Continue/);
    expect(html).toContain("Skip for now");
  });
});
