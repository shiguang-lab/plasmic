import styles from "@/wab/client/figma-importer/FigmaPagePicker.module.less";
import { showTemporaryPrompt } from "@/wab/client/components/quick-modals";
import { Modal } from "@/wab/client/components/widgets/Modal";
import type { FigPage } from "@/wab/client/figma-importer/fig-file";
import { useI18n } from "@/wab/client/i18n";
import { UiText } from "@/wab/client/i18n/UiText";
import { cx } from "@/wab/shared/common";
import { SearchOutlined } from "@ant-design/icons";
import { Scrollbar } from "@shiguang2/components/esm/scrollbar";
import { Button, Checkbox, Input } from "antd";
import React, { useMemo, useState } from "react";

const SEARCH_THRESHOLD = 6;

export function FigmaPagePicker({
  pages,
  onSelect,
  onCancel,
}: {
  pages: FigPage[];
  onSelect: (ids: string[]) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");

  const visiblePages = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
      return pages;
    }
    return pages.filter((page) =>
      page.name.toLowerCase().includes(normalized),
    );
  }, [pages, query]);

  const selectedIds = pages
    .filter((page) => selected.has(page.id))
    .map((page) => page.id);
  const visibleSelectedCount = visiblePages.filter((page) =>
    selected.has(page.id),
  ).length;
  const allVisibleSelected =
    visiblePages.length > 0 && visibleSelectedCount === visiblePages.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  const toggleAllVisible = (checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const page of visiblePages) {
        if (checked) {
          next.add(page.id);
        } else {
          next.delete(page.id);
        }
      }
      return next;
    });
  };

  const togglePage = (id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  return (
    <Modal
      open
      centered
      width={460}
      className={styles.modal}
      title={<UiText message="Select Figma pages to import" />}
      onCancel={onCancel}
      footer={
        <div className={styles.footer}>
          <Button onClick={onCancel}>
            <UiText message="Cancel" />
          </Button>
          <Button
            type="primary"
            disabled={selectedIds.length === 0}
            onClick={() => onSelect(selectedIds)}
          >
            {selectedIds.length > 0 ? (
              <UiText
                message="Import ({count})"
                values={{ count: selectedIds.length }}
              />
            ) : (
              <UiText message="Import" />
            )}
          </Button>
        </div>
      }
    >
      <p className={styles.description}>
        <UiText message="Each selected page becomes a canvas, and its top-level layers become pages." />
      </p>
      {pages.length > SEARCH_THRESHOLD && (
        <div className={styles.searchWrap}>
          <Input
            allowClear
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            prefix={<SearchOutlined />}
            placeholder={t("Search pages")}
          />
        </div>
      )}
      <div className={styles.listSurface}>
        {pages.length > 1 && (
          <div className={styles.listHeader}>
            <Checkbox
              checked={allVisibleSelected}
              indeterminate={someVisibleSelected}
              disabled={visiblePages.length === 0}
              onChange={(e) => toggleAllVisible(e.target.checked)}
            >
              <UiText message="Select all" />
            </Checkbox>
            <span className={styles.countBadge}>
              <UiText
                message="{selected} / {total} selected"
                values={{ selected: selectedIds.length, total: pages.length }}
              />
            </span>
          </div>
        )}
        <Scrollbar scrollX={false} className={styles.listScroll}>
          {visiblePages.length > 0 ? (
            <div className={styles.list}>
              {visiblePages.map((page) => {
                const isSelected = selected.has(page.id);
                return (
                  <Checkbox
                    key={page.id}
                    aria-label={page.name}
                    checked={isSelected}
                    onChange={(e) => togglePage(page.id, e.target.checked)}
                    className={cx(
                      styles.pageRow,
                      isSelected && styles.pageRowSelected,
                    )}
                  >
                    <span className={styles.pageRowContent}>
                      <span className={styles.pageName}>{page.name}</span>
                      <span className={styles.layerCount}>
                        {page.layerCount === 1 ? (
                          <UiText message="1 layer" />
                        ) : (
                          <UiText
                            message="{count} layers"
                            values={{ count: page.layerCount }}
                          />
                        )}
                      </span>
                    </span>
                  </Checkbox>
                );
              })}
            </div>
          ) : (
            <div className={styles.emptyState}>
              <UiText message="No matching pages" />
            </div>
          )}
        </Scrollbar>
      </div>
    </Modal>
  );
}

export function pickFigmaPages(pages: FigPage[]) {
  return showTemporaryPrompt<string[]>((onSelect, onCancel) => (
    <FigmaPagePicker pages={pages} onSelect={onSelect} onCancel={onCancel} />
  ));
}
