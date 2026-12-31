// three-gpu-pathtracer no trae tipos: solo lo que usa photoTracer.ts.
declare module 'three-gpu-pathtracer' {
  import type { Camera, Scene, Vector2, WebGLRenderer, WebGLRenderTarget } from 'three';
  export class WebGLPathTracer {
    constructor(renderer: WebGLRenderer);
    bounces: number;
    transmissiveBounces: number;
    filterGlossyFactor: number;
    renderDelay: number;
    minSamples: number;
    fadeDuration: number;
    rasterizeScene: boolean;
    renderToCanvas: boolean;
    pausePathTracing: boolean;
    textureSize: Vector2;
    readonly tiles: Vector2;
    readonly samples: number;
    readonly target: WebGLRenderTarget;
    readonly isCompiling: boolean;
    setScene(scene: Scene, camera: Camera): void;
    renderSample(): void;
    updateEnvironment(): void;
  }
}
