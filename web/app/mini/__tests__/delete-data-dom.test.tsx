// @vitest-environment happy-dom
//
// The mini app's delete control mounted in a DOM: effects run and clicks are real React events.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { DELETE_CONFIRM_COPY, DELETE_LABEL, DELETE_OUTSIDE_COPY, DeleteMyData } from "@/app/mini/DeleteMyData";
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

/** Waits until the client has been checked: the first button is enabled. */
async function ready() {
  await waitFor(() => expect(byName(DELETE_LABEL)).toHaveProperty("disabled", false));
}

afterEach(() => {
  cleanup();
});

describe("deletedMessage", () => {
  it("says the follows and data are gone, never that Tagcaster stores nothing", () => {
    expect(deletedMessage({ follows: 2, events: 1 })).toBe("Done. You follow no tags, and your data is deleted.");
    expect(deletedMessage({ follows: 0, events: 1 })).toBe("Done. You follow no tags, and your data is deleted.");
    expect(deletedMessage({ follows: 0, events: 0 })).toBe("Done. Tagcaster had no follow data for you.");
    expect(deletedMessage(null)).toBe("Done. Tagcaster had no follow data for you.");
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

    fireEvent.click(byName(DELETE_LABEL));
    expect(screen.getByText(DELETE_CONFIRM_COPY)).toBeTruthy();
    // Cancel comes first (left), Delete second (right); focus goes to Cancel, not to the destructive button.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Delete"]);
    expect(document.activeElement).toBe(byName("Cancel"));
    fireEvent.click(byName("Cancel"));
    await ready();
    expect(document.activeElement).toBe(byName(DELETE_LABEL));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.calls).toEqual([]);
  });

  it("a held or repeated Enter on the first button lands on Cancel and deletes nothing", async () => {
    const api = fakeApi();
    render(<DeleteMyData client={api.client} />);
    await ready();

    const first = byName(DELETE_LABEL);
    first.focus();
    // Enter on a focused button: keydown, then the click it activates.
    fireEvent.keyDown(first, { key: "Enter" });
    fireEvent.click(first);
    // Key repeat: the next Enter goes to whatever has focus now.
    for (let i = 0; i < 3; i++) {
      const focused = document.activeElement as HTMLElement;
      fireEvent.keyDown(focused, { key: "Enter", repeat: true });
      fireEvent.click(focused);
    }
    // A double tap on the first button's element does nothing more either: it is gone.
    fireEvent.click(first);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.calls).toEqual([]);
    expect(byName(DELETE_LABEL)).toHaveProperty("disabled", false);
  });

  it("confirming sends one DELETE /api/me/data and announces what was deleted", async () => {
    const api = fakeApi();
    render(<DeleteMyData client={api.client} />);
    await ready();

    fireEvent.click(byName(DELETE_LABEL));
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

    fireEvent.click(byName(DELETE_LABEL));
    fireEvent.click(byName("Delete"));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    const message = "Your data may not be fully deleted. Try again.";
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
