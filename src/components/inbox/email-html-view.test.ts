import { describe, expect, it } from "vitest";

import { EMAIL_SANDBOX } from "./email-html-view";

// The frame's two rules. Sizing it needs the page to read inside it; the email's safety needs that no script ever runs there.
describe("the inbound email frame", () => {
  const allowed = EMAIL_SANDBOX.split(" ");

  it("can be measured, so a whole email is shown", () => {
    expect(allowed).toContain("allow-same-origin");
  });

  it("never runs scripts or submits forms, and cannot take over the page", () => {
    for (const token of ["allow-scripts", "allow-forms", "allow-top-navigation", "allow-top-navigation-by-user-activation"]) {
      expect(allowed).not.toContain(token);
    }
  });
});
