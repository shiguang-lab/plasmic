import { fakeStudioCtx } from "@/wab/client/__testonly__/fake-init-ctx";
import * as studioBundles from "@/wab/client/components/studio/studio-bundles";
import { CanvasCtx } from "@/wab/client/components/canvas/canvas-ctx";
import $ from "jquery";

it("rejects a failed registration load and allows the queued retry to finish", async () => {
  const { studioCtx } = fakeStudioCtx();
  const error = new Error("Library registration unavailable");
  const load = vi.spyOn(studioBundles, "getSortedHostLessPkgTargets")
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce([]);
  const first = studioCtx.updateCcRegistry(["overseas"]);
  const retry = studioCtx.updateCcRegistry(["overseas"]);
  await expect(first).rejects.toBe(error);
  await expect(retry).resolves.toBeUndefined();
  expect(load).toHaveBeenCalledTimes(2);
}, 15000);

it("propagates registration script failures and retries them without deadlocking", async () => {
  const { studioCtx } = fakeStudioCtx();
  const error = new Error("Invalid library registration");
  const execute = vi.spyOn(studioBundles, "execHostLessPackageTarget")
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(undefined);
  vi.spyOn(studioBundles, "getSortedHostLessPkgTargets").mockResolvedValue([["react-ui", { kind: "source", code: "registration" }]]);
  await expect(studioCtx.updateCcRegistry(["react-ui"])).rejects.toBe(error);
  await expect(studioCtx.updateCcRegistry(["react-ui"])).resolves.toBeUndefined();
  expect(execute).toHaveBeenCalledTimes(2);
}, 15000);

it("reloads the original registration when undo returns a library to a previously loaded version", async () => {
  const { studioCtx } = fakeStudioCtx();
  const execute = vi.spyOn(studioBundles, "execHostLessPackageTarget").mockResolvedValue(undefined);
  vi.spyOn(studioBundles, "getSortedHostLessPkgTargets")
    .mockResolvedValueOnce([["overseas@1.0.0", { kind: "source", code: "version one" }]])
    .mockResolvedValueOnce([["overseas@2.0.0", { kind: "source", code: "version two" }]])
    .mockResolvedValueOnce([["overseas@1.0.0", { kind: "source", code: "version one" }]]);
  await studioCtx.updateCcRegistry(["overseas"]);
  await studioCtx.updateCcRegistry(["overseas"]);
  await studioCtx.updateCcRegistry(["overseas"]);
  expect(execute.mock.calls.map(([, , target]) => target.kind === "source" ? target.code : target.url)).toEqual(["version one", "version two", "version one"]);
});

it("releases the canvas loading count after a failed registration and allows the next load", async () => {
  const { studioCtx } = fakeStudioCtx();
  const canvas = new CanvasCtx({ $viewport: $(document.createElement("iframe")), name: "Audit" });
  canvas._win = window;
  const failure = new Error("Canvas registration unavailable");
  vi.spyOn(studioBundles, "loadHostLessPackageTargets").mockRejectedValueOnce(failure).mockResolvedValueOnce([]);
  const requests = [{ name: "react-ui", identity: "react-ui" }];
  await expect(canvas["updateCcRegistry"](requests, studioCtx)).rejects.toBe(failure);
  expect(canvas.isUpdatingCcRegistry()).toBe(false);
  await expect(canvas["updateCcRegistry"](requests, studioCtx)).resolves.toBeUndefined();
  expect(canvas.isUpdatingCcRegistry()).toBe(false);
});
