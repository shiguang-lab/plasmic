import { CopilotToolCallResult } from "@/wab/client/frame-ctx/host-frame-api";
import { useTopFrameCtx } from "@/wab/client/frame-ctx/top-frame-ctx";
import { mapCopilotToolsToJsonSchema, type CopilotCaller } from "@/wab/shared/copilot/copilot-tool-types";
import { PROTOTYPE_TOOL_META } from "@/wab/shared/copilot/prototype-tools";
import { formatErrorMessage } from "@/wab/shared/error-handling";
import { useEffect } from "react";

export type PlasmicAiTools = {
  _meta: ReturnType<typeof mapCopilotToolsToJsonSchema>;
  _getLocalContext: () => Promise<CopilotToolCallResult>;
  _clearCallerActivity: (callerId: string) => Promise<void>;
  _readImageAssetSources: (input: {
    assetUuids?: string[];
    cssVars?: string[];
    componentUuid?: string;
    type?: "picture" | "icon";
    all?: boolean;
  }) => Promise<import("@/wab/shared/copilot/image-assets").ImageAssetSource[]>;
  _executeLocal: (
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<CopilotToolCallResult>;
} & {
  [K in keyof typeof PROTOTYPE_TOOL_META]: (
    input: Record<string, unknown>,
    caller?: CopilotCaller,
    signal?: AbortSignal,
  ) => Promise<CopilotToolCallResult>;
};

declare global {
  interface Window {
    PLASMIC_AI_TOOLS?: PlasmicAiTools;
  }
}

/** Expose only the validated editor tools, through the existing cross-frame RPC. */
export function TopFrameCopilotToolsBridge({ onOpenChatChange }: {
  onOpenChatChange?: (open: (() => Promise<void>) | undefined) => void;
}) {
  const { hostFrameApi, hostFrameApiReady } = useTopFrameCtx();
  useEffect(() => {
    onOpenChatChange?.(hostFrameApiReady ? () => hostFrameApi.openCopilotChat() : undefined);
    return () => onOpenChatChange?.(undefined);
  }, [hostFrameApi, hostFrameApiReady, onOpenChatChange]);
  useEffect(() => {
    if (!hostFrameApiReady) {
      return;
    }
    // A single queue prevents simultaneous agent requests from racing editor transactions.
    let pending = Promise.resolve();
    let active = true;
    const enqueue = (
      name: string,
      input: Record<string, unknown>,
      signal?: AbortSignal,
      outputFormat?: "json",
      caller?: CopilotCaller,
    ) => {
      const call = (
        name === "getEditorContext" ? Promise.resolve() : pending
      ).then(async (): Promise<CopilotToolCallResult> => {
        return await (async () => {
          if (!active) {
            throw new Error(
              "This project session has closed; reconnect to the open project.",
            );
          }
          // Context describes the current project even while its canvas is mounting.
          if (name !== "getEditorContext") {
            await hostFrameApi.waitForStudioReady();
          }
          signal?.throwIfAborted();
          if (!active) {
            throw new Error(
              "This project session has closed; reconnect to the open project.",
            );
          }
          if (!signal) {
            return await hostFrameApi.executeCopilotToolCall(name, input, outputFormat, caller);
          }
          const requestId = crypto.randomUUID();
          // Send execution before cancellation on the same host-frame RPC channel.
          const result = hostFrameApi.executeCopilotToolCall(name, input, outputFormat, caller, requestId);
          const cancel = () => { void hostFrameApi.cancelCopilotToolCall(requestId).catch(() => { /* Remote cancellation is best effort after the local abort. */ }); };
          signal.addEventListener("abort", cancel, { once: true });
          if (signal.aborted) { cancel(); }
          return await (async () => {
            // Keep the queue locked until an in-flight editor transaction settles.
            return await result;
          })().finally(() => {
            signal.removeEventListener("abort", cancel);
          });
        })().catch(async (error) => {
          return {
            success: false,
            error: {
              type: "EXECUTION_FAILED",
              message: formatErrorMessage(error),
            },
          };
        });
      });
      if (name !== "getEditorContext") {
        pending = call.then(
          () => undefined,
          () => undefined,
        );
      }
      return call;
    };
    const tools = Object.fromEntries(
      Object.keys(PROTOTYPE_TOOL_META).map((name) => [
        name,
        (input: Record<string, unknown>, caller?: CopilotCaller, signal?: AbortSignal) => enqueue(name, input, signal, undefined, caller),
      ]),
    );
    const api = {
      ...tools,
      _meta: mapCopilotToolsToJsonSchema(PROTOTYPE_TOOL_META),
      _clearCallerActivity: (callerId: string) => hostFrameApi.clearCopilotCallerActivity(callerId),
      _readImageAssetSources: (input) => hostFrameApi.readImageAssetSources(input),
      _getLocalContext: () =>
        enqueue("getEditorContext", {}, undefined, "json"),
      _executeLocal: (input: Record<string, unknown>, signal?: AbortSignal) =>
        enqueue("executeLocalEdit", input, signal),
    } as PlasmicAiTools;
    window.PLASMIC_AI_TOOLS = api;
    return () => {
      active = false;
      if (window.PLASMIC_AI_TOOLS === api) {
        delete window.PLASMIC_AI_TOOLS;
      }
    };
  }, [hostFrameApi, hostFrameApiReady]);
  return null;
}
