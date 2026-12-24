import { useState, type FormEvent } from 'react';
import type { Project } from '../../../shared/api';
import { ASPECT_RATIOS, NAME_MAX, type AspectRatio } from '../../../shared/validation';
import { api } from '../api';
import { ErrorText, Field, Shape } from '../components';
import { useAction, useProjects } from '../hooks';

const USES: Record<AspectRatio, string> = {
  '9:16': 'Shorts, Reels, TikTok',
  '16:9': 'YouTube, desktop',
  '1:1': 'Square posts',
  '4:5': 'Feed posts',
};

export function Projects() {
  const { projects, error, reload } = useProjects();
  const [name, setName] = useState('');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const create = useAction();

  function submit(event: FormEvent) {
    event.preventDefault();
    void create.run(async () => {
      await api('/projects', 'POST', { name, aspectRatio });
      setName('');
      await reload();
    });
  }

  return (
    <>
      <h1>Projects</h1>
      <form onSubmit={submit} className="panel">
        <Field label="Project name" value={name} onChange={setName} maxLength={NAME_MAX} />
        <label className="field">
          <span>Shape</span>
          <select
            value={aspectRatio}
            onChange={(event) => setAspectRatio(event.target.value as AspectRatio)}
          >
            {ASPECT_RATIOS.map((ratio) => (
              <option key={ratio} value={ratio}>
                {ratio} ({USES[ratio]})
              </option>
            ))}
          </select>
        </label>
        <ErrorText>{create.error}</ErrorText>
        <button type="submit" className="button" disabled={create.busy}>
          {create.busy ? 'Creating…' : 'Create project'}
        </button>
      </form>

      <ErrorText>{error}</ErrorText>
      {projects === null && !error && <p className="muted">Loading…</p>}
      {projects?.length === 0 && <p className="muted">No projects yet.</p>}
      <ul className="rows">
        {projects?.map((project) => (
          <ProjectRow key={project.id} project={project} onChange={reload} />
        ))}
      </ul>
    </>
  );
}

function ProjectRow({ project, onChange }: { project: Project; onChange: () => Promise<void> }) {
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view');
  const [name, setName] = useState(project.name);
  const action = useAction();

  function save(event: FormEvent) {
    event.preventDefault();
    void action.run(async () => {
      await api(`/projects/${project.id}`, 'PATCH', { name });
      setMode('view');
      await onChange();
    });
  }

  function remove() {
    void action.run(async () => {
      await api(`/projects/${project.id}`, 'DELETE');
      await onChange();
    });
  }

  return (
    <li className="row wrap">
      <span className="title">
        <Shape ratio={project.aspectRatio} />
        {project.name}
      </span>
      {mode === 'view' && (
        <span className="actions">
          <button type="button" onClick={() => setMode('rename')}>
            Rename
          </button>
          <button type="button" onClick={() => setMode('delete')}>
            Delete
          </button>
        </span>
      )}
      {mode === 'rename' && (
        <form onSubmit={save} className="inline">
          <Field label="New name" value={name} onChange={setName} maxLength={NAME_MAX} />
          <span className="actions">
            <button type="submit" disabled={action.busy}>
              Save name
            </button>
            <button type="button" onClick={() => setMode('view')}>
              Cancel
            </button>
          </span>
        </form>
      )}
      {mode === 'delete' && (
        <span className="actions">
          <button type="button" className="danger" onClick={remove} disabled={action.busy}>
            Delete for good
          </button>
          <button type="button" onClick={() => setMode('view')}>
            Keep
          </button>
        </span>
      )}
      <ErrorText>{action.error}</ErrorText>
    </li>
  );
}
