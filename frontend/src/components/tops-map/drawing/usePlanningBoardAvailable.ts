import { useSyncExternalStore } from "react";

// The planning board needs room for its toolbar + popovers and precise
// pointer input, so it's disabled entirely on narrow (phone/small tablet) screens.
const PLANNING_BOARD_QUERY = "(min-width: 900px)";

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(PLANNING_BOARD_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

const getSnapshot = () => window.matchMedia(PLANNING_BOARD_QUERY).matches;
const getServerSnapshot = () => false;

export function usePlanningBoardAvailable(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
