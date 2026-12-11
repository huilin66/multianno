import './i18n';
import { useTranslation } from 'react-i18next';
import React, { useState, useEffect, useRef } from 'react';
import { useStore } from './store/useStore';
import {
  LoadProject,
  DataPreload,
  ViewExtentCheck,
  SyncAnnotation,
  ProjectMetaDashboard,
  TaxonomyDashboard,
  SceneGroupManager,
  DataExport,
  DataImport,
  OtherAnnotation,
  AnnotationComparison
} from './components/Modules';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Menu, Settings, Airplay, CloudLightning, Tag, Download, FolderDown, FolderCog, Folders, Database, FolderPlus, Upload, Sun, Moon, Tags, RefreshCw, Wrench, Loader2, Route, Layers, Save, Clock, ArrowRight, Target, GitCompare } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover';
import { Label } from './components/ui/label';
import { Switch } from './components/ui/switch';
import { Checkbox } from './components/ui/checkbox';
import { analyzeWorkspaceFolders, repairData } from './api/client';
import { useAnnotationAutoSave } from './hooks/useAnnotationAutoSave';
import { ShortcutSettingsModal } from './components/modals/settings/ShortcutSettingsModal';
import { AISettingsModal } from './components/modals/settings/AISettingsModal';
import { useMetaAutoSave } from './hooks/useMetaAutoSave';
import { LocalVisualization } from './components/modules/LocalVisualization';
import { GlobalConfirmDialog } from './components/modals/GlobalConfirmDialog';
import { ViewLayoutSettingsModal } from './components/modals/settings/ViewLayoutSettingsModal';
import { DrawingObjectEditorSettingsModal } from './components/modals/settings/DrawingObjectEditorSettingsModal';
import { ToastContainer } from './components/ui/toast';
import { useBackendHealth } from './hooks/useBackendHealth';
import { loadAllProjectAnnotations, loadProjectAnnotationsForStems } from './lib/annotationUtils';
import { writeAllAnnotations } from './lib/annotationSaveService';
import { hasAnnotationAttributeContent } from './lib/annotationAttributeUtils';
import { showDialog } from './store/useDialogStore';
import { toast } from './store/useToastStore';
import { OperationProgress } from './components/ui/OperationProgress';
import { uniqueLabelFolderPaths } from './hooks/useLabelFolderIndex';

const getDisplayLocale = (language: string) => language.startsWith('zh') ? 'zh-CN' : 'en-US';

function SettingsSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <div className="flex items-center gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
        <span className="shrink-0">{title}</span>
        <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
      </div>
      <div className="space-y-1">{children}</div>
    </section>
  );
}

const parseSavedTimestamp = (timestamp: string) => {
  const date = new Date(timestamp);
  if (!Number.isNaN(date.getTime()) && /\d{4}[-/]\d{1,2}[-/]\d{1,2}|T/.test(timestamp)) {
    return date;
  }

  // Older cached states stored only HH:mm:ss. The original date cannot be
  // recovered, so keep the saved time and attach today's date for display.
  const timeMatch = timestamp.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!timeMatch) return null;

  const legacyDate = new Date();
  legacyDate.setHours(
    Number(timeMatch[1]),
    Number(timeMatch[2]),
    Number(timeMatch[3] || 0),
    0,
  );
  return legacyDate;
};

const formatSavedTimestamp = (
  timestamp: string | null,
  language: string,
  includeDate = false,
) => {
  if (!timestamp) return '';

  const date = parseSavedTimestamp(timestamp);
  if (!date) return timestamp;

  const locale = getDisplayLocale(language);
  const timeText = date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  if (!includeDate) return timeText;

  const dateText = date.toLocaleDateString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return `${timeText} ${dateText}`;
};

type DataRepairType = 'stem' | 'json_file' | 'image_size' | 'annotation_id';

const DATA_REPAIR_OPTIONS: Array<{ type: DataRepairType; labelKey: string; descriptionKey: string }> = [
  {
    type: 'stem',
    labelKey: 'headerSetting.repairStem',
    descriptionKey: 'headerSetting.repairStemHint',
  },
  {
    type: 'json_file',
    labelKey: 'headerSetting.repairJsonFile',
    descriptionKey: 'headerSetting.repairJsonFileHint',
  },
  {
    type: 'image_size',
    labelKey: 'headerSetting.repairImageSize',
    descriptionKey: 'headerSetting.repairImageSizeHint',
  },
  {
    type: 'annotation_id',
    labelKey: 'headerSetting.repairAnnotationId',
    descriptionKey: 'headerSetting.repairAnnotationIdHint',
  },
];

interface DataUpdateSettingsProps {
  folders: any[];
  views: any[];
  sceneGroups: Record<string, Record<string, string>>;
  stems: string[];
  workspacePath?: string | null;
  labelFolders?: string[];
}

interface RepairScanDetail {
  scanned?: number;
  fixed?: number;
  affected_images?: number;
  affected_annotations?: number;
  fixed_files?: string[];
}

type RepairScanDetails = Partial<Record<DataRepairType, RepairScanDetail>>;

interface RepairSummary {
  scanned: number;
  fixed: number;
  affectedImages: number;
  affectedAnnotations: number;
}

function DataUpdateSettings({
  folders,
  views,
  sceneGroups,
  stems,
  workspacePath,
  labelFolders = [],
}: DataUpdateSettingsProps) {
  const { t } = useTranslation();
  const [selectedTypes, setSelectedTypes] = useState<DataRepairType[]>([
    'stem',
    'json_file',
    'image_size',
    'annotation_id',
  ]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isScanningRepairs, setIsScanningRepairs] = useState(false);
  const [isRepairing, setIsRepairing] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [repairPreview, setRepairPreview] = useState<RepairScanDetails | null>(null);
  const [repairResult, setRepairResult] = useState<RepairSummary | null>(null);
  const [updateResult, setUpdateResult] = useState<{
    addedScenes: number;
    scannedScenes: number;
    loadedObjects: number;
  } | null>(null);
  const [operationProgress, setOperationProgress] = useState({ current: 0, total: 0 });
  const [operationStage, setOperationStage] = useState({ index: 1, count: 1 });

  const imageFolders = (folders || []).filter((folder: any) => String(folder.path || '').trim());
  const mainFolder = (folders || []).find(
    (folder: any) => folder.id === (views || []).find((view: any) => view.isMain)?.folderId,
  ) || folders?.[0];
  const saveDirs = uniqueLabelFolderPaths([
    ...labelFolders,
    ...(workspacePath ? [workspacePath] : []),
  ]);
  const repairDirs = saveDirs.length > 0
    ? saveDirs
    : imageFolders.map((folder: any) => folder.path).filter(Boolean);
  const mainAnnotationDirectory = workspacePath || mainFolder?.path || '';
  const hasProject = stems.length > 0 && repairDirs.length > 0;

  const summarizeRepairResult = (result: any): RepairSummary => {
    const details = (result?.details || {}) as RepairScanDetails;
    const selectedDetails = selectedTypes.map((type) => details[type]).filter(Boolean) as RepairScanDetail[];
    const sum = (selector: (detail: RepairScanDetail) => number) =>
      selectedDetails.reduce((total, detail) => total + selector(detail), 0);

    return {
      scanned: Number(result?.total_scanned ?? sum((detail) => Number(detail.scanned || 0))),
      fixed: Number(result?.total_fixed ?? sum((detail) => Number(detail.fixed || 0))),
      affectedImages: Number(
        result?.total_affected_images
          ?? sum((detail) => Number(detail.affected_images ?? detail.fixed ?? 0)),
      ),
      affectedAnnotations: Number(
        result?.total_affected_annotations
          ?? sum((detail) => Number(detail.affected_annotations || 0)),
      ),
    };
  };

  const getMainImagePaths = () => {
    if (!mainFolder?.path) return {};

    const extension = mainFolder.extension
      ? (String(mainFolder.extension).startsWith('.')
        ? String(mainFolder.extension)
        : `.${mainFolder.extension}`)
      : '';
    const basePath = String(mainFolder.path).replace(/[\\/]+$/, '');

    return Object.fromEntries(stems.map((stem) => {
      const imageName = sceneGroups?.[stem]?.[mainFolder.path]
        || `${stem}${mainFolder.suffix || ''}${extension}`;
      return [stem, `${basePath}/${imageName}`];
    }));
  };

  const handleUpdateData = async () => {
    if (isUpdating || isRepairing || isScanningRepairs) return;
    if (imageFolders.length === 0) {
      toast.warning(t('headerSetting.dataUpdateNoFolders'));
      return;
    }

    setIsUpdating(true);
    setOperationStage({ index: 1, count: 2 });
    setOperationProgress({ current: 0, total: 0 });
    setUpdateResult(null);
    try {
      const result = await analyzeWorkspaceFolders(imageFolders.map((folder: any) => ({
        path: folder.path,
        suffix: folder.suffix || '',
        rawProfile: folder.rawProfile,
      })));
      const scannedStems = Array.isArray(result?.commonStems) ? result.commonStems : [];
      setOperationProgress({ current: 1, total: 1 });

      if (scannedStems.length === 0) {
        toast.warning(t('headerSetting.dataUpdateNoScenes'));
        return;
      }

      const currentState = useStore.getState();
      const previousStems = new Set(currentState.stems);
      const addedStems = scannedStems.filter((stem: string) => !previousStems.has(stem));

      result.data?.forEach((meta: any) => {
        const existingFolder = useStore.getState().folders.find(
          (folder: any) => folder.path === meta.folderPath,
        );
        if (!existingFolder) return;

        useStore.getState().updateFolder(existingFolder.id, {
          metadata: {
            ...existingFolder.metadata,
            width: meta.width || existingFolder.metadata?.width || 0,
            height: meta.height || existingFolder.metadata?.height || 0,
            bands: meta.bands || existingFolder.metadata?.bands || 0,
            fileType: meta.dtype || existingFolder.metadata?.fileType || '',
            dataType: meta.dtype || existingFolder.metadata?.dataType || '',
            sceneGroupsLoaded: meta.group_success || 0,
            sceneGroupsSkipped: meta.group_fail || 0,
          },
        });
      });

      const scannedStemSet = new Set(scannedStems);
      useStore.getState().setSceneGroups(result.sceneGroups || {});
      useStore.getState().setStems(scannedStems);
      const sortedScannedStems = useStore.getState().stems;
      useStore.getState().setCurrentStem(
        currentState.currentStem && scannedStemSet.has(currentState.currentStem)
          ? currentState.currentStem
          : sortedScannedStems[0],
      );

      let loadedObjects = 0;
      setOperationStage({ index: 2, count: 2 });
      if (addedStems.length > 0) {
        const annotationDirectory = mainAnnotationDirectory;
        if (annotationDirectory) {
          setOperationProgress({ current: 0, total: addedStems.length });
          const loaded = await loadProjectAnnotationsForStems(
            addedStems,
            annotationDirectory,
            (current, total) => setOperationProgress({ current, total }),
          );
          loadedObjects = loaded.annotationCount;
        } else {
          setOperationProgress({ current: 1, total: 1 });
        }
      } else {
        setOperationProgress({ current: 1, total: 1 });
      }

      useStore.getState().setStatsCacheValid(false);
      const summary = {
        addedScenes: addedStems.length,
        scannedScenes: scannedStems.length,
        loadedObjects,
      };
      setUpdateResult(summary);
      toast.success(t('headerSetting.dataUpdateSuccess', summary));
    } catch (error: any) {
      toast.error(t('headerSetting.dataUpdateError', {
        message: error?.message || String(error),
      }));
    } finally {
      setIsUpdating(false);
    }
  };

  const handleScanRepairs = async () => {
    if (isScanningRepairs || isRepairing || isUpdating) return;
    if (!hasProject) {
      toast.warning(t('headerSetting.dataRepairNoProject'));
      return;
    }
    if (selectedTypes.length === 0) {
      toast.warning(t('headerSetting.dataRepairNoSelection'));
      return;
    }

    setIsScanningRepairs(true);
    setOperationStage({ index: 1, count: 1 });
    setOperationProgress({ current: 0, total: 0 });
    setRepairPreview(null);
    setRepairResult(null);
    try {
      const result = await repairData(
        repairDirs,
        stems,
        selectedTypes,
        getMainImagePaths(),
        mainFolder?.rawProfile,
        true,
      );
      setOperationProgress({ current: 1, total: 1 });
      setRepairPreview((result?.details || {}) as RepairScanDetails);
    } catch (error: any) {
      toast.error(t('headerSetting.dataRepairScanError', {
        message: error?.message || String(error),
      }));
    } finally {
      setIsScanningRepairs(false);
    }
  };

  const handleApplyRepairs = async () => {
    if (isRepairing || isScanningRepairs || isUpdating || !repairPreview) return;

    const previewSummary = summarizeRepairResult({ details: repairPreview });
    if (previewSummary.fixed <= 0) {
      toast.info(t('headerSetting.dataUpdateNoChanges'));
      return;
    }

    const confirmed = await showDialog({
      type: 'warning',
      title: t('headerSetting.dataRepairConfirmTitle'),
      description: t('headerSetting.dataRepairConfirmDescription', {
        images: previewSummary.affectedImages,
        annotations: previewSummary.affectedAnnotations,
      }),
      confirmText: t('headerSetting.dataRepairConfirm'),
      cancelText: t('common.cancel'),
    });
    if (!confirmed) return;

    setIsRepairing(true);
    setOperationStage({ index: 1, count: 1 });
    setOperationProgress({ current: 0, total: 0 });
    setRepairResult(null);
    try {
      const result = await repairData(
        repairDirs,
        stems,
        selectedTypes,
        getMainImagePaths(),
        mainFolder?.rawProfile,
      );
      setOperationProgress({ current: 1, total: 1 });
      const summary = summarizeRepairResult(result);
      setRepairResult(summary);
      setRepairPreview((result?.details || repairPreview) as RepairScanDetails);
      toast.success(t('headerSetting.dataRepairSuccess', {
        scanned: summary.scanned,
        fixed: summary.fixed,
      }));
    } catch (error: any) {
      toast.error(t('headerSetting.dataRepairError', {
        message: error?.message || String(error),
      }));
    } finally {
      setIsRepairing(false);
    }
  };

  const toggleRepairType = (type: DataRepairType, checked: boolean) => {
    setRepairPreview(null);
    setRepairResult(null);
    setSelectedTypes((current) => checked
      ? Array.from(new Set([...current, type]))
      : current.filter((item) => item !== type));
  };

  const previewSummary = repairPreview ? summarizeRepairResult({ details: repairPreview }) : null;
  const isBusy = isUpdating || isScanningRepairs || isRepairing;

  return (
    <>
      <button
        type="button"
        onClick={() => setIsModalOpen(true)}
        className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
      >
        <Label className="cursor-pointer text-xs">
          {t('headerSetting.dataUpdateTitle')}
        </Label>
        <ArrowRight className="h-4 w-4 shrink-0" />
      </button>

      <Dialog
        open={isModalOpen}
        onOpenChange={(open) => {
          if (!isBusy) setIsModalOpen(open);
        }}
      >
        <DialogContent className="flex max-h-[min(88vh,760px)] w-[calc(100vw-2rem)] max-w-2xl flex-col overflow-hidden border-neutral-200 gap-0 p-0 dark:border-neutral-800 sm:max-w-2xl">
          <DialogHeader className="shrink-0 border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Wrench className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-base">{t('headerSetting.dataUpdateTitle')}</DialogTitle>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('headerSetting.dataUpdateModalHint')}
                </p>
              </div>
            </div>
          </DialogHeader>

          <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
            <div className="space-y-4 p-4 sm:p-5">
            <section className="rounded-xl border border-border bg-muted/20 p-4">
              <div className="mb-2 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-foreground">
                    {t('headerSetting.dataUpdateScan')}
                  </h3>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                    {t('headerSetting.dataUpdateScanHint')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleUpdateData}
                  disabled={isBusy || imageFolders.length === 0}
                >
                  {isUpdating ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                  {isUpdating ? t('headerSetting.dataUpdateScanning') : t('headerSetting.dataUpdateScan')}
                </Button>
              </div>
              {updateResult && (
                  <p className="text-[10px] leading-4 text-muted-foreground">
                  {t('headerSetting.dataUpdateResult', updateResult)}
                </p>
              )}
            </section>

            <section className="rounded-xl border border-border bg-background p-4">
              <div className="mb-2 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-foreground">
                    {t('headerSetting.dataRepairRun')}
                  </h3>
                  <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                    {t('headerSetting.dataRepairSelectionHint')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleScanRepairs}
                  disabled={isBusy || !hasProject || selectedTypes.length === 0}
                >
                  {isScanningRepairs ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                  {isScanningRepairs ? t('headerSetting.dataRepairScanning') : t('headerSetting.dataRepairScan')}
                </Button>
              </div>

              <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-4">
                {DATA_REPAIR_OPTIONS.map((option) => {
                  const checked = selectedTypes.includes(option.type);
                  return (
                    <label
                      key={option.type}
                      htmlFor={`data-update-repair-${option.type}`}
                      title={t(option.descriptionKey)}
                      className="flex cursor-pointer items-start gap-2 rounded-lg border border-border/70 bg-background/70 px-3 py-2 transition-colors hover:border-primary/30 hover:bg-primary/[0.02]"
                    >
                      <Checkbox
                        id={`data-update-repair-${option.type}`}
                        checked={checked}
                        disabled={isBusy}
                        onCheckedChange={(value) => toggleRepairType(option.type, value === true)}
                        className="mt-0.5 scale-90"
                      />
                      <span className="min-w-0 text-[11px] leading-4 text-neutral-700 dark:text-neutral-300">
                        {t(option.labelKey)}
                      </span>
                    </label>
                  );
                })}
              </div>

              {(isScanningRepairs || isRepairing || isUpdating) && (
                <div className="mt-3 space-y-1.5">
                  <OperationProgress
                    stageIndex={operationStage.index}
                    stageCount={operationStage.count}
                    stageName={isUpdating
                      ? t(operationStage.index === 2
                        ? 'headerSetting.dataUpdateLoadingAnnotations'
                        : 'headerSetting.dataUpdateScanning')
                      : isScanningRepairs
                        ? t('headerSetting.dataRepairScanning')
                        : t('headerSetting.dataRepairRunning')}
                    current={operationProgress.current}
                    total={operationProgress.total}
                    stageLabel={t('common.stage')}
                  />
                </div>
              )}

              {repairPreview && (
                <div className="mt-3 rounded-lg border border-border bg-background/70 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h4 className="text-[11px] font-semibold text-foreground">
                      {t('headerSetting.dataRepairScanResult')}
                    </h4>
                    {previewSummary && (
                      <span className="text-[10px] text-muted-foreground">
                        {t('headerSetting.dataRepairScanTotals', {
                          images: previewSummary.affectedImages,
                          annotations: previewSummary.affectedAnnotations,
                        })}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    {DATA_REPAIR_OPTIONS.filter((option) => selectedTypes.includes(option.type)).map((option) => {
                      const detail = repairPreview[option.type] || {};
                      const affectedImages = Number(detail.affected_images ?? detail.fixed ?? 0);
                      const affectedAnnotations = Number(detail.affected_annotations || 0);
                      return (
                        <div key={option.type} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                          <span className="min-w-0 truncate text-[10px] text-foreground">{t(option.labelKey)}</span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {t('headerSetting.dataRepairCounts', {
                              images: affectedImages,
                              annotations: affectedAnnotations,
                            })}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {previewSummary?.fixed === 0 && (
                    <p className="mt-2 text-[10px] text-emerald-700 dark:text-emerald-400">
                      {t('headerSetting.dataUpdateNoChanges')}
                    </p>
                  )}
                </div>
              )}

              {repairResult && (
                <p className="mt-2 text-[10px] leading-4 text-emerald-700 dark:text-emerald-400">
                  {t('headerSetting.dataRepairResult', repairResult)}
                </p>
              )}
            </section>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border p-4">
            <p className="min-w-0 text-[10px] leading-4 text-muted-foreground">
              {!hasProject ? t('headerSetting.dataRepairNoProject') : t('headerSetting.dataRepairConfirmHint')}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsModalOpen(false)}
                disabled={isBusy}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleApplyRepairs}
                disabled={isBusy || !repairPreview || !previewSummary || previewSummary.fixed <= 0}
                className="text-white"
              >
                {isRepairing ? <Loader2 className="animate-spin" /> : <Wrench />}
                {isRepairing ? t('headerSetting.dataRepairRunning') : t('headerSetting.dataRepairApply')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function App() {
  const { t, i18n } = useTranslation();
  const {
    folders,
    activeModule,
    setActiveModule,
    currentStem,
    projectName,
    theme,
    setTheme,
    language,
    setLanguage,
    editorSettings,
    updateEditorSettings,
    projectMetaPath,
    annotations,
    taxonomyClasses,
    taxonomyAttributes,
    workspacePath,
    stems,
    views,
    sceneGroups,
    resetProject,
    labelFolders,
  } = useStore();

  const taxonomyLabelSource = useStore((s) => s.taxonomyLabelSource);
  const setTaxonomyLabelSource = useStore((s) => s.setTaxonomyLabelSource);

  const taxonomySourceKey = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase();
  const taxonomySourceOptions = (() => {
    const seen = new Set<string>();
    return [workspacePath, ...labelFolders]
      .filter((path): path is string => Boolean(path))
      .filter((path) => {
        const key = taxonomySourceKey(path);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  })();
  const taxonomySourceValue = taxonomyLabelSource
    && taxonomySourceOptions.some((path) => taxonomySourceKey(path) === taxonomySourceKey(taxonomyLabelSource))
    ? taxonomyLabelSource
    : (workspacePath || taxonomySourceOptions[0] || '');
  const annotationLastSavedTime = useStore((s) => s.annotationLastSavedTime);
  const [taxonomyCacheTimestamp, setTaxonomyCacheTimestamp] = useState<string | null>(null);
  const hasAttributeContent = hasAnnotationAttributeContent(annotations, taxonomyAttributes);
  const attributeDisplayEnabled = editorSettings.att_show === true && hasAttributeContent;
  const startupAnnotationReloadKey = useRef<string | null>(null);
  const { annotationSaveStatus, autoSave } = useAnnotationAutoSave();
  const { metaSaveStatus, metaLastSavedTime, isDirty: isMetaDirty } = useMetaAutoSave();

  const metaDisplayTime = formatSavedTimestamp(metaLastSavedTime, i18n.language);
  const metaTooltipTime = formatSavedTimestamp(metaLastSavedTime, i18n.language, true);
  const annotationDisplayTime = formatSavedTimestamp(annotationLastSavedTime, i18n.language);
  const annotationTooltipTime = formatSavedTimestamp(annotationLastSavedTime, i18n.language, true);

  useEffect(() => {
    if (activeModule !== 'taxonomy') setTaxonomyCacheTimestamp(null);
  }, [activeModule]);

  const metaStatusText = metaSaveStatus === 'error'
    ? 'Error'
    : metaSaveStatus === 'saving'
      ? 'Saving...'
      : metaSaveStatus === 'saved'
        ? 'Saved'
        : isMetaDirty
          ? 'Unsaved'
          : metaDisplayTime
            ? `Meta ${metaDisplayTime}`
            : 'Meta';
  const metaCompactText = !isMetaDirty && metaSaveStatus === 'idle' && metaDisplayTime
    ? metaDisplayTime
    : metaStatusText;

  const annotationStatusText = annotationSaveStatus === 'error'
    ? 'Error'
    : annotationSaveStatus === 'saving'
      ? 'Saving...'
      : annotationDisplayTime
        ? `Anno ${annotationDisplayTime}`
        : 'Anno';
  const annotationCompactText = annotationSaveStatus === 'idle' && annotationDisplayTime
    ? annotationDisplayTime
    : annotationStatusText;
  
  useBackendHealth();
  const [viewLayoutModalOpen, setViewLayoutModalOpen] = useState(false);
  const [shortcutModalOpen, setShortcutModalOpen] = useState(false);
  const [drawingObjectEditorModalOpen, setDrawingObjectEditorModalOpen] = useState(false);
  const [aiSettingsModalOpen, setAiSettingsModalOpen] = useState(false);
  const [trackIdWindowOpen, setTrackIdWindowOpen] = useState(false);
  const [trackIdMapOpen, setTrackIdMapOpen] = useState(false);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [isReloadingAll, setIsReloadingAll] = useState(false);
  const [reloadProgress, setReloadProgress] = useState({ current: 0, total: 0 });
  const [isWritingAll, setIsWritingAll] = useState(false);
  const [writeProgress, setWriteProgress] = useState({ current: 0, total: 0 });

  const updateIdDisplaySetting = (setting: 'showGroupId' | 'showTrackId', checked: boolean) => {
    updateEditorSettings({
      [setting]: checked,
      ...(checked
        ? { [setting === 'showGroupId' ? 'showTrackId' : 'showGroupId']: false }
        : {}),
    });
  };

  const handleCreateProject = () => {
    resetProject();
    setIsCreatingProject(true);
    setActiveModule('preload');
  };

  const handleOpenPreload = () => {
    setIsCreatingProject(false);
    setActiveModule('preload');
  };

  const handleClosePreload = () => {
    setIsCreatingProject(false);
    setActiveModule('workspace');
  };

  useEffect(() => {
    if (activeModule !== 'preload') {
      setIsCreatingProject(false);
    }
  }, [activeModule]);

  // A persisted workspace can contain an incomplete annotation cache when a
  // previous import was interrupted. Reconcile that cache once on startup if
  // the project has an attribute taxonomy but the restored annotations have
  // no attribute values. Projects with a valid cached attribute payload are
  // left untouched, so local edits are not replaced on every restart.
  useEffect(() => {
    if (
      activeModule !== 'workspace'
      || !projectMetaPath
      || stems.length === 0
      || taxonomyAttributes.length === 0
      || hasAttributeContent
    ) {
      return;
    }

    const mainFolder = folders.find(
      (folder) => folder.id === views.find((view) => view.isMain)?.folderId,
    ) || folders[0];
    const saveDir = workspacePath || mainFolder?.path || '';
    if (!saveDir) return;

    const reloadKey = `${projectMetaPath}|${saveDir}|${stems.length}`;
    if (startupAnnotationReloadKey.current === reloadKey) return;
    startupAnnotationReloadKey.current = reloadKey;

    void loadAllProjectAnnotations(stems, saveDir, undefined, 10).catch((error) => {
      console.warn('Startup annotation reconciliation failed:', error);
    });
  }, [
    activeModule,
    projectMetaPath,
    folders,
    views,
    workspacePath,
    stems,
    taxonomyAttributes,
    hasAttributeContent,
  ]);

  const handleReloadAll = async () => {
    if (isReloadingAll || isWritingAll) return;

    const state = useStore.getState();
    const mainFolder = state.folders.find(
      (folder) => folder.id === state.views.find((view) => view.isMain)?.folderId,
    ) || state.folders[0];
    const saveDir = state.workspacePath || mainFolder?.path || '';

    if (state.stems.length === 0 || !saveDir) {
      toast.warning(t('headerSetting.reloadAllNoProject'));
      return;
    }

    const hasUnsavedChanges = state.isAnnotationDirty
      || (state.dirtyAnnotationStems?.length ?? 0) > 0;
    const confirmed = await showDialog({
      type: 'warning',
      title: t('headerSetting.reloadAllTitle'),
      description: hasUnsavedChanges
        ? t('headerSetting.reloadAllDirtyDesc')
        : t('headerSetting.reloadAllDesc', { scenes: state.stems.length }),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
    });
    if (!confirmed) return;

    setIsReloadingAll(true);
    setReloadProgress({ current: 0, total: state.stems.length });
    useStore.setState({
      annotations: [],
      hiddenAnnotations: [],
      activeAnnotationId: null,
      selectedAnnotationIds: [],
      isAnnotationDirty: false,
      dirtyAnnotationStems: [],
    });

    try {
      const result = await loadAllProjectAnnotations(
        state.stems,
        saveDir,
        (current, total) => setReloadProgress({ current, total }),
        10,
      );

      if (result) {
        toast.success(t('headerSetting.reloadAllSuccess', {
          scenes: result.loadedSceneCount,
          count: result.annotationCount,
        }));
      }
    } catch (error: any) {
      toast.error(t('headerSetting.reloadAllError', {
        message: error?.message || String(error),
      }));
    } finally {
      setIsReloadingAll(false);
    }
  };

  const handleWriteAll = async () => {
    if (isWritingAll || isReloadingAll) return;

    const state = useStore.getState();
    const mainFolder = state.folders.find(
      (folder) => folder.id === state.views.find((view) => view.isMain)?.folderId,
    ) || state.folders[0];
    const saveDir = state.workspacePath || mainFolder?.path || '';
    const sceneCount = Array.from(new Set([
      ...state.stems,
      ...state.annotations.map((annotation) => annotation.stem),
    ].filter(Boolean))).length;

    if (sceneCount === 0 || !saveDir) {
      toast.warning(t('headerSetting.writeAllNoProject'));
      return;
    }

    const confirmed = await showDialog({
      type: 'warning',
      title: t('headerSetting.writeAllTitle'),
      description: t('headerSetting.writeAllDesc', { scenes: sceneCount }),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
    });
    if (!confirmed) return;

    setIsWritingAll(true);
    setWriteProgress({ current: 0, total: sceneCount });
    try {
      const result = await writeAllAnnotations((current, total) => {
        setWriteProgress({ current, total });
      });
      useStore.getState().setAnnotationLastSavedTime(new Date().toISOString());
      toast.success(t('headerSetting.writeAllSuccess', {
        scenes: result.scenes,
        count: result.objects,
      }));
    } catch (error: any) {
      toast.error(t('headerSetting.writeAllError', {
        message: error?.message || String(error),
      }));
    } finally {
      setIsWritingAll(false);
    }
  };

  useEffect(() => {
    i18n.changeLanguage(language);
  }, [language, i18n]);

  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(theme);
  }, [theme]);

  return (
    <div className="flex flex-col h-screen bg-background text-foreground overflow-hidden">
      <header className="flex items-center justify-between gap-2 px-4 py-2 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shrink-0 h-14">
        {/* Start Menu */}
        <div className="flex flex-1 min-w-0 items-center gap-4">
          <DropdownMenu>
            <DropdownMenuTrigger className="flex items-center justify-center w-9 h-9 rounded-md hover:bg-neutral-200 dark:hover:bg-neutral-800 transition-colors outline-none cursor-pointer shrink-0 text-neutral-700 dark:text-neutral-200">
              <Menu className="w-5 h-5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('menu.projectGroup')}</DropdownMenuLabel>
                <DropdownMenuItem onClick={handleCreateProject}>
                  <FolderPlus className="w-4 h-4 mr-2" /> {t('menu.createProject')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setActiveModule('loadproject')}>
                  <FolderDown className="w-4 h-4 mr-2" /> {t('menu.loadProject')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setActiveModule('meta')}>
                  <Database className="w-4 h-4 mr-2" /> {t('menu.projectMeta')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setActiveModule('scene_group_manager')}>
                  <Layers className="w-4 h-4 mr-2" /> {t('menu.sceneGroupManager')}
                </DropdownMenuItem>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('menu.dataPreparationGroup')}</DropdownMenuLabel>
                <DropdownMenuItem onClick={handleOpenPreload}>
                  <FolderCog className="w-4 h-4 mr-2" /> {t('menu.dataPreload')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setActiveModule('extent')}>
                  <Folders className="w-4 h-4 mr-2" /> {t('menu.viewExtentCheck')}
                </DropdownMenuItem>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('menu.annotationGroup')}</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => {
                  void autoSave().then(
                    () => setActiveModule('taxonomy'),
                    () => setActiveModule('taxonomy'),
                  );
                }}>
                  <Tags className="w-4 h-4 mr-2" /> {t('menu.annotationManager')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTrackIdWindowOpen(true)}>
                  <Route className="w-4 h-4 mr-2" /> {t('menu.trackIdAnnotation')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setActiveModule('pid_audit')}>
                  <Target className="w-4 h-4 mr-2" /> {t('menu.pidAudit')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => {
                  void autoSave().then(
                    () => setActiveModule('annotation_comparison'),
                    () => setActiveModule('annotation_comparison'),
                  );
                }}>
                  <GitCompare className="w-4 h-4 mr-2" /> {t('menu.annotationComparison')}
                </DropdownMenuItem>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('menu.dataExchangeGroup')}</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setActiveModule('exchange_import')}>
                  <Download className="w-4 h-4 mr-2" /> {t('menu.importData')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setActiveModule('exchange_export')}>
                  <Upload className="w-4 h-4 mr-2" /> {t('menu.exportData')}
                </DropdownMenuItem>
              </DropdownMenuGroup>

              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('menu.reviewGroup')}</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setActiveModule('local_visualization')}>
                  <Airplay className="w-4 h-4 mr-2" /> {t('menu.localVisualization')}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Top Navigation Bar：Logo + app name + project name + scene group + 2 save status */}
        <div className="flex flex-[2] min-w-0 items-center justify-center gap-3">
          <div className="flex min-w-0 flex-1 items-center justify-center gap-3 overflow-hidden">
          <div className="w-8 h-8 bg-blue-600 rounded-md flex items-center justify-center text-white font-bold shadow-sm cursor-default" title={t('header.appName')}>
            MA
          </div>
          <h1 className="hidden 2xl:block shrink-0 text-xl font-bold tracking-tight text-neutral-900 dark:text-white transition-colors cursor-default" title={t('header.appName')}>
            MultiAnno
          </h1>
          <div className="hidden 2xl:flex min-w-0 items-center">
            <div className="h-4 w-[1px] shrink-0 bg-neutral-300 dark:bg-neutral-700 transition-colors mx-2" />
            <span
              className="inline-flex min-w-0 max-w-[200px] shrink items-center text-sm font-semibold text-primary tracking-wide transition-colors cursor-default"
              title={t('header.projectName') + projectName}
            >
              <span className="truncate min-w-0">{projectName}</span>
            </span>
            <div className="h-4 w-[1px] shrink-0 bg-neutral-100 dark:bg-neutral-900 transition-colors mx-1" />
          </div>
          {currentStem && (
            <>
              <div className="h-4 w-[1px] shrink-0 bg-neutral-100 dark:bg-neutral-900 transition-colors mx-1" />
              <span
                className="inline-flex min-w-0 max-w-[200px] shrink items-center px-3 py-1 bg-neutral-200 dark:bg-neutral-800 rounded-full text-xs font-mono text-neutral-700 dark:text-neutral-300 transition-colors cursor-default"
                title={t('header.sceneGroupName') + currentStem}
              >
                <span className="truncate min-w-0">{currentStem}</span>
              </span>
            </>
          )}
          </div>
          <div className="h-4 w-[1px] bg-neutral-300 dark:bg-neutral-700 transition-colors mx-2" />

          <div className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap">
            {folders && folders.length > 0 && projectMetaPath && (
              <div
                title={metaSaveStatus === 'error' 
                  ? t('header.projectMetaNotSaved') 
                  : metaSaveStatus === 'saving'
                    ? t('header.projectMetaSaving')
                    : metaSaveStatus === 'saved'
                      ? t('header.projectMetaSaved') + (metaTooltipTime || metaLastSavedTime || '')
                      : isMetaDirty
                        ? t('header.projectMetaUnsaved') 
                        : metaTooltipTime
                          ? t('header.projectMetaSaved') + metaTooltipTime
                          : t('header.projectMetaMiss')
                }
                className={`inline-flex h-6 min-w-0 max-w-[150px] shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap px-2.5 rounded-full border text-[11px] leading-none font-medium transition-all duration-300 ${
                  metaSaveStatus === 'error'
                    ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800/50 text-red-600 dark:text-red-400'
                    : metaSaveStatus === 'saving'
                      ? 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800/50 text-yellow-600 dark:text-yellow-400'
                      : metaSaveStatus === 'saved'
                        ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800/50 text-green-600 dark:text-green-400'
                        : isMetaDirty
                          ? 'bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800/50 text-orange-600 dark:text-orange-400'
                          : 'bg-neutral-50 dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 text-neutral-500'
                }`}
              >
                {metaSaveStatus === 'saving' ? (
                  <CloudLightning className="w-3 h-3 animate-pulse" />
                ) : (
                  <Database className={`w-3 h-3 ${isMetaDirty ? 'animate-pulse' : 'opacity-70'}`} />
                )}
                <span className="hidden min-w-0 truncate whitespace-nowrap sm:inline xl:hidden">{metaCompactText}</span>
                <span className="hidden min-w-0 truncate whitespace-nowrap xl:inline">{metaStatusText}</span>
              </div>
            )}
            <div className="h-4 w-[1px] bg-neutral-100 dark:bg-neutral-900 transition-colors mx-1" />
            {currentStem && (annotationSaveStatus !== 'idle' || annotationLastSavedTime) && (
              <div
                title={annotationSaveStatus === 'error' 
                  ? t('header.annotationNotSaved') 
                  : annotationSaveStatus === 'saving'
                    ? t('header.annotationSaving')
                    : annotationSaveStatus === 'saved'
                      ? t('header.annotationSaved') + annotationTooltipTime
                      : annotationTooltipTime
                        ? t('header.annotationSaved') + annotationTooltipTime
                        : t('header.annotationMiss')
                }
                className={`inline-flex h-6 min-w-0 max-w-[150px] shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap px-2.5 rounded-full border text-[11px] leading-none font-medium transition-all duration-300 ${
                  annotationSaveStatus === 'error'
                    ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800/50 text-red-600 dark:text-red-400'
                    : annotationSaveStatus === 'saving'
                      ? 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800/50 text-yellow-600 dark:text-yellow-400'
                      : annotationSaveStatus === 'saved'
                        ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800/50 text-green-600 dark:text-green-400'
                        : 'bg-neutral-50 dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 text-neutral-500'
                }`}
              >
                {annotationSaveStatus === 'saving' ? (
                  <CloudLightning className="w-3 h-3 animate-pulse" />
                ) : (
                  <Tag className={`w-3 h-3 ${annotationSaveStatus !== 'idle' ? 'animate-pulse' : 'opacity-70'}`} />
                )}
                <span className="hidden min-w-0 truncate whitespace-nowrap sm:inline xl:hidden">{annotationCompactText}</span>
                <span className="hidden min-w-0 truncate whitespace-nowrap xl:inline">{annotationStatusText}</span>
              </div>
            )}
          </div>
        </div>

        {/* Right Menu: Settings + Theme Switch + Language Switch */}
        <div className="flex flex-1 min-w-0 justify-end items-center gap-2">
          <Popover>
            <PopoverTrigger className="inline-flex items-center justify-center w-9 h-9 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors focus:outline-none cursor-pointer text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
              title={t('header.settings')}
            >
              <Settings className="w-4 h-4" />
            </PopoverTrigger>
            <PopoverContent className="w-72 max-w-[calc(100vw-2rem)] max-h-[min(64vh,480px)] overflow-y-auto custom-scrollbar p-3 bg-white/95 dark:bg-neutral-900/95 backdrop-blur border-neutral-200 dark:border-neutral-800">
              <div className="space-y-3">
                <SettingsSection title={t('headerSetting.groups.display')}>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.showPixelValue')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.showPixelValue}
                      onCheckedChange={(v) => updateEditorSettings({ showPixelValue: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.showCrosshair')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.showCrosshair}
                      onCheckedChange={(v) => updateEditorSettings({ showCrosshair: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.showLongCrosshair')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.showLongCrosshair}
                      onCheckedChange={(v) => updateEditorSettings({ showLongCrosshair: v })}
                    />
                  </div>
                </SettingsSection>

                <SettingsSection title={t('headerSetting.groups.annotation')}>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.continuousDrawing')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.continuousDrawing}
                      onCheckedChange={(v) => updateEditorSettings({ continuousDrawing: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.fillShapes')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.fillAnnotationShapes}
                      onCheckedChange={(v) => updateEditorSettings({ fillAnnotationShapes: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.showAnnotationToolLabel')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.showToolLabels}
                      onCheckedChange={(v) => updateEditorSettings({ showToolLabels: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.showGroupId')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.showGroupId}
                      onCheckedChange={(v) => updateIdDisplaySetting('showGroupId', v)}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1">
                    <Label className="text-xs">{t('headerSetting.showTrackId')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.showTrackId === true}
                      onCheckedChange={(v) => updateIdDisplaySetting('showTrackId', v)}
                    />
                  </div>
                  <div
                    className={`rounded-md px-1.5 py-1 ${!hasAttributeContent ? 'opacity-60' : ''}`}
                    title={!hasAttributeContent ? t('headerSetting.attShowUnavailable') : undefined}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <Label className="text-xs">{t('headerSetting.attShow')}</Label>
                      <Switch
                        className="scale-90 origin-right"
                        checked={editorSettings.att_show === true}
                        disabled={!hasAttributeContent}
                        onCheckedChange={(v) => updateEditorSettings({ att_show: v })}
                      />
                    </div>
                  </div>
                  <div className={`ml-3 flex items-center justify-between gap-3 rounded-md border-l-2 border-neutral-200 pl-2.5 pr-1.5 py-1 dark:border-neutral-700 ${!attributeDisplayEnabled ? 'opacity-60' : ''}`}>
                    <Label className="text-xs">{t('headerSetting.attHideNo')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.att_hide_no === true}
                      disabled={!editorSettings.att_show || !hasAttributeContent}
                      onCheckedChange={(v) => updateEditorSettings({ att_hide_no: v })}
                    />
                  </div>
                  <div
                    className={`ml-3 flex items-center justify-between gap-3 rounded-md border-l-2 border-neutral-200 pl-2.5 pr-1.5 py-1 dark:border-neutral-700 ${!attributeDisplayEnabled ? 'opacity-60' : ''}`}
                    title={t('headerSetting.attAvoidShapeHint')}
                  >
                    <Label className="text-xs">{t('headerSetting.attAvoidShape')}</Label>
                    <Switch
                      className="scale-90 origin-right"
                      checked={editorSettings.att_avoid_shape === true}
                      disabled={!attributeDisplayEnabled}
                      onCheckedChange={(v) => updateEditorSettings({ att_avoid_shape: v })}
                    />
                  </div>
                </SettingsSection>

                <SettingsSection title={t('headerSetting.groups.data')}>
                  <button
                    type="button"
                    onClick={handleReloadAll}
                    disabled={isReloadingAll || isWritingAll}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-60"
                    title={t('headerSetting.reloadAll')}
                  >
                    <span className="text-xs">
                      {isReloadingAll && reloadProgress.total > 0
                        ? `${t('headerSetting.reloadAll')} (${reloadProgress.current}/${reloadProgress.total})`
                        : t('headerSetting.reloadAll')}
                    </span>
                    <RefreshCw className={`h-4 w-4 shrink-0 ${isReloadingAll ? 'animate-spin' : ''}`} />
                  </button>
                  {isReloadingAll && reloadProgress.total > 0 && (
                    <OperationProgress
                      stageIndex={1}
                      stageCount={1}
                      stageLabel={t('common.stage')}
                      stageName={t('headerSetting.reloadAllProgress')}
                      current={reloadProgress.current}
                      total={reloadProgress.total}
                      operationKey="reload-all-annotations"
                      className="px-1.5 py-1"
                    />
                  )}
                  <button
                    type="button"
                    onClick={handleWriteAll}
                    disabled={isWritingAll || isReloadingAll}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-60"
                    title={t('headerSetting.writeAll')}
                  >
                    <span className="text-xs">
                      {isWritingAll && writeProgress.total > 0
                        ? `${t('headerSetting.writeAll')} (${writeProgress.current}/${writeProgress.total})`
                        : t('headerSetting.writeAll')}
                    </span>
                    <Save className={`h-4 w-4 shrink-0 ${isWritingAll ? 'animate-pulse' : ''}`} />
                  </button>
                  {isWritingAll && writeProgress.total > 0 && (
                    <OperationProgress
                      stageIndex={1}
                      stageCount={1}
                      stageLabel={t('common.stage')}
                      stageName={t('headerSetting.writeAllProgress')}
                      current={writeProgress.current}
                      total={writeProgress.total}
                      operationKey="write-all-annotations"
                      className="px-1.5 py-1"
                    />
                  )}
                  <DataUpdateSettings
                    folders={folders}
                    views={views}
                    sceneGroups={sceneGroups as Record<string, Record<string, string>>}
                    stems={stems}
                    workspacePath={workspacePath}
                  labelFolders={labelFolders}
                  />
                </SettingsSection>

                <SettingsSection title={t('headerSetting.groups.workspace')}>
                  <button
                    type="button"
                    onClick={() => setDrawingObjectEditorModalOpen(true)}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Label className="cursor-pointer text-xs">{t('headerSetting.drawingObjectEditor')}</Label>
                    <ArrowRight className="h-4 w-4 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewLayoutModalOpen(true)}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Label className="cursor-pointer text-xs">{t('headerSetting.viewLayout')}</Label>
                    <ArrowRight className="h-4 w-4 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShortcutModalOpen(true)}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Label className="cursor-pointer text-xs">{t('headerSetting.shortcutSetting')}</Label>
                    <ArrowRight className="h-4 w-4 shrink-0" />
                  </button>
                </SettingsSection>

                <SettingsSection title={t('headerSetting.groups.ai')}>
                  <button
                    type="button"
                    onClick={() => setAiSettingsModalOpen(true)}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <Label className="cursor-pointer text-xs">{t('headerSetting.aiSetting')}</Label>
                    <ArrowRight className="h-4 w-4 shrink-0" />
                  </button>
                </SettingsSection>
              </div>
            </PopoverContent>
          </Popover>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setLanguage(language === 'en' ? 'zh' : 'en')}
            className="text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white rounded-full font-bold text-xs"
            title={t('header.switchLang')}
          >
            {language === 'en' ? '中' : 'EN'}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white rounded-full"
            title={theme === 'dark' ? t('header.themeLight') : t('header.themeDark')}
          >
            {theme === 'dark' ? <Sun className="w-5 h-5 transition-all" /> : <Moon className="w-5 h-5 transition-all" />}
          </Button>
        </div>
      </header>

      {/* Main Content Area - Always Workspace */}
      <main className="flex-grow overflow-hidden relative">
        <SyncAnnotation
          autoSave={autoSave}
          onOpenTrackIdWindow={() => {
            setTrackIdMapOpen(false);
            setTrackIdWindowOpen(true);
          }}
          onOpenTrackIdMap={() => {
            setTrackIdMapOpen(true);
            setTrackIdWindowOpen(true);
          }}
          trackIdWindowOpen={trackIdWindowOpen}
          trackIdMapOpen={trackIdMapOpen}
          onCloseTrackIdWindow={() => {
            setTrackIdMapOpen(false);
            setTrackIdWindowOpen(false);
          }}
        />
      </main>

      {/* ============== Dialog Containers ============== */}

      <Dialog
        open={activeModule === 'loadproject'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-xl sm:max-w-xl gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 border-b shrink-0">
            <DialogTitle>{t('menu.loadProject')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <LoadProject onClose={() => setActiveModule('workspace')}/>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'preload'}
        onOpenChange={(open) => !open && handleClosePreload()}
      >
        <DialogContent className="max-w-4xl sm:max-w-4xl h-[90vh] flex flex-col gap-0 p-0 border-border">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t(isCreatingProject ? 'menu.createProject' : 'menu.dataPreload')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <DataPreload onClose={handleClosePreload} isCreatingProject={isCreatingProject} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'extent'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw] w-[95vw] h-[90vh] flex flex-col gap-0 p-0 border-border">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t('menu.viewExtentCheck')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <ViewExtentCheck onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'pid_audit'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[96vw] sm:max-w-[96vw] w-[96vw] h-[92vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 border-b shrink-0">
            <DialogTitle>{t('menu.pidAudit')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <OtherAnnotation onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'annotation_comparison'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[96vw] sm:max-w-[96vw] w-[96vw] h-[92vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <div className="flex-grow overflow-hidden relative">
            <AnnotationComparison onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'taxonomy'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw] w-[95vw] h-[90vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 pr-14 border-b border-border shrink-0 flex-row items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-4">
              <DialogTitle className="min-w-0 truncate">{t('menu.annotationManager')}</DialogTitle>
              <div className="flex shrink-0 items-center gap-1.5 text-xs">
                <span className="text-muted-foreground">{t('taxonomyDashboard.source', 'Source')}:</span>
                <Select value={taxonomySourceValue} onValueChange={setTaxonomyLabelSource}>
                  <SelectTrigger className="h-7 w-[180px] text-[11px]">
                    <SelectValue>
                      {taxonomySourceValue.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || taxonomySourceValue}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {taxonomySourceOptions.map((path) => (
                      <SelectItem key={path} value={path} className="text-xs" title={path}>
                        {path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {taxonomySourceValue && workspacePath && taxonomySourceKey(taxonomySourceValue) !== taxonomySourceKey(workspacePath) && (
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                    {t('taxonomyDashboard.readOnlySource', 'Read-only')}
                  </span>
                )}
              </div>
              <span className="shrink-0 flex items-center gap-2 text-[10px] font-medium text-muted-foreground">
                <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 dark:border-blue-800 dark:bg-blue-950/40">
                  {t('taxonomyDashboard.footprintView', 'View')}: <strong className="font-mono text-blue-700 dark:text-blue-300">{views.length}</strong>
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-1 dark:border-neutral-700 dark:bg-neutral-800">
                  {t('taxonomyDashboard.footprintSceneGroup', 'Scene Group')}: <strong className="font-mono text-foreground">{Object.keys(sceneGroups || {}).length}</strong>
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-1 dark:border-neutral-700 dark:bg-neutral-800">
                  {t('taxonomyDashboard.footprintAnnotation', 'Annotation')}: <strong className="font-mono text-foreground">{annotations.length}</strong>
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-1 dark:border-neutral-700 dark:bg-neutral-800">
                  {t('taxonomy.classes', 'Classes')}: <strong className="font-mono text-foreground">{taxonomyClasses.length}</strong>
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-1 dark:border-neutral-700 dark:bg-neutral-800">
                  {t('taxonomy.attributes', 'Attributes')}: <strong className="font-mono text-foreground">{taxonomyAttributes.length}</strong>
                </span>
              </span>
            </div>
            <span className="ml-auto shrink-0 max-w-[40%] truncate text-[10px] font-mono text-muted-foreground flex items-center gap-1.5" title={taxonomyCacheTimestamp ? `${t('workspace.cached', 'Cached')}: ${taxonomyCacheTimestamp}` : t('workspace.noLocalCache', 'No local cache found')}>
              <Clock className="w-3.5 h-3.5 text-muted-foreground/70" />
              {taxonomyCacheTimestamp
                ? `${t('workspace.cached', 'Cached')}: ${taxonomyCacheTimestamp}`
                : t('workspace.noLocalCache', 'No local cache found')}
            </span>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <TaxonomyDashboard
              onClose={() => setActiveModule('workspace')}
              onCacheTimestampChange={setTaxonomyCacheTimestamp}
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'scene_group_manager'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw] w-[95vw] h-[90vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t('menu.sceneGroupManager')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <SceneGroupManager onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'exchange_import'}
        disablePointerDismissal
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-4xl sm:max-w-4xl h-[90vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t('menu.importData')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <DataImport onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'exchange_export'}
        disablePointerDismissal
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-4xl sm:max-w-4xl h-[90vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t('menu.exportData')}</DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-hidden relative">
            <DataExport onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'local_visualization'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw] w-[95vw] h-[90vh] flex flex-col gap-0 p-0 border-border overflow-hidden shadow-2xl">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t('menu.localVisualization')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <LocalVisualization onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={activeModule === 'meta'}
        onOpenChange={(open) => !open && setActiveModule('workspace')}
      >
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw] w-[95vw] h-[90vh] flex flex-col gap-0 p-0 border-border overflow-hidden">
          <DialogHeader className="p-4 border-b border-border shrink-0">
            <DialogTitle>{t('menu.projectMeta')}</DialogTitle>
          </DialogHeader>
          <div className="flex-grow overflow-hidden relative">
            <ProjectMetaDashboard onClose={() => setActiveModule('workspace')} />
          </div>
        </DialogContent>
      </Dialog>

      <ViewLayoutSettingsModal
        open={viewLayoutModalOpen}
        onClose={() => setViewLayoutModalOpen(false)}
      />
      <ShortcutSettingsModal
        open={shortcutModalOpen}
        onClose={() => setShortcutModalOpen(false)}
      />
      <DrawingObjectEditorSettingsModal
        open={drawingObjectEditorModalOpen}
        onClose={() => setDrawingObjectEditorModalOpen(false)}
      />
      <AISettingsModal
        open={aiSettingsModalOpen}
        onClose={() => setAiSettingsModalOpen(false)}
      />
      <GlobalConfirmDialog />
      <ToastContainer />

    </div>
  );
}
