import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { hasOpenModal, useDialog, type UseDialogOptions } from "./useDialog";
import { AskViewport, askForText, askToConfirm } from "@/components/ui/ask";

function Dialog({
  name,
  autofocus,
  children,
  ...options
}: { name: string; autofocus?: boolean; children?: React.ReactNode } & UseDialogOptions) {
  const ref = useDialog(options);
  if (!options.open) return null;
  return (
    <div ref={ref} role="dialog" aria-label={name} tabIndex={-1}>
      <button>{name} first</button>
      <input aria-label={`${name} field`} data-autofocus={autofocus ? true : undefined} />
      <button>{name} last</button>
      {children}
    </div>
  );
}

function Page(props: Partial<UseDialogOptions> & { autofocus?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <button>Behind</button>
      <Dialog name="A" {...props} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function openPage(props: Parameters<typeof Page>[0] = {}) {
  render(<Page {...props} />);
  const opener = screen.getByText("Open");
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

const press = (key: string, init = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });

describe("useDialog", () => {
  it("takes the focus and gives it back when Escape closes it", () => {
    const opener = openPage();
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    expect(document.body.style.overflow).toBe("hidden");
    press("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe("");
  });

  it("starts on the marked field", () => {
    openPage({ autofocus: true });
    expect(document.activeElement).toBe(screen.getByLabelText("A field"));
  });

  it("keeps Tab inside in both directions", () => {
    openPage();
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText("A last"));
    press("Tab");
    expect(document.activeElement).toBe(screen.getByText("A first"));
  });

  it("counts a group of radio buttons as one stop, at the chosen one", () => {
    render(
      <Dialog name="A" open onClose={() => {}}>
        <input type="radio" name="who" aria-label="me" defaultChecked />
        <input type="radio" name="who" aria-label="agents" />
      </Dialog>
    );
    screen.getByLabelText("me").focus();
    press("Tab");
    expect(document.activeElement).toBe(screen.getByText("A first"));
    press("Tab", { shiftKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText("me"));
  });

  it("brings the focus back when it lands behind a modal, but not behind a panel", () => {
    openPage();
    act(() => screen.getByText("Behind").focus());
    expect(document.activeElement).toBe(screen.getByText("A first"));
  });

  it("lets go of the focus when it is only a panel", () => {
    openPage({ modal: false });
    act(() => screen.getByText("Behind").focus());
    expect(document.activeElement).toBe(screen.getByText("Behind"));
    press("Escape");
    expect(document.activeElement).toBe(screen.getByText("Behind"));
  });

  it("closes only the topmost layer", () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    const two = (openB: boolean) => (
      <>
        <Dialog name="A" open onClose={closeA} />
        <Dialog name="B" open={openB} onClose={closeB} />
      </>
    );
    const { rerender } = render(two(false));
    rerender(two(true));
    press("Escape");
    expect(closeB).toHaveBeenCalledTimes(1);
    expect(closeA).not.toHaveBeenCalled();
    rerender(two(false));
    press("Escape");
    expect(closeA).toHaveBeenCalledTimes(1);
  });

  it("ignores Escape when closing would lose something for good", () => {
    openPage({ closeOnEscape: false });
    press("Escape");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("asks before Escape throws away typed text", async () => {
    const confirmDiscard = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    openPage({ confirmDiscard });
    fireEvent.input(screen.getByLabelText("A field"), { target: { value: "x" } });
    press("Escape");
    await act(async () => {});
    expect(screen.getByRole("dialog")).toBeTruthy();
    press("Escape");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(confirmDiscard).toHaveBeenCalledTimes(2);
  });

  it("does not ask when nothing was typed", () => {
    const confirmDiscard = vi.fn();
    openPage({ confirmDiscard });
    press("Escape");
    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reports modal state via hasOpenModal and does not trap Tab for non-modal layers", () => {
    expect(hasOpenModal()).toBe(false);
    const { unmount } = render(
      <>
        <button>Outside</button>
        <Dialog name="Menu" open modal={false} onClose={() => {}}>
          <button tabIndex={-1}>Item</button>
        </Dialog>
      </>
    );
    expect(hasOpenModal()).toBe(false);
    const outside = screen.getByText("Outside");
    outside.focus();
    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    window.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(outside);
    unmount();

    openPage({});
    expect(hasOpenModal()).toBe(true);
  });
});

describe("ask", () => {
  function ask<T>(question: () => Promise<T>) {
    render(<AskViewport />);
    let answer!: Promise<T>;
    act(() => {
      answer = question();
    });
    return answer;
  }

  it("answers no when nothing can show the question", async () => {
    await expect(askToConfirm({ title: "Delete?", confirmLabel: "Delete" })).resolves.toBe(false);
  });

  it("starts on Cancel and says yes only when confirmed", async () => {
    const answer = ask(() => askToConfirm({ title: "Delete?", confirmLabel: "Delete" }));
    expect(document.activeElement).toBe(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Delete"));
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("takes Escape as no", async () => {
    const answer = ask(() => askToConfirm({ title: "Delete?", confirmLabel: "Delete" }));
    press("Escape");
    await expect(answer).resolves.toBe(false);
  });

  it("waits for a required reason and returns it trimmed", async () => {
    const answer = ask(() =>
      askForText({
        title: "Dismiss?",
        confirmLabel: "Dismiss",
        input: { label: "Reason", required: true },
      })
    );
    const confirm = screen.getByText("Dismiss") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "  known issue " } });
    fireEvent.click(confirm);
    await expect(answer).resolves.toBe("known issue");
  });
});
