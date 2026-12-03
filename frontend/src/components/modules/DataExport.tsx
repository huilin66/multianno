// src/components/modules/DataExport.tsx
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useStore } from '../../store/useStore';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Checkbox } from '../ui/checkbox';
import { Legend } from '../ui/legend';
import Slider from 'rc-slider';
import { FileExplorerDialog } from '../modals/FileExplorerDialog';
import { getFileContent, exportDataStream, checkDirectoryStatus } from '../../api/client';
import { saveCurrentAnnotations } from '../../lib/annotationSaveService';
import { useLabelFolderIndex } from '../../hooks/useLabelFolderIndex';
import { showDialog } from '../../store/useDialogStore';
import { OperationProgress } from '../ui/OperationProgress';
import { normalizeProgress, type ProgressEvent } from '../../lib/progress';
import {
  SUPPORTED_TASKS,
  FORMAT_DETAILS,
  ALL_SHAPES,
  TASK_SHAPE_MAPPINGS,
  IMAGE_EXT_MAP,
  type TaskType,
} from '../../config/supportedFormats';
import {
  FolderSearch, FileText, RotateCcw, GripVertical,
  Tag, Layers, FolderOpen, Image, AlertCircle, ListFilter
} from 'lucide-react';
import 'rc-slider/assets/index.css';


interface ViewExportConfig {
  viewId: string;
  viewName: string;
  suffix: string;
  extension: string;
  subdir: string;
  keepOriginal: boolean;
}

const IMAGE_OUTPUT_EXTENSIONS = ['.png', '.jpg', '.tif', '.bmp'];

const getExportImageExtension = (sourceExt?: string) => {
  if (!sourceExt) return '.jpg';
  const normalized = sourceExt.startsWith('.') ? sourceExt : `.${sourceExt}`;
  return IMAGE_EXT_MAP[normalized] || IMAGE_EXT_MAP[normalized.toLowerCase()] || '.jpg';
};

interface StepItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  required: boolean;
  visible: boolean;
}

interface FieldProps {
  label: string;
  children: React.ReactNode;
  className?: string;  // 🆕 添加
}

interface ExportProgressState {
  current: number;
  total: number;
  percent: number;
}

function Field({ label, children, className }: FieldProps) {
  return (
    <div className={`space-y-1.5 ${className || ''}`}>
      <Label className="text-[10px] text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

const DefaultSplitConfig = {
  splitTrain: 80,
  splitVal: 15,
  splitTest: 5,
  randomSeed: 42,
  splitTrainFile: 'train.txt',
  splitValFile: 'val.txt',
  splitTestFile: 'test.txt',
}

const getDefaultImageSubdir = (viewCount: number, isMain: boolean, index: number) => {
  if (viewCount === 1) return 'images';
  return isMain ? 'main' : `aug_${index}`;
};

const getDefaultSplitContentMode = (viewCount: number): 'stem' | 'main_view' => (
  viewCount === 1 ? 'main_view' : 'stem'
);
// ==========================================
// 主组件
// ==========================================
export function DataExport({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const [exportStatus, setExportStatus] = useState<'idle' | 'exporting' | 'done' | 'error'>('idle');
  // --- Store ---
  const folders = useStore(s => s.folders);
  const views = useStore(s => s.views);
  const stems = useStore(s => s.stems);
  const currentStem = useStore(s => s.currentStem);
  const annotations = useStore(s => s.annotations);
  const workspaceClasses = useStore(s => s.taxonomyClasses);
  const workspacePath = useStore(s => s.workspacePath);
  const labelFolders = useStore(s => s.labelFolders);
  const [labelSource, setLabelSource] = useState('');
  const referencePath = labelFolders.includes(labelSource) ? labelSource : '';
  const referenceIndex = useLabelFolderIndex(referencePath, stems);
  const sourceLoading = Boolean(referencePath && !referenceIndex);
  const taxonomyClasses = useMemo(() => {
    if (!referencePath) return workspaceClasses;
    const names = new Set<string>();
    referenceIndex?.forEach(objects => objects.forEach(object => names.add(object.label)));
    return [...names].sort().map(name => workspaceClasses.find(item => item.name === name) ?? {
      id: name, name, color: '#737373',
    });
  }, [referenceIndex, referencePath, workspaceClasses]);
  const [selectedStems, setSelectedStems] = useState<string[]>([]);
  const lastSelectedStemIndexRef = useRef<number | null>(null);
  const currentStemItemRef = useRef<HTMLDivElement | null>(null);

  // --- 导航 ---
  const [activeStep, setActiveStep] = useState('task');

  // --- Card 1: Task & Format & Export Mode ---
  const [taskType, setTaskType] = useState<TaskType>('object_detection');
  const [format, setFormat] = useState('yolo');
  const [exportMode, setExportMode] = useState<'annotation' | 'dataset'>('annotation');

  // --- Card 2: Annotation File Naming ---
  const [annoExtension, setAnnoExtension] = useState('.txt');
  const [annoSubdir, setAnnoSubdir] = useState('labels');
  const [annoSuffix, setAnnoSuffix] = useState('');

  // --- Card 3: Image Output (仅 Dataset) ---
  const [viewConfigs, setViewConfigs] = useState<ViewExportConfig[]>([]);

  // --- Card 4: Dataset Split (仅 Dataset) ---
  const [splitTrain, setSplitTrain] = useState(DefaultSplitConfig.splitTrain);
  const [splitVal, setSplitVal] = useState(DefaultSplitConfig.splitVal);
  const [splitTest, setSplitTest] = useState(DefaultSplitConfig.splitTest);
  const [randomSeed, setRandomSeed] = useState(DefaultSplitConfig.randomSeed);
  const [splitTrainFile, setSplitTrainFile] = useState(DefaultSplitConfig.splitTrainFile);
  const [splitValFile, setSplitValFile] = useState(DefaultSplitConfig.splitValFile);
  const [splitTestFile, setSplitTestFile] = useState(DefaultSplitConfig.splitTestFile);
  const [splitContentMode, setSplitContentMode] = useState<'stem' | 'main_view'>(
    getDefaultSplitContentMode(views.length),
  );
  const abortControllerRef = useRef<AbortController | null>(null);

  // --- Card 5: Shape Filter & Class Order ---
  const [shapeSelection, setShapeSelection] = useState<Record<string, boolean>>({});
  const [exportClasses, setExportClasses] = useState<any[]>([]);
  const [classSource, setClassSource] = useState<'panel' | 'file'>('panel');
  const [classFilePath, setClassFilePath] = useState('');

  // --- YOLO 多属性检测 (mdet) 导出 ---
  const [includeAttributes, setIncludeAttributes] = useState(false);
  const [attributeExportFile, setAttributeExportFile] = useState('');

  // --- Card 6: Target Folder ---
  const [targetDir, setTargetDir] = useState('');
  const [generateReport, setGenerateReport] = useState(true);

  // --- 通用 ---
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgressState>({
    current: 0,
    total: 0,
    percent: 0,
  });

  const selectedStemSet = useMemo(() => new Set(selectedStems), [selectedStems]);
  const exportStems = useMemo(
    () => stems.filter(stem => selectedStemSet.has(stem)),
    [stems, selectedStemSet],
  );
  const annotatedStemSet = useMemo(
    () => referencePath
      ? new Set([...(referenceIndex ?? [])].filter(([, objects]) => objects.length > 0).map(([stem]) => stem))
      : new Set(annotations.map(annotation => annotation.stem).filter(Boolean)),
    [annotations, referenceIndex, referencePath],
  );
  const currentStemIndex = currentStem ? stems.indexOf(currentStem) : -1;

  const updateExportProgress = useCallback((event: ProgressEvent) => {
    const next = normalizeProgress(event, exportStems.length);

    setExportProgress(previous => ({
      current: previous.total === next.total
        ? Math.max(previous.current, next.current)
        : next.current,
      total: next.total,
      // A stream must be monotonic from the user's point of view. This also
      // protects the UI if a stale event arrives after a filtered total.
      percent: Math.max(previous.percent, next.percent),
    }));
  }, [exportStems.length]);

  const completeExportProgress = useCallback(() => {
    setExportProgress(previous => {
      const total = previous.total || exportStems.length;
      return { current: total, total, percent: 100 };
    });
  }, [exportStems.length]);

  useEffect(() => {
    setSelectedStems(stems);
    lastSelectedStemIndexRef.current = null;
  }, [stems]);

  const handleStemSelection = useCallback((stem: string, index: number, extend: boolean) => {
    setSelectedStems(previous => {
      const next = new Set(previous);
      const anchor = lastSelectedStemIndexRef.current;

      if (extend && anchor !== null) {
        const start = Math.min(anchor, index);
        const end = Math.max(anchor, index);
        stems.slice(start, end + 1).forEach(rangeStem => next.add(rangeStem));
      } else if (next.has(stem)) {
        next.delete(stem);
      } else {
        next.add(stem);
      }

      return stems.filter(candidate => next.has(candidate));
    });
    lastSelectedStemIndexRef.current = index;
  }, [stems]);

  const selectAllStems = useCallback(() => {
    setSelectedStems(stems);
    lastSelectedStemIndexRef.current = null;
  }, [stems]);

  const selectNonEmptyStems = useCallback(() => {
    setSelectedStems(stems.filter(stem => annotatedStemSet.has(stem)));
    lastSelectedStemIndexRef.current = null;
  }, [annotatedStemSet, stems]);

  const clearSelectedStems = useCallback(() => {
    setSelectedStems([]);
    lastSelectedStemIndexRef.current = null;
  }, []);

  const selectThroughCurrentStem = useCallback(() => {
    if (currentStemIndex < 0) return;
    setSelectedStems(stems.slice(0, currentStemIndex + 1));
    lastSelectedStemIndexRef.current = currentStemIndex;
    currentStemItemRef.current?.scrollIntoView({
      behavior: 'auto',
      block: 'center',
      inline: 'nearest',
    });
  }, [currentStemIndex, stems]);

  const invertSelectedStems = useCallback(() => {
    setSelectedStems(previous => {
      const current = new Set(previous);
      return stems.filter(stem => !current.has(stem));
    });
    lastSelectedStemIndexRef.current = null;
  }, [stems]);

  // --- 文件浏览器 ---
  const [explorerConfig, setExplorerConfig] = useState<{
    open: boolean;
    type: 'dir' | 'file';
    target: 'target_dir' | 'class_file' | 'attributes_file';
    initialPath?: string;
  }>({ open: false, type: 'dir', target: 'target_dir' });

  // 步骤状态判断
  const getStepStatus = (stepId: string): 'current' | 'done' | 'default' | 'pending' => {
    if (activeStep === stepId) return 'current';
    
    switch (stepId) {
      case 'task':
        return 'done';
      case 'scenes':
        return selectedStems.length > 0 ? 'done' : 'pending';
      case 'naming':
        return annoSuffix !== '' || annoExtension !== FORMAT_DETAILS[format]?.defaultExtension ? 'done' : 'default';
      case 'images':
        return viewConfigs.some(vc => !vc.keepOriginal || vc.suffix !== '') ? 'done' : 'default';
      case 'split':
        return splitTrain !== 80 || splitVal !== 15 ? 'done' : 'default';
      case 'shapes':
        return classSource === 'file' || exportClasses.some(c => !c.selected) ? 'done' : 'default';
      case 'target':
        return targetDir !== '' ? 'done' : 'pending';
      default:
        return 'pending';
    }
  };
  const classOrder = useStore(s => s.classOrder);

  const resetClasses = useCallback(() => {
    const orderedClasses = classOrder
      .map(id => taxonomyClasses.find((c: any) => c.id === id))
      .filter(Boolean) as any[];
    
    const unordered = taxonomyClasses.filter((c: any) => !classOrder.includes(c.id));
    
    const allClasses = [...orderedClasses, ...unordered];
    const seen = new Set<string>();
    const deduped = allClasses.filter((c: any) => {
      if (seen.has(c.name)) return false;
      seen.add(c.name);
      return true;
    });
    const mapped = deduped.map((c: any) => ({
      ...c, selected: c.name.toLowerCase() !== 'background'
    }));
    
    mapped.sort((a: any, b: any) => {
      if (a.name.toLowerCase() === 'background') return -1;
      if (b.name.toLowerCase() === 'background') return 1;
      return 0;
    });
    
    setExportClasses(mapped);
    setClassFilePath('');
    setClassSource('panel');
  }, [taxonomyClasses, classOrder]);

  useEffect(() => { resetClasses(); }, [resetClasses]);

  useEffect(() => {
    const available = SUPPORTED_TASKS[taskType]?.formats;
    if (available && !available.includes(format)) setFormat(available[0]);
  }, [taskType]);

  useEffect(() => {
    const detail = FORMAT_DETAILS[format];
    if (detail && !detail.extensions.includes(annoExtension)) {
      setAnnoExtension(detail.defaultExtension);
    }
  }, [format]);

  useEffect(() => {
    if (format !== 'yolo' || taskType !== 'object_detection') {
      setIncludeAttributes(false);
      setAttributeExportFile('');
    }
  }, [format, taskType]);

  useEffect(() => {
    const mapping = TASK_SHAPE_MAPPINGS[taskType];
    const sel: Record<string, boolean> = {};
    ALL_SHAPES.forEach(s => { sel[s] = mapping[s] !== 'incompatible'; });
    setShapeSelection(sel);
  }, [taskType]);

  useEffect(() => {
    const sum = splitTrain + splitVal + splitTest;
    if (sum !== 100) setSplitTest(prev => Math.max(0, prev + (100 - sum)));
  }, [splitTrain, splitVal]);

  // ==========================================
  // 步骤定义
  // ==========================================
  const steps: StepItem[] = useMemo(() => [
    { id: 'task', label: t('dataExport.stepTask.title'), icon: <Tag className="w-4 h-4" />, required: true, visible: true },
    { id: 'scenes', label: t('dataExport.stepScenes.title'), icon: <ListFilter className="w-4 h-4" />, required: true, visible: true },
    { id: 'naming', label: t('dataExport.stepNaming.title'), icon: <FileText className="w-4 h-4" />, required: false, visible: true },
    { id: 'images', label: t('dataExport.stepImages.title'), icon: <Image className="w-4 h-4" />, required: false, visible: exportMode === 'dataset' },
    { id: 'split', label: t('dataExport.stepSplit.title'), icon: <Layers className="w-4 h-4" />, required: false, visible: exportMode === 'dataset' },
    { id: 'shapes', label: t('dataExport.stepShapes.title'), icon: <GripVertical className="w-4 h-4" />, required: false, visible: true },
    { id: 'target', label: t('dataExport.stepTarget.title'), icon: <FolderOpen className="w-4 h-4" />, required: true, visible: true },
  ], [t, exportMode]);

  const visibleSteps = steps.filter(s => s.visible);

  // ==========================================
  // 操作函数
  // ==========================================
  const moveClass = (dragIndex: number, hoverIndex: number) => {
    setExportClasses(prev => {
      const list = [...prev];
      const [item] = list.splice(dragIndex, 1);
      list.splice(hoverIndex, 0, item);
      return list;
    });
  };
  const buildDefaultViewConfigs = useCallback(() => {
    return views.map((v: any, i: number) => {
      const folder = folders.find((f: any) => f.id === v.folderId);
      const rawSuffix = folder?.suffix || '';
      const ext = getExportImageExtension(folder?.extension);
      return {
        viewId: v.id,
        viewName: v.isMain ? t('view.mainView') : `${t('view.augView')} ${i}`,
        suffix: rawSuffix,
        extension: ext,
        subdir: getDefaultImageSubdir(views.length, v.isMain, i),
        keepOriginal: false,
      };
    });
  }, [views, folders, t]);
  const handleLoadClassFile = async (paths: string[]) => {
    setExplorerConfig(prev => ({ ...prev, open: false }));
    if (paths.length === 0) return;
    setClassFilePath(paths[0]);
    try {
      const { content } = await getFileContent(paths[0]);
      const imported = content.split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean);
      const existing = taxonomyClasses.map((c: any) => c.name);
      const missing = imported.filter((n: string) => !existing.includes(n));
      if (missing.length > 0) {
        alert(`${t('dataExport.classMismatch')}: ${missing.join(', ')}`);
        return;
      }
      setExportClasses([
        ...imported.map((n: string) => ({ ...taxonomyClasses.find((c: any) => c.name === n), selected: true })),
        ...taxonomyClasses.filter((c: any) => !imported.includes(c.name)).map((c: any) => ({ ...c, selected: false }))
      ]);
    } catch {
      alert(t('dataExport.readFailed'));
    }
  };


  const handleExecute = async () => {
    if (!targetDir || sourceLoading) return;
    if (exportStems.length === 0) {
      await showDialog({
        type: 'warning',
        title: t('dataExport.stepScenes.title'),
        description: t('dataExport.stepScenes.noSelection'),
        confirmText: t('common.confirm'),
        hideCancel: true,
      });
      return;
    }

    const selectedClassNames = exportClasses.filter(c => c.selected).map(c => c.name);
    const allowedShapes = Object.entries(shapeSelection).filter(([, v]) => v).map(([s]) => s);
    const operationStartTime = new Date().toISOString();

    try {
      let overwriteTarget = false;
      const dirStatus = await checkDirectoryStatus(targetDir);
        if (dirStatus.exists && !dirStatus.is_dir) {
          await showDialog({
            type: 'danger',
            title: t('dataExport.overwrite.notDirectoryTitle'),
            description: t('dataExport.overwrite.notDirectoryDesc', { path: dirStatus.path || targetDir }),
            confirmText: t('common.confirm'),
            hideCancel: true,
          });
          return;
        }

        if (dirStatus.exists && !dirStatus.is_empty) {
          const sample = (dirStatus.sample_entries || []).join(', ');
          const overwriteTitle = exportMode === 'dataset'
            ? t('dataExport.overwrite.title')
            : t('dataExport.overwrite.annotationTitle');
          const overwriteDescription = exportMode === 'dataset'
            ? t('dataExport.overwrite.description', {
                path: dirStatus.path || targetDir,
                count: dirStatus.entry_count,
                sample: sample || '-',
              })
            : t('dataExport.overwrite.annotationDescription', {
                path: dirStatus.path || targetDir,
                count: dirStatus.entry_count,
                sample: sample || '-',
              });
          const overwriteConfirm = exportMode === 'dataset'
            ? t('dataExport.overwrite.confirm')
            : t('dataExport.overwrite.annotationConfirm');
          const confirmed = await showDialog({
            type: 'danger',
            title: overwriteTitle,
            description: overwriteDescription,
            confirmText: overwriteConfirm,
            cancelText: t('common.cancel'),
          });
          if (!confirmed) return;
          overwriteTarget = true;
      }

      setExportStatus('exporting');
      setIsExporting(true);
      setExportProgress({ current: 0, total: exportStems.length, percent: 0 });

      // 导出端读取的是磁盘 JSON；先等待当前前端修改落盘，避免导出旧标注。
      if (!referencePath) await saveCurrentAnnotations();

      abortControllerRef.current = new AbortController();
      const signal = abortControllerRef.current.signal;

      const view_configs = viewConfigs.map(vc => {
        const view = views.find((v: any) => v.id === vc.viewId);
        const folder = folders.find((f: any) => f.id === view?.folderId);
        return {
          source_suffix: folder?.suffix || '',
          source_extension: folder?.extension || 'tif',
          raw_profile: folder?.rawProfile,
          suffix: vc.suffix,
          extension: vc.extension,
          subdir: vc.subdir,
          keep_original: vc.keepOriginal,
          folder_path: folder?.path || '',
          bands: view?.bands || [1, 2, 3],
          transform: view?.transform || {},
          crop: view?.crop || (view?.transform as any)?.crop || { t: 0, r: 100, b: 100, l: 0 },
          is_main: view?.isMain || false,
        };
      });
      const mdetExportEnabled =
        format === 'yolo' && taskType === 'object_detection' && includeAttributes;

      const buildExportDetails = (result: any, exportedScenes: number) => {
        const details = [
          { label: t('dataExport.result.formatLabel'), value: format.toUpperCase() },
          { label: t('dataExport.result.modeLabel'), value: exportMode },
          { label: t('dataExport.result.imagesLabel'), value: `${exportedScenes}/${exportStems.length}` },
          { label: t('dataExport.result.classesLabel'), value: String(selectedClassNames.length) },
        ];
        if (mdetExportEnabled) {
          details.push({
            label: t('dataExport.result.attributesLabel'),
            value: t('dataExport.result.included'),
          });
        }
        const splitInfo = result?.split || {};
        if (splitInfo.train !== undefined) {
          details.push({
            label: t('dataExport.result.splitLabel'),
            value: `${splitInfo.train}/${splitInfo.val ?? 0}/${splitInfo.test ?? 0}`,
          });
        }
        if (format === 'yolo' && result?.classes_file) {
          details.push({
            label: t('dataExport.result.classesFileLabel'),
            value: String(result.classes_file),
          });
        }
        return details;
      };

      if (exportMode === 'dataset') {
        const result = await exportDataStream({
          source_dirs: [referencePath || workspacePath],
          target_dir: targetDir,
          task_type: taskType,
          format,
          selected_classes: selectedClassNames,
          custom_suffix: annoSuffix,
          extension: annoExtension,
          allowed_shapes: allowedShapes,
          generate_report: false,
          stems: exportStems,
          export_mode: 'dataset',
          anno_subdir: annoSubdir,
          view_configs: view_configs,
          split: { train: splitTrain, val: splitVal, test: splitTest },
          random_seed: randomSeed,
          split_files: { train: splitTrainFile, val: splitValFile, test: splitTestFile },
          split_content_mode: splitContentMode,
          overwrite_target: overwriteTarget,
          include_unlabeled_images: true,
          export_attributes: mdetExportEnabled,
          attributes_file: mdetExportEnabled ? (attributeExportFile || undefined) : undefined,
        }, updateExportProgress, signal);

        completeExportProgress();
        if (!signal.aborted) {
          setExportStatus('done');
          const exported = result?.exported ?? exportStems.length;
          await showDialog({
            type: 'success',
            title: t('dataExport.success'),
            result: {
              operation: t('dataExport.operationDataset', { format: format.toUpperCase() }),
              startTime: operationStartTime,
              endTime: new Date().toISOString(),
              details: buildExportDetails(result, exported),
            },
          });
          onClose?.();
        }
      } else {
        const result = await exportDataStream({
          source_dirs: [referencePath || workspacePath],
          target_dir: targetDir,
          task_type: taskType,
          format,
          selected_classes: selectedClassNames,
          custom_suffix: annoSuffix,
          extension: annoExtension,
          allowed_shapes: allowedShapes,
          generate_report: generateReport,
          stems: exportStems,
          export_mode: 'annotation',
          split_content_mode: splitContentMode,
          overwrite_target: overwriteTarget,
          include_unlabeled_images: true,
          export_attributes: mdetExportEnabled,
          attributes_file: mdetExportEnabled ? (attributeExportFile || undefined) : undefined,
        }, updateExportProgress, signal);

        completeExportProgress();
        if (!signal.aborted) {
          setExportStatus('done');
          const exported = result?.exported;
          await showDialog({
            type: 'success',
            title: t('dataExport.success'),
            result: {
              operation: t('dataExport.operationAnnotation', { format: format.toUpperCase() }),
              startTime: operationStartTime,
              endTime: new Date().toISOString(),
              details: buildExportDetails(result, exported ?? exportStems.length),
            },
          });
          onClose?.();
        }
      }
    } catch (err: any) {
      if (err.name === 'AbortError') return;
      setExportStatus('error');
      await showDialog({
        type: 'danger',
        title: t('common.failed'),
        result: {
          operation: t(
            exportMode === 'dataset'
              ? 'dataExport.operationDataset'
              : 'dataExport.operationAnnotation',
            { format: format.toUpperCase() },
          ),
          startTime: operationStartTime,
          endTime: new Date().toISOString(),
          details: [
            { label: t('dataExport.result.targetLabel'), value: targetDir },
          ],
          note: err.message || t('common.failed'),
        },
        confirmText: t('common.confirm'),
        hideCancel: true,
      });
      setTimeout(() => setExportStatus('idle'), 3000);
    } finally {
      setIsExporting(false);
      abortControllerRef.current = null;
    }
  };

  const handleCancelExport = () => {
    abortControllerRef.current?.abort();
    setIsExporting(false);
    setExportStatus('idle');
  };
  
  const checkedNames = useMemo(() => exportClasses.filter(c => c.selected).map(c => c.name), [exportClasses]);

  // ==========================================
  // 渲染右侧内容
  // ==========================================
  const renderStepContent = () => {
    switch (activeStep) {
      case 'task':
        return (
          <div className="space-y-5">

            {/* 1. Export Mode - 最上面，卡片选择 */}
            <div>
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">
                {t('dataExport.stepTask.exportMode')}
              </Label>
              <div className="grid grid-cols-2 gap-3">
                {[
                  {
                    id: 'annotation',
                    icon: FileText,
                    title: t('dataExport.stepTask.annotation'),
                    desc: t('dataExport.stepTask.annoOnly'),
                  },
                  {
                    id: 'dataset',
                    icon: Image,
                    title: t('dataExport.stepTask.data'),
                    desc: t('dataExport.stepTask.dataFull'),
                  },
                ].map(({ id, icon: Icon, title, desc }) => (
                  <div
                    key={id}
                    onClick={() => setExportMode(id as 'annotation' | 'dataset')}
                    className={`flex items-start gap-3 p-4 rounded-xl border-2 cursor-pointer transition-all ${
                      exportMode === id
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                    }`}
                  >
                    <div className={`p-2 rounded-lg shrink-0 ${
                      exportMode === id ? 'bg-primary/10' : 'bg-muted'
                    }`}>
                      <Icon className={`w-5 h-5 ${exportMode === id ? 'text-primary' : 'text-muted-foreground'}`} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold">{title}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5 leading-relaxed">{desc}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="h-px bg-border" />

            {/* 2. Task - 卡片选择 */}
            <div>
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">
                {t('dataExport.stepTask.task')}
              </Label>
              <div className="grid grid-cols-2 gap-2">
                {Object.entries(SUPPORTED_TASKS)
                  .filter(([, info]) => !info.importOnly)
                  .map(([id, info]) => (
                  <div
                    key={id}
                    onClick={() => setTaskType(id as TaskType)}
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

            {/* 3. Format - 卡片选择 */}
            <div>
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3 block">
                {t('dataExport.stepTask.format')}
              </Label>
              <div className="flex flex-wrap gap-2">
                {SUPPORTED_TASKS[taskType]?.formats.map(fId => (
                  <div
                    key={fId}
                    onClick={() => setFormat(fId)}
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

          </div>
        );

      case 'scenes':
        return (
          <div className="space-y-4">
            {labelFolders.length > 0 && (
              <label className="flex items-center gap-2 text-xs">
                {t('dataPreload.views.labelSource')}
                <select className="min-w-0 rounded border bg-background p-1.5" value={referencePath}
                  disabled={isExporting} onChange={event => setLabelSource(event.target.value)}>
                  <option value="">{t('dataPreload.workspace.mainWorkspaceSource')}</option>
                  {labelFolders.map(path => <option key={path} value={path}>{path}</option>)}
                </select>
                {sourceLoading && <span>{t('dataPreload.views.labelStatsLoading')}</span>}
                {referenceIndex && referenceIndex.size < stems.length && (
                  <span className="text-muted-foreground">
                    {t('dataPreload.views.labelMissingScenes', { count: stems.length - referenceIndex.size })}
                  </span>
                )}
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-[10px]"
                onClick={selectThroughCurrentStem}
                disabled={currentStemIndex < 0}
                title={currentStemIndex < 0 ? t('dataExport.stepScenes.currentUnavailable') : undefined}
              >
                {t('dataExport.stepScenes.selectToCurrent')}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[10px]" onClick={selectAllStems}>
                {t('dataExport.stepScenes.selectAll')}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[10px]" disabled={sourceLoading} onClick={selectNonEmptyStems}>
                {t('dataExport.stepScenes.selectNonEmpty')}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[10px]" onClick={clearSelectedStems}>
                {t('dataExport.stepScenes.clear')}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 text-[10px]" onClick={invertSelectedStems}>
                {t('dataExport.stepScenes.invert')}
              </Button>
            </div>

            <div className="rounded-xl border bg-muted/20 overflow-hidden">
              <div className="px-3 py-2 border-b bg-background/70 text-[10px] text-muted-foreground flex items-center justify-between">
                <span>{t('dataExport.stepScenes.listTitle')}</span>
                <span className="font-mono">{stems.length}</span>
              </div>
              <div className="max-h-[520px] overflow-y-auto p-2 space-y-1 custom-scrollbar">
                {stems.map((stem, index) => {
                  const isSelected = selectedStemSet.has(stem);
                  const isCurrent = stem === currentStem;
                  return (
                    <div
                      key={stem}
                      ref={isCurrent ? currentStemItemRef : undefined}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onClick={(event) => handleStemSelection(stem, index, event.shiftKey)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          handleStemSelection(stem, index, event.shiftKey);
                        }
                      }}
                      className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                        isSelected
                          ? 'bg-primary/5 border-primary/30 text-foreground'
                          : 'bg-background/50 border-transparent text-muted-foreground hover:bg-background hover:border-border'
                      }`}
                      title={t('dataExport.stepScenes.itemHint')}
                    >
                      <Checkbox checked={isSelected} className="pointer-events-none shrink-0" />
                      <span className="w-8 shrink-0 text-right text-[10px] font-mono text-muted-foreground">
                        {index + 1}
                      </span>
                      <span className="min-w-0 truncate font-mono">{stem}</span>
                      {isCurrent && (
                        <span className="ml-auto shrink-0 text-[9px] font-bold text-primary">
                          {t('dataExport.stepScenes.current')}
                        </span>
                      )}
                    </div>
                  );
                })}
                {stems.length === 0 && (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    {t('dataExport.stepScenes.empty')}
                  </div>
                )}
              </div>
            </div>
          </div>
        );

      case 'naming':
        return (
          <div className="space-y-5">

            {/* 预览信息 */}
            <div className="p-4 bg-muted/20 rounded-xl border space-y-2">
              <div className="text-[10px] text-muted-foreground uppercase tracking-wider font-bold">
                {t('dataExport.stepNaming.preview')}
              </div>
              <div className="text-[10px] font-mono text-muted-foreground leading-relaxed">
                {/* 目录名 */}
                <div className="text-muted-foreground/60">
                  {exportMode === 'dataset' ? annoSubdir : '.'}/
                </div>
                {/* 文件列表 */}
                {exportStems.slice(0, 5).map((stem, i) => (
                  <div key={i} className="pl-3">
                    {stem}
                    <span className="text-amber-500">{annoSuffix}</span>
                    <span className="text-primary">{annoExtension}</span>
                  </div>
                ))}
                {exportStems.length > 5 && (
                  <div className="pl-3 text-muted-foreground/50">
                    ... {exportStems.length - 5} {t('dataExport.stepNaming.andMore')}
                  </div>
                )}
              </div>
            </div>

            {/* 配置面板 */}
            <div className="p-5 rounded-xl border bg-muted/20 space-y-4">

              {/* 标题行：Annotation Naming + Reset */}
              {exportMode === 'dataset' && (
                <Field label={t('dataExport.stepNaming.subdir')}>
                  <Input
                    value={annoSubdir}
                    onChange={(e) => setAnnoSubdir(e.target.value)}
                    className="h-9 text-xs font-mono"
                    placeholder="labels"
                  />
                </Field>
              )}

              <Field label={t('dataExport.stepNaming.suffix')}>
                <Input
                  value={annoSuffix}
                  onChange={(e) => setAnnoSuffix(e.target.value)}
                  className="h-9 text-xs font-mono"
                  placeholder={t('dataExport.stepNaming.suffixExample')}
                />
              </Field>

              <div>
                <Label className="text-[10px] text-muted-foreground mb-2 block">
                  {t('dataExport.stepNaming.extension')}
                </Label>
                <div className="flex flex-wrap gap-2">
                  {FORMAT_DETAILS[format]?.extensions.map(ext => {
                    const isSingle = FORMAT_DETAILS[format].extensions.length === 1;
                    return (
                      <div
                        key={ext}
                        onClick={() => !isSingle && setAnnoExtension(ext)}
                        className={`p-3 rounded-xl border-2 text-center min-w-[80px] transition-all ${
                          annoExtension === ext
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
              </div>
            </div>
          </div>
        );
      
      case 'images':
        return (
          <div className="space-y-5">

            {/* 预览信息 — 所有 View 合并展示 */}
            <div className="p-4 bg-muted/20 rounded-xl border space-y-3">
              <div className="text-[10px] text-muted-foreground uppercase tracking-wider font-bold">
                {t('dataExport.stepNaming.preview')}
              </div>
              {viewConfigs.map(vc => (
                <div key={vc.viewId} className="space-y-1">
                  <div className="text-[10px] font-mono text-muted-foreground/60">
                    {exportMode === 'dataset' ? vc.subdir : '.'}/
                  </div>
                  <div className="text-[10px] font-mono text-muted-foreground leading-relaxed">
                    {exportStems.slice(0, 3).map((stem, i) => (
                      <div key={i} className="pl-3">
                        {stem}
                        <span className="text-amber-500">{vc.suffix}</span>
                        <span className="text-primary">{vc.extension}</span>
                      </div>
                    ))}
                    {exportStems.length > 3 && (
                      <div className="pl-3 text-muted-foreground/50">
                        ... {exportStems.length - 3} {t('dataExport.stepNaming.andMore')}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* 配置面板 */}
            {viewConfigs.map(vc => (
              <div key={vc.viewId} className="p-5 rounded-xl border bg-muted/20 space-y-4">

                {/* 标题行 */}
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                    {vc.viewName}
                  </Label>
                </div>

                {/* Suffix + Extension 同行 */}
                <div className="grid grid-cols-2 gap-4">
                  <Field label={t('dataExport.stepNaming.suffix')}>
                    <Input
                      value={vc.suffix}
                      onChange={(e) => updateViewConfig(vc.viewId, { suffix: e.target.value })}
                      className="h-9 text-xs font-mono"
                      placeholder={t('dataExport.stepNaming.suffixExample')}
                    />
                  </Field>

                  <div>
                    <Label className="text-[10px] text-muted-foreground mb-1.5 block">
                      {t('dataExport.stepNaming.extension')}
                    </Label>
                    <div className="flex flex-wrap gap-1.5">
                      {IMAGE_OUTPUT_EXTENSIONS.map(ext => (
                        <div
                          key={ext}
                          onClick={() => updateViewConfig(vc.viewId, { extension: ext })}
                          className={`px-3 py-2 rounded-lg border-2 text-center cursor-pointer transition-all ${
                            vc.extension === ext
                              ? 'border-primary bg-primary/5 shadow-sm'
                              : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                          }`}
                        >
                          <div className="text-[10px] font-mono font-bold">{ext}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Subdir（仅 dataset 模式） */}
                {exportMode === 'dataset' && (
                  <Field label={t('dataExport.stepNaming.subdir')}>
                    <Input
                      value={vc.subdir}
                      onChange={(e) => updateViewConfig(vc.viewId, { subdir: e.target.value })}
                      className="h-9 text-xs font-mono"
                      placeholder={views.length === 1 ? 'images' : (vc.viewName.startsWith(t('view.mainView')) ? 'main' : 'aug')}
                    />
                  </Field>
                )}
              </div>
            ))}
          </div>
        );
        
      case 'split':
      {
        const p1 = splitTrain;
        const p2 = splitTrain + splitVal;
        const sliderGradient = `linear-gradient(to right,
          #3b82f6 0%, #3b82f6 ${p1}%,
          #f59e0b ${p1}%, #f59e0b ${p2}%,
          #ef4444 ${p2}%, #ef4444 100%
        )`;

        // Seeded shuffle preview — mirrors backend 0%-aware split logic
        const seededRand = (seed: number) => { let s = seed | 0; return () => { s = (s * 1664525 + 1013904223) | 0; return (s >>> 0) / 4294967296; }; };
        const rng = seededRand(randomSeed);
        const previewShuffled = [...exportStems].sort();
        for (let i = previewShuffled.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [previewShuffled[i], previewShuffled[j]] = [previewShuffled[j], previewShuffled[i]]; }
        const totalN = exportStems.length;
        let nTrain2 = splitTrain > 0 ? Math.floor(totalN * splitTrain / 100) : 0;
        let nVal2 = splitVal > 0 ? Math.floor(totalN * splitVal / 100) : 0;
        let nTest2 = splitTest > 0 ? Math.floor(totalN * splitTest / 100) : 0;
        const rem = totalN - nTrain2 - nVal2 - nTest2;
        if (rem > 0) {
          const ranked = [{p: splitTrain, n: 'train'}, {p: splitVal, n: 'val'}, {p: splitTest, n: 'test'}].sort((a, b) => b.p - a.p);
          const target = ranked.find(r => r.p > 0);
          if (target) {
            if (target.n === 'train') nTrain2 += rem;
            else if (target.n === 'val') nVal2 += rem;
            else nTest2 += rem;
          }
        }
        const previewTrain = previewShuffled.slice(0, nTrain2);
        const previewVal = previewShuffled.slice(nTrain2, nTrain2 + nVal2);
        const previewTest = previewShuffled.slice(nTrain2 + nVal2, nTrain2 + nVal2 + nTest2);

        const mainView = views.find((v: any) => v.isMain);
        const mainVc = mainView ? viewConfigs.find(vc => vc.viewId === mainView.id) : viewConfigs[0];
        const fmtStem = (s: string) => splitContentMode === 'main_view'
          ? `${s}${mainVc?.suffix || ''}${mainVc?.extension || '.jpg'}`
          : s;

        return (
          <div className="space-y-5">
            {/* 预览: 文件结构 */}
            <div className="p-4 bg-muted/20 rounded-xl border space-y-2">
              <div className="text-[10px] text-muted-foreground uppercase tracking-wider font-bold">
                {t('dataExport.stepSplit.preview')}
              </div>
              <div className="text-[10px] font-mono text-muted-foreground leading-relaxed space-y-1">
                <div className="text-muted-foreground/60">{annoSubdir}/</div>
                {viewConfigs.map(vc => (
                  <div key={vc.viewId} className="text-muted-foreground/60">{vc.subdir}/</div>
                ))}
                {splitTrain > 0 && <div className="text-blue-500">{splitTrainFile}</div>}
                {splitVal > 0 && <div className="text-amber-500">{splitValFile}</div>}
                {splitTest > 0 && <div className="text-red-500">{splitTestFile}</div>}
              </div>
            </div>

            {/* 预览: 文件内容 */}
            <div className="p-4 bg-muted/20 rounded-xl border space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider font-bold">
                  Split File Entries
                </div>
                <span className="text-[9px] text-muted-foreground font-mono">
                  {splitContentMode === 'main_view' ? t('dataExport.stepSplit.mainViewNames') : t('dataExport.stepSplit.sceneGroupNames')}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {([
                  { label: splitTrainFile, color: 'text-blue-500', border: 'border-blue-200 dark:border-blue-900/30', bg: 'bg-blue-50/50 dark:bg-blue-950/20', stems: previewTrain },
                  { label: splitValFile, color: 'text-amber-500', border: 'border-amber-200 dark:border-amber-900/30', bg: 'bg-amber-50/50 dark:bg-amber-950/20', stems: previewVal },
                  { label: splitTestFile, color: 'text-red-500', border: 'border-red-200 dark:border-red-900/30', bg: 'bg-red-50/50 dark:bg-red-950/20', stems: previewTest },
                ] as const).map(col => (
                  <div key={col.label} className={`rounded border ${col.border} ${col.bg} p-2`}>
                    <div className={`text-[9px] font-bold ${col.color} mb-1.5`}>{col.label}</div>
                    <div className="text-[9px] font-mono text-muted-foreground leading-relaxed space-y-0.5">
                      {col.stems.length === 0 ? (
                        <span className="italic opacity-50">{t('dataExport.stepSplit.empty')}</span>
                      ) : (
                        col.stems.slice(0, 6).map(s => (
                          <div key={s} className="truncate">{fmtStem(s)}</div>
                        ))
                      )}
                      {col.stems.length > 6 && (
                        <div className="text-muted-foreground/50">+{col.stems.length - 6} more</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 配置面板 */}
            <div className="p-5 rounded-xl border bg-muted/20 space-y-5">
              {/* 三列百分比 + 文件数 */}
              <div className="grid grid-cols-3 gap-4 text-center">
                <div className="space-y-0.5">
                  <div className="text-2xl font-bold text-blue-500">{splitTrain}%</div>
                  <div className="text-[10px] text-muted-foreground">{t('dataExport.stepSplit.train')}</div>
                  <div className="text-[10px] font-mono text-blue-500">
                    {Math.round(exportStems.length * splitTrain / 100)} {t('dataExport.stepSplit.files')}
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div className="text-2xl font-bold text-amber-500">{splitVal}%</div>
                  <div className="text-[10px] text-muted-foreground">{t('dataExport.stepSplit.val')}</div>
                  <div className="text-[10px] font-mono text-amber-500">
                    {Math.round(exportStems.length * splitVal / 100)} {t('dataExport.stepSplit.files')}
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div className="text-2xl font-bold text-red-500">{splitTest}%</div>
                  <div className="text-[10px] text-muted-foreground">{t('dataExport.stepSplit.test')}</div>
                  <div className="text-[10px] font-mono text-red-500">
                    {Math.round(exportStems.length * splitTest / 100)} {t('dataExport.stepSplit.files')}
                  </div>
                </div>
              </div>

              {/* 🌟 Range Slider */}
              <div className="px-1 pt-1 pb-4">
                <Slider
                  range
                  min={0}
                  max={100}
                  step={1}
                  onChange={([v1, v2]: number[]) => {
                    const train = Math.round(v1 * 10) / 10;
                    const val = Math.round((v2 - v1) * 10) / 10;
                    const test = Math.round((100 - v2) * 10) / 10;
                    setSplitTrain(train);
                    setSplitVal(val);
                    setSplitTest(test);
                  }}
                  value={[splitTrain, splitTrain + splitVal]}
                  trackStyle={[
                    { background: 'transparent' },
                    { background: 'transparent' },
                  ]}
                  handleStyle={[
                    { borderColor: '#3b82f6', background: '#fff', width: 18, height: 18, marginTop: -5, boxShadow: '0 2px 4px rgba(0,0,0,0.1)' },
                    { borderColor: '#f59e0b', background: '#fff', width: 18, height: 18, marginTop: -5, boxShadow: '0 2px 4px rgba(0,0,0,0.1)' },
                  ]}
                  railStyle={{ background: sliderGradient, height: 8, borderRadius: 4 }}
                />
              </div>

              <div className="h-px bg-border" />

              {/* Split File Content Mode */}
              <div>
                <Label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider mb-2 block">
                  {t('dataExport.stepSplit.splitContent')}
                </Label>
                <div className="grid grid-cols-2 gap-3">
                  <div
                    onClick={() => setSplitContentMode('stem')}
                    className={`p-3 rounded-xl border-2 cursor-pointer text-center transition-all ${
                      splitContentMode === 'stem'
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                    }`}
                  >
                    <div className={`text-xs font-bold ${splitContentMode === 'stem' ? 'text-primary' : 'text-foreground'}`}>
                      {t('dataExport.stepSplit.sceneGroup')}
                    </div>
                    <div className="text-[9px] text-muted-foreground mt-0.5 font-mono">
                      e.g. DJI_0008
                    </div>
                  </div>
                  <div
                    onClick={() => setSplitContentMode('main_view')}
                    className={`p-3 rounded-xl border-2 cursor-pointer text-center transition-all ${
                      splitContentMode === 'main_view'
                        ? 'border-primary bg-primary/5 shadow-sm'
                        : 'border-border hover:border-muted-foreground/30 hover:bg-muted/30'
                    }`}
                  >
                    <div className={`text-xs font-bold ${splitContentMode === 'main_view' ? 'text-primary' : 'text-foreground'}`}>
                      {t('view.mainView')}
                    </div>
                    <div className="text-[9px] text-muted-foreground mt-0.5 font-mono">
                      e.g. DJI_0008.jpg
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      }

      case 'shapes':
        return (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-5">

              {/* Shape Filter 面板 */}
              <div className="p-5 rounded-xl border bg-muted/20 space-y-3">
                <Label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                  {t('dataExport.stepShapes.shapeFilter')}
                </Label>
                <div className="space-y-1">
                  {ALL_SHAPES.map(shape => {
                    const status = TASK_SHAPE_MAPPINGS[taskType]?.[shape] || 'incompatible';
                    const disabled = status === 'incompatible';
                    return (
                      <div key={shape}
                        onClick={() => !disabled && setShapeSelection(prev => ({ ...prev, [shape]: !prev[shape] }))}
                        className={`flex items-center justify-between p-2 rounded border text-xs transition-colors ${
                          disabled ? 'opacity-30 bg-muted cursor-not-allowed' : 'cursor-pointer hover:border-primary bg-background'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Checkbox checked={shapeSelection[shape]} disabled={disabled} className="pointer-events-none" />
                          <span className="font-medium capitalize">{shape.replace('_', ' ')}</span>
                        </div>
                        {status === 'convertible' && !disabled && (
                          <span className="text-[9px] text-amber-600 bg-amber-100 dark:bg-amber-900/30 px-1.5 py-0.5 rounded font-bold">{t('dataExport.stepShapes.convert')}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Class Order 面板 */}
              <div className="p-5 rounded-xl border bg-muted/20 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wider">
                    {t('dataExport.stepShapes.classOrder')}
                  </Label>
                </div>

                {/* Class Source */}
                <div className="flex items-center gap-4 text-[10px]">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="radio" checked={classSource === 'panel'} onChange={() => setClassSource('panel')} className="text-primary" />{t('dataExport.stepShapes.panel')}
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="radio" checked={classSource === 'file'} onChange={() => setClassSource('file')} className="text-primary" />{t('dataExport.stepShapes.file')}
                  </label>
                </div>
                {classSource === 'file' && (
                  <div className="relative">
                    <Input value={classFilePath} readOnly placeholder={t('dataExport.selectClassFile')}
                      className="h-8 text-[10px] pr-8 font-mono cursor-pointer"
                      onClick={() => setExplorerConfig({ open: true, type: 'file', target: 'class_file', initialPath: classFilePath })} />
                    <FileText className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                  </div>
                )}

                {/* 类别列表 */}
                <div className="space-y-1 max-h-[350px] overflow-y-auto">
                  {exportClasses.map((cls, index) => {
                    const displayId = cls.selected ? checkedNames.indexOf(cls.name) : '-';
                    return (
                      <div key={cls.name} draggable
                        onDragStart={(e) => e.dataTransfer.setData('index', String(index))}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => moveClass(Number(e.dataTransfer.getData('index')), index)}
                        className={`flex items-center gap-2 p-2 rounded border text-xs transition-colors ${
                          cls.selected ? 'bg-background border-border' : 'bg-muted/50 opacity-60'
                        }`}
                      >
                        <GripVertical className="w-3.5 h-3.5 text-muted-foreground cursor-grab shrink-0" />
                        <Checkbox checked={cls.selected}
                          onCheckedChange={(v) => setExportClasses(prev => prev.map((c, i) => i === index ? { ...c, selected: !!v } : c))} />
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: cls.color }} />
                        <span className="flex-1 truncate font-medium">{cls.name}</span>
                        <span className={`text-[10px] w-8 text-right ${cls.selected ? 'text-primary font-bold' : 'text-muted-foreground'}`}>
                          {t('dataExport.stepShapes.classId')}: {displayId}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* YOLO 多属性检测 (mdet) 导出 */}
            {format === 'yolo' && taskType === 'object_detection' && (
              <div className="p-5 rounded-xl border bg-muted/20 space-y-3">
                <div className="flex items-center gap-2">
                  <Checkbox
                    checked={includeAttributes}
                    onCheckedChange={(checked) => setIncludeAttributes(Boolean(checked))}
                  />
                  <div className="space-y-1">
                    <Label className="text-xs font-bold">
                      {t('dataExport.stepShapes.includeAttributes')}
                    </Label>
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      {t('dataExport.stepShapes.includeAttributesDesc')}
                    </p>
                  </div>
                </div>
                {includeAttributes && (
                  <div className="relative pt-1">
                    <Input value={attributeExportFile} readOnly
                      placeholder={t('dataExport.stepShapes.selectAttributesFile')}
                      className="h-8 text-[10px] pr-8 font-mono cursor-pointer"
                      onClick={() => setExplorerConfig({
                        open: true, type: 'file', target: 'attributes_file', initialPath: attributeExportFile,
                      })} />
                    <FileText className="absolute right-2.5 bottom-2.5 w-3.5 h-3.5 text-muted-foreground pointer-events-none" />
                  </div>
                )}
              </div>
            )}
          </div>
        );

      case 'target':
        return (
          <div className="space-y-5">
            <Field label={t('dataExport.stepTarget.targetFolder')}>
              <div className="relative">
                <Input value={targetDir} onChange={(e) => setTargetDir(e.target.value)}
                  placeholder={t('dataExport.stepTarget.targetFolder')}
                  className="h-9 text-xs pr-9 font-mono" />
                <button
                  onClick={() => setExplorerConfig({ open: true, type: 'dir', target: 'target_dir', initialPath: targetDir })}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <FolderSearch size={14} />
                </button>
              </div>
            </Field>
            <div onClick={() => setGenerateReport(!generateReport)}
              className="flex items-center gap-3 p-4 rounded-lg border cursor-pointer hover:border-primary transition-colors"
            >
              <Checkbox checked={generateReport} className="pointer-events-none" />
              <div>
                <Label className="text-sm font-bold cursor-pointer">{t('dataExport.stepTarget.generateReport')}</Label>
                <p className="text-[10px] text-muted-foreground mt-0.5">{t('dataExport.stepTarget.reportHint')}</p>
              </div>
            </div>
            {!targetDir && (
              <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950 border border-amber-200 rounded-lg">
                <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <p className="text-xs text-amber-700 dark:text-amber-300">{t('dataExport.stepTarget.targetRequired')}</p>
              </div>
            )}
          </div>
        );

      default:
        return null;
    }
  };

  // 更新单个 View 配置
  const updateViewConfig = useCallback((viewId: string, updates: Partial<ViewExportConfig>) => {
    setViewConfigs(prev => prev.map(c => c.viewId === viewId ? { ...c, ...updates } : c));
  }, []);

// Card 3: Image Output 初始化
useEffect(() => {
  if (views.length === 0) return;
  const configs: ViewExportConfig[] = views.map((v: any, i: number) => {
    const folder = folders.find((f: any) => f.id === v.folderId);
    return {
      viewId: v.id,
      viewName: v.isMain ? t('view.mainView') : `${t('view.augView')} ${i}`,
      suffix: folder?.suffix || '',
      extension: getExportImageExtension(folder?.extension),
      subdir: getDefaultImageSubdir(views.length, v.isMain, i),
      keepOriginal: false,
    };
  });
  setViewConfigs(configs);
}, [views, folders, t]);

useEffect(() => {
  if (views.length === 0) return;
  setSplitContentMode(getDefaultSplitContentMode(views.length));
}, [views.length]);
  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* 主体：左右分栏 */}
      <div className="flex flex-1 min-h-0">
        
        {/* 左侧导航 */}
        <div className="w-[200px] shrink-0 border-r border-border bg-muted/20 flex flex-col">
          <div className="flex-1 overflow-y-auto p-3">
            {visibleSteps.map((step) => {
              const status = getStepStatus(step.id);
              return (
                <button
                  key={step.id}
                  onClick={() => setActiveStep(step.id)}
                  className={`w-full flex items-stretch text-left transition-all mb-0.5 rounded-lg overflow-hidden ${
                    status === 'current' ? 'bg-primary/5' : 'hover:bg-muted'
                  }`}
                >
                  {/* 竖条指示器 */}
                  <div
                    className={`w-1 shrink-0 rounded-full my-1.5 ml-1 transition-colors ${
                      status === 'done'     ? 'bg-emerald-400' :
                      status === 'current'  ? 'bg-primary' :
                      step.required && status === 'pending' ? 'bg-red-400' :
                      'bg-muted-foreground/25'
                    }`}
                  />
                  
                  {/* 文字 */}
                  <div className={`flex-1 py-2.5 px-3 min-w-0 text-xs truncate transition-colors ${
                    status === 'current'  ? 'text-primary font-semibold' :
                    status === 'done'     ? 'text-foreground font-medium' :
                    'text-muted-foreground'
                  }`}>
                    {step.label}
                  </div>
                </button>
              );
            })}
          </div>

          {/* 底部图例 */}
          <Legend items={[
            { color: 'bg-red-400', label: t('dataExport.legend.required') },
            { color: 'bg-emerald-400', label: t('dataExport.legend.configured') },
            { color: 'bg-primary', label: t('dataExport.legend.current') },
            { color: 'bg-muted-foreground/25', label: t('dataExport.legend.default') },
          ]} />
        </div>

        {/* 右侧内容 */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
            <div className="max-w-2xl">
              {/* 步骤标题 */}
              <div className="flex items-center justify-between mb-5">
                <h3 className="flex items-center gap-2 text-sm font-bold">
                  <span>{steps.find(s => s.id === activeStep)?.label}</span>
                  {activeStep === 'scenes' && (
                    <span className="font-mono text-xs font-semibold text-primary">
                      {selectedStems.length}/{stems.length}
                    </span>
                  )}
                </h3>
                {(['scenes', 'naming', 'images', 'split', 'shapes'].includes(activeStep)) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (activeStep === 'scenes') {
                        selectAllStems();
                      } else if (activeStep === 'naming') {
                        setAnnoSubdir('labels');
                        setAnnoSuffix('');
                        setAnnoExtension(FORMAT_DETAILS[format]?.defaultExtension || '.txt');
                      } else if (activeStep === 'images') {
                        setViewConfigs(buildDefaultViewConfigs())
                      } else if (activeStep === 'split') {
                        setSplitTrain(DefaultSplitConfig.splitTrain);
                        setSplitVal(DefaultSplitConfig.splitVal);
                        setSplitTest(DefaultSplitConfig.splitTest);
                        setRandomSeed(DefaultSplitConfig.randomSeed);
                        setSplitTrainFile(DefaultSplitConfig.splitTrainFile);
                        setSplitValFile(DefaultSplitConfig.splitValFile);
                        setSplitTestFile(DefaultSplitConfig.splitTestFile);
                        setSplitContentMode(getDefaultSplitContentMode(views.length));
                      } else if (activeStep === 'shapes') {
                        const mapping = TASK_SHAPE_MAPPINGS[taskType];
                        const sel: Record<string, boolean> = {};
                        ALL_SHAPES.forEach(s => { sel[s] = mapping[s] !== 'incompatible'; });
                        setShapeSelection(sel);
                        resetClasses();
                        setIncludeAttributes(false);
                        setAttributeExportFile('');
                      }
                    }}
                    className="h-7 text-[10px]"
                  >
                    <RotateCcw className="w-3 h-3 mr-1" />
                    {t('common.reset')}
                  </Button>
                )}
              </div>

              <div key={activeStep}>
                {renderStepContent()}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 底部按钮 */}
      <div className="flex items-center justify-between p-4 border-t border-border shrink-0">
          {exportStatus === 'exporting' ? (
          <div className="flex items-center gap-3 flex-1 mr-4">
            <OperationProgress
              stageIndex={1}
              stageCount={1}
              stageName={t('dataExport.exporting')}
              current={exportProgress.current}
              total={exportProgress.total || exportStems.length}
              overallPercent={exportProgress.percent}
              stageLabel={t('common.stage')}
            />
          </div>
        ) : exportStatus === 'done' ? (
          <div className="flex items-center gap-2 text-xs text-emerald-600">
            {t('common.success')}
          </div>
        ) : exportStatus === 'error' ? (
          <div className="flex items-center gap-2 text-xs text-red-500">
            {t('common.failed')}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{t('dataExport.readyToExport')} {exportStems.length}/{stems.length}</span>
          </div>
        )}

        <div className="flex items-center gap-3 shrink-0">
          <Button variant="outline" size="sm" onClick={isExporting ? handleCancelExport : onClose}>
            {isExporting ? (
              <>{t('common.stop')}</>
            ) : (
              <>{t('common.cancel')}</>
            )}
          </Button>
          <Button size="sm" className="text-white" onClick={handleExecute}
            disabled={isExporting || sourceLoading || !targetDir || exportStems.length === 0}
          >
            {isExporting ? (
              <>{t('dataExport.exporting')}</>
            ) : (
              <>{t('common.confirm')}</>
            )}
          </Button>
        </div>
      </div>

      {/* 文件浏览器 */}
      <FileExplorerDialog
        open={explorerConfig.open}
        initialPath={explorerConfig.initialPath || '/'}
        selectType={explorerConfig.type}
        onClose={() => setExplorerConfig(prev => ({ ...prev, open: false }))}
        onConfirm={(paths) => {
          if (explorerConfig.target === 'target_dir' && paths.length > 0) setTargetDir(paths[0]);
          else if (explorerConfig.target === 'class_file' && paths.length > 0) handleLoadClassFile(paths);
          else if (explorerConfig.target === 'attributes_file' && paths.length > 0) setAttributeExportFile(paths[0]);
          setExplorerConfig(prev => ({ ...prev, open: false }));
        }}
      />
    </div>
  );
}
