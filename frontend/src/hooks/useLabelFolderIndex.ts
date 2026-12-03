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
