/**
 * The support chat: what a reply looks like when it reaches a locked phone.
 */

import { describe, expect, it } from "vitest";
import { preview } from "../src/modules/support";
import { composePush } from "../src/lib/push";

describe("a reply's first words", () => {
  it("are the whole reply when it is short", () => {
    expect(preview("We called the driver. Your bag is at Molyko park.")).toBe(
      "We called the driver. Your bag is at Molyko park.",
    );
  });

  it("are cut at a word-sized length with an ellipsis when it is long", () => {
    const long = "word ".repeat(60);
    const p = preview(long);
    expect(p.length).toBeLessThanOrEqual(120);
    expect(p.endsWith("…")).toBe(true);
  });

  it("lose line breaks, which a notification would not show anyway", () => {
    expect(preview("Hello.\n\nWe are on it.")).toBe("Hello. We are on it.");
  });
});

describe("the push", () => {
  it("names who it is from and carries the words, in her language", () => {
    const en = composePush("support_reply", "ExponentPushToken[x]", "en", { text: "Your bag is safe." }, { screen: "support" });
    expect(en.title).toBe("Fako Ride support");
    expect(en.body).toBe("Your bag is safe.");
    const fr = composePush("support_reply", "ExponentPushToken[x]", "fr", { text: "Votre sac est en sécurité." }, {});
    expect(fr.title).toBe("Assistance Fako Ride");
  });
});
