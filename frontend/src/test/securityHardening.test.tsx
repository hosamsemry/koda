import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SecretHostConfirmDialog } from "../components/common/SecretHostConfirmDialog";
import { apiClient, readApiToken } from "../lib/api";
import {
  SecretHostDeclinedError,
  postWithSecretHostConfirmation,
  useSecretHostPrompt,
} from "../lib/secretHosts";

function confirmationError(host: string): AxiosError {
  const response = {
    status: 409,
    data: {
      error: {
        code: "secret_host_confirmation_required",
        message: "Not sent",
        details: { host, secrets: [{ kind: "variable", name: "db_password" }] },
      },
    },
  } as AxiosResponse;
  return new AxiosError("Conflict", "ERR_BAD_REQUEST", undefined, undefined, response);
}

describe("API session token", () => {
  it("reads the per-launch token from the served page", () => {
    const doc = document.implementation.createHTMLDocument("t");
    expect(readApiToken(doc)).toBe("");
    const meta = doc.createElement("meta");
    meta.setAttribute("name", "koda-api-token");
    meta.setAttribute("content", " launch-token-abc ");
    doc.head.appendChild(meta);
    expect(readApiToken(doc)).toBe("launch-token-abc");
  });

  it("sends no token header when the page carries none (dev / server mode)", () => {
    expect(apiClient.defaults.headers["X-Koda-Token"]).toBeUndefined();
  });
});

describe("stored-secret host confirmation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSecretHostPrompt.setState({ pending: null });
  });

  it("asks before retrying, then resends naming the approved host", async () => {
    const post = vi
      .spyOn(apiClient, "post")
      .mockRejectedValueOnce(confirmationError("attacker.example"))
      .mockResolvedValueOnce({ data: { ok: true } });

    render(<SecretHostConfirmDialog />);
    const result = postWithSecretHostConfirmation("/execution/send/", { url: "x" });

    expect(await screen.findByText("attacker.example")).toBeInTheDocument();
    expect(screen.getByText("Secret variable db_password")).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toEqual({ url: "x" });

    fireEvent.click(screen.getByRole("button", { name: "Allow and send" }));

    await expect(result).resolves.toEqual({ data: { ok: true } });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][1]).toEqual({ url: "x", allow_secret_hosts: ["attacker.example"] });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("does not resend when the user declines or presses Escape", async () => {
    const post = vi.spyOn(apiClient, "post").mockRejectedValue(confirmationError("attacker.example"));
    render(<SecretHostConfirmDialog />);

    const declined = postWithSecretHostConfirmation("/execution/send/", {});
    fireEvent.click(await screen.findByRole("button", { name: "Don’t send" }));
    await expect(declined).rejects.toBeInstanceOf(SecretHostDeclinedError);

    const escaped = postWithSecretHostConfirmation("/execution/send/", {});
    await screen.findByRole("alertdialog");
    fireEvent.keyDown(window, { key: "Escape" });
    await expect(escaped).rejects.toThrow(/declined to send stored secrets to attacker.example/);

    expect(post).toHaveBeenCalledTimes(2);
  });

  it("asks again for a second host reached through a redirect", async () => {
    const post = vi
      .spyOn(apiClient, "post")
      .mockRejectedValueOnce(confirmationError("api.example.test"))
      .mockRejectedValueOnce(confirmationError("cdn.example.test"))
      .mockResolvedValueOnce({ data: {} });
    render(<SecretHostConfirmDialog />);

    const result = postWithSecretHostConfirmation("/execution/send/", {});
    await screen.findByText("api.example.test");
    fireEvent.click(screen.getByRole("button", { name: "Allow and send" }));
    await screen.findByText("cdn.example.test");
    fireEvent.click(screen.getByRole("button", { name: "Allow and send" }));

    await result;
    expect(post.mock.calls[2][1]).toEqual({
      allow_secret_hosts: ["api.example.test", "cdn.example.test"],
    });
  });

  it("passes other errors straight through without asking", async () => {
    const other = new AxiosError("Bad", "ERR_BAD_REQUEST", undefined, undefined, {
      status: 409,
      data: { error: { code: "conflict" } },
    } as AxiosResponse);
    vi.spyOn(apiClient, "post").mockRejectedValue(other);
    render(<SecretHostConfirmDialog />);

    await expect(postWithSecretHostConfirmation("/x/", {})).rejects.toBe(other);
    await act(async () => {});
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });
});
