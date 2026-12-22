// three@0.128.0 ships no types and @types/three is not a dependency on purpose: the engine (engine.ts)
// uses three untyped, and the screen only passes the module through. Loaded with import('three').
declare module 'three';
