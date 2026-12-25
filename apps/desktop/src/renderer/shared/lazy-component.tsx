import { useEffect, useState, type ComponentType, type ReactNode } from "react";

export interface LazyComponent<Props extends object> {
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
    pending ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    );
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

  return { preload, Component };
}
