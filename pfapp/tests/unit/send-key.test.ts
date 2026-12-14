import { describe, expect, test } from "bun:test";
import { isMacPlatform, sendsMessage } from "../../app/src/components/qa/send-key";
import { en } from "../../app/src/lib/i18n/messages/en";
import { zh } from "../../app/src/lib/i18n/messages/zh";

// Every box that sends a question to the tutor (Nick, 2026-12-14): Enter is a new line; ⌘+Enter
// sends on a Mac, Ctrl+Enter elsewhere; nothing sends while an input method is composing.

const key = (over: Record<string, unknown> = {}) => ({
  key: "Enter",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  isComposing: false,
  keyCode: 13,
  ...over,
});

describe("sendsMessage", () => {
  test("on a Mac: ⌘+Enter sends, Ctrl+Enter does not", () => {
    expect(sendsMessage(key({ metaKey: true }), true)).toBe(true);
    expect(sendsMessage(key({ ctrlKey: true }), true)).toBe(false);
  });

  test("elsewhere: Ctrl+Enter sends, ⌘(meta)+Enter does not", () => {
    expect(sendsMessage(key({ ctrlKey: true }), false)).toBe(true);
    expect(sendsMessage(key({ metaKey: true }), false)).toBe(false);
  });

  test("Enter, Shift+Enter and Alt+Enter never send", () => {
    for (const mac of [true, false]) {
      expect(sendsMessage(key(), mac)).toBe(false);
      expect(sendsMessage(key({ shiftKey: true }), mac)).toBe(false);
      expect(sendsMessage(key({ altKey: true }), mac)).toBe(false);
      expect(sendsMessage(key({ shiftKey: true, metaKey: true, ctrlKey: true }), mac)).toBe(false);
    }
  });

  test("nothing sends while composing (isComposing, or keyCode 229)", () => {
    expect(sendsMessage(key({ metaKey: true, isComposing: true }), true)).toBe(false);
    expect(sendsMessage(key({ metaKey: true, keyCode: 229 }), true)).toBe(false);
    expect(sendsMessage(key({ ctrlKey: true, isComposing: true }), false)).toBe(false);
    expect(sendsMessage(key({ ctrlKey: true, keyCode: 229 }), false)).toBe(false);
  });

  test("another key with the modifier does not send", () => {
    expect(sendsMessage(key({ key: "a", metaKey: true }), true)).toBe(false);
    expect(sendsMessage(key({ key: "a", ctrlKey: true }), false)).toBe(false);
  });
});

describe("isMacPlatform", () => {
  test("reads userAgentData.platform, else navigator.platform", () => {
    expect(isMacPlatform({ userAgentData: { platform: "macOS" } })).toBe(true);
    expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isMacPlatform({ userAgentData: { platform: "Windows" }, platform: "MacIntel" })).toBe(
      false,
    );
    expect(isMacPlatform({ platform: "Win32" })).toBe(false);
    expect(isMacPlatform({ platform: "Linux x86_64" })).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });
});

describe("the hint under each box", () => {
  test("names the platform's send key, in both languages", () => {
    expect(en.qa.sendKeyMac).toBe("⌘+Enter to send");
    expect(en.qa.sendKeyOther).toBe("Ctrl+Enter to send");
    expect(zh.qa.sendKeyMac).toBe("⌘+Enter 发送");
    expect(zh.qa.sendKeyOther).toBe("Ctrl+Enter 发送");
  });

  test("no message says Enter alone sends", () => {
    for (const m of [en, zh]) {
      expect(JSON.stringify(m)).not.toContain("Shift+Enter");
    }
  });
});
