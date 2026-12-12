/**
 * Interface events for Learn's Coach panel: the ribbon and workspace report what the student
 * clicks (a ribbon tab, a command, a view) so lessons about finding your way around can tick off.
 * Nothing listens unless a lesson is open, and nothing is sent anywhere except with a finished step.
 */
import type { UiEvent } from "../../../shared/learn/types";

const EVENT = "accessweb:ui";

export function emitUi(e: UiEvent) {
  window.dispatchEvent(new CustomEvent<UiEvent>(EVENT, { detail: e }));
}

export function onUi(handler: (e: UiEvent) => void): () => void {
  const listener = (ev: Event) => handler((ev as CustomEvent<UiEvent>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
