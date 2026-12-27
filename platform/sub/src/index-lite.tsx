import { autoRenderHostScaffold, renderHostScaffold } from "./host-scaffold";

// Lightweight artboard host runtime without Ant Design or Studio property controls.
// If an artboard later adds an Ant Design component, ensureCanvasRuntime loads
// antd6-runtime.js on demand into that frame.
export { renderHostScaffold };

autoRenderHostScaffold();
