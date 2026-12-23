import { useCallback, useState } from 'react';
import type { Project } from '../core/project';

interface History {
  past: Project[];
  present: Project;
  future: Project[];
  /** Edits sharing this key collapse into one undo step until commit(). */
  openKey: string | null;
}

export function useProjectHistory(initial: Project) {
  const [state, setState] = useState<History>({ past: [], present: initial, future: [], openKey: null });

  const edit = useCallback((key: string, change: (project: Project) => Project) => {
    setState((s) => {
      const present = change(s.present);
      if (present === s.present) return s;
      if (s.openKey === key) return { ...s, present };
      return { past: [...s.past, s.present].slice(-100), present, future: [], openKey: key };
    });
  }, []);
  const commit = useCallback(() => setState((s) => (s.openKey === null ? s : { ...s, openKey: null })), []);
  const undo = useCallback(() => setState((s) => {
    const previous = s.past.at(-1);
    if (!previous) return s;
    return { past: s.past.slice(0, -1), present: previous, future: [s.present, ...s.future], openKey: null };
  }), []);
  const redo = useCallback(() => setState((s) => {
    const [next, ...rest] = s.future;
    if (!next) return s;
    return { past: [...s.past, s.present], present: next, future: rest, openKey: null };
  }), []);

  return { project: state.present, canUndo: state.past.length > 0, canRedo: state.future.length > 0, edit, commit, undo, redo };
}
