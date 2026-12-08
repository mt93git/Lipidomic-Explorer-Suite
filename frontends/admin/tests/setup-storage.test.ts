// Node 22 and later can expose its own localStorage (--experimental-webstorage, on by default in newer releases),
// which without --localstorage-file is missing or throws, and hides the browser's storage the tests render with. The
// test setup gives every test jsdom's storage, as a browser has. Synthetic keys only.
import { describe, expect, it } from "vitest";

describe("the tests' storage is the browser's (jsdom), whatever Node exposes", () => {
  it("localStorage and sessionStorage are jsdom's and work", () => {
    const dom = (globalThis as unknown as { jsdom: { window: Window } }).jsdom.window;
    expect(globalThis.localStorage).toBe(dom.localStorage);
    expect(globalThis.sessionStorage).toBe(dom.sessionStorage);
    localStorage.setItem("synthetic-key", "1");
    expect(localStorage.getItem("synthetic-key")).toBe("1");
    localStorage.clear();
    expect(localStorage.length).toBe(0);
  });
});
