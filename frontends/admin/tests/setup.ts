import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// findBy*/waitFor wait up to 5 s instead of 1 s: under a loaded machine (the deploy runs the suite next to the DB tests)
// a first render with mocked server actions can take longer than a second, and the tests failed on time, not on behaviour.
configure({ asyncUtilTimeout: 5000 });
afterEach(cleanup);
// Receive a tube's remembered Patient or Donor (per client, in localStorage) never leaks from one test to the next.
afterEach(() => {
  const store = globalThis.localStorage;
  if (!store) return;
  for (const key of Object.keys(store)) if (key.startsWith("le-receive-kind:")) store.removeItem(key);
});
vi.mock("server-only", () => ({}));
