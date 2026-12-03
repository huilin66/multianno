import { useEffect, useState } from 'react';
import { readStemAnnotations } from '../lib/annotationUtils';
import type { Annotation } from '../store/useStore';

export function useLabelFolderIndex(path: string, stems: string[]) {
  const [index, setIndex] = useState<{
    path: string;
    stems: string[];
    objects: Map<string, Annotation[]>;
  }>();

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    const objects = new Map<string, Annotation[]>();
    const load = async () => {
      for (let start = 0; start < stems.length && !cancelled; start += 8) {
        await Promise.all(stems.slice(start, start + 8).map(async stem => {
          try {
            const result = await readStemAnnotations(stem, path, true);
            objects.set(stem, result.annotations);
          } catch {
            // Leave files that could not be read out of the index.
          }
        }));
      }
      if (!cancelled) setIndex({ path, stems, objects });
    };
    void load();
    return () => { cancelled = true; };
  }, [path, stems]);

  return path && index?.path === path && index.stems === stems ? index.objects : undefined;
}

/**
 * Load all configured label folders as one read-only scene index. This is
 * used by operations that are allowed to query the whole active workspace
 * set, rather than selecting one label folder at a time.
 */
export function useLabelFoldersIndex(paths: string[], stems: string[]) {
  const normalizedPaths = Array.from(new Set(paths.filter(Boolean)));
  const pathKey = normalizedPaths.join('\u0000');
  const [state, setState] = useState<{
    pathKey: string;
    stems: string[];
    objects: Map<string, Annotation[]>;
  }>();

  useEffect(() => {
    let cancelled = false;
    if (normalizedPaths.length === 0) {
      setState({ pathKey, stems, objects: new Map() });
      return () => { cancelled = true; };
    }

    const objects = new Map<string, Annotation[]>();
    const load = async () => {
      for (let start = 0; start < stems.length && !cancelled; start += 8) {
        const currentStems = stems.slice(start, start + 8);
        await Promise.all(normalizedPaths.flatMap(path => currentStems.map(async stem => {
          try {
            const result = await readStemAnnotations(stem, path, true);
            const previous = objects.get(stem) || [];
            objects.set(stem, [...previous, ...result.annotations]);
          } catch {
            // Leave unreadable or missing files out of the aggregate index.
          }
        })));
      }
      if (!cancelled) setState({ pathKey, stems, objects });
    };
    void load();
    return () => { cancelled = true; };
  }, [pathKey, stems]);

  const ready = normalizedPaths.length === 0 || Boolean(state && state.pathKey === pathKey && state.stems === stems);
  return {
    ready,
    objects: ready ? (state?.objects || new Map<string, Annotation[]>()) : undefined,
  };
}
