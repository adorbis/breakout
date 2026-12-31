// True when Breakout's own market engine serves this user and no TradeOS bridge
// is configured. Pages then show Breakout's analysis instead of TradeOS slots.
import { createContext, useContext } from "react";
export const NativeCtx = createContext(false);
export const useNative = () => useContext(NativeCtx);
/** May this account see trade ideas and plans? The server decides and enforces it; pages only avoid empty boxes. */
export const PlansCtx = createContext(true);
export const usePlans = () => useContext(PlansCtx);
/** Is there an AI to ask? The invited test runs without one, so its buttons are not shown there. */
export const AiCtx = createContext(true);
export const useAi = () => useContext(AiCtx);
