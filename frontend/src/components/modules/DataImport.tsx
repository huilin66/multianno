// src/components/modules/DataImport.tsx
import React, { useState, useEffect, useRef } from 'react';
import { useStore } from '../../store/useStore';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { FileExplorerDialog } from '../modals/FileExplorerDialog';
import {
  importDataStream,
  loadProjectMetaFromServer,
  analyzeWorkspaceFolders,
  saveProjectMeta,
  resolveAttributeConfig,
} from '../../api/client';
import { Legend } from '../ui/legend';
import { loadAllProjectAnnotations } from '../../lib/annotationUtils';
import { generateProjectMetaConfig } from '../../lib/projectUtils';
import { SUPPORTED_TASKS, FORMAT_DETAILS, type TaskType } from '../../config/supportedFormats';
import { normalizeProjectMeta } from '../../config/contract';
import { showDialog } from '../../store/useDialogStore';
import { OperationProgress } from '../ui/OperationProgress';
import {
  Folder, FileText, Image, Check, X,
  ChevronRight, RotateCcw, FolderSearch, AlertCircle, Tag
} from 'lucide-react';

interface FieldProps {
  label: string;
  children: React.ReactNode;
  className?: string;
}

function Field({ label, children, className }: FieldProps) {
  return (
    <div className={`space-y-1.5 ${className || ''}`}>
      <Label className="text-[10px] text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

const DefaultImportConfig = {
  taskType: 'object_detection' as TaskType,
  format: 'yolo',
  extension: '.txt',
  mergeStrategy: 'append' as 'append' | 'overwrite' | 'skip' | 'mirror',
  customSuffix: '',
};

export function DataImport({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();

  const folders = useStore(s => s.folders);
  const views = useStore(s => s.views);
  const workspacePath = useStore(s => s.workspacePath);
  const stems = useStore(s => s.stems);
  const sceneGroups = useStore(s => s.sceneGroups);

  const mainViewFolder = folders?.find((f: any) =>
    f.id === views?.find((v: any) => v.isMain)?.folderId
  ) || folders?.[0];
  const safeWorkspaceDir = workspacePath || mainViewFolder?.path || '';

  // --- 导航 ---
  const [activeStep, setActiveStep] = useState('task');

  // --- Card 1: Task & Format ---
  const [taskType, setTaskType] = useState<TaskType>(DefaultImportConfig.taskType);
  const [format, setFormat] = useState(DefaultImportConfig.format);
  const [extension, setExtension] = useState(DefaultImportConfig.extension);
  const [mergeStrategy, setMergeStrategy] = useState<'append' | 'overwrite' | 'skip' | 'mirror'>(DefaultImportConfig.mergeStrategy);
  const [customSuffix, setCustomSuffix] = useState(DefaultImportConfig.customSuffix);

  // --- Card 2: Source ---
  const [sourceDataPath, setSourceDataPath] = useState('');
  const [externalClassFile, setExternalClassFile] = useState('');
  const [attributeFile, setAttributeFile] = useState('');
  const [recommendedAttributeFile, setRecommendedAttributeFile] = useState('');
  const [importZeroClass, setImportZeroClass] = useState(false);
  const [cocoMode, setCocoMode] = useState<'polygon' | 'bbox'>('polygon');

  // --- Card 3: Target ---
  const [targetWorkspaceDir, setTargetWorkspaceDir] = useState(safeWorkspaceDir);

  // --- 通用 ---
  const [isImporting, setIsImporting] = useState(false);
  const [importStatus, setImportStatus] = useState<'idle' | 'importing' | 'done' | 'error'>('idle');
  const [importStage, setImportStage] = useState<'importing' | 'refreshing'>('importing');
  const [importStageProgress, setImportStageProgress] = useState({ current: 0, total: 0 });
  const [overallProgress, setOverallProgress] = useState<number | null>(null);
  const isImageMetaTask = taskType === 'image_meta';
  const attributeResolveRequestRef = useRef(0);

  const updateOverallProgress = (nextPercent: number) => {
    const safePercent = Math.min(100, Math.max(0, Number(nextPercent) || 0));
    setOverallProgress((previous) => previous === null ? safePercent : Math.max(previous, safePercent));
  };

  // --- 文件浏览器 ---
  const [explorerConfig, setExplorerConfig] = useState<{
    open: boolean;
    type: 'dir' | 'file';
    target: 'source' | 'workspace' | 'class_file' | 'attributes_file';
    initialPath?: string;
  }>({ open: false, type: 'dir', target: 'source' });

  // ==========================================
  // 初始化
  // ==========================================
  useEffect(() => {
    const available = SUPPORTED_TASKS[taskType]?.formats;
    if (available && !available.includes(format)) setFormat(available[0]);
    if (taskType === 'image_meta') {
      if (format !== 'multianno') setFormat('multianno');
      if (extension !== '.json') setExtension('.json');
      if (mergeStrategy !== 'mirror') setMergeStrategy('mirror');
      if (customSuffix) setCustomSuffix('');
    }
  }, [taskType, format, extension, mergeStrategy, customSuffix]);

  useEffect(() => {
    const detail = FORMAT_DETAILS[format];
    if (detail && !detail.extensions.includes(extension)) {
      setExtension(detail.defaultExtension);
    }
  }, [format]);

  useEffect(() => {
    const supportsAttributeConfig = !isImageMetaTask
      && (format === 'multianno' || (format === 'yolo' && taskType === 'object_detection'));
    if (!supportsAttributeConfig) {
      setAttributeFile('');
      setRecommendedAttributeFile('');
    }
  }, [format, taskType, isImageMetaTask]);

  useEffect(() => {
    const supportsAttributeConfig = !isImageMetaTask
      && (format === 'multianno' || (format === 'yolo' && taskType === 'object_detection'));
    const requestId = ++attributeResolveRequestRef.current;
    const sourcePath = sourceDataPath.trim();
    setRecommendedAttributeFile('');

    if (!supportsAttributeConfig || !sourcePath) return;

    const timer = window.setTimeout(() => {
      void resolveAttributeConfig(sourcePath)
        .then((result: any) => {
          if (requestId !== attributeResolveRequestRef.current) return;
          setRecommendedAttributeFile(result?.found ? String(result.path || '') : '');
        })
        .catch(() => {
          if (requestId === attributeResolveRequestRef.current) setRecommendedAttributeFile('');
        });
    }, 250);

    return () => window.clearTimeout(timer);
  }, [sourceDataPath, format, taskType, isImageMetaTask]);

  // ==========================================
  // 步骤定义
  // ==========================================
  const steps = [
    { id: 'task', label: t('dataImport.steps.task'), icon: <Tag className="w-4 h-4" />, required: true },
    { id: 'source', label: t('dataImport.steps.source'), icon: <Folder className="w-4 h-4" />, required: true },
    { id: 'target', label: t('dataImport.steps.target'), icon: <FolderSearch className="w-4 h-4" />, required: true },
  ];

  const getStepStatus = (stepId: string): 'current' | 'done' | 'pending' => {
    if (activeStep === stepId) return 'current';
    switch (stepId) {
      case 'task': return 'done';
      case 'source': return sourceDataPath ? 'done' : 'pending';
      case 'target': return targetWorkspaceDir ? 'done' : 'pending';
      default: return 'pending';
    }
  };

  // ==========================================
  // 操作函数
  // ==========================================
  const handleExecute = async () => {
    if (!sourceDataPath) return;
    if (!isImageMetaTask && (format === 'yolo' || format === 'images_only') && !externalClassFile) {
      alert(t('dataImport.alerts.needClassFile'));
      return;
    }
    if (!targetWorkspaceDir) {
      alert(t('dataImport.alerts.noWorkspace'));
      return;
    }

    const operationStartTime = new Date().toISOString();
    setIsImporting(true);
    setImportStatus('importing');
    setImportStage('importing');
    setImportStageProgress({ current: 0, total: 0 });
    setOverallProgress(0);

    // 传递主视图每个 stem 的真实图像路径。YOLO 标签只有归一化坐标，
    // 后端必须读取对应原图尺寸后才能还原成像素坐标。
    const imagePaths: Record<string, string> = {};
    if (mainViewFolder?.path) {
      const basePath = mainViewFolder.path.replace(/[\\/]+$/, '');
      const extension = mainViewFolder.extension || '';
      const normalizedExtension = extension
        ? (extension.startsWith('.') ? extension : `.${extension}`)
        : '';

      stems.forEach((stem) => {
        const exactFileName = sceneGroups?.[stem]?.[mainViewFolder.path];
        const fileName = exactFileName
          || `${stem}${mainViewFolder.suffix || ''}${normalizedExtension}`;
        if (fileName) imagePaths[stem] = `${basePath}/${fileName}`;
      });
    }

    try {
      const res = await importDataStream({
        source_path: sourceDataPath,
        target_dir: targetWorkspaceDir,
        task_type: taskType,
        format,
        merge_strategy: isImageMetaTask ? 'mirror' : mergeStrategy,
        classes_file: isImageMetaTask ? undefined : externalClassFile,
        custom_suffix: isImageMetaTask ? '' : customSuffix,
        extension: isImageMetaTask ? '.json' : extension,
        import_zero_class: isImageMetaTask ? false : importZeroClass,
        coco_mode: isImageMetaTask ? 'polygon' : cocoMode,
        stems: stems,
        image_paths: imagePaths,
        image_raw_profile: mainViewFolder?.rawProfile,
        attributes_file:
          !isImageMetaTask
          && (format === 'multianno' || (format === 'yolo' && taskType === 'object_detection'))
            ? (attributeFile || undefined)
            : undefined,
      }, (progress) => {
        setImportStageProgress({ current: progress.current, total: progress.total });
        const stagePercent = progress.total > 0
          ? (progress.current / progress.total) * (isImageMetaTask ? 100 : 50)
          : 0;
        updateOverallProgress(stagePercent);
      });

      if (isImageMetaTask) {
        // Image metadata updates existing scene JSON files and does not change
        // the image/annotation lists, so reloading the project would reset the
        // user's current scene unnecessarily.
        setImportStageProgress({ current: 1, total: 1 });
        updateOverallProgress(100);
      } else {
        setImportStage('refreshing');
        setImportStageProgress({ current: 0, total: 0 });
        updateOverallProgress(50);

        // 热重载
        const { projectMetaPath } = useStore.getState();
        if (projectMetaPath) {
          try {
            const meta = normalizeProjectMeta(await loadProjectMetaFromServer(projectMetaPath));
            useStore.getState().loadProjectMeta(meta);

            if (meta.folders && meta.folders.length > 0) {
              const analyzeResult = await analyzeWorkspaceFolders(
                meta.folders.map((f: any) => ({ path: f.path, suffix: f.suffix || '' }))
              );
              if (analyzeResult.commonStems?.length > 0) {
                useStore.getState().setStems(analyzeResult.commonStems);
                const sortedStems = useStore.getState().stems;
                useStore.getState().setSceneGroups(analyzeResult.sceneGroups);
                useStore.getState().setCurrentStem(sortedStems[0]);

                const mainFolder = meta.folders.find((f: any) =>
                  f.Id === meta.views?.find((v: any) => v.isMain)?.["folder id"]
                ) || meta.folders[0];

                const loadPath = useStore.getState().workspacePath || mainFolder?.path || '';
                if (loadPath) {
                  await loadAllProjectAnnotations(
                    sortedStems,
                    loadPath,
                    (current, total) => {
                      setImportStageProgress({ current, total });
                      const stagePercent = total > 0
                        ? 50 + (current / total) * 50
                        : 50;
                      updateOverallProgress(stagePercent);
                    },
                  );
                }
              }
            }
          } catch (refreshErr) {
            console.error("Refresh failed:", refreshErr);
          }
        }
      }

      setImportStageProgress({ current: 1, total: 1 });
      updateOverallProgress(100);

      // 属性配置由后端按实际导入的 attributes.yaml 解析后返回。
      // 必须在 project meta 热重载之后注册，否则热重载会覆盖刚导入的定义。
      const importedAttributeDefinitions = Array.isArray(res?.attribute_definitions)
        ? res.attribute_definitions
        : [];
      if (importedAttributeDefinitions.length > 0) {
        const store = useStore.getState();
        if (mergeStrategy === 'mirror') {
          store.replaceTaxonomyAttributes(importedAttributeDefinitions);
          const projectMetaPath = useStore.getState().projectMetaPath;
          if (projectMetaPath) {
            await saveProjectMeta({
              file_path: projectMetaPath,
              content: generateProjectMetaConfig(useStore.getState()),
            });
            useStore.getState().setMetaLastSavedTime(new Date().toISOString());
          }
        } else {
          store.upsertTaxonomyAttributes(importedAttributeDefinitions);
        }
      }

      setImportStatus('done');
      const fmt = res?.format || format.toUpperCase();
      const shapeCount = res?.shape_count ?? 0;
      const importedCount = res?.imported_count ?? 0;
      const totalCount = stems.length || 0;
      const emptyJsonCount = res?.empty_json_count ?? 0;
      const dimensionFallbackCount = res?.dimension_fallback_count ?? 0;
      const attributeBboxCount = res?.attribute_bbox_count ?? 0;
      const attributeDroppedCount = res?.attribute_dropped_count ?? 0;
      const resultDetails = isImageMetaTask
        ? [
            { label: t('dataImport.result.formatLabel'), value: String(fmt) },
            { label: t('dataImport.result.metadataRecordsLabel'), value: String(res?.record_count ?? importedCount) },
            {
              label: t('dataImport.result.metadataFilesLabel'),
              value: String(res?.files_written ?? ((res?.updated_count ?? 0) + (res?.created_count ?? 0))),
            },
          ]
        : [
            { label: t('dataImport.result.formatLabel'), value: String(fmt) },
            { label: t('dataImport.result.imagesLabel'), value: `${importedCount}/${totalCount}` },
            { label: t('dataImport.result.boxesLabel'), value: String(shapeCount) },
          ];
      if (emptyJsonCount > 0) {
        resultDetails.push({
          label: t('dataImport.result.emptyJsonLabel'),
          value: String(emptyJsonCount),
        });
      }
      if (dimensionFallbackCount > 0) {
        resultDetails.push({
          label: t('dataImport.result.dimensionFallbackLabel'),
          value: String(dimensionFallbackCount),
        });
      }
      if (attributeDroppedCount > 0) {
        resultDetails.push({
          label: t('dataImport.result.attributeDroppedLabel'),
          value: String(attributeDroppedCount),
        });
      }
      if (attributeBboxCount > 0) {
        resultDetails.push({
          label: t('dataImport.result.attributeBboxesLabel'),
          value: String(attributeBboxCount),
        });
      }
      if (importedAttributeDefinitions.length > 0) {
        resultDetails.push({
          label: t('dataImport.result.attributesRegisteredLabel'),
          value: String(importedAttributeDefinitions.length),
        });
      }
      if (isImageMetaTask && (res?.metadata_removed_count ?? 0) > 0) {
        resultDetails.push({
          label: t('dataImport.result.metadataRemovedLabel'),
          value: String(res.metadata_removed_count),
        });
      }
      if (isImageMetaTask && (res?.invalid_count ?? 0) > 0) {
        resultDetails.push({
          label: t('dataImport.result.metadataInvalidLabel'),
          value: String(res.invalid_count),
        });
      }
      await showDialog({
        title: t('dataImport.success'),
        type: 'success',
        result: {
          operation: t(
            isImageMetaTask ? 'dataImport.operationImageMeta' : 'dataImport.operation',
            { format: fmt },
          ),
          startTime: operationStartTime,
          endTime: new Date().toISOString(),
          details: resultDetails,
        },
      });
      onClose?.();
    } catch (err: any) {
      setImportStatus('error');
      await showDialog({
        title: t('dataImport.failed'),
        type: 'danger',
        result: {
          operation: t('dataImport.operation', { format: format.toUpperCase() }),
          startTime: operationStartTime,
          endTime: new Date().toISOString(),
          details: [
            { label: t('dataImport.result.sourceLabel'), value: sourceDataPath },
          ],
          note: err?.message || t('dataImport.failed'),
        },
        confirmText: t('common.confirm'),
        hideCancel: true,
      });
      setTimeout(() => setImportStatus('idle'), 3000);
    } finally {
      setIsImporting(false);
      setOverallProgress(null);
    }
  };

  const getSourceLabel = () => {
    if (isImageMetaTask) return t('dataImport.source.imageMetaFile');
    switch (format) {
      case 'yolo': return t('dataImport.source.yoloFolder');
      case 'coco': return t('dataImport.source.cocoFile');
      case 'multianno': return t('dataImport.source.multiannoFolder');
      case 'images_only': return t('dataImport.source.maskFolder');
      default: return t('dataImport.source.select');
    }
  };

  const getSourceIcon = () => {
    if (isImageMetaTask) return <FileText className="w-4 h-4 mr-2 shrink-0" />;
    switch (format) {
      case 'coco': return <FileText className="w-4 h-4 mr-2 shrink-0" />;
      case 'images_only': return <Image className="w-4 h-4 mr-2 shrink-0" />;
      default: return <Folder className="w-4 h-4 mr-2 shrink-0" />;
    }
  };

  // ==========================================
  // 渲染内容
  // ==========================================
  const renderStepContent = () => {
    switch (activeStep) {
      case 'task':
        return (
          <div className="space-y-5">

            {/* 1. Task */}
            <div>
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">
                {t('dataImport.task.task')}
              </Label>
              <div className="grid grid-cols-2 gap-2">
                {Object.entries(SUPPORTED_TASKS).map(([id, info]) => (
                  <div
                    key={id}
                    onClick={() => {
                      const nextTaskType = id as TaskType;
                      const leavingImageMeta = isImageMetaTask && nextTaskType !== 'image_meta';
                      setTaskType(nextTaskType);
                      setSourceDataPath('');
                      if (nextTaskType === 'image_meta') {
                        setFormat('multianno');
                        setExtension('.json');
                        setMergeStrategy('mirror');
                        setCustomSuffix('');
                      } else if (leavingImageMeta) {
                        setMergeStrategy(DefaultImportConfig.mergeStrategy);
                        setCustomSuffix(DefaultImportConfig.customSuffix);
                      }
                    }}
                    className={`p-3 rounded-xl border-2 cursor-pointer text-center transition-all ${
                      taskType === id
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                    }`}
                  >
                    <div className={`text-xs font-bold ${taskType === id ? 'text-primary' : 'text-foreground'}`}>
                      {info.label}
                    </div>
                    <div className="text-[9px] text-muted-foreground mt-0.5">
                      {info.description}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="h-px bg-border" />

            {/* 2. Format */}
            <div>
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">
                {t('dataImport.task.format')}
              </Label>
              <div className="flex flex-wrap gap-2">
                {SUPPORTED_TASKS[taskType]?.formats.map(fId => (
                  <div
                    key={fId}
                    onClick={() => { setFormat(fId); setSourceDataPath(''); }}
                    className={`p-3 rounded-xl border-2 cursor-pointer text-center transition-all min-w-[90px] ${
                      format === fId
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                    }`}
                  >
                    <div className={`text-xs font-bold ${format === fId ? 'text-primary' : 'text-foreground'}`}>
                      {FORMAT_DETAILS[fId].label}
                    </div>
                    <div className="text-[9px] text-muted-foreground mt-0.5 font-mono">
                      {FORMAT_DETAILS[fId].defaultExtension}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="h-px bg-border" />

            {/* 3. Suffix + Extension */}
            <div className={`${isImageMetaTask ? 'grid grid-cols-1' : 'grid grid-cols-2'} gap-4`}>
              {!isImageMetaTask && (
                <Field label={t('dataImport.task.suffix')}>
                  <Input value={customSuffix} onChange={(e) => setCustomSuffix(e.target.value)}
                    className="h-9 text-xs font-mono" placeholder="_RGB" />
                </Field>
              )}
              <Field label={t('dataImport.task.extension')}>
                <div className="flex flex-wrap gap-2">
                  {FORMAT_DETAILS[format]?.extensions.map(ext => {
                    const isSingle = FORMAT_DETAILS[format].extensions.length === 1;
                    return (
                      <div
                        key={ext}
                        onClick={() => !isSingle && !isImageMetaTask && setExtension(ext)}
                        className={`p-3 rounded-xl border-2 text-center min-w-[80px] transition-all ${
                          extension === ext
                            ? 'border-primary bg-primary/5 shadow-sm'
                            : isSingle
                              ? 'border-primary/30 bg-muted/50 cursor-default'
                              : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30 cursor-pointer'
                        }`}
                      >
                        <div className="text-xs font-mono font-bold">{ext}</div>
                        <div className="text-[9px] text-muted-foreground mt-0.5">
                          {FORMAT_DETAILS[format].label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Field>
            </div>

            <div className="h-px bg-border" />

            {/* 4. Merge Strategy */}
            <div>
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">
                {t('dataImport.task.strategy')}
              </Label>
              <div className="flex flex-wrap gap-2">
                {(isImageMetaTask
                  ? (['mirror'] as const)
                  : (['append', 'overwrite', 'skip', 'mirror'] as const)
                ).map(strategy => (
                  <div
                    key={strategy}
                    onClick={() => !isImageMetaTask && setMergeStrategy(strategy)}
                    className={`p-3 rounded-xl border-2 text-center min-w-[90px] transition-all ${
                      mergeStrategy === strategy
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                    }`}
                  >
                    <div className={`text-xs font-bold ${mergeStrategy === strategy ? 'text-primary' : 'text-foreground'}`}>
                      {t(`dataImport.task.${strategy}`)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

          </div>
        );

      case 'source':
        return (
          <div className="space-y-5">
            <div className="p-5 rounded-xl border bg-muted/20 space-y-4">
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                {t('dataImport.source.title')}
              </Label>
              <Field label={getSourceLabel()}>
                <div className="relative">
                  <Input
                    value={sourceDataPath}
                    onChange={(e) => setSourceDataPath(e.target.value)}
                    placeholder={t('dataImport.source.placeholder')}
                    className="h-9 text-xs pr-9 font-mono"
                  />
                  <button
                    onClick={() => setExplorerConfig({
                      open: true,
                      type: format === 'coco' || isImageMetaTask ? 'file' : 'dir',
                      target: 'source',
                      initialPath: sourceDataPath,
                    })}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <FolderSearch size={14} />
                  </button>
                </div>
              </Field>
              {isImageMetaTask && (
                <p className="text-[10px] leading-relaxed text-muted-foreground">
                  {t('dataImport.source.imageMetaHint')}
                </p>
              )}

              {!isImageMetaTask && (format === 'yolo' || format === 'images_only') && (
                <div className="pt-3 border-t border-border">
                  <Label className="text-[10px] text-amber-600 flex items-center gap-1 mb-2">
                    <AlertCircle className="w-3 h-3" />
                    {t('dataImport.source.classFileRequired')}
                  </Label>
                  <div className="relative">
                    <Input
                      value={externalClassFile}
                      readOnly
                      placeholder={t('dataImport.source.selectClassFile')}
                      className="h-9 text-xs pr-9 font-mono cursor-pointer"
                      onClick={() => setExplorerConfig({
                        open: true,
                        type: 'file',
                        target: 'class_file',
                        initialPath: externalClassFile,
                      })}
                    />
                    <FileText className="absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                  </div>
                </div>
              )}

              {!isImageMetaTask
                && (format === 'multianno' || (format === 'yolo' && taskType === 'object_detection')) && (
                <div className="pt-3 border-t border-border">
                  <Label className="text-[10px] text-muted-foreground flex items-center gap-1 mb-2">
                    <AlertCircle className="w-3 h-3" />
                    {t('dataImport.source.attributesFileHint')}
                  </Label>
                  <div className="relative">
                    <Input
                      value={attributeFile}
                      readOnly
                      placeholder={t('dataImport.source.selectAttributesFile')}
                      className="h-9 text-xs pr-9 font-mono cursor-pointer"
                      onClick={() => setExplorerConfig({
                        open: true,
                        type: 'file',
                        target: 'attributes_file',
                        initialPath: attributeFile,
                      })}
                    />
                    <FileText className="absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                  </div>
                  {recommendedAttributeFile && recommendedAttributeFile !== attributeFile && (
                    <button
                      type="button"
                      onClick={() => setAttributeFile(recommendedAttributeFile)}
                      className="mt-2 flex w-full items-center gap-2 rounded-md border border-dashed border-primary/40 bg-primary/[0.04] px-2.5 py-2 text-left text-[10px] text-muted-foreground transition-colors hover:border-primary/70 hover:bg-primary/[0.08]"
                    >
                      <span className="shrink-0 font-semibold text-primary">
                        {t('dataImport.source.recommendedAttributesFile')}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono" title={recommendedAttributeFile}>
                        {recommendedAttributeFile}
                      </span>
                      <span className="shrink-0 font-semibold text-primary">
                        {t('dataImport.source.useRecommendedAttributesFile')}
                      </span>
                    </button>
                  )}
                </div>
              )}

              {format === 'images_only' && (
                <div className="flex items-center gap-3 pt-2">
                  <Label className="text-[10px] text-muted-foreground">{t('dataImport.source.importZero')}</Label>
                  <Switch checked={importZeroClass} onCheckedChange={setImportZeroClass} />
                </div>
              )}

              {format === 'coco' && (
                <Field label={t('dataImport.source.cocoMode')}>
                  <div className="flex flex-wrap gap-2">
                    {(['polygon', 'bbox'] as const).map(mode => (
                      <div
                        key={mode}
                        onClick={() => setCocoMode(mode)}
                        className={`p-3 rounded-xl border-2 cursor-pointer text-center min-w-[80px] transition-all ${
                          cocoMode === mode
                            ? 'border-primary bg-primary/5 shadow-sm'
                            : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                        }`}
                      >
                        <div className={`text-xs font-bold ${cocoMode === mode ? 'text-primary' : 'text-foreground'}`}>
                          {mode === 'polygon' ? t('dataImport.source.polygon') : t('dataImport.source.bbox')}
                        </div>
                      </div>
                    ))}
                  </div>
                </Field>
              )}
            </div>
          </div>
        );

      case 'target':
        return (
          <div className="space-y-5">
            <div className="p-5 rounded-xl border bg-muted/20 space-y-4">
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                {t('dataImport.target.title')}
              </Label>
              <Field label={t('dataImport.target.workspace')}>
                <div className="relative">
                  <Input
                    value={targetWorkspaceDir}
                    onChange={(e) => setTargetWorkspaceDir(e.target.value)}
                    placeholder={safeWorkspaceDir}
                    className="h-9 text-xs pr-9 font-mono"
                  />
                  <button
                    onClick={() => setExplorerConfig({
                      open: true,
                      type: 'dir',
                      target: 'workspace',
                      initialPath: targetWorkspaceDir,
                    })}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <FolderSearch size={14} />
                  </button>
                </div>
              </Field>
              <p className="text-[10px] text-muted-foreground">
                {t('dataImport.target.hint')} <span className="font-mono">{safeWorkspaceDir}</span>
              </p>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  // ==========================================
  // 主渲染
  // ==========================================
  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex flex-1 min-h-0">
        {/* 左侧导航 */}
        <div className="w-[200px] shrink-0 border-r border-border bg-muted/20 flex flex-col">
          <div className="flex-1 overflow-y-auto p-3">
            {steps.map((step) => {
              const status = getStepStatus(step.id);
              return (
                <button
                  key={step.id}
                  onClick={() => setActiveStep(step.id)}
                  className={`w-full flex items-stretch text-left transition-all mb-0.5 rounded-lg overflow-hidden ${
                    status === 'current' ? 'bg-primary/5' : 'hover:bg-muted'
                  }`}
                >
                  <div className={`w-1 shrink-0 rounded-full my-1.5 ml-1 transition-colors ${
                    status === 'done' ? 'bg-emerald-400' :
                    status === 'current' ? 'bg-primary' :
                    step.required && status === 'pending' ? 'bg-red-400' :
                    'bg-muted-foreground/25'
                  }`} />
                  <div className={`flex-1 py-2.5 px-3 min-w-0 text-xs truncate transition-colors ${
                    status === 'current' ? 'text-primary font-semibold' :
                    status === 'done' ? 'text-foreground font-medium' :
                    'text-muted-foreground'
                  }`}>
                    <span className="flex items-center gap-2">
                      {step.icon}
                      {step.label}
                    </span>
                  </div>
                  {status === 'current' && <ChevronRight className="w-3 h-3 text-primary shrink-0 my-auto mr-2" />}
                </button>
              );
            })}
          </div>
          <Legend items={[
            { color: 'bg-red-400', label: t('dataImport.legend.required') },
            { color: 'bg-emerald-400', label: t('dataImport.legend.configured') },
            { color: 'bg-primary', label: t('dataImport.legend.current') },
            { color: 'bg-muted-foreground/25', label: t('dataImport.legend.default') },
          ]} />
        </div>

        {/* 右侧内容 */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
            <div className="max-w-2xl">
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-sm font-bold">
                  {steps.find(s => s.id === activeStep)?.label}
                </h3>
                <Button variant="ghost" size="sm"
                  onClick={() => {
                    if (activeStep === 'task') {
                      setTaskType(DefaultImportConfig.taskType);
                      setFormat(DefaultImportConfig.format);
                      setExtension(DefaultImportConfig.extension);
                      setMergeStrategy(DefaultImportConfig.mergeStrategy);
                      setCustomSuffix(DefaultImportConfig.customSuffix);
                    } else if (activeStep === 'source') {
                      setSourceDataPath('');
                      setExternalClassFile('');
                      setAttributeFile('');
                      setImportZeroClass(false);
                      setCocoMode('polygon');
                    } else if (activeStep === 'target') {
                      setTargetWorkspaceDir(safeWorkspaceDir);
                    }
                  }}>
                  <RotateCcw className="w-3.5 h-3.5 mr-1.5" />{t('common.reset')}
                </Button>
              </div>
              <div key={activeStep}>{renderStepContent()}</div>
            </div>
          </div>
        </div>
      </div>

      {/* 底部按钮 */}
      <div className="flex items-center justify-between p-4 border-t border-border shrink-0">
        {importStatus === 'importing' ? (
          <div className="flex items-center gap-3 flex-1 mr-4">
            <OperationProgress
              stageIndex={importStage === 'importing' ? 1 : 2}
              stageCount={isImageMetaTask ? 1 : 2}
              stageName={t(importStage === 'importing' ? 'dataImport.importing' : 'dataImport.refreshing')}
              current={importStageProgress.current}
              total={importStageProgress.total}
              overallPercent={overallProgress}
              stageLabel={t('common.stage')}
            />
          </div>
        ) : importStatus === 'done' ? (
          <div className="flex items-center gap-2 text-xs text-emerald-600">
            <Check className="w-4 h-4" />{t('dataImport.success')}
          </div>
        ) : importStatus === 'error' ? (
          <div className="flex items-center gap-2 text-xs text-red-500">
            <X className="w-4 h-4" />{t('dataImport.failed')}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{t('dataImport.ready')}</span>
        )}

        <div className="flex items-center gap-3 shrink-0">
          <Button variant="outline" size="sm" onClick={isImporting ? () => {} : onClose}>
            {isImporting ? <>{t('common.stop')}</> : <>{t('common.cancel')}</>}
          </Button>
          <Button size="sm" className="text-white" onClick={handleExecute}
            disabled={isImporting || !sourceDataPath || !targetWorkspaceDir}>
            {isImporting ? <>{t('dataImport.importing')}</> : <>{t('common.confirm')}</>}
          </Button>
        </div>
      </div>

      <FileExplorerDialog
        open={explorerConfig.open}
        initialPath={explorerConfig.initialPath || '/'}
        selectType={explorerConfig.type}
        onClose={() => setExplorerConfig(prev => ({ ...prev, open: false }))}
        onConfirm={(paths) => {
          if (explorerConfig.target === 'source') setSourceDataPath(paths[0]);
          else if (explorerConfig.target === 'workspace') setTargetWorkspaceDir(paths[0]);
          else if (explorerConfig.target === 'class_file') setExternalClassFile(paths[0]);
          else if (explorerConfig.target === 'attributes_file') setAttributeFile(paths[0]);
          setExplorerConfig(prev => ({ ...prev, open: false }));
        }}
      />
    </div>
  );
}
