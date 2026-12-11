import { useEffect, useState } from 'react';
import { readStemAnnotations } from '../lib/annotationUtils';
import type { Annotation } from '../store/useStore';

export const normalizeLabelFolderPath = (path: string) => (
  path.trim().replace(/[\\/]+$/, '').toLowerCase()
);

export const uniqueLabelFolderPaths = (paths: readonly string[]) => Array.from(
  new Map(
    paths
      .filter((path) => Boolean(path?.trim()))
      .map((path) => [normalizeLabelFolderPath(path), path] as const),
  ).values(),
);

/**
 * Return the configured label-folder set without the Main Workspace. The
 * main workspace is represented by the live in-memory annotations, so it
 * must not be read a second time from disk while a user has unsaved edits.
 */
export const getSecondaryLabelFolderPaths = (
  labelFolders: readonly string[],
  mainWorkspace?: string | null,
) => {
  const normalizedMain = normalizeLabelFolderPath(mainWorkspace || '');
  return uniqueLabelFolderPaths(labelFolders).filter(
    (path) => normalizeLabelFolderPath(path) !== normalizedMain,
  );
};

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
            objects.set(stem, result.annotations.map(annotation => ({ ...annotation, sourcePath: path })));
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
export function useLabelFoldersIndex(
  paths: string[],
  stems: string[],
  onProgress?: (current: number, total: number) => void,
) {
  const normalizedPaths = uniqueLabelFolderPaths(paths);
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
            objects.set(stem, [
              ...previous,
              ...result.annotations.map(annotation => ({ ...annotation, sourcePath: path })),
            ]);
          } catch {
            // Leave unreadable or missing files out of the aggregate index.
          }
        })));
        onProgress?.(Math.min(stems.length, start + 8), stems.length);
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
