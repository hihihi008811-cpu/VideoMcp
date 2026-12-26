import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';

export function navigate(to: string): void {
  history.pushState(null, '', to);
  dispatchEvent(new PopStateEvent('popstate'));
  scrollTo(0, 0);
}

const RETURN = 'after-login';

/** Keeps a link from Claude across the sign-in screen. */
export function rememberPage(): void {
  try {
    sessionStorage.setItem(RETURN, location.pathname + location.search + location.hash);
  } catch {
    // Without storage the person lands on the dashboard.
  }
}

export function takeRememberedPage(): string {
  try {
    const page = sessionStorage.getItem(RETURN);
    sessionStorage.removeItem(RETURN);
    // A path on this site only: "//host" would leave it.
    if (page && /^\/(?![/\\])/.test(page)) return page;
  } catch {
    // Same as above.
  }
  return '/dashboard';
}

export function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener('popstate', update);
    update();
    return () => removeEventListener('popstate', update);
  }, []);
  return path;
}

export function Link(props: { to: string; className?: string; children: ReactNode }) {
  const current = location.pathname === props.to;
  function follow(event: MouseEvent) {
    // Let the browser handle "open in new tab" clicks.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    navigate(props.to);
  }
  return (
    <a
      href={props.to}
      className={props.className}
      aria-current={current ? 'page' : undefined}
      onClick={follow}
    >
      {props.children}
    </a>
  );
}
