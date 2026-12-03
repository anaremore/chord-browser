type Callback = (...args: any[]) => void;
export declare const addExtensionListener: (extensionId: string, name: string, callback: Callback) => void;
export declare const removeExtensionListener: (extensionId: string, name: string, callback: Callback) => void;
export {};
