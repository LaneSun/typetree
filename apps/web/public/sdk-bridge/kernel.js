const rt = globalThis.__TYPETREE_RUNTIME__?.kernel ?? {};
export default rt;
export const { Context, DisposableScope, createServiceKey, disposeAll } = rt;
