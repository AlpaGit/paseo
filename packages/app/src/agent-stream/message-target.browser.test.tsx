import React, { createRef } from "react";
import type { Root } from "react-dom/client";
import { View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRegistriesRoot } from "@/core-actions/testing";
import { KeyboardShiftProvider } from "@/keyboard/shift";
import type { StreamItem } from "@/types/stream";
import { estimateInitialStreamItemHeight } from "./initial-row-estimate";
import type { StreamViewportHandle } from "./strategy";
import { createNativeStreamStrategy } from "./strategy-native";

const VIEWPORT_WIDTH = 380;
const VIEWPORT_HEIGHT = 400;
const ROWS = 300;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  // React Native's own can be called on any object, which the browser refuses.
  vi.stubGlobal("requestAnimationFrame", window.requestAnimationFrame.bind(window));
  vi.stubGlobal("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
  host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;width:${VIEWPORT_WIDTH}px;height:${VIEWPORT_HEIGHT}px`;
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
});

afterEach(() => {
  root.unmount();
  host.remove();
  vi.unstubAllGlobals();
});

const history = Array.from({ length: ROWS }, (_, index): StreamItem => {
  const id = `m${index}`;
  return { kind: "user_message", id, text: id, timestamp: new Date(0) };
});

/**
 * Rows of the height the list expects: react-native-web ignores the native scroll props that
 * correct the offset once a row turns out taller.
 */
function renderRow(item: StreamItem) {
  return <View testID={item.id} style={ROW_STYLE} />;
}
const ROW_STYLE = { height: estimateInitialStreamItemHeight(history[0], VIEWPORT_WIDTH) };
const FILL = { flex: 1 };
const nothing = () => {};

it("shows a message far above the end, and leaves the reader there", async () => {
  const strategy = createNativeStreamStrategy();
  const viewportRef = createRef<StreamViewportHandle>();
  root.render(
    <KeyboardShiftProvider>
      {strategy.render({
        agentId: "agent",
        segments: { historyVirtualized: history, historyMounted: [], liveHead: [] },
        boundary: { hasVirtualizedHistory: true, hasMountedHistory: false, hasLiveHead: false },
        renderers: {
          renderHistoryVirtualizedRow: renderRow,
          renderHistoryMountedRow: renderRow,
          renderLiveHeadRow: renderRow,
          renderLiveAuxiliary: () => null,
        },
        listEmptyComponent: null,
        viewportRef,
        routeBottomAnchorRequest: null,
        isAuthoritativeHistoryReady: true,
        onNearBottomChange: nothing,
        onNearHistoryStart: async () => false,
        isLoadingOlderHistory: false,
        hasOlderHistory: false,
        olderHistoryProgressKey: null,
        scrollEnabled: true,
        listStyle: FILL,
        baseListContentContainerStyle: null,
        forwardListContentContainerStyle: null,
        contentMaxWidth: undefined,
      })}
    </KeyboardShiftProvider>,
  );
  const row = (id: string) => host.querySelector(`[data-testid="${id}"]`);
  const top = (id: string) =>
    row(id)!.getBoundingClientRect().top - host.getBoundingClientRect().top;
  // Asked at once, before the list has placed its rows.
  await expect.poll(() => viewportRef.current).not.toBeNull();
  viewportRef.current!.scrollToMessage!("m20");
  await expect.poll(() => row("m20") && Math.round(top("m20"))).toBe(0);
  viewportRef.current!.scrollToMessage!("m150");
  await expect.poll(() => row("m150") && Math.round(top("m150"))).toBe(0);
});
