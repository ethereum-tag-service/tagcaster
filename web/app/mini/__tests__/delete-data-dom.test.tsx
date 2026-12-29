// @vitest-environment happy-dom
//
// Delete my data mounted in a DOM: effects run and clicks are real React events.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { DELETE_CONFIRM_COPY, DELETE_OUTSIDE_COPY, DeleteMyData } from "@/app/mini/DeleteMyData";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import { deletedMessage } from "@/lib/mini/delete-data";

type Call = { method: string; path: string; respond: (status: number, body: unknown) => void };

/** A client inside Farcaster (or outside, `inside: false`) whose requests wait until the test answers them. */
function fakeApi({ inside = true } = {}) {
  const calls: Call[] = [];
  const auth = createMiniAuthSource();
  auth.set(inside ? { getToken: () => Promise.resolve({ token: "t" }) } : null);
  const client = createMiniApiClient({
    auth,
    fetch: (path, init) =>
      new Promise<Response>((resolve) => {
        calls.push({
          method: init.method ?? "GET",
          path,
          respond: (status, body) => resolve(new Response(JSON.stringify(body), { status })),
        });
      }),
  });
  return { client, calls };
}

const byName = (name: string) => screen.getByRole("button", { name });
const status = () => screen.getByRole("status");

/** Waits until the client has been checked: "Delete my data" is enabled. */
async function ready() {
  await waitFor(() => expect(byName("Delete my data")).toHaveProperty("disabled", false));
}

afterEach(() => {
  cleanup();
});

describe("deletedMessage", () => {
  it("names what was deleted, with singular and plural", () => {
    expect(deletedMessage({ follows: 2, events: 1 })).toBe(
      "Done. Deleted 2 followed tags and 1 usage event. Tagcaster now stores nothing for your Farcaster account.",
    );
    expect(deletedMessage({ follows: 1, events: 0 })).toContain("Deleted 1 followed tag and 0 usage events.");
    expect(deletedMessage({ follows: 0, events: 0 })).toBe("Done. Tagcaster had no data stored for your Farcaster account.");
    expect(deletedMessage(null)).toBe("Done. Tagcaster had no data stored for your Farcaster account.");
  });
});

describe("DeleteMyData (mounted)", () => {
  it("mounting sends nothing, also under StrictMode's double effects", async () => {
    const api = fakeApi();
    render(
      <StrictMode>
        <DeleteMyData client={api.client} />
      </StrictMode>,
    );
    await ready();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.calls).toEqual([]);
  });

  it("the first click only asks; Cancel goes back without deleting", async () => {
    const api = fakeApi();
    render(<DeleteMyData client={api.client} />);
    await ready();

    fireEvent.click(byName("Delete my data"));
    expect(screen.getByText(DELETE_CONFIRM_COPY)).toBeTruthy();
    expect(document.activeElement).toBe(byName("Delete"));
    fireEvent.click(byName("Cancel"));
    await ready();
    expect(document.activeElement).toBe(byName("Delete my data"));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.calls).toEqual([]);
  });

  it("confirming sends one DELETE /api/me/data and announces what was deleted", async () => {
    const api = fakeApi();
    render(<DeleteMyData client={api.client} />);
    await ready();

    fireEvent.click(byName("Delete my data"));
    fireEvent.click(byName("Delete"));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(api.calls[0]).toMatchObject({ method: "DELETE", path: "/api/me/data" });
    // While in flight: more clicks send nothing more, Cancel is off.
    expect(byName("Deleting…").getAttribute("aria-busy")).toBe("true");
    fireEvent.click(byName("Deleting…"));
    expect(byName("Cancel")).toHaveProperty("disabled", true);

    await act(async () => api.calls[0].respond(200, { deleted: { follows: 3, events: 1 } }));
    await ready();
    expect(status().textContent).toBe(deletedMessage({ follows: 3, events: 1 }));
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(api.calls).toHaveLength(1);
  });

  it("a failure shows the API's message and offers the button again", async () => {
    const api = fakeApi();
    render(<DeleteMyData client={api.client} />);
    await ready();

    fireEvent.click(byName("Delete my data"));
    fireEvent.click(byName("Delete"));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    const message = "Your data couldn't be deleted right now. Nothing was changed. Try again soon.";
    await act(async () => api.calls[0].respond(503, { error: { code: "unavailable", message } }));
    await ready();
    expect(status().textContent).toBe(message);
  });

  it("outside Farcaster: a note, no button, no request", async () => {
    const api = fakeApi({ inside: false });
    render(<DeleteMyData client={api.client} />);
    await waitFor(() => expect(screen.getByText(DELETE_OUTSIDE_COPY)).toBeTruthy());
    expect(screen.queryByRole("button")).toBeNull();
    expect(api.calls).toEqual([]);
  });
});
