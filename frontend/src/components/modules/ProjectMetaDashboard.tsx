import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Database, FolderOpen, Loader2 } from 'lucide-react';

import { Button } from '../ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { COLOR_MAPS } from '../../config/colors';
import { SideNav, SideNavFooter, SideNavItem, SideNavList } from '../layout/SideNav';
import { statusText } from '../layout/statusStyles';
import type { ProjectImageEntry, ProjectMetaContract } from '../../config/contract';
import { useLabelFolderIndex } from '../../hooks/useLabelFolderIndex';
import { generateProjectMetaConfig } from '../../lib/projectUtils';
import { useStore } from '../../store/useStore';
import { toast } from '../../store/useToastStore';

interface ProjectMetaDashboardProps {
  onClose?: () => void;
}

type MetaTab = 'overview' | 'images' | 'labels' | 'views' | 'annotations';
type MetaLabel = ProjectMetaContract['labels'][number];
type MetaView = ProjectMetaContract['views'][number];

const DEFAULT_CROP = { t: 0, r: 100, b: 100, l: 0 };

const normalizeMetaPath = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase();

const getPathBasename = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

function DefaultText() {
  return <span className={statusText.muted}>—</span>;
}

function EmptyPanel({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[200px] items-center justify-center rounded-xl border border-dashed border-border bg-background/60 px-6 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

function CopyablePath({
  path,
  copyLabel,
  copiedMessage,
  className = '',
}: {
  path: string;
  copyLabel: string;
  copiedMessage: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
      toast.success(copiedMessage);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  return (
    <div className={`group/copy flex min-w-0 flex-1 items-center justify-between gap-2 ${className}`}>
      <span className="min-w-0 truncate font-mono text-xs text-foreground/90" title={path}>{path}</span>
      <button
        type="button"
        onClick={() => void handleCopy()}
        title={copyLabel}
        aria-label={copyLabel}
        className="shrink-0 rounded-md p-1 text-muted-foreground/70 transition-colors hover:bg-background hover:text-foreground"
      >
        {copied ? <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

function PathBox({
  label,
  path,
  fallback,
  copyLabel,
  copiedMessage,
}: {
  label?: string;
  path?: string | null;
  fallback?: string;
  copyLabel: string;
  copiedMessage: string;
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-muted/35 px-3 py-2">
      {label && (
        <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      )}
      {path ? (
        <CopyablePath path={path} copyLabel={copyLabel} copiedMessage={copiedMessage} />
      ) : (
        <span className={`text-xs ${statusText.muted}`}>{fallback || '—'}</span>
      )}
    </div>
  );
}

function formatCrop(crop: MetaView['crop'] | undefined) {
  const value = crop || DEFAULT_CROP;
  const isDefault = value.t === 0 && value.r === 100 && value.b === 100 && value.l === 0;
  return isDefault ? null : `${value.t}% · ${value.r}% · ${value.b}% · ${value.l}%`;
}

function formatTransform(transform: MetaView['transform'] | undefined) {
  if (!transform) return null;
  const isDefault = transform.scaleX === 1 && transform.scaleY === 1 && transform.offsetX === 0 && transform.offsetY === 0;
  return isDefault ? null : `${transform.scaleX.toFixed(2)}×${transform.scaleY.toFixed(2)} (${transform.offsetX}, ${transform.offsetY}px)`;
}

function formatRawProfile(rawProfile: ProjectImageEntry['rawProfile']) {
  if (!rawProfile) return null;
  const bit = rawProfile.bitDepth ?? rawProfile.bit;
  const pattern = rawProfile.pattern ?? rawProfile.bayer;
  const parts = [
    rawProfile.kind,
    bit ? `${bit}-bit` : '',
    pattern,
    rawProfile.packing,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatSavedTime(iso: string | null) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function getViewSettingChips(view: MetaView, t: (key: string) => string): string[] {
  const settings = view.settings || {};
  const chips: string[] = [];
  if (settings.rawChannel && settings.rawChannel !== 'ALL') chips.push(`RAW ${settings.rawChannel}`);
  if (settings.displayBit) chips.push(`${settings.displayBit}-bit`);
  if (settings.wbEnabled) chips.push(t('projectMeta.views.wb'));
  if ((settings.exposureGain ?? 1) !== 1) chips.push(`${t('projectMeta.views.exposure')} ${settings.exposureGain}`);
  if (settings.binarize?.enabled) chips.push(`${t('projectMeta.views.binarize')} ${settings.binarize.threshold}`);
  if (settings.enhancementMode === 'he') chips.push(t('projectMeta.views.globalHE'));
  if (settings.enhancementMode === 'clahe') chips.push(t('projectMeta.views.autoCLAHE'));
  if ((settings.minMax?.[0] ?? 0) !== 0 || (settings.minMax?.[1] ?? 100) !== 100) {
    chips.push(`${t('projectMeta.views.stretch')} ${settings.minMax?.[0] ?? 0}–${settings.minMax?.[1] ?? 100}%`);
  }
  if ((settings.gamma ?? 1) !== 1) chips.push(`γ ${settings.gamma?.toFixed(1)}`);
  if (settings.spatialFilter === 'sharpen') chips.push(t('projectMeta.views.sharpen'));
  if (settings.invert) chips.push(t('projectMeta.views.invert'));
  if (view.bands.length >= 3 && (settings.brightness !== undefined || settings.contrast !== undefined || settings.saturation !== undefined)) {
    chips.push(`B ${settings.brightness ?? 1} · C ${settings.contrast ?? 1} · S ${settings.saturation ?? 1}`);
  }
  return chips;
}

function RenderModePill({ mode }: { mode: string }) {
  if (mode === 'rgb') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[10px] font-medium text-foreground">
        <span className="inline-flex items-center gap-0.5">
          <span className="size-1.5 rounded-full bg-rose-500" />
          <span className="size-1.5 rounded-full bg-emerald-500" />
          <span className="size-1.5 rounded-full bg-blue-500" />
        </span>
        RGB
      </span>
    );
  }
  const colorMap = COLOR_MAPS.find((item) => item.name === mode);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[10px] font-medium text-foreground">
      <span className={`h-2 w-4 rounded-xs bg-gradient-to-r ${colorMap?.css || 'from-black to-white'}`} />
      {mode}
    </span>
  );
}

export function ProjectMetaDashboard({ onClose }: ProjectMetaDashboardProps = {}) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<MetaTab>('overview');
  const [selectedLabelId, setSelectedLabelId] = useState<string>('');

  const projectName = useStore((s) => s.projectName);
  const projectMetaPath = useStore((s) => s.projectMetaPath);
  const workspacePath = useStore((s) => s.workspacePath);
  const labelFolders = useStore((s) => s.labelFolders);
  const folders = useStore((s) => s.folders);
  const views = useStore((s) => s.views);
  const stems = useStore((s) => s.stems);
  const sceneGroups = useStore((s) => s.sceneGroups);
  const annotations = useStore((s) => s.annotations);
  const taxonomyClasses = useStore((s) => s.taxonomyClasses);
  const classOrder = useStore((s) => s.classOrder);
  const taxonomyAttributes = useStore((s) => s.taxonomyAttributes);
  const metaLastSavedTime = useStore((s) => s.metaLastSavedTime);
  const setActiveModule = useStore((s) => s.setActiveModule);

  const meta = useMemo<ProjectMetaContract | null>(() => {
    if (!folders || folders.length === 0) return null;
    return generateProjectMetaConfig(useStore.getState());
  }, [
    projectName,
    workspacePath,
    labelFolders,
    folders,
    views,
    sceneGroups,
    taxonomyClasses,
    classOrder,
    taxonomyAttributes,
  ]);

  const effectiveStems = useMemo(
    () => (stems.length > 0 ? stems : Object.keys(meta?.sceneGroups || {})),
    [stems, meta?.sceneGroups],
  );

  const workspaceKey = normalizeMetaPath(meta?.workspacePath || '');

  const labelSourceOptions = useMemo(() => {
    if (!meta) return [];
    const options = meta.labels.map((label) => ({
      id: String(label.id),
      name: label.name || getPathBasename(label.path),
      path: label.path,
      readOnly: Boolean(label.readOnly),
      isMain: Boolean(workspaceKey && normalizeMetaPath(label.path) === workspaceKey),
    }));
    if (meta.workspacePath && !options.some((opt) => opt.isMain)) {
      options.unshift({
        id: '__workspace__',
        name: getPathBasename(meta.workspacePath),
        path: meta.workspacePath,
        readOnly: false,
        isMain: true,
      });
    }
    return options;
  }, [meta, workspaceKey]);

  const activeLabelOption = useMemo(
    () =>
      labelSourceOptions.find((opt) => opt.id === selectedLabelId)
      || labelSourceOptions.find((opt) => opt.isMain)
      || labelSourceOptions[0]
      || null,
    [labelSourceOptions, selectedLabelId],
  );

  const secondaryLabelPath = activeTab === 'annotations' && activeLabelOption && !activeLabelOption.isMain
    ? activeLabelOption.path
    : '';
  const secondaryIndex = useLabelFolderIndex(secondaryLabelPath, effectiveStems);
  const isLoadingLabelStats = Boolean(secondaryLabelPath && secondaryIndex === undefined);

  const selectedAnnotations = useMemo(() => {
    if (secondaryLabelPath) {
      return secondaryIndex ? Array.from(secondaryIndex.values()).flat() : [];
    }
    return annotations;
  }, [secondaryLabelPath, secondaryIndex, annotations]);

  const { classObjectCounts, usedAttributeNames } = useMemo(() => {
    const counts = new Map<string, number>();
    const attrNames = new Set<string>();
    for (const annotation of selectedAnnotations) {
      const label = annotation.label?.trim();
      if (label) {
        counts.set(label, (counts.get(label) || 0) + 1);
      }
      if (annotation.attributes) {
        for (const [key, value] of Object.entries(annotation.attributes)) {
          if (value !== undefined && value !== null && value !== '') {
            attrNames.add(key);
          }
        }
      }
    }
    return { classObjectCounts: counts, usedAttributeNames: attrNames };
  }, [selectedAnnotations]);

  if (!meta) {
    return (
      <div className="flex h-full min-h-[400px] flex-col items-center justify-center gap-4 bg-background px-6 text-center text-muted-foreground">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted">
          <Database className="h-7 w-7 text-muted-foreground/70" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-foreground">{t('projectMeta.empty.title')}</h2>
          <p className="mt-1 text-sm">{t('projectMeta.empty.desc')}</p>
        </div>
        <Button onClick={() => setActiveModule('preload')} size="sm">
          <FolderOpen className="mr-2 h-4 w-4" />
          {t('projectMeta.empty.goPreload')}
        </Button>
      </div>
    );
  }

  const sceneCount = Object.keys(meta.sceneGroups || {}).length;
  const annotatedScenes = new Set(selectedAnnotations.map((annotation) => annotation.stem)).size;
  const annotatedRatio = sceneCount > 0 ? Math.min(100, Math.round((annotatedScenes / sceneCount) * 100)) : 0;
  const imagePathById = new Map<string, string>(meta.images.map((image) => [String(image.id), image.path]));
  const labelById = new Map<string, MetaLabel>(meta.labels.map((label) => [String(label.id), label]));
  const savedTimeLabel = formatSavedTime(metaLastSavedTime);

  type MetaTaxonomyClass = NonNullable<ProjectMetaContract['taxonomyClasses']>[number];
  const classById = new Map<string, MetaTaxonomyClass>((meta.taxonomyClasses || []).map((cls) => [cls.id, cls]));
  const orderedClasses = (meta.classOrder || [])
    .map((id) => classById.get(id))
    .filter((cls): cls is NonNullable<typeof cls> => Boolean(cls));
  const knownClassNames = new Set<string>(orderedClasses.map((cls) => cls.name));
  const extraClassEntries = Array.from(classObjectCounts.entries()).filter(([name]) => !knownClassNames.has(name));
  const knownAttributeNames = new Set<string>(taxonomyAttributes.map((attr) => attr.name));
  const extraAttributeNames = Array.from<string>(usedAttributeNames).filter((name) => !knownAttributeNames.has(name));

  const copyLabel = t('projectMeta.overview.copyPath');
  const copiedMessage = t('projectMeta.overview.copied');

  const navItems: Array<{ id: MetaTab; label: string; count?: number }> = [
    { id: 'overview', label: t('projectMeta.overview.title') },
    { id: 'images', label: t('projectMeta.folders.title'), count: meta.images.length },
    { id: 'labels', label: t('projectMeta.labels.title'), count: meta.labels.length },
    { id: 'views', label: t('projectMeta.views.title'), count: meta.views.length },
    {
      id: 'annotations',
      label: t('projectMeta.annotations.title'),
      count: activeTab === 'annotations' && !isLoadingLabelStats ? selectedAnnotations.length : annotations.length,
    },
  ];

  const activeNav = navItems.find((item) => item.id === activeTab) || navItems[0];

  const handleExportJSON = () => {
    const blob = new Blob([JSON.stringify(generateProjectMetaConfig(useStore.getState()), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${projectName || meta.projectName}_meta.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const renderImages = () => {
    if (meta.images.length === 0) {
      return <EmptyPanel>{t('projectMeta.folders.noFolders')}</EmptyPanel>;
    }
    return (
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
        {meta.images.map((image) => {
          const suffixExt = [image.suffix, image.extension].filter(Boolean).join(' · ');
          const rawSummary = formatRawProfile(image.rawProfile);
          const loadedCount = image.filesInSceneGroups ?? 0;
          const totalCount = image.filesTotal ?? 0;
          const skippedCount = image.filesSkipped ?? 0;
          const loadRatio = totalCount > 0 ? Math.min(100, Math.round((loadedCount / totalCount) * 100)) : 0;

          return (
            <article
              key={image.id}
              className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4 shadow-2xs transition-colors hover:border-border/80"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 font-mono text-xs font-semibold text-primary">
                    {String(image.id).padStart(2, '0')}
                  </span>
                  <div className="min-w-0">
                    <h4 className="truncate text-sm font-semibold text-foreground" title={image.path}>
                      {getPathBasename(image.path)}
                    </h4>
                    {suffixExt && (
                      <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">{suffixExt}</div>
                    )}
                  </div>
                </div>
                {rawSummary && (
                  <span className="shrink-0 rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {rawSummary}
                  </span>
                )}
              </div>

              <PathBox path={image.path} copyLabel={copyLabel} copiedMessage={copiedMessage} />

              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg bg-muted/30 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground">{t('projectMeta.folders.size')}</div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
                    {image.imageMeta?.width ?? '—'} × {image.imageMeta?.height ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-muted/30 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground">{t('projectMeta.folders.bands')}</div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
                    {image.imageMeta?.bands ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-muted/30 px-3 py-2">
                  <div className="text-[10px] text-muted-foreground">{t('projectMeta.folders.type')}</div>
                  <div className="mt-0.5 truncate font-mono text-xs font-semibold text-foreground">
                    {image.imageMeta?.dataType ?? '—'}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 pt-0.5">
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span className={statusText.success}>
                    {t('projectMeta.folders.loaded')}: {totalCount > 0 ? `${loadedCount} / ${totalCount}` : loadedCount}
                  </span>
                  <span className={skippedCount > 0 ? statusText.error : statusText.muted}>
                    {t('projectMeta.folders.skipped')}: {skippedCount}
                  </span>
                </div>
                {totalCount > 0 && (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all"
                      style={{ width: `${loadRatio}%` }}
                    />
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  const renderLabels = () => {
    if (meta.labels.length === 0) {
      return <EmptyPanel>{t('projectMeta.labels.empty')}</EmptyPanel>;
    }
    return (
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
        {meta.labels.map((label: MetaLabel) => {
          const isMainWorkspace = Boolean(workspaceKey && normalizeMetaPath(label.path) === workspaceKey);
          return (
            <article
              key={label.id}
              className={`flex flex-col gap-3 rounded-xl border p-4 shadow-2xs transition-colors ${
                isMainWorkspace
                  ? 'border-primary/40 bg-primary/[0.03]'
                  : 'border-border bg-background'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className={`flex h-8 shrink-0 items-center justify-center rounded-lg px-2 font-mono text-[11px] font-semibold ${
                    isMainWorkspace ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                  }`}>
                    {label.id}
                  </span>
                  <div className="min-w-0">
                    <h4 className="truncate text-sm font-semibold text-foreground" title={label.path}>
                      {label.name || getPathBasename(label.path)}
                    </h4>
                    <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                      {t('projectMeta.labels.format')}: {label.format || '—'}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {isMainWorkspace && (
                    <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-semibold text-primary">
                      {t('dataPreload.workspace.mainWorkspace')}
                    </span>
                  )}
                  <span className={`rounded-full border border-border px-2.5 py-0.5 text-[10px] font-medium ${
                    label.readOnly ? statusText.muted : statusText.info
                  }`}>
                    {label.readOnly ? t('projectMeta.labels.readOnly') : t('projectMeta.labels.editable')}
                  </span>
                </div>
              </div>

              <PathBox path={label.path} copyLabel={copyLabel} copiedMessage={copiedMessage} />
            </article>
          );
        })}
      </div>
    );
  };

  const renderViews = () => {
    if (meta.views.length === 0) {
      return <EmptyPanel>{t('projectMeta.views.noViews')}</EmptyPanel>;
    }
    return (
      <div className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
        {meta.views.map((view) => {
          const crop = formatCrop(view.crop);
          const transform = formatTransform(view.transform);
          const settingChips = getViewSettingChips(view, t);
          const imagePath = imagePathById.get(String(view.imageId));
          const primaryLabelId = view.editLabelSourceId ?? view.labelSourceIds?.[0] ?? null;
          const isWorkspaceSource = primaryLabelId === 'workspace';
          const isNoneSource = primaryLabelId === 'none';
          const boundLabel = primaryLabelId && !isWorkspaceSource && !isNoneSource
            ? labelById.get(String(primaryLabelId))
            : undefined;
          const boundPath = boundLabel?.path || (isWorkspaceSource ? meta.workspacePath : undefined);
          const extraSources = Math.max(0, (view.labelSourceIds?.length || 0) - 1);
          const isEditableSource = isWorkspaceSource || Boolean(view.editLabelSourceId && boundLabel && !boundLabel.readOnly);

          return (
            <article
              key={view.id}
              className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4 shadow-2xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                    view.isMain ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                  }`}>
                    {view.isMain ? 'M' : 'A'}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="truncate text-sm font-semibold text-foreground">{view.id}</h4>
                      {view.isMain && (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                          {t('projectMeta.views.baseRef')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <RenderModePill mode={view.renderMode || 'gray'} />
                  <div className="flex items-center gap-1">
                    {view.bands.map((band, index) => (
                      <span
                        key={`${band}-${index}`}
                        className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground"
                      >
                        B{band}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <PathBox
                  label={t('projectMeta.views.image')}
                  path={imagePath}
                  fallback={`#${view.imageId}`}
                  copyLabel={copyLabel}
                  copiedMessage={copiedMessage}
                />

                <div className="rounded-lg border border-border/60 bg-muted/35 px-3 py-2">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {t('projectMeta.views.labelSource')}
                    </span>
                    {!isNoneSource && (boundPath || isWorkspaceSource) && (
                      <span className={`text-[10px] font-medium ${isEditableSource ? statusText.info : statusText.muted}`}>
                        {isEditableSource ? t('projectMeta.labels.editable') : t('projectMeta.labels.readOnly')}
                        {extraSources > 0 ? ` · +${extraSources}` : ''}
                      </span>
                    )}
                  </div>
                  {isNoneSource ? (
                    <span className={`text-xs ${statusText.muted}`}>{t('dataPreload.views.noLabelSource')}</span>
                  ) : boundPath ? (
                    <CopyablePath path={boundPath} copyLabel={copyLabel} copiedMessage={copiedMessage} />
                  ) : isWorkspaceSource ? (
                    <span className="text-xs text-foreground">{t('dataPreload.workspace.mainWorkspace')}</span>
                  ) : (
                    <DefaultText />
                  )}
                </div>
              </div>

              {(crop || transform || settingChips.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
                  {crop && (
                    <span className="rounded-md border border-border bg-muted/25 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {t('projectMeta.views.crop')}: <span className="text-foreground">{crop}</span>
                    </span>
                  )}
                  {transform && (
                    <span className="rounded-md border border-border bg-muted/25 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {t('projectMeta.views.transform')}: <span className="text-foreground">{transform}</span>
                    </span>
                  )}
                  {settingChips.map((chip) => (
                    <span
                      key={chip}
                      className="rounded-md border border-border bg-muted/25 px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    );
  };

  const renderOverview = () => {
    const statCards: Array<{ label: string; value: number | string; tab?: MetaTab }> = [
      { label: t('projectMeta.overview.images'), value: meta.images.length, tab: 'images' },
      { label: t('projectMeta.overview.labels'), value: meta.labels.length, tab: 'labels' },
      { label: t('projectMeta.overview.views'), value: meta.views.length, tab: 'views' },
      { label: t('projectMeta.overview.scenes'), value: sceneCount },
      { label: t('projectMeta.annotations.title'), value: annotations.length, tab: 'annotations' },
    ];

    return (
      <div className="space-y-4">
        <section className="rounded-xl border border-border bg-background p-5 shadow-2xs">
          <div className="min-w-0 space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectMeta.overview.projectName')}
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="truncate text-xl font-semibold tracking-tight text-foreground" title={meta.projectName}>
                {meta.projectName}
              </h2>
              <span className="rounded-full bg-primary/10 px-2.5 py-0.5 font-mono text-[11px] font-medium text-primary">
                {t('projectMeta.overview.schema')} v{meta.schemaVersion}
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-border/60 pt-4 lg:grid-cols-2">
            <PathBox
              label={t('projectMeta.overview.workspace')}
              path={meta.workspacePath}
              fallback={t('projectMeta.overview.notConfigured')}
              copyLabel={copyLabel}
              copiedMessage={copiedMessage}
            />
            <PathBox
              label={t('projectMeta.overview.metaFile')}
              path={projectMetaPath}
              fallback={t('projectMeta.overview.unsaved')}
              copyLabel={copyLabel}
              copiedMessage={copiedMessage}
            />
          </div>
        </section>

        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {statCards.map((card) => {
            const inner = (
              <>
                <div className="text-[11px] font-medium text-muted-foreground">{card.label}</div>
                <div className="mt-1.5 font-mono text-2xl font-semibold leading-none tracking-tight tabular-nums text-foreground">
                  {card.value}
                </div>
              </>
            );
            return card.tab ? (
              <button
                key={card.label}
                type="button"
                onClick={() => setActiveTab(card.tab!)}
                className="rounded-xl border border-border bg-background p-4 text-left shadow-2xs transition-colors hover:border-primary/40 hover:bg-primary/[0.02]"
              >
                {inner}
              </button>
            ) : (
              <div key={card.label} className="rounded-xl border border-border bg-background p-4 shadow-2xs">
                {inner}
              </div>
            );
          })}
        </section>
      </div>
    );
  };

  const renderAnnotations = () => {
    const isMainSelected = !activeLabelOption || activeLabelOption.isMain;
    const activeClassCount = isMainSelected
      ? taxonomyClasses.length + extraClassEntries.length
      : classObjectCounts.size;
    const activeAttributeCount = isMainSelected
      ? taxonomyAttributes.length + extraAttributeNames.length
      : usedAttributeNames.size;

    return (
      <div className="space-y-4">
        <section className="space-y-3 rounded-xl border border-border bg-background p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
              <span className="shrink-0 text-xs font-semibold text-foreground">
                {t('projectMeta.views.labelSource')}
              </span>
              {labelSourceOptions.length > 0 ? (
                <Select
                  value={activeLabelOption?.id ?? null}
                  onValueChange={(value) => {
                    if (value) setSelectedLabelId(value);
                  }}
                >
                  <SelectTrigger size="sm" className="min-w-[220px] max-w-md text-xs">
                    <SelectValue>
                      {activeLabelOption ? (
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-mono">{activeLabelOption.name}</span>
                          {activeLabelOption.isMain && (
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              {t('dataPreload.workspace.mainWorkspace')}
                            </span>
                          )}
                        </span>
                      ) : null}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {labelSourceOptions.map((option) => (
                      <SelectItem key={option.id} value={option.id} className="text-xs" title={option.path}>
                        <span className="flex items-center gap-2">
                          <span className="font-mono">{option.name}</span>
                          {option.isMain && (
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              {t('dataPreload.workspace.mainWorkspace')}
                            </span>
                          )}
                          <span className={`text-[10px] ${option.readOnly ? statusText.muted : statusText.info}`}>
                            ({option.readOnly ? t('projectMeta.labels.readOnly') : t('projectMeta.labels.editable')})
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className={`text-xs ${statusText.muted}`}>{t('projectMeta.labels.empty')}</span>
              )}
            </div>

            {activeLabelOption && (
              <div className="flex shrink-0 items-center gap-2">
                {isLoadingLabelStats && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" />
                    {t('dataPreload.views.labelStatsLoading')}
                  </span>
                )}
                <span className={`rounded-full border border-border px-2.5 py-0.5 text-[10px] font-medium ${
                  activeLabelOption.readOnly ? statusText.muted : statusText.info
                }`}>
                  {activeLabelOption.readOnly ? t('projectMeta.labels.readOnly') : t('projectMeta.labels.editable')}
                </span>
              </div>
            )}
          </div>

          {activeLabelOption?.path && (
            <PathBox path={activeLabelOption.path} copyLabel={copyLabel} copiedMessage={copiedMessage} />
          )}
        </section>

        <section className="space-y-4 rounded-xl border border-border bg-background p-5 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="text-xs font-medium text-muted-foreground">
              {t('projectMeta.annotations.scenes')}
            </div>
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs tabular-nums text-foreground">
                {isLoadingLabelStats ? '—' : `${annotatedScenes} / ${sceneCount} (${annotatedRatio}%)`}
              </span>
              <div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${isLoadingLabelStats ? 0 : annotatedRatio}%` }}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-muted/30 px-3.5 py-3">
              <div className="text-[11px] text-muted-foreground">{t('projectMeta.annotations.objects')}</div>
              <div className="mt-1 font-mono text-xl font-semibold leading-none tabular-nums text-foreground">
                {isLoadingLabelStats ? '—' : selectedAnnotations.length}
              </div>
            </div>
            <div className="rounded-lg bg-muted/30 px-3.5 py-3">
              <div className="text-[11px] text-muted-foreground">{t('projectMeta.annotations.scenes')}</div>
              <div className="mt-1 font-mono text-xl font-semibold leading-none tabular-nums text-foreground">
                {isLoadingLabelStats ? '—' : `${annotatedScenes} / ${sceneCount}`}
              </div>
            </div>
            <div className="rounded-lg bg-muted/30 px-3.5 py-3">
              <div className="text-[11px] text-muted-foreground">{t('projectMeta.annotations.classes')}</div>
              <div className="mt-1 font-mono text-xl font-semibold leading-none tabular-nums text-foreground">
                {isLoadingLabelStats ? '—' : activeClassCount}
              </div>
            </div>
            <div className="rounded-lg bg-muted/30 px-3.5 py-3">
              <div className="text-[11px] text-muted-foreground">{t('projectMeta.annotations.attributes')}</div>
              <div className="mt-1 font-mono text-xl font-semibold leading-none tabular-nums text-foreground">
                {isLoadingLabelStats ? '—' : activeAttributeCount}
              </div>
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-background p-4 shadow-2xs">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">{t('projectMeta.annotations.classes')}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                {isLoadingLabelStats ? '—' : activeClassCount}
              </span>
            </div>
            {orderedClasses.length === 0 && extraClassEntries.length === 0 ? (
              <DefaultText />
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {orderedClasses.map((cls) => {
                  const count = classObjectCounts.get(cls.name) || 0;
                  return (
                    <span
                      key={cls.id}
                      className={`inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/25 px-2.5 py-1 text-xs ${
                        !isMainSelected && count === 0 ? 'opacity-45' : 'text-foreground'
                      }`}
                      title={cls.description || cls.name}
                    >
                      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: cls.color }} />
                      <span>{cls.name}</span>
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                        {isLoadingLabelStats ? '—' : count}
                      </span>
                    </span>
                  );
                })}
                {extraClassEntries.map(([name, count]) => (
                  <span
                    key={`extra-${name}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-border bg-muted/20 px-2.5 py-1 text-xs text-foreground"
                  >
                    <span className="size-2 shrink-0 rounded-full bg-muted-foreground/50" />
                    <span>{name}</span>
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">{count}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-border bg-background p-4 shadow-2xs">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">{t('projectMeta.annotations.attributes')}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                {isLoadingLabelStats ? '—' : activeAttributeCount}
              </span>
            </div>
            {taxonomyAttributes.length === 0 && extraAttributeNames.length === 0 ? (
              <DefaultText />
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {taxonomyAttributes.map((attr) => {
                  const used = usedAttributeNames.has(attr.name);
                  return (
                    <span
                      key={attr.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/25 px-2.5 py-1 text-xs ${
                        !isMainSelected && !used ? 'opacity-45' : 'text-foreground'
                      }`}
                    >
                      <span>{attr.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">{attr.type}</span>
                    </span>
                  );
                })}
                {extraAttributeNames.map((name) => (
                  <span
                    key={`extra-attr-${name}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-border bg-muted/20 px-2.5 py-1 text-xs text-foreground"
                  >
                    <span>{name}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    );
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'overview':
        return renderOverview();
      case 'images':
        return renderImages();
      case 'labels':
        return renderLabels();
      case 'views':
        return renderViews();
      case 'annotations':
        return renderAnnotations();
      default:
        return null;
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <SideNav width="steps">
          <SideNavList>
            {navItems.map((item) => (
              <SideNavItem
                key={item.id}
                label={item.label}
                active={activeTab === item.id}
                onClick={() => setActiveTab(item.id)}
                trailing={item.count !== undefined ? (
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground">{item.count}</span>
                ) : undefined}
              />
            ))}
          </SideNavList>
          <SideNavFooter className="space-y-1 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('projectMeta.overview.schema')}</span>
              <span className="font-mono text-foreground">v{meta.schemaVersion}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('projectMeta.overview.scenes')}</span>
              <span className="font-mono tabular-nums text-foreground">{sceneCount}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('projectMeta.annotations.objects')}</span>
              <span className="font-mono tabular-nums text-foreground">{annotations.length}</span>
            </div>
          </SideNavFooter>
        </SideNav>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/20">
          <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
            <div className="mb-5 flex items-center justify-between gap-4">
              <h3 className="text-sm font-bold text-foreground">{activeNav.label}</h3>
              {activeNav.count !== undefined && (
                <span className="rounded-full bg-background px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground ring-1 ring-border">
                  {activeNav.count}
                </span>
              )}
            </div>

            {renderTabContent()}
          </div>
        </main>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-background p-4">
        <div className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          {savedTimeLabel
            ? `${t('projectMeta.overview.lastSaved')}: ${savedTimeLabel}`
            : (projectMetaPath ? '' : t('projectMeta.overview.unsaved'))}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <Button onClick={handleExportJSON} variant="outline" size="sm">
            {t('projectMeta.bottom.downloadJson')}
          </Button>
          <Button onClick={() => setActiveModule('preload')} variant="outline" size="sm">
            {t('common.edit')}
          </Button>
          <Button
            type="button"
            size="sm"
            className="font-semibold text-white"
            onClick={() => (onClose ? onClose() : setActiveModule('workspace'))}
          >
            {t('common.confirm')}
          </Button>
        </div>
      </footer>
    </div>
  );
}
