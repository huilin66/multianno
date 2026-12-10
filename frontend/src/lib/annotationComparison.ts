// src/lib/annotationComparison.ts
//
// Pure helpers for the Annotation Comparison workspace. The comparison output
// is a new label set written to its own run directory; source label folders
// are only ever read.

import type { Annotation } from '../store/useStore';
import { getAnnotationBounds } from './annotationHitTest';
import { createAnnotationId } from './annotationIds';
import { readStemAnnotations } from './annotationUtils';

export interface ComparisonSource {
  path: string;
  name: string;
}

export interface MatchConfig {
  /** Minimum IoU (or point proximity score) for two objects to be linked. */
  iouThreshold: number;
  /** When false, class differences never prevent a geometric match. */
  classAware: boolean;
}

export type ComparisonStatus = 'unchecked' | 'checked';
export type ComparisonMatchType = 'matched' | 'single';

export interface ComparisonObject {
  key: string;
  stem: string;
  /** sourcePath -> annotation read from that source (null when absent). */
  members: Record<string, Annotation | null>;
  matchType: ComparisonMatchType;
  /** Lowest score across the matched pair, null for single-source objects. */
  iou: number | null;
  classConflict: boolean;
  status: ComparisonStatus;
  /** Resolved object that will be written to the output label set. */
  output: Annotation;
  /** field (or `attributes.<name>`) -> sourcePath | 'manual' | 'default'. */
  choice: Record<string, string>;
  edited: boolean;
}

export interface ComparisonSummary {
  stems: number;
  stemsWithObjects: number;
  objects: number;
  matched: number;
  singles: number;
  classConflicts: number;
  perSource: Record<string, number>;
}

export interface ScanResult {
  byStem: Record<string, ComparisonObject[]>;
  summary: ComparisonSummary;
}

export interface ScanProgress {
  done: number;
  total: number;
  stem: string;
  objects: number;
  matched: number;
}

const normalizePathKey = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase();

export const comparisonPathKey = normalizePathKey;

export const getParentDirectory = (path: string) => {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index > 0 ? normalized.slice(0, index) : normalized;
};

export const joinPath = (directory: string, name: string) => {
  const clean = directory.replace(/[\\/]+$/, '');
  return `${clean}/${name.replace(/^[\\/]+/, '')}`;
};

export const defaultComparisonOutputRoot = (
  workspacePath: string | null | undefined,
  sources: string[],
) => {
  const base = workspacePath || sources[0] || '';
  return base ? joinPath(getParentDirectory(base), 'annotation_comparison') : '';
};

export const formatRunId = (date = new Date()) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return [
    'run_',
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '_',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
};

const cloneAnnotation = (annotation: Annotation, stem: string): Annotation => ({
  id: createAnnotationId(),
  type: annotation.type,
  points: annotation.points.map((point) => ({ x: point.x, y: point.y })),
  holes: annotation.holes?.map((hole) => hole.map((point) => ({ x: point.x, y: point.y }))),
  label: annotation.label,
  text: annotation.text || '',
  stem,
  difficult: Boolean(annotation.difficult),
  occluded: Boolean(annotation.occluded),
  truncated: Boolean(annotation.truncated),
  attributes: { ...(annotation.attributes || {}) },
  group_id: annotation.group_id ?? null,
  track_id: annotation.track_id ?? null,
  flags: { ...(annotation.flags || {}) },
});

const iouOf = (first: Annotation, second: Annotation) => {  const a = getAnnotationBounds(first);
  const b = getAnnotationBounds(second);
  if (!a || !b) return 0;
  const width = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const height = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  const intersection = width * height;
  const areaA = Math.max(0, a.maxX - a.minX) * Math.max(0, a.maxY - a.minY);
  const areaB = Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
  const union = areaA + areaB - intersection;
  if (union > 0) return intersection / union;

  // Zero-area shapes (points, vertical/horizontal lines) fall back to a
  // proximity score so they can still be matched.
  const centerA = { x: (a.minX + a.maxX) / 2, y: (a.minY + a.maxY) / 2 };
  const centerB = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  const distance = Math.hypot(centerA.x - centerB.x, centerA.y - centerB.y);
  return Math.max(0, 1 - distance / 50);
};

export function matchStemAnnotations(
  stem: string,
  bySource: Record<string, Annotation[]>,
  config: MatchConfig,
  sourceOrder: string[],
): ComparisonObject[] {
  const paths = sourceOrder.filter((path) => path in bySource);
  if (paths.length === 0) return [];
  const primary = paths[0];
  const primaryAnnotations = bySource[primary] || [];
  const used: Record<string, Set<string>> = {};
  const objects: ComparisonObject[] = [];

  primaryAnnotations.forEach((annotation) => {
    const members: Record<string, Annotation | null> = { [primary]: annotation };
    let lowestScore: number | null = null;
    let classConflict = false;
    let matched = paths.length === 1;

    paths.slice(1).forEach((path) => {
      let best: Annotation | null = null;
      let bestScore = -1;
      let bestRank = -1;
      for (const candidate of bySource[path] || []) {
        if (used[path]?.has(candidate.id)) continue;
        const score = iouOf(annotation, candidate);
        // Geometry decides the match. Same-class candidates win ties so
        // class-aware mode still prefers the intuitive pair, but a class
        // difference never hides a real geometric match.
        const rank = score + (config.classAware && candidate.label === annotation.label ? 1e-6 : 0);
        if (rank > bestRank) {
          bestRank = rank;
          bestScore = score;
          best = candidate;
        }
      }
      const accepted = best && bestScore >= config.iouThreshold;
      if (accepted && best) {
        (used[path] ||= new Set()).add(best.id);
        members[path] = best;
        matched = true;
        lowestScore = lowestScore === null ? bestScore : Math.min(lowestScore, bestScore);
        if (best.label !== annotation.label) classConflict = true;
      } else {
        members[path] = null;
      }
    });

    objects.push(makeObject(stem, members, matched ? 'matched' : 'single', lowestScore, classConflict, annotation));
  });

  paths.slice(1).forEach((path) => {
    for (const annotation of bySource[path] || []) {
      if (used[path]?.has(annotation.id)) continue;
      objects.push(makeObject(stem, { [path]: annotation }, 'single', null, false, annotation));
    }
  });

  return objects;
}

function makeObject(
  stem: string,
  members: Record<string, Annotation | null>,
  matchType: ComparisonMatchType,
  iou: number | null,
  classConflict: boolean,
  preferred: Annotation,
): ComparisonObject {
  const output = cloneAnnotation(preferred, stem);
  return {
    key: `${stem}#${createAnnotationId()}`,
    stem,
    members,
    matchType,
    iou,
    classConflict,
    status: 'unchecked',
    output,
    choice: {},
    edited: false,
  };
}

/** Resolve output fields from a source (used by the default-value action). */
export const applySourceToOutput = (object: ComparisonObject, sourcePath: string): Annotation | null => {
  const member = object.members[sourcePath];
  if (!member) return null;
  return {
    ...cloneAnnotation(member, object.stem),
    id: object.output.id,
  };
};

export interface ScanOptions {
  onProgress?: (progress: ScanProgress) => void;
  signal?: AbortSignal;
  chunkSize?: number;
}

export async function scanComparison(
  stems: string[],
  sources: ComparisonSource[],
  config: MatchConfig,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const chunkSize = Math.max(1, options.chunkSize ?? 6);
  const sourceOrder = sources.map((source) => source.path);
  const byStem: Record<string, ComparisonObject[]> = {};
  const summary: ComparisonSummary = {
    stems: stems.length,
    stemsWithObjects: 0,
    objects: 0,
    matched: 0,
    singles: 0,
    classConflicts: 0,
    perSource: Object.fromEntries(sourceOrder.map((path) => [path, 0])),
  };
  let done = 0;

  for (let start = 0; start < stems.length; start += chunkSize) {
    if (options.signal?.aborted) throw new DOMException('Comparison scan cancelled', 'AbortError');
    const chunk = stems.slice(start, start + chunkSize);
    await Promise.all(chunk.map(async (stem) => {
      const bySource: Record<string, Annotation[]> = {};
      await Promise.all(sources.map(async (source) => {
        try {
          const result = await readStemAnnotations(stem, source.path, true);
          bySource[source.path] = result.annotations;
          summary.perSource[source.path] = (summary.perSource[source.path] || 0) + result.annotations.length;
        } catch {
          bySource[source.path] = [];
        }
      }));
      const objects = matchStemAnnotations(stem, bySource, config, sourceOrder);
      byStem[stem] = objects;
      if (objects.length > 0) summary.stemsWithObjects += 1;
      summary.objects += objects.length;
      objects.forEach((object) => {
        if (object.matchType === 'matched') summary.matched += 1;
        else summary.singles += 1;
        if (object.classConflict) summary.classConflicts += 1;
      });
    }));
    done += chunk.length;
    options.onProgress?.({
      done,
      total: stems.length,
      stem: chunk[chunk.length - 1] || '',
      objects: summary.objects,
      matched: summary.matched,
    });
  }

  return { byStem, summary };
}

const DISK_TYPE: Record<string, string> = {
  bbox: 'bbox',
  point: 'point',
  line: 'linestrip',
  ellipse: 'ellipse',
  circle: 'circle',
  lasso: 'lasso',
};

export function toDiskShape(annotation: Annotation) {
  return {
    id: annotation.id,
    label: annotation.label,
    text: annotation.text || '',
    points: annotation.points.map((point) => [point.x, point.y]),
    group_id: annotation.group_id ?? null,
    track_id: annotation.track_id ?? null,
    shape_type: DISK_TYPE[annotation.type] || 'polygon',
    flags: { ...(annotation.flags || {}) },
    attributes: { ...(annotation.attributes || {}) },
    difficult: Boolean(annotation.difficult),
    occluded: Boolean(annotation.occluded),
    truncated: Boolean(annotation.truncated),
  };
}

export function buildComparisonAnnotation(params: {
  stem: string;
  projectName: string;
  objects: ComparisonObject[];
  imageNameMain: string;
  imageWidth: number;
  imageHeight: number;
}) {
  return {
    version: '1.0.0',
    flags: {},
    stem: params.stem,
    projectName: params.projectName || 'Untitled Project',
    imageDescription: '',
    imageNameMain: params.imageNameMain,
    imageHeight: params.imageHeight,
    imageWidth: params.imageWidth,
    shapes: params.objects.map((object) => toDiskShape(object.output)),
  };
}

export function buildReviewState(params: {
  runId: string;
  outputDir: string;
  sources: ComparisonSource[];
  defaultSourceId: string;
  config: MatchConfig;
  byStem: Record<string, ComparisonObject[]>;
}) {
  const objects: Record<string, Record<string, unknown>> = {};
  Object.entries(params.byStem).forEach(([stem, stemObjects]) => {
    objects[stem] = Object.fromEntries(stemObjects.map((object) => [
      object.key,
      {
        status: object.status,
        choice: object.choice,
        edited: object.edited,
        label: object.output.label,
        sources: Object.fromEntries(Object.entries(object.members).map(([path, member]) => [
          path,
          member?.id ?? null,
        ])),
      },
    ]));
  });
  return {
    version: 1,
    runId: params.runId,
    outputDir: params.outputDir,
    sources: params.sources,
    defaultSourceId: params.defaultSourceId,
    match: params.config,
    savedAt: new Date().toISOString(),
    objects,
  };
}
