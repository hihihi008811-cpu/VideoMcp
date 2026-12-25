import { useEffect, useState } from 'react';
import type { User } from '../../shared/api';
import { api, errorText, RequestError } from './api';
import { ErrorText, Layout } from './components';
import { AdminVps } from './pages/AdminVps';
import { AuthPage } from './pages/AuthPage';
import { Connect } from './pages/Connect';
import { Consent } from './pages/Consent';
import { Dashboard } from './pages/Dashboard';
import { Docs } from './pages/Docs';
import { Landing } from './pages/Landing';
import { Payments } from './pages/Payments';
import { Projects } from './pages/Projects';
import { Settings } from './pages/Settings';
import { TopUp } from './pages/TopUp';
import { Usage } from './pages/Usage';
import { WalletPage } from './pages/WalletPage';
import { Link, navigate, usePath } from './router';

const PRIVATE = [
  '/dashboard',
  '/projects',
  '/wallet',
  '/usage',
  '/topup',
  '/payments',
  '/settings',
  '/connect',
  '/admin/vps',
];

export function App() {
  const path = usePath();
  // undefined: still checking. null: signed out.
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [consentMode, setConsentMode] = useState<'login' | 'register'>('login');

  useEffect(() => {
    api<{ user: User }>('/auth/me').then(
      (data) => setUser(data.user),
      (error) => {
        if (error instanceof RequestError && error.status === 401) setUser(null);
        else setLoadError(errorText(error));
      },
    );
  }, []);

  useEffect(() => {
    if (user === null && PRIVATE.includes(path)) navigate('/login');
    if (user && (path === '/login' || path === '/register')) navigate('/dashboard');
  }, [user, path]);

  if (user === undefined) {
    return (
      <Layout user={null}>
        {loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>}
      </Layout>
    );
  }

  function page() {
    if (path === '/') return <Landing signedIn={Boolean(user)} />;
    if (path === '/docs') return <Docs />;
    // Claude sends people here. The address carries the request, so it never changes.
    if (path === '/oauth/authorize') {
      if (user) return <Consent user={user} />;
      const onSwitch = () => setConsentMode(consentMode === 'login' ? 'register' : 'login');
      return (
        <AuthPage
          key={consentMode}
          mode={consentMode}
          onUser={setUser}
          stay={{ note: 'Sign in to connect Claude to your account.', onSwitch }}
        />
      );
    }
    if (path === '/login' || path === '/register') {
      return <AuthPage key={path} mode={path === '/login' ? 'login' : 'register'} onUser={setUser} />;
    }
    if (PRIVATE.includes(path) && (path !== '/admin/vps' || user?.role === 'admin')) {
      if (!user) return null;
      if (path === '/dashboard') return <Dashboard user={user} />;
      if (path === '/projects') return <Projects />;
      if (path === '/wallet') return <WalletPage />;
      if (path === '/usage') return <Usage />;
      if (path === '/topup') return <TopUp />;
      if (path === '/payments') return <Payments />;
      if (path === '/connect') return <Connect />;
      if (path === '/admin/vps') return <AdminVps />;
      return <Settings user={user} onUser={setUser} />;
    }
    return (
      <>
        <h1>Page not found</h1>
        <Link to="/">Go to the start page</Link>
      </>
    );
  }

  return <Layout user={user}>{page()}</Layout>;
}
