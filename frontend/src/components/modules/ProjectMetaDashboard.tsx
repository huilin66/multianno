import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import {
  Boxes,
  Database,
  FolderOpen,
  Images,
  Layers,
  Tags,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { Button } from '../ui/button';
import type { ProjectMetaContract } from '../../config/contract';
import { generateProjectMetaConfig } from '../../lib/projectUtils';
import { useStore } from '../../store/useStore';

interface ProjectMetaDashboardProps {
  onClose?: () => void;
}

type MetaLabel = ProjectMetaContract['labels'][number];
type MetaView = ProjectMetaContract['views'][number];

const DEFAULT_CROP = { t: 0, r: 100, b: 100, l: 0 };

const normalizeMetaPath = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase();

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="min-w-[64px]">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-base font-semibold leading-5 text-foreground">{value}</div>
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
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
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
  return <span className="text-muted-foreground">—</span>;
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

function ViewSettingsSummary({ view, t }: { view: MetaView; t: (key: string) => string }) {
  const settings = view.settings || {};
  const parts: string[] = [];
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
    ? <span className="text-muted-foreground">{parts.join(' · ')}</span>
    : <DefaultText />;
}

export function ProjectMetaDashboard({ onClose }: ProjectMetaDashboardProps = {}) {
  const { t } = useTranslation();
  const { projectName, folders, views, annotations, taxonomyClasses, taxonomyAttributes, setActiveModule } = useStore();

  if (!folders || folders.length === 0) {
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

  const meta: ProjectMetaContract = generateProjectMetaConfig(useStore.getState());
  const sceneCount = Object.keys(meta.sceneGroups || {}).length;
  const workspaceKey = normalizeMetaPath(meta.workspacePath || '');
  const annotatedScenes = new Set(annotations.map((annotation) => annotation.stem)).size;
  const imagePathById = new Map(meta.images.map((image) => [String(image.id), image.path]));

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
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-xl font-semibold tracking-tight text-foreground" title={meta.projectName}>
                {meta.projectName}
              </h2>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {t('projectMeta.overview.schema')} v{meta.schemaVersion}
              </span>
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
            <table className="w-full min-w-[720px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <Th className="w-[42%]">{t('projectMeta.labels.path')}</Th>
                  <Th>{t('projectMeta.folders.size')}</Th>
                  <Th>{t('projectMeta.folders.bands')}</Th>
                  <Th>{t('projectMeta.folders.type')}</Th>
                  <Th>{t('projectMeta.folders.loaded')}</Th>
                  <Th>{t('projectMeta.folders.skipped')}</Th>
                </tr>
              </thead>
              <tbody>
                {meta.images.map((image) => (
                  <tr key={image.id} className="border-b border-border/60 last:border-0">
                    <Td className="max-w-0 truncate font-mono" title={image.path}>{image.path}</Td>
                    <Td className="whitespace-nowrap font-mono">{image.imageMeta?.width ?? '—'} × {image.imageMeta?.height ?? '—'}</Td>
                    <Td className="font-mono">{image.imageMeta?.bands ?? '—'}</Td>
                    <Td className="font-mono">{image.imageMeta?.dataType ?? '—'}</Td>
                    <Td className="font-mono text-emerald-600 dark:text-emerald-400">{image.filesInSceneGroups ?? 0}</Td>
                    <Td className={`font-mono ${(image.filesSkipped ?? 0) > 0 ? 'text-destructive' : 'text-muted-foreground'}`}>{image.filesSkipped ?? 0}</Td>
                  </tr>
                ))}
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
                    <Td className="max-w-0 font-mono" title={label.path}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate">{label.path}</span>
                        {normalizeMetaPath(label.path) === workspaceKey && (
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-sans text-[9px] font-semibold text-primary">
                            {t('dataPreload.workspace.mainWorkspace')}
                          </span>
                        )}
                      </span>
                    </Td>
                    <Td className="font-mono">{label.format || '—'}</Td>
                    <Td className={label.readOnly ? 'text-muted-foreground' : 'text-primary'}>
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
            <table className="w-full min-w-[860px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <Th>{t('projectMeta.views.view')}</Th>
                  <Th className="w-[30%]">{t('projectMeta.views.image')}</Th>
                  <Th>{t('projectMeta.views.bands')}</Th>
                  <Th>{t('projectMeta.views.renderMode')}</Th>
                  <Th>{t('projectMeta.views.crop')}</Th>
                  <Th>{t('projectMeta.views.transform')}</Th>
                  <Th className="w-[22%]">{t('projectMeta.views.settings')}</Th>
                </tr>
              </thead>
              <tbody>
                {meta.views.map((view) => {
                  const crop = formatCrop(view.crop);
                  const transform = formatTransform(view.transform);
                  const imagePath = imagePathById.get(String(view.imageId));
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
                      <Td className="whitespace-nowrap font-mono">{view.bands.join(', ')}</Td>
                      <Td className="font-mono">{view.renderMode || 'gray'}</Td>
                      <Td className="whitespace-nowrap font-mono text-muted-foreground">{crop || <DefaultText />}</Td>
                      <Td className="whitespace-nowrap font-mono text-muted-foreground">{transform || <DefaultText />}</Td>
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
                <Td className="font-mono font-semibold">{annotations.length}</Td>
                <Td className="font-mono font-semibold">{annotatedScenes} / {sceneCount}</Td>
                <Td className="font-mono font-semibold">{taxonomyClasses.length}</Td>
                <Td className="font-mono font-semibold">{taxonomyAttributes.length}</Td>
              </tr>
            </tbody>
          </table>
        </SectionCard>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-border bg-background px-4 py-3">
        <div className="flex flex-wrap justify-end gap-2">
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
