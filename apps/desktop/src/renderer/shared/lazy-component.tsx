import { useEffect, useState, type ComponentType, type ReactNode } from "react";

const pendingLoads = new Set<Promise<unknown>>();
let completedLoads = 0;

export function completedLazyLoadCount(): number {
  return completedLoads;
}

export async function waitForPendingLazyViews(): Promise<void> {
  while (pendingLoads.size > 0) {
    await Promise.allSettled(pendingLoads);
  }
}

export interface LazyComponent<Props extends object> {
  readonly isLoaded: () => boolean;
  readonly preload: () => Promise<ComponentType<Props>>;
  readonly Component: (props: Props) => ReactNode;
}

export function lazyComponent<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): LazyComponent<Props> {
  let loaded: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;

  const preload = (): Promise<ComponentType<Props>> => {
    if (loaded) {
      return Promise.resolve(loaded);
    }
    if (!pending) {
      const loading = load().then(
        (component) => {
          loaded = component;
          return component;
        },
        (error: unknown) => {
          pending = undefined;
          throw error;
        },
      );
      const finish = (): void => {
        pendingLoads.delete(tracked);
        completedLoads++;
      };
      const tracked = loading.then(finish, finish);
      pendingLoads.add(tracked);
      pending = loading;
    }
    return pending;
  };

  const Component = (props: Props): ReactNode => {
    const [Resolved, setResolved] = useState<ComponentType<Props> | undefined>(() => loaded);
    useEffect(() => {
      if (Resolved) {
        return undefined;
      }
      let active = true;
      void preload().then(
        (component) => {
          if (active) {
            setResolved(() => component);
          }
        },
        () => undefined,
      );
      return () => {
        active = false;
      };
    }, [Resolved]);
    return Resolved ? <Resolved {...props} /> : null;
  };

  return { isLoaded: () => loaded !== undefined, preload, Component };
}
