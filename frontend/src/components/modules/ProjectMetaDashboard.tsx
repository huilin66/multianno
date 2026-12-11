import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Boxes,
  Check,
  Copy,
  Database,
  FolderOpen,
  Images,
  Layers,
  Tags,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { Button } from '../ui/button';
import { statusText } from '../layout/statusStyles';
import type { ProjectImageEntry, ProjectMetaContract } from '../../config/contract';
import { generateProjectMetaConfig } from '../../lib/projectUtils';
import { useStore } from '../../store/useStore';
import { toast } from '../../store/useToastStore';

interface ProjectMetaDashboardProps {
  onClose?: () => void;
}

type MetaLabel = ProjectMetaContract['labels'][number];
type MetaView = ProjectMetaContract['views'][number];

const DEFAULT_CROP = { t: 0, r: 100, b: 100, l: 0 };

const normalizeMetaPath = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase();

const getPathBasename = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="min-w-[64px]">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-base font-semibold leading-5 tabular-nums text-foreground">{value}</div>
    </div>
  );
}

function SectionCard({
  icon: Icon,
  title,
  count,
  children,
}: {
  icon: LucideIcon;
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-background">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <h3 className="truncate text-xs font-bold text-foreground">{title}</h3>
        </div>
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
          {count}
        </span>
      </header>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

function Th({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <th className={`whitespace-nowrap px-4 py-2 text-left text-[9px] font-semibold uppercase tracking-wider text-muted-foreground ${className}`}>
      {children}
    </th>
  );
}

function Td({ children, className = '', title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <td className={`px-4 py-2.5 text-[11px] text-foreground ${className}`} title={title}>
      {children}
    </td>
  );
}

function DefaultText() {
  return <span className={statusText.muted}>—</span>;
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
    <span className={`group/copy inline-flex min-w-0 max-w-full items-center gap-1.5 ${className}`}>
      <span className="min-w-0 truncate font-mono" title={path}>{path}</span>
      <button
        type="button"
        onClick={() => void handleCopy()}
        title={copyLabel}
        aria-label={copyLabel}
        className="shrink-0 rounded p-0.5 text-muted-foreground/50 opacity-70 transition-colors hover:bg-muted hover:text-foreground group-hover/copy:opacity-100"
      >
        {copied ? <Check className="size-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-3" />}
      </button>
    </span>
  );
}

function formatCrop(crop: MetaView['crop'] | undefined) {
  const value = crop || DEFAULT_CROP;
  const isDefault = value.t === 0 && value.r === 100 && value.b === 100 && value.l === 0;
  return isDefault ? null : `${value.t}%, ${value.r}%, ${value.b}%, ${value.l}%`;
}

function formatTransform(transform: MetaView['transform'] | undefined) {
  if (!transform) return null;
  const isDefault = transform.scaleX === 1 && transform.scaleY === 1 && transform.offsetX === 0 && transform.offsetY === 0;
  return isDefault ? null : `${transform.scaleX.toFixed(3)}, ${transform.scaleY.toFixed(3)} · ${transform.offsetX}px, ${transform.offsetY}px`;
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

function ViewSettingsSummary({ view, t }: { view: MetaView; t: (key: string) => string }) {
  const settings = view.settings || {};
  const parts: string[] = [];
  if (settings.rawChannel && settings.rawChannel !== 'ALL') parts.push(`RAW: ${settings.rawChannel}`);
  if (settings.displayBit) parts.push(`${settings.displayBit}-bit`);
  if (settings.wbEnabled) parts.push(t('projectMeta.views.wb'));
  if ((settings.exposureGain ?? 1) !== 1) parts.push(`${t('projectMeta.views.exposure')}: ${settings.exposureGain}`);
  if (settings.binarize?.enabled) parts.push(`${t('projectMeta.views.binarize')}: ${settings.binarize.threshold}`);
  if (settings.enhancementMode === 'he') parts.push(t('projectMeta.views.globalHE'));
  if (settings.enhancementMode === 'clahe') parts.push(t('projectMeta.views.autoCLAHE'));
  if ((settings.minMax?.[0] ?? 0) !== 0 || (settings.minMax?.[1] ?? 100) !== 100) {
    parts.push(`${t('projectMeta.views.stretch')}: ${settings.minMax?.[0] ?? 0}%–${settings.minMax?.[1] ?? 100}%`);
  }
  if ((settings.gamma ?? 1) !== 1) parts.push(`Gamma: ${settings.gamma?.toFixed(1)}`);
  if (settings.spatialFilter === 'sharpen') parts.push(t('projectMeta.views.sharpen'));
  if (settings.invert) parts.push(t('projectMeta.views.invert'));
  if (view.bands.length >= 3 && (settings.brightness !== undefined || settings.contrast !== undefined || settings.saturation !== undefined)) {
    parts.push(`B: ${settings.brightness ?? 1} C: ${settings.contrast ?? 1} S: ${settings.saturation ?? 1}`);
  }
  return parts.length > 0
    ? <span className={statusText.muted}>{parts.join(' · ')}</span>
    : <DefaultText />;
}

export function ProjectMetaDashboard({ onClose }: ProjectMetaDashboardProps = {}) {
  const { t } = useTranslation();
  const projectName = useStore((s) => s.projectName);
  const projectMetaPath = useStore((s) => s.projectMetaPath);
  const workspacePath = useStore((s) => s.workspacePath);
  const labelFolders = useStore((s) => s.labelFolders);
  const folders = useStore((s) => s.folders);
  const views = useStore((s) => s.views);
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
  const workspaceKey = normalizeMetaPath(meta.workspacePath || '');
  const annotatedScenes = new Set(annotations.map((annotation) => annotation.stem)).size;
  const imagePathById = new Map<string, string>(meta.images.map((image) => [String(image.id), image.path]));
  const labelById = new Map<string, MetaLabel>(meta.labels.map((label) => [String(label.id), label]));
  const savedTimeLabel = formatSavedTime(metaLastSavedTime);

  type MetaTaxonomyClass = NonNullable<ProjectMetaContract['taxonomyClasses']>[number];
  const classById = new Map<string, MetaTaxonomyClass>((meta.taxonomyClasses || []).map((cls) => [cls.id, cls]));
  const orderedClasses = (meta.classOrder || [])
    .map((id) => classById.get(id))
    .filter((cls): cls is NonNullable<typeof cls> => Boolean(cls));

  const copyLabel = t('projectMeta.overview.copyPath');
  const copiedMessage = t('projectMeta.overview.copied');

  const handleExportJSON = () => {
    const blob = new Blob([JSON.stringify(generateProjectMetaConfig(useStore.getState()), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${projectName || meta.projectName}_meta.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-xl font-semibold tracking-tight text-foreground" title={meta.projectName}>
                {meta.projectName}
              </h2>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {t('projectMeta.overview.schema')} v{meta.schemaVersion}
              </span>
            </div>
            <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className="shrink-0 font-medium">{t('projectMeta.overview.metaFile')}:</span>
              {projectMetaPath ? (
                <CopyablePath
                  path={projectMetaPath}
                  copyLabel={copyLabel}
                  copiedMessage={copiedMessage}
                  className="max-w-[560px] text-foreground/80"
                />
              ) : (
                <span>{t('projectMeta.overview.unsaved')}</span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-start gap-5">
            <Stat label={t('projectMeta.overview.images')} value={meta.images.length} />
            <Stat label={t('projectMeta.overview.labels')} value={meta.labels.length} />
            <Stat label={t('projectMeta.overview.views')} value={meta.views.length} />
            <Stat label={t('projectMeta.overview.scenes')} value={sceneCount} />
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 custom-scrollbar">
        <SectionCard icon={Images} title={t('projectMeta.folders.title')} count={meta.images.length}>
          {meta.images.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">{t('projectMeta.folders.noFolders')}</div>
          ) : (
            <table className="w-full min-w-[780px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <Th className="w-[36%]">{t('projectMeta.labels.path')}</Th>
                  <Th>{t('projectMeta.folders.suffixExt')}</Th>
                  <Th>{t('projectMeta.folders.size')}</Th>
                  <Th>{t('projectMeta.folders.bands')}</Th>
                  <Th>{t('projectMeta.folders.type')}</Th>
                  <Th>{t('projectMeta.folders.loaded')}</Th>
                  <Th>{t('projectMeta.folders.skipped')}</Th>
                </tr>
              </thead>
              <tbody>
                {meta.images.map((image) => {
                  const suffixExt = [image.suffix, image.extension].filter(Boolean).join(' · ');
                  const rawSummary = formatRawProfile(image.rawProfile);
                  const loadedCount = image.filesInSceneGroups ?? 0;
                  const totalCount = image.filesTotal ?? 0;
                  const skippedCount = image.filesSkipped ?? 0;
                  return (
                    <tr key={image.id} className="border-b border-border/60 last:border-0">
                      <Td className="max-w-0">
                        <CopyablePath path={image.path} copyLabel={copyLabel} copiedMessage={copiedMessage} />
                      </Td>
                      <Td className="whitespace-nowrap font-mono text-muted-foreground">
                        {suffixExt || <DefaultText />}
                      </Td>
                      <Td className="whitespace-nowrap font-mono tabular-nums">
                        {image.imageMeta?.width ?? '—'} × {image.imageMeta?.height ?? '—'}
                      </Td>
                      <Td className="font-mono tabular-nums">{image.imageMeta?.bands ?? '—'}</Td>
                      <Td className="font-mono">
                        <span>{image.imageMeta?.dataType ?? '—'}</span>
                        {rawSummary && (
                          <span className={`ml-1.5 text-[10px] ${statusText.muted}`}>({rawSummary})</span>
                        )}
                      </Td>
                      <Td className={`whitespace-nowrap font-mono tabular-nums ${statusText.success}`}>
                        {totalCount > 0 ? `${loadedCount} / ${totalCount}` : loadedCount}
                      </Td>
                      <Td className={`font-mono tabular-nums ${skippedCount > 0 ? statusText.error : statusText.muted}`}>
                        {skippedCount}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </SectionCard>

        <SectionCard icon={Tags} title={t('projectMeta.labels.title')} count={meta.labels.length}>
          {meta.labels.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">{t('projectMeta.labels.empty')}</div>
          ) : (
            <table className="w-full min-w-[640px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <Th className="w-[64%]">{t('projectMeta.labels.path')}</Th>
                  <Th>{t('projectMeta.labels.format')}</Th>
                  <Th>{t('projectMeta.labels.access')}</Th>
                </tr>
              </thead>
              <tbody>
                {meta.labels.map((label: MetaLabel) => (
                  <tr key={label.id} className="border-b border-border/60 last:border-0">
                    <Td className="max-w-0">
                      <span className="flex min-w-0 items-center gap-2">
                        <CopyablePath path={label.path} copyLabel={copyLabel} copiedMessage={copiedMessage} />
                        {workspaceKey && normalizeMetaPath(label.path) === workspaceKey && (
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-semibold text-primary">
                            {t('dataPreload.workspace.mainWorkspace')}
                          </span>
                        )}
                      </span>
                    </Td>
                    <Td className="font-mono">{label.format || '—'}</Td>
                    <Td className={label.readOnly ? statusText.muted : statusText.info}>
                      {label.readOnly ? t('projectMeta.labels.readOnly') : t('projectMeta.labels.editable')}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>

        <SectionCard icon={Layers} title={t('projectMeta.views.title')} count={meta.views.length}>
          {meta.views.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">{t('projectMeta.views.noViews')}</div>
          ) : (
            <table className="w-full min-w-[940px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <Th>{t('projectMeta.views.view')}</Th>
                  <Th className="w-[24%]">{t('projectMeta.views.image')}</Th>
                  <Th className="w-[16%]">{t('projectMeta.views.labelSource')}</Th>
                  <Th>{t('projectMeta.views.bands')}</Th>
                  <Th>{t('projectMeta.views.renderMode')}</Th>
                  <Th>{t('projectMeta.views.crop')}</Th>
                  <Th>{t('projectMeta.views.transform')}</Th>
                  <Th className="w-[20%]">{t('projectMeta.views.settings')}</Th>
                </tr>
              </thead>
              <tbody>
                {meta.views.map((view) => {
                  const crop = formatCrop(view.crop);
                  const transform = formatTransform(view.transform);
                  const imagePath = imagePathById.get(String(view.imageId));
                  const primaryLabelId = view.editLabelSourceId ?? view.labelSourceIds?.[0] ?? null;
                  const isWorkspaceSource = primaryLabelId === 'workspace';
                  const isNoneSource = primaryLabelId === 'none';
                  const boundLabel = primaryLabelId && !isWorkspaceSource && !isNoneSource
                    ? labelById.get(String(primaryLabelId))
                    : undefined;
                  const boundPath = boundLabel?.path || (isWorkspaceSource ? meta.workspacePath : undefined);
                  const extraSources = Math.max(0, (view.labelSourceIds?.length || 0) - 1);
                  return (
                    <tr key={view.id} className="border-b border-border/60 last:border-0">
                      <Td className="whitespace-nowrap font-medium">
                        <span className="flex items-center gap-1.5">
                          {view.id}
                          {view.isMain
                            ? <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-semibold text-primary">{t('projectMeta.views.baseRef')}</span>
                            : null}
                        </span>
                      </Td>
                      <Td className="max-w-0 truncate font-mono text-muted-foreground" title={imagePath}>{imagePath || `#${view.imageId}`}</Td>
                      <Td className="max-w-0 truncate" title={boundPath}>
                        {isWorkspaceSource ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-mono">
                              {meta.workspacePath ? getPathBasename(meta.workspacePath) : t('dataPreload.workspace.mainWorkspace')}
                            </span>
                            <span className={`shrink-0 text-[10px] ${statusText.info}`}>({t('projectMeta.labels.editable')})</span>
                            {extraSources > 0 && (
                              <span className={`shrink-0 font-mono text-[10px] ${statusText.muted}`}>+{extraSources}</span>
                            )}
                          </span>
                        ) : isNoneSource ? (
                          <span className={statusText.muted}>{t('dataPreload.views.noLabelSource')}</span>
                        ) : boundLabel ? (
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-mono">{boundLabel.name || getPathBasename(boundLabel.path)}</span>
                            <span className={`shrink-0 text-[10px] ${view.editLabelSourceId && !boundLabel.readOnly ? statusText.info : statusText.muted}`}>
                              ({view.editLabelSourceId && !boundLabel.readOnly
                                ? t('projectMeta.labels.editable')
                                : t('projectMeta.labels.readOnly')})
                            </span>
                            {extraSources > 0 && (
                              <span className={`shrink-0 font-mono text-[10px] ${statusText.muted}`}>+{extraSources}</span>
                            )}
                          </span>
                        ) : (
                          <DefaultText />
                        )}
                      </Td>
                      <Td className="whitespace-nowrap font-mono tabular-nums">{view.bands.join(', ')}</Td>
                      <Td className="font-mono">{view.renderMode || 'gray'}</Td>
                      <Td className="whitespace-nowrap font-mono tabular-nums text-muted-foreground">{crop || <DefaultText />}</Td>
                      <Td className="whitespace-nowrap font-mono tabular-nums text-muted-foreground">{transform || <DefaultText />}</Td>
                      <Td><ViewSettingsSummary view={view} t={t} /></Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </SectionCard>

        <SectionCard icon={Boxes} title={t('projectMeta.annotations.title')} count={annotations.length}>
          <table className="w-full min-w-[520px] border-collapse">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <Th>{t('projectMeta.annotations.objects')}</Th>
                <Th>{t('projectMeta.annotations.scenes')}</Th>
                <Th>{t('projectMeta.annotations.classes')}</Th>
                <Th>{t('projectMeta.annotations.attributes')}</Th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <Td className="font-mono font-semibold tabular-nums">{annotations.length}</Td>
                <Td className="font-mono font-semibold tabular-nums">{annotatedScenes} / {sceneCount}</Td>
                <Td className="font-mono font-semibold tabular-nums">{taxonomyClasses.length}</Td>
                <Td className="font-mono font-semibold tabular-nums">{taxonomyAttributes.length}</Td>
              </tr>
            </tbody>
          </table>
          {(orderedClasses.length > 0 || taxonomyAttributes.length > 0) && (
            <div className="space-y-2.5 border-t border-border px-4 py-3">
              {orderedClasses.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t('projectMeta.annotations.classes')}:
                  </span>
                  {orderedClasses.map((cls) => (
                    <span
                      key={cls.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-0.5 text-[11px] text-foreground"
                    >
                      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: cls.color }} />
                      <span>{cls.name}</span>
                    </span>
                  ))}
                </div>
              )}
              {taxonomyAttributes.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t('projectMeta.annotations.attributes')}:
                  </span>
                  {taxonomyAttributes.map((attr) => (
                    <span
                      key={attr.id}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/30 px-2 py-0.5 text-[11px] text-foreground"
                    >
                      <span>{attr.name}</span>
                      <span className="font-mono text-[10px] text-muted-foreground">({attr.type})</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </SectionCard>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {savedTimeLabel && (
            <span className="shrink-0 font-mono tabular-nums">
              {t('projectMeta.overview.lastSaved')}: {savedTimeLabel}
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button onClick={handleExportJSON} variant="outline" size="sm">
            {t('projectMeta.bottom.downloadJson')}
          </Button>
          <Button onClick={() => setActiveModule('preload')} variant="outline" size="sm">
            {t('common.edit')}
          </Button>
          <Button type="button" size="sm" onClick={() => (onClose ? onClose() : setActiveModule('workspace'))}>
            {t('common.confirm')}
          </Button>
        </div>
      </footer>
    </div>
  );
}
