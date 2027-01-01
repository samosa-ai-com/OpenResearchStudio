import { afterEach, describe, expect, it, vi } from "vitest";
import { copyRichTextToClipboard, copyToClipboard, subscribeCopyEvents } from "./clipboard";

describe("copyToClipboard", () => {
  const originalClipboard = navigator.clipboard;
  const originalExecCommand = document.execCommand;

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    });
    document.execCommand = originalExecCommand;
    vi.restoreAllMocks();
  });

  it("uses navigator.clipboard.writeText when available and notifies listeners", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const events: Array<{ ok: boolean; method: string }> = [];
    const unsub = subscribeCopyEvents((e) => events.push(e));

    const result = await copyToClipboard("ors_abc_123", { label: "token" });
    unsub();

    expect(writeText).toHaveBeenCalledWith("ors_abc_123");
    expect(result).toEqual({ ok: true, method: "clipboard", label: "token" });
    expect(events).toHaveLength(1);
    expect(events[0].ok).toBe(true);
  });

  it("falls back to hidden-textarea execCommand on plain HTTP LAN when clipboard API is absent", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    const execMock = vi.fn().mockReturnValue(true);
    document.execCommand = execMock;

    const result = await copyToClipboard("http://192.168.1.24:8790/mcp");

    expect(execMock).toHaveBeenCalledWith("copy");
    expect(result).toEqual({ ok: true, method: "execCommand", label: undefined });
  });

  it("returns failed result when both clipboard API and execCommand fail", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")),
      },
      configurable: true,
    });
    document.execCommand = vi.fn().mockReturnValue(false);

    const result = await copyToClipboard("secret-value");

    expect(result.ok).toBe(false);
    expect(result.method).toBe("failed");
    expect(result.error).toBeDefined();
  });

  it("falls back to hidden-textarea execCommand when navigator.clipboard.writeText rejects on plain HTTP", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const execMock = vi.fn().mockImplementation(() => {
      const textarea = document.body.querySelector("textarea");
      expect(textarea).not.toBeNull();
      expect(textarea?.value).toBe("http://192.0.2.50:8790/mcp");
      return true;
    });
    document.execCommand = execMock;

    const events: Array<{ ok: boolean; method: string; label?: string }> = [];
    const unsub = subscribeCopyEvents((e) => events.push(e));

    const result = await copyToClipboard("http://192.0.2.50:8790/mcp", {
      label: "LAN URL",
    });
    unsub();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(execMock).toHaveBeenCalledWith("copy");
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(result).toEqual({ ok: true, method: "execCommand", label: "LAN URL" });
    expect(events).toEqual([{ ok: true, method: "execCommand", label: "LAN URL" }]);
  });
});

describe("copyRichTextToClipboard", () => {
  const originalClipboard = navigator.clipboard;
  const originalExecCommand = document.execCommand;
  const originalClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    });
    document.execCommand = originalExecCommand;
    if (originalClipboardItem === undefined) {
      delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    } else {
      Object.defineProperty(globalThis, "ClipboardItem", {
        value: originalClipboardItem,
        configurable: true,
      });
    }
    vi.restoreAllMocks();
  });

  it("writes ClipboardItem with text/plain and text/html when supported", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { write },
      configurable: true,
    });
    class MockClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    Object.defineProperty(globalThis, "ClipboardItem", {
      value: MockClipboardItem,
      configurable: true,
    });

    const result = await copyRichTextToClipboard("Hello world", "<p><strong>Hello</strong> world</p>", {
      label: "Abstract",
    });

    expect(write).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, method: "clipboard", label: "Abstract" });
  });

  it("falls back to off-screen contentEditable execCommand on HTTP LAN origins", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    const execMock = vi.fn().mockImplementation(() => {
      const helper = document.body.querySelector("[data-clipboard-helper='true']");
      expect(helper).not.toBeNull();
      expect(helper?.innerHTML).toContain("<strong>Hello</strong>");
      return true;
    });
    document.execCommand = execMock;

    const result = await copyRichTextToClipboard("Hello", "<p><strong>Hello</strong></p>", {
      label: "Rich Title",
    });

    expect(execMock).toHaveBeenCalledWith("copy");
    expect(document.body.querySelector("[data-clipboard-helper='true']")).toBeNull();
    expect(result).toEqual({ ok: true, method: "execCommand", label: "Rich Title" });
  });
});
