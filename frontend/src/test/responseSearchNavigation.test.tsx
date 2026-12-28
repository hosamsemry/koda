import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ResponsePane } from "../components/request/ResponsePane";
import { findTextMatches, stepMatchIndex } from "../lib/textSearch";
import type { ExecutionResponse } from "../types/execution";

function makeJsonResponse(payload: unknown): ExecutionResponse {
  const body = JSON.stringify(payload);
  return {
    history_id: "hist-search-1",
    method: "GET",
    url: "https://api.example.com/items",
    final_url: "https://api.example.com/items",
    status_code: 200,
    status_text: "OK",
    response_headers: { "content-type": "application/json" },
    response_body: body,
    response_body_truncated: false,
    response_content_type: "application/json",
    is_json: true,
    response_size_bytes: body.length,
    response_headers_size_bytes: 32,
    response_time_ms: 25,
    redirect_count: 0,
    is_error: false,
    error_message: "",
  };
}

describe("textSearch helpers", () => {
  it("finds all non-overlapping case-insensitive matches", () => {
    expect(findTextMatches("Token alpha TOKEN beta token", "token")).toEqual([
      { from: 0, to: 5 },
      { from: 12, to: 17 },
      { from: 23, to: 28 },
    ]);
    expect(findTextMatches("aaaa", "aa")).toEqual([
      { from: 0, to: 2 },
      { from: 2, to: 4 },
    ]);
    expect(findTextMatches("hello", "   ")).toEqual([]);
  });

  it("steps match index forward and backward with wrap-around", () => {
    expect(stepMatchIndex(0, 3, 1)).toBe(1);
    expect(stepMatchIndex(2, 3, 1)).toBe(0);
    expect(stepMatchIndex(0, 3, -1)).toBe(2);
    expect(stepMatchIndex(0, 0, 1)).toBe(-1);
  });
});

describe("ResponsePane body search highlighting & navigation", () => {
  const sampleResponse = makeJsonResponse({
    items: [
      { id: 1, name: "Alpha", token: "tok_one" },
      { id: 2, name: "Beta", token: "tok_two" },
      { id: 3, name: "Gamma", token: "tok_three" },
    ],
  });

  it("highlights all matches and navigates with Next/Prev buttons and Enter/Shift+Enter in Pretty mode", () => {
    const { container } = render(
      <ResponsePane response={sampleResponse} isLoading={false} requestError={null} />
    );

    const findInput = screen.getByLabelText("Find in response body");
    fireEvent.change(findInput, { target: { value: "token" } });

    const counter = screen.getByTitle("3 text matches");
    expect(counter).toHaveTextContent("1/3");

    // Pretty mode CodeMirror renders decorations for active + passive matches
    expect(container.querySelectorAll('[data-search-match="active"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-search-match="match"]')).toHaveLength(2);

    // Next button advances 1/3 -> 2/3 -> 3/3 -> wraps to 1/3
    const nextBtn = screen.getByRole("button", { name: "Next match" });
    const prevBtn = screen.getByRole("button", { name: "Previous match" });
    fireEvent.click(nextBtn);
    expect(counter).toHaveTextContent("2/3");
    fireEvent.click(nextBtn);
    expect(counter).toHaveTextContent("3/3");
    fireEvent.click(nextBtn);
    expect(counter).toHaveTextContent("1/3");

    // Previous button wraps backward 1/3 -> 3/3
    fireEvent.click(prevBtn);
    expect(counter).toHaveTextContent("3/3");

    // Keyboard Enter advances, Shift+Enter rewinds
    fireEvent.keyDown(findInput, { key: "Enter" });
    expect(counter).toHaveTextContent("1/3");
    fireEvent.keyDown(findInput, { key: "Enter", shiftKey: true });
    expect(counter).toHaveTextContent("3/3");

    // Escape clears search and removes highlights
    fireEvent.keyDown(findInput, { key: "Escape" });
    expect(findInput).toHaveValue("");
    expect(container.querySelectorAll("[data-search-match]")).toHaveLength(0);
  });

  it("highlights, navigates, and scrolls active matches in Raw mode", () => {
    const scrollIntoViewMock = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      const { container } = render(
        <ResponsePane response={sampleResponse} isLoading={false} requestError={null} />
      );

      fireEvent.click(screen.getByRole("button", { name: "Raw" }));

      const findInput = screen.getByLabelText("Find in response body");
      fireEvent.change(findInput, { target: { value: "tok_" } });

      expect(screen.getByTitle("3 text matches")).toHaveTextContent("1/3");
      const marksInitial = container.querySelectorAll("mark[data-search-match]");
      expect(marksInitial).toHaveLength(3);
      expect(marksInitial[0]).toHaveAttribute("data-search-match", "active");
      expect(marksInitial[1]).toHaveAttribute("data-search-match", "match");
      expect(marksInitial[2]).toHaveAttribute("data-search-match", "match");
      expect(scrollIntoViewMock).toHaveBeenCalled();

      scrollIntoViewMock.mockClear();
      fireEvent.keyDown(findInput, { key: "Enter" });

      expect(screen.getByTitle("3 text matches")).toHaveTextContent("2/3");
      const marksAfterNext = container.querySelectorAll("mark[data-search-match]");
      expect(marksAfterNext[0]).toHaveAttribute("data-search-match", "match");
      expect(marksAfterNext[1]).toHaveAttribute("data-search-match", "active");
      expect(marksAfterNext[2]).toHaveAttribute("data-search-match", "match");
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center", inline: "nearest" });
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("shows 0/0 and disables navigation buttons when there are no matches, even with lines filter active", () => {
    const { container } = render(
      <ResponsePane response={sampleResponse} isLoading={false} requestError={null} />
    );

    const findInput = screen.getByLabelText("Find in response body");
    fireEvent.change(findInput, { target: { value: "no_such_value" } });

    expect(screen.getByTitle("0 text matches")).toHaveTextContent("0/0");
    expect(screen.getByRole("button", { name: "Previous match" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next match" })).toBeDisabled();

    // Toggling lines filter to "// No matching lines" must not create a false match for "no"
    fireEvent.click(screen.getByTitle("Show only matching lines"));
    fireEvent.change(findInput, { target: { value: "nonexistent_no" } });
    expect(screen.getByTitle("0 text matches")).toHaveTextContent("0/0");
    expect(container.querySelectorAll("[data-search-match]")).toHaveLength(0);
  });

  it("focuses the Find in body input on Ctrl+F inside the response body pane", () => {
    render(<ResponsePane response={sampleResponse} isLoading={false} requestError={null} />);

    const rawButton = screen.getByRole("button", { name: "Raw" });
    rawButton.focus();
    fireEvent.keyDown(rawButton, { key: "f", ctrlKey: true });

    expect(screen.getByLabelText("Find in response body")).toHaveFocus();
  });
});
