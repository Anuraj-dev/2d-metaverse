import { lazy, type ComponentType } from "react";

/**
 * `React.lazy` that can be warmed ahead of time and then mounts WITHOUT a
 * Suspense round.
 *
 * Plain `lazy(() => import(...))` always suspends on first render, even when
 * the chunk is already in memory (a real Promise never settles synchronously),
 * and React 19 throttles that Suspense reveal by ~300 ms. Once `load()` has
 * resolved, `Component` instead hands React an already-settled thenable whose
 * `then` runs its callback at once, so the first mount lands in the same
 * commit as the state change that rendered it.
 */
export function warmLazy<P extends object>(importer: () => Promise<{ default: ComponentType<P> }>) {
  type Mod = { default: ComponentType<P> };
  let loaded: Mod | null = null;
  const load = (): Promise<Mod> =>
    importer().then((m) => {
      loaded = m;
      return m;
    });
  const Component = lazy((): Promise<Mod> => {
    const mod = loaded;
    if (!mod) return load();
    const settled = Promise.resolve(mod);
    settled.then = ((onFulfilled?: (m: Mod) => unknown) =>
      Promise.resolve(onFulfilled ? onFulfilled(mod) : mod)) as typeof settled.then;
    return settled;
  });
  return { load, Component };
}
