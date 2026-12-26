import { DimTokenSpinner } from "@/wab/client/components/widgets/DimTokenSelector";
import { ensure } from "@/wab/shared/common";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { notification } from "antd";
import React from "react";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  [56, 200],
  [116, 200],
  [280, 280],
])("keeps conversion options readable for a %ipx input", async (inputWidth, menuWidth) => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(inputWidth);
  const changed = vi.fn();
  const { container } = render(
    <div style={{ width: inputWidth, overflow: "hidden" }}>
      <DimTokenSpinner
        allowFunctions={false}
        value="0px"
        onChange={changed}
        allowedUnits={["px", "em", "%"]}
        noClear
      />
    </div>,
  );
  fireEvent.click(screen.getByRole("textbox"));
  const option = await screen.findByRole("option", { name: "0em" });
  const menu = ensure(option.closest(".dropdown-overlay"), "Dimension menu");
  const scrollHost = ensure(menu.querySelector<HTMLElement>("[data-overlayscrollbars]"), "Shared scroll host");
  expect(scrollHost.style.width).toBe(`${menuWidth}px`);
  expect(container.contains(menu)).toBe(false);
  expect(menu.querySelectorAll("[data-overlayscrollbars]")).toHaveLength(1);
  expect(option.textContent).toBe("Convert to 0em");
  fireEvent.click(option);
  expect(changed).toHaveBeenCalledWith("0em", "selected");
});

it("mounts one shared scrolling viewport only while the options are open", async () => {
  const changed = vi.fn();
  render(
    <DimTokenSpinner
      allowFunctions={false}
      value="10px"
      onChange={changed}
      allowedUnits={["px"]}
      extraOptions={["auto"]}
    />,
  );
  expect(document.querySelectorAll("[data-overlayscrollbars]")).toHaveLength(0);
  const input = screen.getByRole("textbox");
  fireEvent.click(input);
  await waitFor(() =>
    expect(screen.getByRole("listbox").hasAttribute("hidden")).toBe(false),
  );
  expect(document.querySelectorAll("[data-overlayscrollbars]")).toHaveLength(1);
  fireEvent.click(screen.getByRole("option", { name: "auto" }));
  expect(changed).toHaveBeenCalledWith("auto", "selected");
  await waitFor(() =>
    expect(document.querySelectorAll("[data-overlayscrollbars]")).toHaveLength(
      0,
    ),
  );
  fireEvent.click(input);
  await waitFor(() =>
    expect(screen.getByRole("listbox").hasAttribute("hidden")).toBe(false),
  );
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() =>
    expect(document.querySelectorAll("[data-overlayscrollbars]")).toHaveLength(
      0,
    ),
  );
});

it("keeps the public focus command and commits numeric edits, spins, and escaped drafts", () => {
  const changed = vi.fn(), inputRef = React.createRef<{ focus(): void }>();
  function Controlled() {
    const [value, setValue] = React.useState("10px");
    return <DimTokenSpinner ref={inputRef} allowFunctions={false} value={value} onChange={(next, type) => { changed(next, type); setValue(next ?? ""); }} allowedUnits={["px"]} />;
  }
  render(<Controlled />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  inputRef.current?.focus();
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "25" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(changed).toHaveBeenLastCalledWith("25px", "raw");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(changed).toHaveBeenLastCalledWith("26px", "spin");
  const count = changed.mock.calls.length;
  fireEvent.change(input, { target: { value: "99" } });
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.blur(input);
  expect(changed).toHaveBeenCalledTimes(count);
});

it("clears empty or whitespace drafts on blur without an invalid value error", () => {
  const errorSpy = vi.spyOn(notification, "error").mockImplementation(() => {});
  const changed = vi.fn();
  render(
    <DimTokenSpinner
      allowFunctions={false}
      value="10px"
      onChange={changed}
      allowedUnits={["px"]}
    />,
  );
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.blur(input);
  expect(changed).toHaveBeenLastCalledWith(undefined, "raw");
  expect(errorSpy).not.toHaveBeenCalled();

  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "   " } });
  fireEvent.blur(input);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenLastCalledWith(undefined, "raw");
  expect(errorSpy).not.toHaveBeenCalled();
});

it("discards empty drafts on blur when noClear is enabled", () => {
  const errorSpy = vi.spyOn(notification, "error").mockImplementation(() => {});
  const changed = vi.fn();
  render(
    <DimTokenSpinner
      allowFunctions={false}
      value="10px"
      onChange={changed}
      allowedUnits={["px"]}
      noClear
    />,
  );
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.blur(input);
  expect(changed).not.toHaveBeenCalled();
  expect(errorSpy).not.toHaveBeenCalled();
  expect(input.value).toBe("10px");
});

it("reports invalid non-empty blur input once and saves subsequent edits without refocus", () => {
  const errorSpy = vi.spyOn(notification, "error").mockImplementation(() => {});
  const changed = vi.fn();
  render(
    <div>
      <DimTokenSpinner
        allowFunctions={false}
        value="10px"
        onChange={changed}
        allowedUnits={["px"]}
      />
      <button type="button">Outside</button>
    </div>,
  );
  const input = screen.getByRole("textbox") as HTMLInputElement;
  const outside = screen.getByRole("button", { name: "Outside" });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "abc" } });
  fireEvent.pointerDown(outside);
  fireEvent.pointerUp(outside);
  fireEvent.blur(input);
  expect(errorSpy).toHaveBeenCalledTimes(1);
  expect(changed).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "40" } });
  fireEvent.blur(input);
  expect(changed).toHaveBeenLastCalledWith("40px", "raw");
});

it("preserves an explicit empty string extra option on blur", () => {
  const errorSpy = vi.spyOn(notification, "error").mockImplementation(() => {});
  const changed = vi.fn();
  render(
    <DimTokenSpinner
      allowFunctions={false}
      value="10px"
      onChange={changed}
      allowedUnits={["px"]}
      extraOptions={[{ value: "", label: "None" }]}
      noClear
    />,
  );
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.blur(input);
  expect(changed).toHaveBeenLastCalledWith("", "raw");
  expect(errorSpy).not.toHaveBeenCalled();
});
