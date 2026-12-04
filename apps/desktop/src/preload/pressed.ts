/** This page's own presses (press.ts), heard from its start. */
import { OnePress, PRESS_EVENTS, type PressEvent } from './press';

interface Page {
  addEventListener(type: string, listener: (event: PressEvent) => void, capture: boolean): void;
  navigator: { userActivation: { isActive: boolean } };
}
// (What a page has, which isn't in the types this is checked with.)
const page = globalThis as unknown as Page;
const press = new OnePress(() => performance.now(), () => page.navigator.userActivation.isActive);
for (const type of PRESS_EVENTS) page.addEventListener(type, (event) => press.hear(event), true);
/** Whether you've just pressed something here, used up by asking (press.ts). */
export const pressedByYou = (): boolean => press.take();
