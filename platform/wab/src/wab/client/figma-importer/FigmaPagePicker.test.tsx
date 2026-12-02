import { FigmaPagePicker } from "@/wab/client/figma-importer/FigmaPagePicker";
import { setUiLocale } from "@/wab/client/i18n";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React from "react";

vi.mock("@/wab/client/components/quick-modals", () => ({
  showTemporaryPrompt: vi.fn(),
}));
beforeEach(async () => {
  await setUiLocale("en");
});
afterEach(cleanup);

it("supports multi-select and select all, preserving page order and names", () => {
  const select = vi.fn();
  render(
    <FigmaPagePicker
      pages={[
        { id: "a", name: "桌面设计" },
        { id: "b", name: "Mobile" },
        { id: "c", name: "Tablet" },
      ]}
      onSelect={select}
      onCancel={vi.fn()}
    />,
  );
  expect(screen.getByRole("dialog")).toHaveAccessibleName(
    "Select Figma pages to import",
  );
  const importBtn = screen.getByRole("button", { name: "Import" });
  expect(importBtn).toBeDisabled();

  fireEvent.click(screen.getByRole("checkbox", { name: "Tablet" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "桌面设计" }));
  expect(screen.getByText("2 / 3 selected")).toBeInTheDocument();
  const importTwo = screen.getByRole("button", { name: "Import (2)" });
  expect(importTwo).toBeEnabled();
  fireEvent.click(importTwo);
  expect(select).toHaveBeenCalledExactlyOnceWith(["a", "c"]);

  select.mockClear();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(screen.getByText("3 / 3 selected")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Import (3)" }));
  expect(select).toHaveBeenCalledExactlyOnceWith(["a", "b", "c"]);
});

it("filters large page lists without losing existing selections", () => {
  const select = vi.fn();
  const pages = Array.from({ length: 8 }, (_, idx) => ({
    id: `p${idx}`,
    name: idx === 0 ? "Cover" : `REQ${idx}_还款模块`,
  }));
  render(<FigmaPagePicker pages={pages} onSelect={select} onCancel={vi.fn()} />);

  fireEvent.click(screen.getByRole("checkbox", { name: "Cover" }));
  const search = screen.getByPlaceholderText("Search pages");
  fireEvent.change(search, { target: { value: "REQ3" } });
  expect(
    screen.queryByRole("checkbox", { name: "Cover" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));

  fireEvent.change(search, { target: { value: "nonexistent" } });
  expect(screen.getByText("No matching pages")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Import (2)" }));
  expect(select).toHaveBeenCalledExactlyOnceWith(["p0", "p3"]);
});

it("cancels without selecting pages and localizes UI without changing page names", async () => {
  const cancel = vi.fn(),
    select = vi.fn();
  render(
    <FigmaPagePicker
      pages={[
        { id: "a", name: "Desktop" },
        { id: "b", name: "Mobile" },
      ]}
      onSelect={select}
      onCancel={cancel}
    />,
  );
  await act(() => setUiLocale("zh-CN"));
  expect(screen.getByRole("dialog")).toHaveAccessibleName(
    "选择要导入的 Figma 页面",
  );
  expect(
    screen.getByRole("checkbox", { name: "Desktop" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "全选" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
});
