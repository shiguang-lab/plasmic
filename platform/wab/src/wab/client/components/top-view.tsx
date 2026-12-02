import { BrandLoading } from "@/wab/client/components/widgets/BrandLoading";
import {
  withProvider,
} from "@/wab/commons/components/ContextUtil";
import { ScreenDimmer } from "@/wab/commons/components/ScreenDimmer";
import { ensure } from "@/wab/shared/common";
import cx from "classnames";
import * as React from "react";
import { ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconContext } from "react-icons";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export class App {
  private spinnerEntries: { label?: string }[] = [];
  readonly store = createStore(() => ({
    isDragging: false,
    showSpinner: false,
    spinnerLabel: undefined as string | undefined,
  }));

  setIsDragging(isDragging: boolean) {
    if (isDragging !== this.isDragging()) {
      this.store.setState({ isDragging });
    }
  }
  isDragging() {
    return this.store.getState().isDragging;
  }
  async withSpinner<T>(task: Promise<T>, label?: string): Promise<T> {
    const entry = { label };
    this.spinnerEntries.push(entry);
    this.syncSpinnerState();
    try {
      return await task;
    } finally {
      const index = this.spinnerEntries.indexOf(entry);
      if (index !== -1) {
        this.spinnerEntries.splice(index, 1);
      }
      this.syncSpinnerState();
    }
  }
  private syncSpinnerState() {
    const current = this.spinnerEntries[this.spinnerEntries.length - 1];
    this.store.setState({
      showSpinner: this.spinnerEntries.length > 0,
      spinnerLabel: current?.label,
    });
  }
}

type AppViewProps = {
  contents: (app: App) => ReactNode;
};

export function AppView({ contents }: AppViewProps) {
  const [app] = React.useState(() => new App());
  const { isDragging, showSpinner, spinnerLabel } = useStore(app.store);
  return (
    <IconContext.Provider value={{ style: { transform: "translateY(16%)" } }}>
      {providesAppContext(app)(
        <div className={cx({ app: true, "app--dragging": isDragging })}>
          {contents(app)}
          {showSpinner && createPortal(
            <ScreenDimmer>
              <BrandLoading label={spinnerLabel} />
            </ScreenDimmer>,
            document.body,
          )}
        </div>,
      )}
    </IconContext.Provider>
  );
}

export const AppContext = React.createContext<App | undefined>(undefined);
export const providesAppContext = withProvider(AppContext.Provider);
export const useApp = () =>
  ensure(React.useContext(AppContext), "AppContext must exist");
