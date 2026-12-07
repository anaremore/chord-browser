type Callback = (...args: any[]) => void;
/**
 * Chord: the answer is what it's removed by. A function that comes over Electron's bridge is a new one each time, so none could be found again by itself:
 * each page or worker keeps its own callbacks' keys.
 */
export declare const addExtensionListener: (extensionId: string, name: string, callback: Callback) => number;
export declare const removeExtensionListener: (extensionId: string, name: string, key: number) => void;
/** Chord (#732): main hears once more what's listened for here, and passes over what it knows. */
export declare const tellExtensionListeners: (extensionId: string) => void;
export {};
