// Side-effect imports that the "@babylonjs/core" barrel used to pull in implicitly.
// Import this file FIRST from every entry point (src/main.ts, src/debug/headless.ts).
// The per-class imports elsewhere use the non-".pure" module files, which already register
// their own classes; this file adds the scene components / engine extensions / loaders that are
// only reached through the barrel.

// --- Physics (Havok / Physics V2): adds scene.enablePhysics, scene physics step, PhysicsBody mesh hooks.
import "@babylonjs/core/Physics/joinedPhysicsEngineComponent"; // scene.enablePhysics + engine step in scene loop
import "@babylonjs/core/Physics/v2/physicsEngineComponent";

// --- Picking / rays (scene.pick*, Ray helpers).
import "@babylonjs/core/Culling/ray";

// --- Rendering scene components.
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent"; // ShadowGenerator / CSM in the render loop
import "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator";
import "@babylonjs/core/Particles/particleSystemComponent"; // particle systems in the render loop
import "@babylonjs/core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent"; // DefaultRenderingPipeline / SSAO2
import "@babylonjs/core/Rendering/depthRendererSceneComponent";
import "@babylonjs/core/Rendering/prePassRendererSceneComponent"; // SSAO2 / motion blur prepass
import "@babylonjs/core/Rendering/geometryBufferRendererSceneComponent"; // motion blur object-based velocity
import "@babylonjs/core/Layers/effectLayerSceneComponent";
import "@babylonjs/core/Layers/layerSceneComponent";
import "@babylonjs/core/Meshes/thinInstanceMesh";

// --- Texture loaders (Environment loads .env; cube/HDR sources).
import "@babylonjs/core/Materials/Textures/Loaders/envTextureLoader";
import "@babylonjs/core/Materials/Textures/Loaders/hdrTextureLoader";
import "@babylonjs/core/Materials/Textures/Loaders/ddsTextureLoader";

// --- Particle backends (GPU particles: WebGL2 transform feedback / WebGPU compute).
import "@babylonjs/core/Particles/webgl2ParticleSystem";
import "@babylonjs/core/Particles/computeShaderParticleSystem";
import "@babylonjs/core/Engines/Extensions/engine.transformFeedback";
import "@babylonjs/core/Engines/Extensions/engine.dynamicBuffer";
import "@babylonjs/core/Engines/Extensions/engine.uniformBuffer";

// --- WebGL engine extensions (render targets, cube RTs, MRT, textures, readback).
import "@babylonjs/core/Engines/Extensions/engine.renderTarget";
import "@babylonjs/core/Engines/Extensions/engine.renderTargetCube";
import "@babylonjs/core/Engines/Extensions/engine.multiRender";
import "@babylonjs/core/Engines/Extensions/engine.cubeTexture";
import "@babylonjs/core/Engines/Extensions/engine.dynamicTexture";
import "@babylonjs/core/Engines/Extensions/engine.rawTexture";
import "@babylonjs/core/Engines/Extensions/engine.readTexture";
import "@babylonjs/core/Engines/Extensions/engine.renderTargetTexture";
import "@babylonjs/core/Engines/Extensions/engine.prefilteredCubeTexture";
import "@babylonjs/core/Engines/Extensions/engine.query";

// --- WebGPU engine extensions.
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.alpha";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.alphaToCoverage";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.computeShader";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.cubeTexture";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.dynamicTexture";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.multiRender";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.query";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.rawTexture";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.readTexture";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.renderTarget";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.renderTargetCube";
import "@babylonjs/core/Engines/WebGPU/Extensions/engine.renderTargetTexture";

// --- Canonical material define strings: a shader variant no longer depends on the order its lights came and went
// (effects/canonicalDefines.ts; tunnel headlights compiled shaders mid-race at every portal otherwise).
import { installCanonicalDefines } from "./effects/canonicalDefines";
installCanonicalDefines();
