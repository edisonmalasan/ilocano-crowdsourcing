import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResearcherSidebar } from "@/app/researcher/(protected)/researcher-sidebar";

import { mount, type Mounted } from "./support/dom-harness";

vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname }));
vi.mock("@/lib/admin/actions", () => ({ signOutAction: vi.fn() }));

describe("researcher sidebar", () => {
  let view: Mounted;

  beforeEach(() => {
    window.history.replaceState(null, "", "/researcher");
    view = mount(<ResearcherSidebar />);
  });

  afterEach(() => {
    view.unmount();
  });

  it("offers the same destinations and sign-out on desktop and mobile", () => {
    const destinations = [
      ["Overview", "/researcher"],
      ["Entries", "/researcher#entries"],
      ["Withdrawals", "/researcher/withdrawals"],
      ["Exports", "/researcher#exports"],
    ];
    for (const nav of view.all('nav[aria-label="Researcher"]')) {
      expect(
        [...nav.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual(destinations);
    }
    expect(view.all('nav[aria-label="Researcher"]')).toHaveLength(2);
    expect(view.one("aside button").textContent).toBe("Sign out");
    expect(view.all("dialog button").map((button) => button.textContent)).toEqual(["", "Sign out"]);
  });

  it("marks the current section as the location when the hash changes", async () => {
    expect(view.one("aside [aria-current]").textContent).toBe("Overview");
    window.history.replaceState(null, "", "/researcher#entries");
    await view.settle(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    expect(view.one('aside [aria-current="location"]').textContent).toBe("Entries");
  });

  it("opens the mobile modal and dismisses it from the close control", async () => {
    const trigger = view.one<HTMLButtonElement>('[aria-label="Open researcher navigation"]');
    const drawer = view.one<HTMLDialogElement>("dialog");
    expect(drawer.open).toBe(false);

    view.pressKeyboard(trigger);
    expect(drawer.open).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    await view.pressAndSettle(view.one('[aria-label="Close researcher navigation"]'));
    expect(drawer.open).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("dismisses the drawer when a researcher follows a link", () => {
    view.press(view.one('[aria-label="Open researcher navigation"]'));
    const link = view.one('dialog a[href="/researcher#exports"]');
    link.addEventListener("click", (event) => event.preventDefault());
    view.press(link);
    expect(view.one<HTMLDialogElement>("dialog").open).toBe(false);
  });
});
