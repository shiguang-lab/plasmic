import { denormalizeFigmaData, insertFigmaPages } from "@/wab/client/figma";
import { pickFigmaPages } from "@/wab/client/figma-importer/FigmaPagePicker";
import {
  createFigmaUploadCache,
  uploadFigmaImages,
  uploadNodeImages,
} from "@/wab/client/figma-importer/assets";
import type {
  FigFileReader,
  FigPage,
} from "@/wab/client/figma-importer/fig-file";
import { getUiLocale } from "@/wab/client/i18n";
import { translate } from "@/wab/client/i18n/locales";
import { StudioWorker } from "@/wab/client/studio-worker";
import type { StudioCtx } from "@/wab/client/studio-ctx/StudioCtx";
import { notification, message } from "antd";
import { releaseProxy, transfer, wrap } from "comlink";

/** File API and a classic worker wrapper are shared by Studio in browsers and Electron. */
export async function importFigmaFile(studioCtx: StudioCtx, file: File) {
  if (
    !studioCtx.isAtTip ||
    !studioCtx.canEditProject() ||
    !studioCtx.canEditBranch()
  ) {
    return;
  }
  const t = (
    key: Parameters<typeof translate>[1],
    values?: Record<string, string | number>,
  ) => translate(getUiLocale(), key, values);
  if (!/\.fig$/i.test(file.name)) {
    notification.error({
      message: t("Could not import Figma file"),
      description: t("Choose a .fig file saved from Figma."),
    });
    return;
  }
  let worker: Worker | undefined;
  let release: (() => void) | undefined;
  try {
    const created = new StudioWorker(
      new URL("./fig-file.worker.ts", import.meta.url),
      { type: "classic" },
    );
    worker = created.worker;
    release = created.release;
    const reader = wrap<FigFileReader>(worker);
    release = () => {
      try {
        reader[releaseProxy]();
      } finally {
        created.release();
      }
    };
    // Comlink rejects remote exceptions; also reject worker loading/runtime failures.
    let rejectWorker: (error: Error) => void;
    const failure = new Promise<never>((_, reject) => {
      rejectWorker = reject;
    });
    worker.onerror = (event) => {
      event.preventDefault();
      rejectWorker(new Error(event.message));
    };
    worker.onmessageerror = () =>
      rejectWorker(new Error("Could not read Figma worker response"));
    const wait = <T>(request: Promise<T>) => Promise.race([request, failure]);
    const pages = await studioCtx.app.withSpinner(
      (async () => {
        const bytes = await file.arrayBuffer();
        return wait(reader.read(transfer(new Uint8Array(bytes), [bytes])));
      })(),
    );
    if (pages.length === 0) {
      notification.error({
        message: t("Could not import Figma file"),
        description: t("The Figma file has no visible pages."),
      });
      return;
    }
    const selectedIds =
      pages.length === 1 ? [pages[0].id] : await pickFigmaPages(pages);
    if (!selectedIds?.length) {
      return;
    }
    const selectedPages = selectedIds
      .map((id) => pages.find((item) => item.id === id))
      .filter((item): item is FigPage => !!item);
    if (selectedPages.length === 0) {
      return;
    }
    await studioCtx.app.withSpinner(
      (async () => {
        if (
          !studioCtx.isAtTip ||
          !studioCtx.canEditProject() ||
          !studioCtx.canEditBranch()
        ) {
          return;
        }
        // Convert and upload all selected pages before mutating the Studio model.
        const uploadCache = createFigmaUploadCache();
        const prepared: {
          page: FigPage;
          nodes: ReturnType<typeof denormalizeFigmaData>["nodes"];
          imagesToRename: ReturnType<
            typeof denormalizeFigmaData
          >["imagesToRename"];
          uploadedImages: Awaited<ReturnType<typeof uploadFigmaImages>>;
          nodeImages: Awaited<ReturnType<typeof uploadNodeImages>>;
        }[] = [];
        for (const page of selectedPages) {
          const data = await wait(reader.convert(page.id));
          const { nodes, imagesToRename } = denormalizeFigmaData(data);
          if (!nodes.length) {
            continue;
          }
          const [uploadedImages, nodeImages] = await Promise.all([
            uploadFigmaImages(data, studioCtx.appCtx, uploadCache),
            uploadNodeImages(nodes, studioCtx.appCtx, uploadCache),
          ]);
          prepared.push({
            page,
            nodes,
            imagesToRename,
            uploadedImages,
            nodeImages,
          });
        }
        if (prepared.length === 0) {
          notification.error({
            message: t("Could not import Figma file"),
            description: t(
              selectedPages.length > 1
                ? "The selected Figma pages have no supported layers."
                : "The selected Figma page has no supported layers.",
            ),
          });
          return;
        }
        if (
          !studioCtx.isAtTip ||
          !studioCtx.canEditProject() ||
          !studioCtx.canEditBranch()
        ) {
          return;
        }
        const previousArena = studioCtx.currentArena;
        const arenaName = file.name.replace(/\.fig$/i, "").trim() || "Figma";
        try {
          const importedPages = await insertFigmaPages(
            studioCtx,
            prepared.map((item) => ({
              pageName: item.page.name,
              figmaData: {
                nodes: item.nodes,
                uploadedImages: item.uploadedImages,
                nodeImages: item.nodeImages,
                imagesToRename: item.imagesToRename,
              },
            })),
            arenaName,
          );
          if (importedPages.length === 1) {
            void message.success({
              content: t('Imported "{page}" page from Figma', {
                page: importedPages[0],
              }),
            });
          } else if (importedPages.length > 1) {
            void message.success({
              content: t("Imported {count} pages from Figma", {
                count: importedPages.length,
              }),
            });
          }
        } catch (error) {
          // Model changes roll back in StudioCtx.change(); restore navigation too.
          if (studioCtx.currentArena !== previousArena) {
            studioCtx.switchToArena(previousArena);
          }
          throw error;
        }
      })(),
    );
  } catch (error) {
    console.error("Figma file import failed", error);
    notification.error({
      message: t("Could not import Figma file"),
      description: t(
        "Check that the file is a valid .fig export and try again.",
      ),
    });
  } finally {
    release?.();
    worker?.terminate();
  }
}
