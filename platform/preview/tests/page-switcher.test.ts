import { describe, expect, it } from "vitest";
import {
  getSwitchablePages,
  paginatePages,
  SWITCHER_PAGE_SIZE,
} from "../components/PublishedPageSwitcher";

describe("PublishedPageSwitcher helpers", () => {
  it("excludes dynamic route pages from the switcher list", () => {
    const pages = [
      { id: "1", name: "首页", path: "/" },
      { id: "2", name: "订单详情", path: "/orders/[id]" },
      { id: "3", name: "设置", path: "/settings" },
    ];
    expect(getSwitchablePages(pages)).toEqual([
      { id: "1", name: "首页", path: "/" },
      { id: "3", name: "设置", path: "/settings" },
    ]);
  });

  it("paginates long page lists without native scrolling", () => {
    const pages = Array.from({ length: 23 }, (_, i) => ({
      id: String(i + 1),
      name: `Page ${i + 1}`,
      path: `/p-${i + 1}`,
    }));
    expect(SWITCHER_PAGE_SIZE).toBe(10);
    const first = paginatePages(pages, 0);
    expect(first.currentPage).toBe(0);
    expect(first.totalPages).toBe(3);
    expect(first.items).toHaveLength(10);
    expect(first.items[0].path).toBe("/p-1");

    const last = paginatePages(pages, 99);
    expect(last.currentPage).toBe(2);
    expect(last.items).toHaveLength(3);
    expect(last.items[2].path).toBe("/p-23");

    const clampedLow = paginatePages(pages, -2);
    expect(clampedLow.currentPage).toBe(0);
  });
});
