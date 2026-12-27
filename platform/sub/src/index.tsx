import * as Antd6 from "antd";
import localeEnUS from "antd/es/locale/en_US";
import localeZhCN from "antd/es/locale/zh_CN";

import { autoRenderHostScaffold, renderHostScaffold } from "./host-scaffold";
import { StudioControlsProvider } from "./studio-controls-provider";

// Host registrations and canvas packages must share theme contexts and styles.
(window as any).__Sub.StudioControlsProvider = StudioControlsProvider;
(window as any).__Sub.Antd6 = { ...Antd6, localeZhCN, localeEnUS };

export { renderHostScaffold };

autoRenderHostScaffold();
