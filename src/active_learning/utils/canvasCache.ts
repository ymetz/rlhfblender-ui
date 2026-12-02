export interface CanvasCacheEntry {
    image: HTMLImageElement;
    matteCanvas?: HTMLCanvasElement | null;
    bounds: any;
}

export const canvasImageCache = new Map<string, CanvasCacheEntry>();

export const clearCanvasImageCache = () => {
    canvasImageCache.clear();
};
