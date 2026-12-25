import { createContentRuntime } from './runtime/contentRuntime';

const runtime = createContentRuntime();
runtime.start().catch((error) => {
  console.error('[gemini-projects] bootstrap failed', error);
});
