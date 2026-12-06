/**
 * Chord's frame preloads load in every frame of a tab (#922), so an extension's own frames get its APIs and their checks.
 * A preload for web pages acts only where it did before that: in a tab's top frame, and in every frame of an agent's tab
 * (its holds and typing guard are in its frames too). Anywhere else, it does nothing at all. The same rule as the
 * extensions' content scripts' (frame-gate.ts), asked of main the same way: one source for both.
 */
export { agentTabPage, contentScriptsHere as pageFrame } from '@chord/chrome-extensions/frame-gate';
