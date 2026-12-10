// src/components/modules/AnnotationComparison.tsx
//
// Annotation Comparison workspace: scan two or more label folders, review the
// matched objects side by side, resolve each field from any source (or edit it
// manually), and write a NEW label set into its own run directory. Source
// label folders are never modified.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  Check,
  CircleDot,
  FolderOpen,
  Loader2,
  Play,
  Save,
  SkipForward,
  TriangleAlert,
  X,
  ZoomIn,
} from 'lucide-react';

import { useStore, type Annotation } from '../../store/useStore';
import { saveAnnotation, saveProjectMeta } from '../../api/client';
import { readStemAnnotations } from '../../lib/annotationUtils';
import { findTopmostAnnotationAtPoint } from '../../lib/annotationHitTest';
import { uniqueLabelFolderPaths } from '../../hooks/useLabelFolderIndex';
import { toast } from '../../store/useToastStore';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { FileExplorerDialog } from '../modals/FileExplorerDialog';
import { CanvasView } from './annotation/CanvasView';
import {
  applySourceToOutput,
  buildComparisonAnnotation,
  buildReviewState,
  defaultComparisonOutputRoot,
  formatRunId,
  joinPath,
  scanComparison,
  type ComparisonObject,
  type ComparisonSource,
  type ScanResult,
} from '../../lib/annotationComparison';

type Phase = 'setup' | 'scanning' | 'summary' | 'review';
type ObjectFilter = 'all' | 'unchecked' | 'conflict';

const basename = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

const EMPTY_VIEWPORT = { zoom: 1, panX: 0, panY: 0 };
const EMPTY_RECORD = {};

const FieldCell = ({
  active,
  diff,
  disabled,
  onClick,
  children,
}: {
  active?: boolean;
  diff?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className={`min-w-0 truncate rounded border px-2 py-1 text-left text-[11px] transition-colors ${
      active
        ? 'border-primary bg-primary/10 text-foreground'
        : diff
          ? 'border-amber-300/70 bg-amber-50/60 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
          : 'border-transparent text-muted-foreground hover:border-border hover:bg-muted/60'
    } ${disabled ? 'cursor-default opacity-50' : 'cursor-pointer'}`}
  >
    {children}
  </button>
);

const formatValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
};

const pointsKey = (points: { x: number; y: number }[] | undefined) => (
  (points || []).map((point) => `${Math.round(point.x * 100) / 100},${Math.round(point.y * 100) / 100}`).join(';')
);

export function AnnotationComparison({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();

  const stems = useStore((state) => state.stems);
  const folders = useStore((state) => state.folders);
  const views = useStore((state) => state.views);
  const sceneGroups = useStore((state) => state.sceneGroups);
  const projectName = useStore((state) => state.projectName);
  const workspacePath = useStore((state) => state.workspacePath);
  const labelFolders = useStore((state) => state.labelFolders);
  const taxonomyClasses = useStore((state) => state.taxonomyClasses);
  const taxonomyAttributes = useStore((state) => state.taxonomyAttributes);
  const theme = useStore((state) => state.theme);
  const editorSettings = useStore((state) => state.editorSettings);

  const candidateSources = useMemo(() => uniqueLabelFolderPaths([
    workspacePath || '',
    ...labelFolders,
    ...views.map((view) => view.labelSource || ''),
  ].filter((path) => Boolean(path) && path !== 'workspace' && path !== 'none')), [
    workspacePath,
    labelFolders,
    views,
  ]);

  const mainView = useMemo(() => views.find((view) => view.isMain) || views[0], [views]);
  const mainFolder = useMemo(
    () => folders.find((folder) => folder.id === mainView?.folderId) || folders[0],
    [folders, mainView],
  );
  const mainWidth = Number(mainFolder?.metadata?.width) || 1024;
  const mainHeight = Number(mainFolder?.metadata?.height) || 1024;

  const [phase, setPhase] = useState<Phase>('setup');
  const [setupStep, setSetupStep] = useState<'sources' | 'matching' | 'output'>('sources');
  const [selectedSources, setSelectedSources] = useState<string[]>(() => candidateSources.slice(0, 2));
  const [defaultSourceId, setDefaultSourceId] = useState(() => candidateSources[0] || '');
  const [iouThreshold, setIouThreshold] = useState(0.5);
  const [outputRoot, setOutputRoot] = useState(() => defaultComparisonOutputRoot(workspacePath, candidateSources));
  const [outputExplorerOpen, setOutputExplorerOpen] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });
  const abortRef = useRef<AbortController | null>(null);

  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [runId, setRunId] = useState('');
  const [currentStem, setCurrentStem] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [filter, setFilter] = useState<ObjectFilter>('all');
  const [viewport, setViewport] = useState(EMPTY_VIEWPORT);
  const [dirtyStems, setDirtyStems] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState('');

  const viewRefs = useRef<(HTMLDivElement | null)[]>([]);
  const panRef = useRef<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    if (selectedSources.length === 0) return;
    if (!selectedSources.includes(defaultSourceId)) setDefaultSourceId(selectedSources[0]);
  }, [selectedSources, defaultSourceId]);

  const sources: ComparisonSource[] = useMemo(
    () => selectedSources.map((path) => ({ path, name: basename(path) })),
    [selectedSources],
  );

  const runDir = runId ? joinPath(outputRoot, runId) : '';
  const labelsDir = runDir ? joinPath(runDir, 'labels') : '';

  const stemObjects = useMemo(
    () => (currentStem && scanResult ? scanResult.byStem[currentStem] || [] : []),
    [scanResult, currentStem],
  );
  const activeObject = useMemo(
    () => stemObjects.find((object) => object.key === activeKey) || null,
    [stemObjects, activeKey],
  );

  const stemStats = useMemo(() => {
    const stats: Record<string, { total: number; checked: number; conflict: number; singles: number }> = {};
    if (!scanResult) return stats;
    Object.entries(scanResult.byStem as Record<string, ComparisonObject[]>).forEach(([stem, objects]) => {
      stats[stem] = {
        total: objects.length,
        checked: objects.filter((object) => object.status === 'checked').length,
        conflict: objects.filter((object) => object.classConflict).length,
        singles: objects.filter((object) => object.matchType === 'single').length,
      };
    });
    return stats;
  }, [scanResult]);

  const visibleObjects = useMemo(() => stemObjects.filter((object) => {
    if (filter === 'unchecked') return object.status === 'unchecked';
    if (filter === 'conflict') return object.classConflict || object.matchType === 'single';
    return true;
  }), [stemObjects, filter]);

  const comparisonViews = useMemo(() => (
    sources.length > 0 && mainView
      ? sources.map((source, index) => ({
        ...mainView,
        id: `cmp_${index}`,
        isMain: true,
        labelSource: source.path,
        transform: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 },
        crop: { t: 0, r: 100, b: 100, l: 0 },
      }))
      : []
  ), [sources, mainView]);

  const annotationsFor = useCallback((sourcePath: string) => (
    stemObjects
      .map((object) => object.members[sourcePath])
      .filter((annotation): annotation is Annotation => Boolean(annotation))
  ), [stemObjects]);

  const activeMemberId = useCallback((sourcePath: string) => (
    activeObject?.members[sourcePath]?.id || null
  ), [activeObject]);

  const markDirty = useCallback((stem: string) => {
    setDirtyStems((previous) => {
      if (previous.has(stem)) return previous;
      const next = new Set(previous);
      next.add(stem);
      return next;
    });
  }, []);

  const updateObject = useCallback((key: string, updater: (object: ComparisonObject) => ComparisonObject, stem: string) => {
    setScanResult((previous) => {
      if (!previous) return previous;
      const list = previous.byStem[stem] || [];
      return {
        ...previous,
        byStem: {
          ...previous.byStem,
          [stem]: list.map((object) => (object.key === key ? updater(object) : object)),
        },
      };
    });
    markDirty(stem);
  }, [markDirty]);

  const setFieldFromSource = useCallback((
    object: ComparisonObject,
    sourcePath: string,
    field: string,
    attributeKey?: string,
  ) => {
    const member = object.members[sourcePath];
    if (!member) return object;
    const output: Annotation = {
      ...object.output,
      points: object.output.points,
      attributes: { ...(object.output.attributes || {}) },
    };
    const choiceKey = attributeKey ? `${field}.${attributeKey}` : field;

    if (field === 'geometry') {
      output.points = member.points.map((point) => ({ ...point }));
    } else if (field === 'attributes' && attributeKey) {
      const value = (member.attributes || {})[attributeKey];
      if (value === undefined) delete output.attributes[attributeKey];
      else output.attributes[attributeKey] = value;
    } else if (field === 'label') {
      output.label = member.label;
    } else if (field === 'type') {
      output.type = member.type;
    } else if (field === 'track_id') {
      output.track_id = member.track_id ?? null;
    } else if (field === 'group_id') {
      output.group_id = member.group_id ?? null;
    } else if (field === 'text') {
      output.text = member.text || '';
    } else if (field === 'difficult') {
      output.difficult = Boolean(member.difficult);
    } else if (field === 'occluded') {
      output.occluded = Boolean(member.occluded);
    } else if (field === 'truncated') {
      output.truncated = Boolean(member.truncated);
    }

    return {
      ...object,
      output,
      status: 'checked',
      edited: true,
      choice: { ...object.choice, [choiceKey]: sourcePath },
    };
  }, []);

  const setManualField = useCallback((
    object: ComparisonObject,
    field: string,
    value: unknown,
    attributeKey?: string,
  ) => {
    const output: Annotation = {
      ...object.output,
      points: object.output.points,
      attributes: { ...(object.output.attributes || {}) },
    };
    const choiceKey = attributeKey ? `${field}.${attributeKey}` : field;
    if (field === 'attributes' && attributeKey) {
      if (value === undefined || value === '') delete output.attributes[attributeKey];
      else output.attributes[attributeKey] = value as string | number | boolean;
    } else if (field === 'label') {
      output.label = String(value);
    } else if (field === 'track_id') {
      output.track_id = value === '' ? null : value as string | number;
    } else if (field === 'group_id') {
      output.group_id = value === '' ? null : value as string | number;
    } else if (field === 'text') {
      output.text = String(value);
    } else if (field === 'difficult') {
      output.difficult = Boolean(value);
    } else if (field === 'occluded') {
      output.occluded = Boolean(value);
    } else if (field === 'truncated') {
      output.truncated = Boolean(value);
    }
    return {
      ...object,
      output,
      status: 'checked',
      edited: true,
      choice: { ...object.choice, [choiceKey]: 'manual' },
    };
  }, []);

  const applyDefaultToObject = useCallback((object: ComparisonObject) => {
    const sourceId = object.members[defaultSourceId]
      ? defaultSourceId
      : Object.keys(object.members).find((path) => Boolean(object.members[path]));
    if (!sourceId) return { ...object, status: 'checked' as const };
    const next = applySourceToOutput(object, sourceId);
    if (!next) return { ...object, status: 'checked' as const };
    return {
      ...object,
      output: next,
      status: 'checked' as const,
      edited: false,
      choice: { ...object.choice, __default: sourceId },
    };
  }, [defaultSourceId]);

  const handleScan = async () => {
    if (sources.length < 2) {
      toast.warning(t('annotationComparison.needTwoSources', 'Select at least two label folders.'));
      return;
    }
    if (!outputRoot.trim()) {
      toast.warning(t('annotationComparison.needOutput', 'Choose an output root.'));
      return;
    }
    const nextRunId = formatRunId();
    const nextRunDir = joinPath(outputRoot.trim(), nextRunId);
    const controller = new AbortController();
    abortRef.current = controller;
    setScanProgress({ done: 0, total: stems.length });
    setPhase('scanning');

    try {
      const result = await scanComparison(
        stems,
        sources,
        { iouThreshold, classAware: true },
        {
          signal: controller.signal,
          onProgress: (progress) => setScanProgress({ done: progress.done, total: progress.total }),
        },
      );
      setRunId(nextRunId);
      if (defaultSourceId && defaultSourceId !== sources[0]?.path) {
        Object.keys(result.byStem).forEach((stem) => {
          result.byStem[stem] = (result.byStem[stem] || []).map((object) => {
            const next = applySourceToOutput(object, defaultSourceId);
            return next
              ? { ...object, output: next, choice: { ...object.choice, __default: defaultSourceId } }
              : object;
          });
        });
      }
      setScanResult(result);
      const firstStem = stems.find((stem) => (result.byStem[stem] || []).length > 0) || stems[0] || null;
      setCurrentStem(firstStem);
      setActiveKey(null);
      setDirtyStems(new Set());
      setLastSavedAt('');
      setPhase('summary');
      void saveProjectMeta({
        file_path: joinPath(nextRunDir, 'meta.json'),
        content: {
          version: 1,
          createdAt: new Date().toISOString(),
          projectName,
          sources,
          defaultSourceId,
          match: { iouThreshold, classAware: true },
          outputDir: joinPath(nextRunDir, 'labels'),
          stems: stems.length,
        },
      }).catch(() => undefined);
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        toast.info(t('annotationComparison.scanCancelled', 'Scan cancelled.'));
      } else {
        toast.error(error?.message || t('annotationComparison.scanFailed', 'Scan failed.'));
      }
      setPhase('setup');
    } finally {
      abortRef.current = null;
    }
  };

  const fitView = useCallback(() => {
    const element = viewRefs.current[0];
    if (!element || !mainWidth || !mainHeight) return;
    const width = Math.max(1, element.clientWidth - 24);
    const height = Math.max(1, element.clientHeight - 24);
    const zoom = Math.min(width / mainWidth, height / mainHeight);
    setViewport({
      zoom,
      panX: (element.clientWidth - mainWidth * zoom) / 2,
      panY: (element.clientHeight - mainHeight * zoom) / 2,
    });
  }, [mainWidth, mainHeight]);

  useEffect(() => {
    if (phase !== 'review') return;
    const timer = window.setTimeout(fitView, 60);
    return () => window.clearTimeout(timer);
  }, [phase, currentStem, fitView]);

  const goToStem = useCallback((stem: string) => {
    setCurrentStem(stem);
    const firstObject = (scanResult?.byStem[stem] || [])[0];
    setActiveKey(firstObject?.key || null);
  }, [scanResult]);

  const nextUncheckedStem = useCallback(() => {
    if (!scanResult || !currentStem) return;
    const startIndex = stems.indexOf(currentStem);
    const ordered = [...stems.slice(startIndex + 1), ...stems.slice(0, startIndex)];
    const target = ordered.find((stem) => (
      (scanResult.byStem[stem] || []).some((object) => object.status === 'unchecked')
    ));
    if (target) goToStem(target);
    else toast.info(t('annotationComparison.noUnchecked', 'No unchecked scenes left.'));
  }, [scanResult, currentStem, stems, goToStem, t]);

  const saveCurrentStem = async (advance: boolean) => {
    if (!scanResult || !currentStem || !labelsDir) return;
    setSaving(true);
    try {
      const objects = scanResult.byStem[currentStem] || [];
      const stemFileName = mainFolder
        ? (sceneGroups?.[currentStem]?.[mainFolder.path]
          || `${currentStem}${mainFolder.suffix || ''}${mainFolder.extension
            ? (String(mainFolder.extension).startsWith('.') ? String(mainFolder.extension) : `.${mainFolder.extension}`)
            : ''}`)
        : `${currentStem}.json`;
      const imagePath = mainFolder ? joinPath(mainFolder.path, stemFileName) : undefined;
      const content = buildComparisonAnnotation({
        stem: currentStem,
        projectName,
        objects,
        imageNameMain: stemFileName,
        imageWidth: mainWidth,
        imageHeight: mainHeight,
      });

      await saveAnnotation({
        save_dir: labelsDir,
        file_name: `${currentStem}.json`,
        content,
        image_path: imagePath,
      });

      const verification = await readStemAnnotations(currentStem, labelsDir, true);
      if (verification.annotations.length !== objects.length) {
        throw new Error(t(
          'annotationComparison.verifyFailed',
          'Write verification failed: expected {{expected}} objects, found {{actual}}.',
          { expected: objects.length, actual: verification.annotations.length },
        ));
      }

      await saveProjectMeta({
        file_path: joinPath(runDir, 'review_state.json'),
        content: buildReviewState({
          runId,
          outputDir: labelsDir,
          sources,
          defaultSourceId,
          config: { iouThreshold, classAware: true },
          byStem: scanResult.byStem,
        }),
      });

      setLastSavedAt(new Date().toLocaleTimeString());
      setDirtyStems((previous) => {
        const next = new Set(previous);
        next.delete(currentStem);
        return next;
      });
      toast.success(t('annotationComparison.saved', 'Saved {{stem}} ({{count}} objects).', {
        stem: currentStem,
        count: objects.length,
      }));
      if (advance) nextUncheckedStem();
    } catch (error: any) {
      toast.error(error?.message || t('annotationComparison.saveFailed', 'Save failed.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDown = (event: React.MouseEvent) => {
    if (event.button !== 0 && event.button !== 1) return;
    panRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      panX: viewport.panX,
      panY: viewport.panY,
      moved: false,
    };
  };

  const handleMove = (event: React.MouseEvent) => {
    const pan = panRef.current;
    if (!pan) return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    if (!pan.moved && Math.abs(dx) + Math.abs(dy) > 4) pan.moved = true;
    if (pan.moved) {
      setViewport((previous) => ({ ...previous, panX: pan.panX + dx, panY: pan.panY + dy }));
    }
  };

  const handleUp = (sourcePath: string) => (event: React.MouseEvent) => {
    const pan = panRef.current;
    panRef.current = null;
    if (!pan || pan.moved) return;
    const element = event.currentTarget as HTMLElement;
    const rect = element.getBoundingClientRect();
    const x = (event.clientX - rect.left - viewport.panX) / viewport.zoom;
    const y = (event.clientY - rect.top - viewport.panY) / viewport.zoom;
    const hit = findTopmostAnnotationAtPoint(annotationsFor(sourcePath), x, y, { tolerance: 6 / viewport.zoom }) as { id?: string } | null;
    if (!hit?.id) return;
    const object = stemObjects.find((candidate) => (
      Object.keys(candidate.members).some((path) => candidate.members[path]?.id === hit.id)
    ));
    if (object) setActiveKey(object.key);
  };

  const handleWheel = (event: React.WheelEvent) => {
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const mouseY = event.clientY - rect.top;
    setViewport((previous) => {
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      const zoom = Math.min(30, Math.max(0.02, previous.zoom * factor));
      const scale = zoom / previous.zoom;
      return {
        zoom,
        panX: mouseX - (mouseX - previous.panX) * scale,
        panY: mouseY - (mouseY - previous.panY) * scale,
      };
    });
  };

  useEffect(() => {
    if (phase !== 'review') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      if (!activeObject || !currentStem) return;
      if (event.key === 'a' || event.key === 'A') {
        const sourcePath = sources[0]?.path;
        if (sourcePath) updateObject(activeObject.key, (object) => {
          const next = applySourceToOutput(object, sourcePath);
          return next ? { ...object, output: next, status: 'checked', edited: true, choice: { ...object.choice, __all: sourcePath } } : object;
        }, currentStem);
        event.preventDefault();
      } else if ((event.key === 'b' || event.key === 'B') && sources[1]) {
        const sourcePath = sources[1].path;
        updateObject(activeObject.key, (object) => {
          const next = applySourceToOutput(object, sourcePath);
          return next ? { ...object, output: next, status: 'checked', edited: true, choice: { ...object.choice, __all: sourcePath } } : object;
        }, currentStem);
        event.preventDefault();
      } else if (event.key === ' ') {
        updateObject(activeObject.key, (object) => ({
          ...object,
          status: object.status === 'checked' ? 'unchecked' : 'checked',
        }), currentStem);
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, activeObject, currentStem, sources, updateObject]);

  const toggleSource = (path: string) => {
    setSelectedSources((previous) => (
      previous.includes(path) ? previous.filter((item) => item !== path) : [...previous, path]
    ));
  };

  const summary = scanResult?.summary;

  // ---------------------------------------------------------------- render
  if (phase !== 'review') {
    const stepIds = ['sources', 'matching', 'output'] as const;
    const stepIndex = Math.max(0, stepIds.indexOf(setupStep));
    const steps = [
      {
        id: 'sources' as const,
        label: t('annotationComparison.steps.sources', 'Label sources'),
        hint: t('annotationComparison.steps.sourcesHint', 'Pick at least two MultiAnno native label folders. Sources stay read-only.'),
        done: selectedSources.length >= 2,
        required: true,
      },
      {
        id: 'matching' as const,
        label: t('annotationComparison.steps.matching', 'Matching'),
        hint: t('annotationComparison.steps.matchingHint', 'Choose which source supplies default values and how strict geometric matching should be.'),
        done: selectedSources.length >= 2,
        required: false,
      },
      {
        id: 'output' as const,
        label: t('annotationComparison.steps.output', 'Output'),
        hint: t('annotationComparison.steps.outputHint', 'Results are written to a fresh run folder; source labels are never modified.'),
        done: Boolean(outputRoot.trim()),
        required: true,
      },
    ];
    const goToStep = (index: number) => setSetupStep(stepIds[Math.min(stepIds.length - 1, Math.max(0, index))]);
    const isSummary = phase === 'summary';
    const isScanning = phase === 'scanning';
    const title = isSummary
      ? t('annotationComparison.summaryTitle', 'Scan summary')
      : isScanning
        ? t('annotationComparison.scanningTitle', 'Scanning and linking objects')
        : steps[stepIndex].label;
    const hint = isSummary
      ? t('annotationComparison.summaryHint', 'Check the linkage counts, then enter the comparison workspace.')
      : isScanning
        ? t('annotationComparison.scanningHint', 'Reading every selected source scene by scene. You can cancel at any time.')
        : steps[stepIndex].hint;

    return (
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[200px] shrink-0 flex-col border-r border-border bg-muted/20">
            <div className="flex-1 overflow-y-auto p-3">
              {steps.map((step, index) => {
                const status = isScanning || isSummary
                  ? (step.done ? 'done' : 'pending')
                  : step.id === setupStep ? 'current' : step.done ? 'done' : 'pending';
                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={isScanning || isSummary}
                    onClick={() => { if (phase === 'setup') goToStep(index); }}
                    className={`mb-0.5 flex w-full items-stretch overflow-hidden rounded-lg text-left transition-all ${
                      status === 'current' ? 'bg-primary/5' : 'hover:bg-muted'
                    } disabled:hover:bg-transparent`}
                  >
                    <div className={`my-1.5 ml-1 w-1 shrink-0 rounded-full transition-colors ${
                      status === 'done' ? 'bg-emerald-400'
                        : status === 'current' ? 'bg-primary'
                          : step.required ? 'bg-red-400' : 'bg-muted-foreground/25'
                    }`} />
                    <div className={`min-w-0 flex-1 truncate px-3 py-2.5 text-xs transition-colors ${
                      status === 'current' && phase === 'setup' ? 'font-semibold text-primary'
                        : status === 'done' ? 'font-medium text-foreground'
                          : 'text-muted-foreground'
                    }`}>
                      {index + 1}. {step.label}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="border-t border-border px-3 py-2 text-[10px] text-muted-foreground">
              <span className="tabular-nums">{selectedSources.length}</span> {t('annotationComparison.sourcesCount', 'sources')}
              {' · '}
              <span className="tabular-nums">{stems.length}</span> {t('annotationComparison.scenesCount', 'scenes')}
            </div>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
              <div className="max-w-2xl space-y-5">
                <div>
                  <h3 className="text-sm font-bold">{title}</h3>
                  <p className="mt-1 text-[11px] text-muted-foreground">{hint}</p>
                </div>

                {isScanning && (
                  <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2">
                        <Loader2 className="size-3.5 animate-spin" />
                        {t('annotationComparison.scanning', 'Scanning and linking objects...')}
                      </span>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {scanProgress.done} / {scanProgress.total}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-primary transition-[width]"
                        style={{ width: `${scanProgress.total ? (scanProgress.done / scanProgress.total) * 100 : 0}%` }}
                      />
                    </div>
                  </div>
                )}

                {isSummary && summary && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        [t('annotationComparison.summaryScenes', 'Scenes'), `${summary.stemsWithObjects} / ${summary.stems}`],
                        [t('annotationComparison.summaryObjects', 'Objects'), summary.objects],
                        [t('annotationComparison.summaryMatched', 'Matched pairs'), summary.matched],
                        [t('annotationComparison.summarySingles', 'Unmatched'), summary.singles],
                        [t('annotationComparison.summaryConflicts', 'Class conflicts'), summary.classConflicts],
                        [t('annotationComparison.summarySources', 'Sources'), sources.length],
                      ].map(([label, value]) => (
                        <div key={String(label)} className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>
                          <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
                        </div>
                      ))}
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {t('annotationComparison.runFolder', 'Run folder')}
                      </div>
                      <div className="mt-1 break-all font-mono text-[10px] text-muted-foreground">{labelsDir}</div>
                    </div>
                    {summary.objects === 0 && (
                      <div className="rounded-lg border border-amber-300/60 bg-amber-50/60 p-3 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                        {t('annotationComparison.emptyScan', 'No objects were found in the selected sources. Check that the folders contain <stem>.json files.')}
                      </div>
                    )}
                  </div>
                )}

                {phase === 'setup' && setupStep === 'sources' && (
                  <div className="space-y-2">
                    {candidateSources.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                        {t('annotationComparison.noSources', 'No label folders configured. Add them in View Setting first.')}
                      </div>
                    ) : candidateSources.map((path) => {
                      const checked = selectedSources.includes(path);
                      const order = selectedSources.indexOf(path);
                      return (
                        <label
                          key={path}
                          className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors ${
                            checked ? 'border-primary/40 bg-primary/5' : 'border-border hover:bg-muted/40'
                          }`}
                        >
                          <input type="checkbox" checked={checked} onChange={() => toggleSource(path)} />
                          <span className={`flex size-5 shrink-0 items-center justify-center rounded text-[10px] font-bold ${
                            checked ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                          }`}>
                            {order >= 0 ? String.fromCharCode(65 + order) : '–'}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-xs font-semibold">{basename(path)}</span>
                              {checked && path === defaultSourceId && (
                                <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[9px] font-semibold text-primary">
                                  {t('annotationComparison.defaultBadge', 'default')}
                                </span>
                              )}
                            </span>
                            <span className="block truncate font-mono text-[10px] text-muted-foreground" title={path}>{path}</span>
                          </span>
                        </label>
                      );
                    })}
                    <p className="text-[10px] text-muted-foreground">
                      {t('annotationComparison.sourcesNote', 'Order matters: A and B match the keyboard shortcuts in the comparison workspace.')}
                    </p>
                  </div>
                )}

                {phase === 'setup' && setupStep === 'matching' && (
                  <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                          {t('annotationComparison.defaultSource', 'Default source')}
                        </div>
                        <select
                          className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
                          value={defaultSourceId}
                          onChange={(event) => setDefaultSourceId(event.target.value)}
                        >
                          {selectedSources.map((path) => (
                            <option key={path} value={path}>{basename(path)}</option>
                          ))}
                        </select>
                        <p className="text-[10px] text-muted-foreground">
                          {t('annotationComparison.defaultSourceHint', 'New objects start with this source; Use default restores it later.')}
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                          {t('annotationComparison.iou', 'Match IoU threshold')}
                        </div>
                        <Input
                          type="number"
                          min={0.1}
                          max={0.95}
                          step={0.05}
                          value={iouThreshold}
                          onChange={(event) => setIouThreshold(Math.min(0.95, Math.max(0.1, Number(event.target.value) || 0.5)))}
                          className="h-8 text-xs"
                        />
                        <p className="text-[10px] text-muted-foreground">
                          {t('annotationComparison.iouHint', 'Higher is stricter: 0.5 links boxes that overlap about half.')}
                        </p>
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-3 text-[11px] text-muted-foreground">
                      {t('annotationComparison.matchNote', 'Geometry decides the link. Different classes are still linked and flagged as a class conflict.')}
                    </div>
                  </div>
                )}

                {phase === 'setup' && setupStep === 'output' && (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {t('annotationComparison.outputRoot', 'Output root')}
                      </div>
                      <div className="relative">
                        <Input
                          value={outputRoot}
                          onChange={(event) => setOutputRoot(event.target.value)}
                          placeholder={t('annotationComparison.outputPlaceholder', 'Choose where comparison runs are written...')}
                          className="h-8 pr-9 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setOutputExplorerOpen(true)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          aria-label={t('annotationComparison.chooseOutput', 'Choose output folder')}
                        >
                          <FolderOpen size={14} />
                        </button>
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {t('annotationComparison.runStructure', 'Run structure')}
                      </div>
                      <pre className="mt-2 font-mono text-[10px] leading-5 text-muted-foreground">{`run_YYYYMMDD_HHMMSS/
  labels/<stem>.json
  meta.json
  review_state.json`}</pre>
                    </div>
                    <p className="text-[10px] text-muted-foreground">
                      {t('annotationComparison.outputHint', 'Each scan creates a run_YYYYMMDD_HHMMSS folder with labels/, meta.json and review_state.json.')}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <footer className="flex shrink-0 items-center justify-between border-t border-border px-4 py-3">
              <span className="truncate text-[10px] text-muted-foreground">
                {selectedSources.length < 2 ? (
                  <span className="font-semibold text-red-500">
                    {t('annotationComparison.needTwoShort', 'At least 2 sources required')}
                  </span>
                ) : (
                  <>
                    {t('annotationComparison.defaultSourceShort', 'Default')}: <span className="font-mono">{basename(defaultSourceId)}</span>
                    {' · '}IoU <span className="tabular-nums">{iouThreshold}</span>
                    {' · '}{selectedSources.length} {t('annotationComparison.sourcesCount', 'sources')}
                  </>
                )}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={isScanning ? () => abortRef.current?.abort() : onClose}>
                  {t('common.cancel')}
                </Button>
                {!isScanning && !isSummary && stepIndex > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => goToStep(stepIndex - 1)}>
                    {t('annotationComparison.back', 'Back')}
                  </Button>
                )}
                {!isScanning && !isSummary && stepIndex < stepIds.length - 1 && (
                  <Button
                    size="sm"
                    onClick={() => goToStep(stepIndex + 1)}
                    disabled={stepIds[stepIndex] === 'sources' && selectedSources.length < 2}
                  >
                    {t('annotationComparison.continue', 'Continue')}
                  </Button>
                )}
                {!isScanning && !isSummary && stepIndex === stepIds.length - 1 && (
                  <Button
                    size="sm"
                    onClick={() => void handleScan()}
                    disabled={selectedSources.length < 2 || stems.length === 0}
                  >
                    <ZoomIn className="mr-1.5 size-3.5" />
                    {t('annotationComparison.scan', 'Scan & compare')}
                  </Button>
                )}
                {isSummary && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setPhase('setup')}>
                      {t('annotationComparison.backToSetup', 'Back to setup')}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => { setPhase('review'); window.setTimeout(fitView, 80); }}
                      disabled={(summary?.objects || 0) === 0}
                    >
                      <Play className="mr-1.5 size-3.5" />
                      {t('annotationComparison.startReview', 'Start review')}
                    </Button>
                  </>
                )}
              </div>
            </footer>
          </div>
        </div>

        <FileExplorerDialog
          open={outputExplorerOpen}
          initialPath={outputRoot || '/'}
          selectType="dir"
          onClose={() => setOutputExplorerOpen(false)}
          onConfirm={(paths) => {
            if (paths[0]) setOutputRoot(paths[0]);
            setOutputExplorerOpen(false);
          }}
        />
      </div>
    );
  }

  // ---------------------------------------------------------------- review
  const sourceLabel = (path: string) => basename(path);
  const defaultChoice = (object: ComparisonObject, field: string, attributeKey?: string) => {
    const choiceKey = attributeKey ? `${field}.${attributeKey}` : field;
    const choice = object.choice[choiceKey] || object.choice.__all || object.choice.__default;
    return choice === 'manual' ? null : choice;
  };

  const renderSourceCells = (
    object: ComparisonObject,
    field: string,
    values: unknown[],
    renderValue: (value: unknown) => React.ReactNode = formatValue,
    attributeKey?: string,
  ) => {
    const activeSource = defaultChoice(object, field, attributeKey);
    const distinct = new Set(values.map((value) => JSON.stringify(value))).size;
    return sources.map((source, index) => {
      const member = object.members[source.path];
      const disabled = !member;
      return (
        <React.Fragment key={source.path}>
          <FieldCell
            disabled={disabled}
            diff={distinct > 1}
            active={activeSource === source.path}
            onClick={() => {
              if (!currentStem) return;
              updateObject(object.key, (previous) => setFieldFromSource(previous, source.path, field, attributeKey), currentStem);
            }}
          >
            {renderValue(values[index])}
          </FieldCell>
        </React.Fragment>
      );
    });
  };

  const memberValues = (object: ComparisonObject, field: string, attributeKey?: string) => (
    sources.map((source) => {
      const member = object.members[source.path];
      if (!member) return undefined;
      if (field === 'attributes' && attributeKey) return member.attributes?.[attributeKey];
      if (field === 'geometry') return member.points;
      return (member as any)[field];
    })
  );

  const attributeKeys = Array.from(new Set([
    ...Object.keys(activeObject?.output.attributes || {}),
    ...sources.flatMap((source) => Object.keys(activeObject?.members[source.path]?.attributes || {})),
  ])).sort();

  const classOptions = Array.from(new Set([
    ...taxonomyClasses.map((item) => item.name),
    ...(activeObject ? sources.map((source) => activeObject.members[source.path]?.label).filter(Boolean) as string[] : []),
    ...(activeObject ? [activeObject.output.label] : []),
  ]));

  const attributeDefinition = (name: string) => taxonomyAttributes.find((item) => item.name === name);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        {sources.map((source) => (
          <span key={source.path} className="rounded-full border bg-muted/40 px-2 py-0.5 text-[10px]" title={source.path}>
            {source.name}
          </span>
        ))}
        <span className="text-[10px] text-muted-foreground">
          {t('annotationComparison.defaultSourceShort', 'Default')}:
        </span>
        <select
          className="h-7 rounded border bg-background px-1.5 text-[10px]"
          value={defaultSourceId}
          onChange={(event) => setDefaultSourceId(event.target.value)}
        >
          {sources.map((source) => (
            <option key={source.path} value={source.path}>{source.name}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={nextUncheckedStem}
          className="flex items-center gap-1 rounded border px-2 py-1 text-[10px] text-muted-foreground hover:bg-muted"
        >
          <SkipForward className="size-3" />
          {t('annotationComparison.nextUncheckedScene', 'Next unchecked scene')}
        </button>
        <span className="ml-auto truncate text-[10px] text-muted-foreground" title={runDir}>
          {labelsDir}
        </span>
        {lastSavedAt && (
          <span className="flex items-center gap-1 text-[10px] text-emerald-600">
            <Check className="size-3" /> {lastSavedAt}
          </span>
        )}
        <Button size="sm" variant="outline" onClick={() => void saveCurrentStem(false)} disabled={saving || !currentStem}>
          {saving ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Save className="mr-1 size-3.5" />}
          {t('annotationComparison.save', 'Save')}
        </Button>
        <Button size="sm" onClick={() => void saveCurrentStem(true)} disabled={saving || !currentStem}>
          <ChevronRight className="mr-1 size-3.5" />
          {t('annotationComparison.saveContinue', 'Save & continue')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-hidden p-3">
            {comparisonViews.length === 0 || !currentStem ? (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                {t('annotationComparison.noProject', 'Load a project with image folders to compare labels.')}
              </div>
            ) : (
              <div
                className="grid h-full min-h-0 gap-3"
                style={{ gridTemplateColumns: `repeat(${comparisonViews.length}, minmax(0, 1fr))` }}
              >
                {comparisonViews.map((view, index) => (
                  <div
                    key={view.id}
                    ref={(element) => { viewRefs.current[index] = element; }}
                    className="relative min-h-0 overflow-hidden rounded-lg border bg-neutral-200 dark:bg-black"
                  >
                    <div className="absolute left-2 top-2 z-40 rounded bg-black/70 px-2 py-1 text-[10px] text-white">
                      {sources[index]?.name}
                    </div>
                    <CanvasView
                      key={`${view.id}-${currentStem}`}
                      view={view}
                      annotations={annotationsFor(sources[index]?.path || '')}
                      activeAnnotationId={activeMemberId(sources[index]?.path || '')}
                      selectedAnnotationIds={activeMemberId(sources[index]?.path || '') ? [activeMemberId(sources[index]?.path || '')!] : []}
                      selectionBox={null}
                      taxonomyClasses={taxonomyClasses}
                      taxonomyAttributes={taxonomyAttributes}
                      currentPoints={[]}
                      tool="pan"
                      theme={theme}
                      folders={folders}
                      currentStem={currentStem}
                      isPanning={false}
                      mainWidth={mainWidth}
                      mainHeight={mainHeight}
                      isFullExtent={false}
                      onMouseDown={handleDown}
                      onMouseMove={handleMove}
                      onMouseUp={handleUp(sources[index]?.path || '')}
                      onMouseLeave={() => { panRef.current = null; }}
                      formLabel=""
                      pendingAnnotation={null}
                      onDoubleClick={undefined}
                      hoverPos={null}
                      editorSettings={editorSettings}
                      mouseQuad={undefined}
                      layerOrder={undefined}
                      visibleLayers={EMPTY_RECORD}
                      layerConfigs={EMPTY_RECORD}
                      allViews={comparisonViews}
                      isSingleViewMode={false}
                      showFullExtent={EMPTY_RECORD}
                      tempViewSettings={EMPTY_RECORD}
                      cursorStyle="grab"
                      aiPrompts={[]}
                      onImageLoaded={undefined}
                      onImageDimensions={undefined}
                      onWheel={handleWheel}
                      viewportOverride={viewport}
                    />
                    {!annotationsFor(sources[index]?.path || '').length && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground">
                        {t('annotationComparison.noLabelsHere', 'No labels for this scene')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className="flex w-[420px] shrink-0 flex-col border-l">
          <section className="shrink-0 border-b">
            <div className="flex items-center justify-between px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span>{t('annotationComparison.sceneGroup', 'Scene Group')}</span>
              <span>{scanResult?.summary.stemsWithObjects || 0}</span>
            </div>
            <div className="max-h-36 overflow-y-auto px-1.5 pb-1.5">
              {stems.filter((stem) => (scanResult?.byStem[stem] || []).length > 0).map((stem) => {
                const stats = stemStats[stem] || { total: 0, checked: 0, conflict: 0, singles: 0 };
                const active = stem === currentStem;
                return (
                  <button
                    key={stem}
                    type="button"
                    onClick={() => goToStem(stem)}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] ${active ? 'bg-primary/10 text-primary' : 'hover:bg-muted'}`}
                  >
                    <span className="min-w-0 flex-1 truncate font-mono">{stem}</span>
                    {stats.conflict > 0 && <TriangleAlert className="size-3 text-amber-500" />}
                    <span className={`tabular-nums ${stats.checked === stats.total ? 'text-emerald-600' : 'text-muted-foreground'}`}>
                      {stats.checked}/{stats.total}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="flex min-h-0 flex-1 flex-col border-b">
            <div className="flex shrink-0 items-center gap-1 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="mr-auto">{t('annotationComparison.objectList', 'Object List')}</span>
              {(['all', 'unchecked', 'conflict'] as ObjectFilter[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilter(value)}
                  className={`rounded px-1.5 py-0.5 text-[9px] ${filter === value ? 'bg-primary/15 text-primary' : 'hover:bg-muted'}`}
                >
                  {t(`annotationComparison.filter.${value}`, value)}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
              {visibleObjects.map((object) => {
                const active = object.key === activeKey;
                return (
                  <button
                    key={object.key}
                    type="button"
                    onClick={() => setActiveKey(object.key)}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] ${active ? 'bg-primary/10' : 'hover:bg-muted'}`}
                  >
                    {object.status === 'checked'
                      ? <Check className="size-3 shrink-0 text-emerald-600" />
                      : <CircleDot className="size-3 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1 truncate">
                      {sources.map((source) => formatValue(object.members[source.path]?.label)).join(' / ')}
                    </span>
                    {object.classConflict && <TriangleAlert className="size-3 shrink-0 text-amber-500" />}
                    {object.matchType === 'single' && (
                      <span className="shrink-0 rounded bg-muted px-1 text-[9px] text-muted-foreground">
                        {t('annotationComparison.single', 'single')}
                      </span>
                    )}
                    {object.edited && <span className="shrink-0 text-[9px] text-primary">{t('annotationComparison.edited', 'edited')}</span>}
                  </button>
                );
              })}
              {visibleObjects.length === 0 && (
                <div className="py-6 text-center text-[11px] text-muted-foreground">
                  {t('annotationComparison.noObjects', 'No objects in this view.')}
                </div>
              )}
            </div>
          </section>

          <section className="flex min-h-0 flex-[1.4] flex-col">
            <div className="flex shrink-0 items-center justify-between px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span>{t('annotationComparison.objectEditor', 'Object Editor')}</span>
              {activeObject && (
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => currentStem && updateObject(activeObject.key, applyDefaultToObject, currentStem)}
                    className="rounded border px-1.5 py-0.5 text-[9px] hover:bg-muted"
                  >
                    {t('annotationComparison.useDefault', 'Use default')}
                  </button>
                  <button
                    type="button"
                    onClick={() => currentStem && updateObject(activeObject.key, (object) => ({ ...object, status: 'checked' }), currentStem)}
                    className="rounded border px-1.5 py-0.5 text-[9px] hover:bg-muted"
                  >
                    {t('annotationComparison.skip', 'Skip')}
                  </button>
                  <button
                    type="button"
                    onClick={() => currentStem && updateObject(activeObject.key, (object) => ({ ...object, status: object.status === 'checked' ? 'unchecked' : 'checked' }), currentStem)}
                    className="rounded border px-1.5 py-0.5 text-[9px] hover:bg-muted"
                  >
                    {activeObject.status === 'checked'
                      ? t('annotationComparison.markUnchecked', 'Mark unchecked')
                      : t('annotationComparison.markChecked', 'Mark checked')}
                  </button>
                </span>
              )}
            </div>

            {activeObject ? (
              <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                {activeObject.matchType === 'single' && (
                  <div className="mb-1.5 rounded border border-amber-300/60 bg-amber-50/60 px-2 py-1 text-[10px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                    {t('annotationComparison.singleHint', 'This object exists in only one source. It will be written as-is unless you edit it.')}
                  </div>
                )}
                <div
                  className="grid items-center gap-1 text-[10px]"
                  style={{ gridTemplateColumns: `88px repeat(${sources.length}, minmax(0, 1fr)) minmax(0, 1.15fr)` }}
                >
                  <div className="text-muted-foreground">{t('annotationComparison.field', 'Field')}</div>
                  {sources.map((source) => (
                    <div key={source.path} className="truncate text-muted-foreground" title={source.path}>{source.name}</div>
                  ))}
                  <div className="text-muted-foreground">{t('annotationComparison.output', 'Output')}</div>

                  {/* label */}
                  <div>{t('annotationComparison.label', 'Class')}</div>
                  {renderSourceCells(activeObject, 'label', memberValues(activeObject, 'label'))}
                  <select
                    className="h-6 min-w-0 rounded border bg-background px-1 text-[11px]"
                    value={activeObject.output.label}
                    onChange={(event) => currentStem && updateObject(activeObject.key, (object) => setManualField(object, 'label', event.target.value), currentStem)}
                  >
                    {classOptions.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>

                  {/* geometry */}
                  <div>{t('annotationComparison.geometry', 'Geometry')}</div>
                  {sources.map((source) => {
                    const member = activeObject.members[source.path];
                    const active = defaultChoice(activeObject, 'geometry') === source.path;
                    return (
                      <React.Fragment key={source.path}>
                        <FieldCell
                          disabled={!member}
                          active={active}
                          onClick={() => currentStem && updateObject(activeObject.key, (object) => setFieldFromSource(object, source.path, 'geometry'), currentStem)}
                        >
                          {member ? `${t('annotationComparison.points', 'points')}: ${member.points.length}` : '—'}
                        </FieldCell>
                      </React.Fragment>
                    );
                  })}
                  <div className="truncate text-[10px] text-muted-foreground">
                    {t('annotationComparison.points', 'points')}: {activeObject.output.points.length}
                  </div>

                  {/* track id */}
                  <div>{t('annotationComparison.trackId', 'Track ID')}</div>
                  {renderSourceCells(activeObject, 'track_id', memberValues(activeObject, 'track_id'))}
                  <Input
                    className="h-6 text-[11px]"
                    value={formatValue(activeObject.output.track_id) === '—' ? '' : String(activeObject.output.track_id)}
                    onChange={(event) => currentStem && updateObject(activeObject.key, (object) => setManualField(object, 'track_id', event.target.value), currentStem)}
                  />

                  {/* group id */}
                  <div>{t('annotationComparison.groupId', 'Group ID')}</div>
                  {renderSourceCells(activeObject, 'group_id', memberValues(activeObject, 'group_id'))}
                  <Input
                    className="h-6 text-[11px]"
                    value={formatValue(activeObject.output.group_id) === '—' ? '' : String(activeObject.output.group_id)}
                    onChange={(event) => currentStem && updateObject(activeObject.key, (object) => setManualField(object, 'group_id', event.target.value), currentStem)}
                  />

                  {/* flags */}
                  {(['difficult', 'occluded'] as const).map((field) => (
                    <React.Fragment key={field}>
                      <div>{t(`annotationComparison.${field}`, field)}</div>
                      {renderSourceCells(activeObject, field, memberValues(activeObject, field), (value) => (value ? 'true' : 'false'))}
                      <label className="flex items-center gap-1 text-[11px]">
                        <input
                          type="checkbox"
                          checked={Boolean((activeObject.output as any)[field])}
                          onChange={(event) => currentStem && updateObject(activeObject.key, (object) => setManualField(object, field, event.target.checked), currentStem)}
                        />
                      </label>
                    </React.Fragment>
                  ))}

                  {/* attributes */}
                  {attributeKeys.map((key) => {
                    const definition = attributeDefinition(key);
                    const outputValue = activeObject.output.attributes?.[key];
                    return (
                      <React.Fragment key={`attr-${key}`}>
                        <div className="truncate" title={key}>{key}</div>
                        {renderSourceCells(activeObject, 'attributes', memberValues(activeObject, 'attributes', key), formatValue, key)}
                        {definition?.type === 'select' && definition.options?.length ? (
                          <select
                            className="h-6 min-w-0 rounded border bg-background px-1 text-[11px]"
                            value={outputValue === undefined ? '' : String(outputValue)}
                            onChange={(event) => currentStem && updateObject(activeObject.key, (object) => setManualField(object, 'attributes', event.target.value, key), currentStem)}
                          >
                            <option value="">—</option>
                            {definition.options.map((option) => <option key={option} value={option}>{option}</option>)}
                          </select>
                        ) : (
                          <Input
                            className="h-6 text-[11px]"
                            value={outputValue === undefined ? '' : String(outputValue)}
                            onChange={(event) => currentStem && updateObject(activeObject.key, (object) => setManualField(object, 'attributes', event.target.value, key), currentStem)}
                          />
                        )}
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center px-4 text-center text-[11px] text-muted-foreground">
                {t('annotationComparison.selectObject', 'Select an object to compare its fields.')}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
