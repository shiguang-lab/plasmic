import type { PreviewPage } from "@plasmic-shared/preview";
import React from "react";
import styles from "./PublishedPageSwitcher.module.css";

export const SWITCHER_PAGE_SIZE = 10;

export function getSwitchablePages(pages: PreviewPage[]): PreviewPage[] {
  return pages.filter((page) => !page.path.includes("["));
}

export function paginatePages(
  pages: PreviewPage[],
  pageIndex: number,
  pageSize = SWITCHER_PAGE_SIZE,
) {
  const totalPages = Math.max(1, Math.ceil(pages.length / pageSize));
  const currentPage = Math.min(Math.max(0, pageIndex), totalPages - 1);
  const start = currentPage * pageSize;
  return {
    items: pages.slice(start, start + pageSize),
    currentPage,
    totalPages,
  };
}

export interface PublishedPageSwitcherProps {
  pages: PreviewPage[];
  currentPath: string;
  onNavigate: (path: string) => void;
}

export default function PublishedPageSwitcher({
  pages,
  currentPath,
  onNavigate,
}: PublishedPageSwitcherProps) {
  const switchable = React.useMemo(() => getSwitchablePages(pages), [pages]);
  const [open, setOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [listPage, setListPage] = React.useState(0);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const activeIndex = switchable.findIndex((page) => page.path === currentPath);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  React.useEffect(
    () => () => {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current);
      }
    },
    [],
  );

  if (switchable.length <= 1) {
    return null;
  }

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next && activeIndex >= 0) {
        setListPage(Math.floor(activeIndex / SWITCHER_PAGE_SIZE));
      }
      return next;
    });
  };

  const copyCurrentUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const { items, currentPage, totalPages } = paginatePages(switchable, listPage);
  const labelIndex = activeIndex >= 0 ? activeIndex + 1 : 0;

  return (
    <div
      ref={rootRef}
      className={styles.root}
      data-plasmic-page-switcher=""
    >
      {open && (
        <div
          className={styles.panel}
          role="dialog"
          aria-label="页面切换"
        >
          <div className={styles.header}>
            <span className={styles.title}>
              页面 ({switchable.length})
            </span>
            <button
              type="button"
              className={styles.copyBtn}
              onClick={() => void copyCurrentUrl()}
            >
              {copied ? "已复制" : "复制链接"}
            </button>
          </div>
          <ul className={styles.list}>
            {items.map((page) => {
              const active = page.path === currentPath;
              return (
                <li key={page.id}>
                  <button
                    type="button"
                    className={
                      active ? `${styles.item} ${styles.itemActive}` : styles.item
                    }
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      setOpen(false);
                      if (!active) {
                        onNavigate(page.path);
                      }
                    }}
                  >
                    <span className={styles.itemName}>{page.name}</span>
                    <span className={styles.itemPath}>{page.path}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {totalPages > 1 && (
            <div className={styles.pager}>
              <button
                type="button"
                className={styles.pagerBtn}
                disabled={currentPage <= 0}
                onClick={() => setListPage((prev) => Math.max(0, prev - 1))}
              >
                上一页
              </button>
              <span>
                {currentPage + 1} / {totalPages}
              </span>
              <button
                type="button"
                className={styles.pagerBtn}
                disabled={currentPage >= totalPages - 1}
                onClick={() =>
                  setListPage((prev) => Math.min(totalPages - 1, prev + 1))
                }
              >
                下一页
              </button>
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-label="切换页面"
        onClick={toggle}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M2.5 4.25L8 1.5l5.5 2.75L8 7 2.5 4.25Zm0 3.75L8 10.75 13.5 8M2.5 11.75L8 14.5l5.5-2.75"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>
          {labelIndex > 0
            ? `${labelIndex}/${switchable.length}`
            : `${switchable.length}`}
        </span>
      </button>
    </div>
  );
}
