import { useCallback, useEffect, useState } from 'react';
import type { Project, Status } from '../../shared/api';
import { api, errorText } from './api';

/** Runs one action at a time and keeps its error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (failure) {
      setError(errorText(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

export function useStatus(): Status | null {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    api<Status>('/status').then(setStatus, () => setStatus(null));
  }, []);
  return status;
}

export function useProjects() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      setProjects((await api<{ projects: Project[] }>('/projects')).projects);
      setError('');
    } catch (failure) {
      setError(errorText(failure));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { projects, error, reload };
}
