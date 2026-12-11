import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useStore, Annotation } from '../../store/useStore';
import { useTranslation } from 'react-i18next';
import { ObjectEditorPopover } from './annotation/ObjectEditorPopover';
import { LeftToolbar } from './annotation/LeftToolbar';
import { RightPanel } from './annotation/RightPanel';
import { useActionHistory } from '../../hooks/useActionHistory';
import { CanvasView } from './annotation/CanvasView';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Button } from '@/components/ui/button';
import PolyBool from 'polybooljs';
import { AIToolPanel } from './annotation/AIToolPanel';
import {
  initVisionModel,
  predictVisionInteractive,
  checkVisionAIStatus,
  predictVisionAuto,
} from '../../api/client'
import { X, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { createPortal } from 'react-dom';
import { CURSOR_FOCUS, CURSOR_DRAG } from '../../lib/cursors';
import { TAXONOMY_COLORS } from '../../config/colors';
import { readStemAnnotations, reloadProjectAnnotation } from '../../lib/annotationUtils';
import { createAnnotationId } from '../../lib/annotationIds';
import { showDialog } from '../../store/useDialogStore';
import { toast } from '../../store/useToastStore';
import { TrackIdAnnotationModal } from '../modals/TrackIdAnnotationModal';
import { findAnnotationIdsAtPoint, findAnnotationIdsInRect } from '../../lib/annotationHitTest';
import { getShortcutBindings, shortcutMatchesEvent } from '../../lib/shortcuts';

export interface SAMPoint {
  x: number;
  y: number;
  label: 1 | 0; // 1 为正样本，0 为负样本
}

const getControlPoints = (anno: any) => {
  if ((anno.type === 'bbox' || anno.type === 'ellipse' || anno.type === 'circle') && anno.points.length === 2) {
    const [p1, p2] = anno.points;
    return [
      { x: p1.x, y: p1.y, id: 0, type: 'bbox-corner' }, // 左上
      { x: p2.x, y: p1.y, id: 1, type: 'bbox-corner' }, // 右上
      { x: p2.x, y: p2.y, id: 2, type: 'bbox-corner' }, // 右下
      { x: p1.x, y: p2.y, id: 3, type: 'bbox-corner' }  // 左下
    ];
  }
  return anno.points.map((p: any, i: number) => ({ ...p, id: i, type: 'point' }));
};
interface SyncAnnotationProps {
  autoSave: () => Promise<boolean>;
  onOpenTrackIdWindow: () => void;
  onOpenTrackIdMap: () => void;
  trackIdWindowOpen: boolean;
  trackIdMapOpen: boolean;
  onCloseTrackIdWindow: () => void;
}

const RIGHT_PANEL_WIDTH_STORAGE_KEY = 'multianno_annotation_right_panel_width';
const RIGHT_PANEL_MIN_WIDTH = 280;
const RIGHT_PANEL_DEFAULT_WIDTH = 320;
const RIGHT_PANEL_MAX_WIDTH = 560;

const clampRightPanelWidth = (width: number) => Math.min(
  RIGHT_PANEL_MAX_WIDTH,
  Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(width)),
);

const readStoredRightPanelWidth = () => {
  if (typeof window === 'undefined') return RIGHT_PANEL_DEFAULT_WIDTH;
  try {
    const rawStored = window.localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY);
    if (!rawStored) return RIGHT_PANEL_DEFAULT_WIDTH;
    const stored = Number(rawStored);
    return Number.isFinite(stored) ? clampRightPanelWidth(stored) : RIGHT_PANEL_DEFAULT_WIDTH;
  } catch {
    return RIGHT_PANEL_DEFAULT_WIDTH;
  }
};

export function SyncAnnotation({ autoSave, onOpenTrackIdWindow, onOpenTrackIdMap, trackIdWindowOpen, trackIdMapOpen, onCloseTrackIdWindow }: SyncAnnotationProps) {
  const { t } = useTranslation();
  const [formAttributes, setFormAttributes] = useState<Record<string, any>>({});
  const { pushAction, performGlobalUndo, performGlobalRedo, undoCount, redoCount } = useActionHistory();
  // 🌟 安全解构：使用 default value 防止 useStore 还没有彻底更新导致报错
  const state = useStore();
  const {
    views, folders, annotations, addAnnotation, removeAnnotation, addTaxonomyClass,
    viewport, setViewport, currentStem,  theme,
    sceneGroups,
    setCurrentStem,
    taxonomyClasses = [{ id: 'default', name: 'object', color: '#3B82F6' }],
    taxonomyAttributes = [],
    activeAnnotationId = null,
    setActiveAnnotationId = () => {}, // 兜底空函数
    selectedAnnotationIds = [],
    setSelectedAnnotationIds = () => {},
    editorSettings = { showCrosshair: true, showPixelValue: true, showGroupId: false, showTrackId: false },
    tempViewSettings, updateAnnotation,
    setSettingsOpen, aiSettings, setAISettings
  } = state as any; // 使用 as any 兼容可能还未完全写入 AppState 的新字段
  const stems = useStore(s => s.stems);
  const classOrder = useStore((s) => (s as any).classOrder || []);
  const sortedClasses = [...taxonomyClasses].sort((a: any, b: any) => 
    classOrder.indexOf(a.id) - classOrder.indexOf(b.id)
  );
  const drawingEditorTemplate = editorSettings?.drawingObjectEditorTemplate === 'quick'
    ? 'quick'
    : editorSettings?.drawingObjectEditorTemplate === 'custom'
      ? 'custom'
      : 'standard';
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightPanelWidth, setRightPanelWidth] = useState(readStoredRightPanelWidth);
  const [isRightPanelResizing, setIsRightPanelResizing] = useState(false);
  const rightPanelResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const handleRightPanelResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!rightPanelOpen) return;
    event.preventDefault();
    event.stopPropagation();
    rightPanelResizeRef.current = {
      startX: event.clientX,
      startWidth: rightPanelWidth,
    };
    setIsRightPanelResizing(true);
  }, [rightPanelOpen, rightPanelWidth]);

  const handleRightPanelResizeKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!rightPanelOpen) return;
    let nextWidth: number | null = null;
    if (event.key === 'ArrowLeft') nextWidth = rightPanelWidth + 16;
    if (event.key === 'ArrowRight') nextWidth = rightPanelWidth - 16;
    if (event.key === 'Home') nextWidth = RIGHT_PANEL_MIN_WIDTH;
    if (event.key === 'End') nextWidth = RIGHT_PANEL_MAX_WIDTH;
    if (nextWidth === null) return;
    event.preventDefault();
    event.stopPropagation();
    setRightPanelWidth(clampRightPanelWidth(nextWidth));
  }, [rightPanelOpen, rightPanelWidth]);

  useEffect(() => {
    if (!isRightPanelResizing) return;

    const drag = rightPanelResizeRef.current;
    if (!drag) return;

    let pendingWidth: number | null = null;
    let animationFrame: number | null = null;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;

    const applyPendingWidth = () => {
      if (pendingWidth !== null) {
        setRightPanelWidth(pendingWidth);
        pendingWidth = null;
      }
      animationFrame = null;
    };

    const handlePointerMove = (event: PointerEvent) => {
      event.preventDefault();
      pendingWidth = clampRightPanelWidth(drag.startWidth - (event.clientX - drag.startX));
      if (animationFrame === null) {
        animationFrame = window.requestAnimationFrame(applyPendingWidth);
      }
    };

    const stopResize = () => {
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
        animationFrame = null;
      }
      applyPendingWidth();
      rightPanelResizeRef.current = null;
      setIsRightPanelResizing(false);
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);

    return () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
  }, [isRightPanelResizing]);

  useEffect(() => {
    if (isRightPanelResizing) return;
    try {
      window.localStorage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, String(rightPanelWidth));
    } catch {
      // Ignore storage failures; resizing remains available for this session.
    }
  }, [isRightPanelResizing, rightPanelWidth]);

  const hiddenClasses = useStore((s) => (s).hiddenClasses);
  const hiddenAnnotations = useStore((s) => (s).hiddenAnnotations);
  const toggleAnnotationVisibility = useStore((s) => s.toggleAnnotationVisibility);
  const [promptMode, setPromptMode] = useState<'positive' | 'negative' | 'box'>('positive');
  const [activeAITab, setActiveAITab] = useState<'auto' | 'semi' | 'vqa'>('auto');
  const [isAIPanelOpen, setAIPanelOpen] = useState(false);
  const [isAIReady, setIsAIReady] = useState(false);
  const [formTruncated, setFormTruncated] = useState(false);

  // 🌟 修复 2.1：新增装载 Loading 状态与 Reset 函数
  const [isInitializing, setIsInitializing] = useState(false);
  const handleAIReset = () => {
    setIsAIReady(false);
    setAiPrompts([]);
    setTempActiveAnno(null);
  };
  const [autoResultMsg, setAutoResultMsg] = useState('');
  const [sourceMode, setSourceMode] = useState<'raw' | 'view'>('view');
  const [aiPrompts, setAiPrompts] = useState<SAMPoint[]>([]);
  const [isPredicting, setIsPredicting] = useState(false);
  const [mouseQuad, setMouseQuad] = useState<Record<string, { tl: boolean, tr: boolean }>>({});
  const [selectedAIViewId, setSelectedAIViewId] = useState<string>(views[0]?.id || '');
  type ToolType = 'select' | 'pan' | 'bbox' | 'polygon' | 'point' | 'line' | 'ellipse' | 'circle' | 'lasso' | 'freemask' | 'rbbox' | 'cuboid' | 'ai_anno' | 'cut' | 'cutout';
  const [clipboard, setClipboard] = useState<Annotation | null>(null);
  const [pasteOffset, setPasteOffset] = useState(0);
  const [tool, setTool] = useState<ToolType>('pan');
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawStep, setDrawStep] = useState(0);
// 🌟 补充拖拽与光标的状态
  const [cursorStyle, setCursorStyle] = useState('default');
// 🌟 1. 新增：用于记录当前正在拖拽的顶点信息，以及拖拽时的临时图形状态
  const [dragVertex, setDragVertex] = useState<{ index: number, type: 'point' | 'edge' } | null>(null);
  const [tempActiveAnno, setTempActiveAnno] = useState<any>(null);
  type SelectionGesture = {
    startX: number;
    startY: number;
    startClientX: number;
    startClientY: number;
    currentX: number;
    currentY: number;
    hitIds: string[];
    viewId?: string;
    isBoxSelecting: boolean;
  };
  const selectionGestureRef = useRef<SelectionGesture | null>(null);
  const [selectionBox, setSelectionBox] = useState<{
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    viewId?: string;
  } | null>(null);

  const [currentPoints, setCurrentPoints] = useState<{ x: number, y: number }[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
// 🌟 记录鼠标在主视图/全局坐标系下的位置
  const [hoverPos, setHoverPos] = useState<{ x: number, y: number } | null>(null);
// 🌟 新增：漫游 (Pan) 状态记录
  const [isPanning, setIsPanning] = useState(false);
  const labelSourcePaths = useStore(state => JSON.stringify(
    [...new Set(state.views.map(view => view.labelSource)
      .filter(source => source && source !== 'workspace' && source !== 'none'))],
  ));
  const [referenceLabels, setReferenceLabels] = useState<{
    stem: typeof currentStem;
    sources: Record<string, Awaited<ReturnType<typeof readStemAnnotations>>['annotations'] | null>;
  }>();

  useEffect(() => {
    if (!currentStem) return;
    let cancelled = false;
    const paths: string[] = JSON.parse(labelSourcePaths);
    void Promise.all(paths.map(async path => {
      try {
        return [path, (await readStemAnnotations(currentStem, path, true)).annotations] as const;
      } catch {
        return [path, null] as const;
      }
    })).then(entries => {
      if (!cancelled) setReferenceLabels({ stem: currentStem, sources: Object.fromEntries(entries) });
    });
    return () => { cancelled = true; };
  }, [currentStem, labelSourcePaths]);
  const [panStart, setPanStart] = useState({ mouseX: 0, mouseY: 0, panX: 0, panY: 0 });
  // 🌟 新增：编辑器设置状态
  // Popover state
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState({ x: 0, y: 0 });
  const [pendingAnnotation, setPendingAnnotation] = useState<any>(null);
  const [floatingObjectEditor, setFloatingObjectEditor] = useState<{
    annotationId: string;
    x: number;
    y: number;
  } | null>(null);

  // 🌟 新增：单视图专注模式状态
  const [focusedViewId, setFocusedViewId] = useState<string | null>(null);
  const [sceneSubset, setSceneSubset] = useState<string[] | null>(null);
  const sceneSubsetRef = useRef<string[] | null>(null);
  const updateSceneSubset = useCallback((subset: string[] | null) => {
    sceneSubsetRef.current = subset;
    setSceneSubset(subset);
  }, []);
  const focusedLabelSource = views.find(view => view.id === focusedViewId)?.labelSource;
  const focusedReference = Boolean(focusedLabelSource && focusedLabelSource !== 'workspace' && focusedLabelSource !== 'none');
  const focusedReferenceObjects = useMemo(() => {
    if (!focusedLabelSource || !focusedReference) return undefined;
    const view = views.find(item => item.id === focusedViewId);
    const transform = view?.transform;
    const items = referenceLabels?.stem === currentStem ? referenceLabels?.sources[focusedLabelSource] : undefined;
    return (items ?? []).map(annotation => ({
      ...annotation,
      points: annotation.points.map(point => ({
        x: point.x * (transform?.scaleX ?? 1) + (transform?.offsetX ?? 0),
        y: point.y * (transform?.scaleY ?? 1) + (transform?.offsetY ?? 0),
      })),
    }));
  }, [focusedLabelSource, focusedReference, focusedViewId, referenceLabels, currentStem, views]);
  
  // 🌟 史诗级升级：多图层管理引擎
  const [layerOrder, setLayerOrder] = useState<string[]>([]); // 控制渲染 Z-Index 顺序
  const [visibleLayers, setVisibleLayers] = useState<Record<string, boolean>>({}); // 控制其他图层的显示
  const [layerConfigs, setLayerConfigs] = useState<Record<string, { mode: 'opacity' | 'swipeX' | 'swipeY', value: number }>>({}); // 独立控制每个图层的特效
  const [activeControlLayer, setActiveControlLayer] = useState<string>(''); // 顶部控制条当前选中的图层
  type RenderState = 'loading' | 'ready';
  const [renderState, setRenderState] = useState<RenderState>('ready');
  const [isRefreshingAnnotations, setIsRefreshingAnnotations] = useState(false);
  useEffect(() => {
      setRenderState('loading');
  }, [currentStem]);

  // CanvasView 图片加载完成
  const handleImageLoaded = useCallback(() => {
      setRenderState('ready');
  }, []);
// 🌟 2. 新增：原生纯 JS 多边形折线切割算法
  const splitPolygonPureJS = (poly: {x: number, y: number}[], line: {x: number, y: number}[]) => {
    const getIntersection = (A: any, B: any, C: any, D: any) => {
        const denom = (D.y - C.y)*(B.x - A.x) - (D.x - C.x)*(B.y - A.y);
        if (denom === 0) return null;
        const ua = ((D.x - C.x)*(A.y - C.y) - (D.y - C.y)*(A.x - C.x)) / denom;
        const ub = ((B.x - A.x)*(A.y - C.y) - (B.y - A.y)*(A.x - C.x)) / denom;
        if (ua >= 0 && ua <= 1 && ub >= 0 && ub <= 1) return { x: A.x + ua*(B.x - A.x), y: A.y + ua*(B.y - A.y) };
        return null;
    };

    let intersections = [];
    for(let i = 0; i < line.length - 1; i++) {
        for(let j = 0; j < poly.length; j++) {
            const intersect = getIntersection(line[i], line[i+1], poly[j], poly[(j+1) % poly.length]);
            if(intersect) intersections.push({ pt: intersect, polyIdx: j, lineIdx: i });
        }
    }
    
    // 必须有确切的穿入和穿出点才能分割
    if (intersections.length < 2) return null;
    
    const first = intersections[0];
    const last = intersections[intersections.length - 1];

    // 构建第一个子多边形
    let poly1 = [first.pt];
    let idx1 = (first.polyIdx + 1) % poly.length;
    while (idx1 !== (last.polyIdx + 1) % poly.length) {
        poly1.push(poly[idx1]);
        idx1 = (idx1 + 1) % poly.length;
    }
    poly1.push(last.pt);
    for (let k = last.lineIdx; k > first.lineIdx; k--) poly1.push(line[k]);

    // 构建第二个子多边形
    let poly2 = [last.pt];
    let idx2 = (last.polyIdx + 1) % poly.length;
    while (idx2 !== (first.polyIdx + 1) % poly.length) {
        poly2.push(poly[idx2]);
        idx2 = (idx2 + 1) % poly.length;
    }
    poly2.push(first.pt);
    for (let k = first.lineIdx + 1; k <= last.lineIdx; k++) poly2.push(line[k]);

    return [poly1, poly2];
  };
  // 🌟 核心 1：彻底清理当前正在绘制/待确认的所有状态
  const handleCancelDrawing = useCallback(() => {
    setPopoverOpen(false);
    setPendingAnnotation(null);
    setCurrentPoints([]);
    setIsDrawing(false);
    setDrawStep(0);
    setFormText('');
    setFormGroupId('');
    setFormTrackId('');
    setFormDifficult(false);
    setFormOccluded(false);
    setFormAttributes({});
    setUndonePoints([]); // 取消绘制时清空点的重做栈
    setTool('pan');
    setDrawStep(0);
    const { editorSettings } = useStore.getState() as any;
    if (!editorSettings?.continuousDrawing) {
      setTool('pan'); 
    }
  }, []);


  // 计算当前可被控制的图层列表 (当前图层 + 被勾选显示的图层)
  const operableLayers = layerOrder.filter(id => id === focusedViewId || visibleLayers[id]);

  // 🌟 核心修复：单图模式显示焦点图层；多图模式下，严格按照右侧列表的拖拽顺序 (layerOrder) 重新排列网格！
  const displayViews = focusedViewId 
    ? views.filter((v: any) => v.id === focusedViewId) 
    : [...views].sort((a: any, b: any) => layerOrder.indexOf(a.id) - layerOrder.indexOf(b.id));
  
  // 网格动态计算将自动把 1 个视图放大为 1x1 铺满
  const { gridLayout } = editorSettings;
  const gridCols = gridLayout?.cols > 0 
    ? gridLayout.cols 
    : Math.ceil(Math.sqrt(Math.max(1, displayViews.length)));
  const gridRows = gridLayout?.rows > 0 
    ? gridLayout.rows 
    : Math.ceil(Math.max(1, displayViews.length) / gridCols);

  // 🌟 表单状态升级为绑定 Taxonomy
  const [formLabel, setFormLabel] = useState(taxonomyClasses[0]?.name || 'object');
  const [formText, setFormText] = useState('');
  const [formDifficult, setFormDifficult] = useState(false);
  const [formOccluded, setFormOccluded] = useState(false);
  const [formGroupId, setFormGroupId] = useState(''); 
  const [formTrackId, setFormTrackId] = useState('');
  const [undonePoints, setUndonePoints] = useState<{x: number, y: number}[]>([]);
  const handleUndo = useCallback(() => {
    // 场景 A：精确撤销多边形/线段/Lasso 的单个点
    if (currentPoints.length > 0 && (tool === 'polygon' || tool === 'line' || tool === 'lasso' || tool === 'freemask')) {
      const lastPoint = currentPoints[currentPoints.length - 1];
      setUndonePoints(prev => [...prev, lastPoint]); 
      
      if (currentPoints.length === 1) {
        setCurrentPoints([]); setIsDrawing(false); 
      } else {
        setCurrentPoints(prev => prev.slice(0, -1));
      }
      return;
    }
    // 场景 B：撤销正在拖拽的框、或者取消待确认的蓝色弹窗
    if (isDrawing || pendingAnnotation || popoverOpen) {
      handleCancelDrawing();
      return;
    }
    // 场景 C：交给 Hook 执行全局级撤销
    performGlobalUndo();
  }, [currentPoints, tool, isDrawing, pendingAnnotation, popoverOpen, handleCancelDrawing, performGlobalUndo]);

  const handleRedo = useCallback(() => {
    // 场景 A：重做多边形/线段的点
    if ((tool === 'polygon' || tool === 'line' || tool === 'lasso' || tool === 'freemask') && undonePoints.length > 0) {
      const pointToRestore = undonePoints[undonePoints.length - 1];
      setUndonePoints(prev => prev.slice(0, -1));
      setCurrentPoints(prev => [...prev, pointToRestore]);
      setIsDrawing(true);
      return;
    }
    // 场景 B：交给 Hook 执行全局级重做
    performGlobalRedo();
  }, [tool, undonePoints, performGlobalRedo]);

  const handleCopy = useCallback(() => {
      const state = useStore.getState();
      const id = state.activeAnnotationId;
      if (!id) return;
      setPasteOffset(0);
      const anno = state.annotations.find((a: Annotation) => a.id === id);
      if (anno) {
          setClipboard(JSON.parse(JSON.stringify(anno))); // 深拷贝
      }
  }, []);

  const handlePaste = useCallback(() => {
    if (!clipboard || !currentStem) return;
    const newId = createAnnotationId();
    
    // 🌟 偏移量：每次粘贴累加，避免重叠
    const offset = 30 + pasteOffset * 20;
    const offsetPoints = clipboard.points.map((p: { x: number; y: number }) => ({
        x: p.x + offset,
        y: p.y + offset,
    }));

    // 如果有孔洞，也偏移
    const offsetHoles = clipboard.holes?.map((hole: { x: number; y: number }[]) =>
        hole.map(p => ({ x: p.x + offset, y: p.y + offset }))
    );

    const newAnno = {
        ...clipboard,
        id: newId,
        stem: currentStem,
        points: offsetPoints,
        holes: offsetHoles,
    };
    
    addAnnotation(newAnno);
    pushAction({ type: 'add', anno: newAnno });
    setActiveAnnotationId(newId);
    setPasteOffset(prev => prev + 1); // 累加计数
  }, [clipboard, currentStem, pasteOffset]);
  
  const handleDelete = async () => {
    if (focusedReference) return;
    const state = useStore.getState();
    const activeId = state.activeAnnotationId;
    const normalizedSelectedIds = Array.from(new Set(selectedAnnotationIds.map(String)));
    const activeIsPartOfSelection = activeId != null
      && normalizedSelectedIds.includes(String(activeId));
    const targetIds = normalizedSelectedIds.length > 1 && activeIsPartOfSelection
      ? normalizedSelectedIds
      : activeId
        ? [String(activeId)]
        : normalizedSelectedIds;
    if (targetIds.length === 0) return;

    const targetIdSet = new Set(targetIds);
    const targetAnnotations = state.annotations.filter((annotation: Annotation) => (
      targetIdSet.has(String(annotation.id))
    ));
    if (targetAnnotations.length === 0) return;

    if (targetAnnotations.length === 1) {
      pushAction({ type: 'delete', anno: targetAnnotations[0] });
    } else {
      pushAction({
        type: 'batch',
        batch: targetAnnotations.map((anno) => ({ type: 'delete' as const, anno })),
      });
    }

    targetAnnotations.forEach((annotation) => state.removeAnnotation(annotation.id));
    state.setActiveAnnotationId(null);
    selectionGestureRef.current = null;
    setSelectionBox(null);
    setSelectedAnnotationIds([]);

    const saved = await autoSave();
    if (!saved) {
      toast.error(t('rightPanel.deleteSaveError'));
    }
  };
  const handleClear = async () => {
    if (focusedReference) return;
    const state = useStore.getState();
    const stem = state.currentStem;
    if (!stem) return;
    
    const currentAnnos = state.annotations.filter(a => a.stem === stem);
    
    if (currentAnnos.length === 0) return;
    
    pushAction({ 
      type: 'batch', 
      batch: currentAnnos.map(a => ({ type: 'delete' as const, anno: a }))
    });
    
    currentAnnos.forEach(a => state.removeAnnotation(a.id));
    state.setActiveAnnotationId(null);

    const saved = await autoSave();
    if (!saved) {
      toast.error(t('rightPanel.deleteSaveError'));
    }
  };

  const handleRefreshCurrentAnnotations = async () => {
    if (isRefreshingAnnotations) return;

    const state = useStore.getState();
    const stem = state.currentStem;
    const mainFolder = state.folders.find(
      (folder: any) => folder.id === state.views.find((view: any) => view.isMain)?.folderId,
    ) || state.folders[0];
    const saveDir = state.workspacePath || mainFolder?.path || '';

    if (!stem || !saveDir) {
      toast.warning(t('rightPanel.refreshAnnotationsNoProject'));
      return;
    }

    if (state.isAnnotationDirty) {
      const confirmed = await showDialog({
        type: 'warning',
        title: t('rightPanel.refreshAnnotationsTitle'),
        description: t('rightPanel.refreshAnnotationsDirtyDesc'),
        confirmText: t('common.confirm'),
        cancelText: t('common.cancel'),
      });
      if (!confirmed) return;
    }

    setIsRefreshingAnnotations(true);
    try {
      const result = await reloadProjectAnnotation(stem, saveDir);
      setActiveAnnotationId(null);
      if (result.found) {
        toast.success(t('rightPanel.refreshAnnotationsSuccess', {
          count: result.annotationCount,
        }));
      } else {
        toast.warning(t('rightPanel.refreshAnnotationsMissing'));
      }
    } catch (error: any) {
      toast.error(t('rightPanel.refreshAnnotationsError', {
        message: error?.message || String(error),
      }));
    } finally {
      setIsRefreshingAnnotations(false);
    }
  };

  // 🌟 1. 核心修复：建立 AI 状态同步监听器
  useEffect(() => {
    // 只要图片路径(currentStem) 或者 推理的目标视图(selectedAIViewId) 发生任何变化
    // 必须立刻”降级”AI 状态，直到用户再次点击 Confirm
    
    setIsAIReady(false); // 状态栏会立即变回“Image Data Not Loaded”
    setAiPrompts([]);    // 清空当前的点选提示
    setTempActiveAnno(null); // 清空预览图形
    
    // 如果你希望 3 个按钮看起来是“未选中”状态
    // 我们可以在 AIToolPanel 渲染时根据 isAIReady 强制控制其样式
  }, [currentStem, selectedAIViewId]);
// 🌟 终极全局漫游引擎：彻底解决“粘滞”和“无法释放”问题
  useEffect(() => {
    if (!isPanning) return;

    // 全局移动：无论鼠标在哪，只要在漫游状态，就更新视口
    const handleGlobalMouseMove = (e: MouseEvent) => {
      const dx = e.clientX - panStart.mouseX;
      const dy = e.clientY - panStart.mouseY;
      setViewport(viewport.zoom, panStart.panX + dx, panStart.panY + dy);
    };

    // 全局抬手：无论鼠标在哪松开，强制结束漫游
    const handleGlobalMouseUp = () => {
      setIsPanning(false);
    };

    window.addEventListener('mousemove', handleGlobalMouseMove);
    window.addEventListener('mouseup', handleGlobalMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleGlobalMouseMove);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
    };
  }, [isPanning, panStart, viewport.zoom, setViewport]);
  // 当视图列表加载完成后，默认选中第一个视图
  useEffect(() => {
    if (views.length > 0 && !selectedAIViewId) {
      setSelectedAIViewId(views[0].id);
    }
  }, [views]);

// 初始化图层数据 (🌟 修复：严密的增量初始化，确保 operableLayers 永远不为空)
  useEffect(() => {
    if (views.length > 0 && layerOrder.length !== views.length) {
      setLayerOrder(views.map((v: any) => v.id));
      setLayerConfigs(prev => {
        const newConfigs = { ...prev };
        views.forEach((v: any) => {
          if (!newConfigs[v.id]) newConfigs[v.id] = { mode: 'opacity', value: 1 };
        });
        return newConfigs;
      });
    }
  }, [views, layerOrder.length]);

  // 🌟 安全提取当前选中图层的配置，作为绝对的兜底
  const activeConfig = layerConfigs[activeControlLayer] || { mode: 'opacity', value: 1 };
  // 当进入单视图模式时，默认选中基础图层
  useEffect(() => {
    if (focusedViewId) setActiveControlLayer(focusedViewId);
  }, [focusedViewId]);


  // 🌟 全局快捷键监听引擎
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Taxonomy Manager and other modules have their own keyboard controls.
      // Do not let the workspace listener consume those events underneath a
      // dialog; otherwise the first A/D press changes the workspace scene
      // before Taxonomy can handle it.
      if ((useStore.getState() as any).activeModule !== 'workspace') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
      }

      // 安全锁 1：输入框中不触发
      const target = e.target as HTMLElement;
      if (
        target.isContentEditable ||
        (target.tagName === 'TEXTAREA') ||
        (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range')
      ) return;


      if (popoverOpen) {
        if (e.key === 'Enter') {
          e.preventDefault();
          savePendingAnnotationToStore();  // 直接保存
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          handleCancelDrawing();
          return;
        }
        return;  // 弹窗打开时其他快捷键都不响应
      }

      if (floatingObjectEditor && e.key === 'Escape') {
        e.preventDefault();
        setFloatingObjectEditor(null);
        return;
      }

            
      // Other dialogs own their keyboard controls. Keep the workspace shortcuts
      // from changing the scene underneath them.
      if (target.closest('[role="dialog"]')) return;

      // 安全锁 2：绘制中不切换
      if (isDrawing) return;

      if (e.key === 'Enter' && (tool === 'polygon' || tool === 'line') && currentPoints.length > 1) {
        if (tool === 'polygon' && currentPoints.length < 3) return;
        e.preventDefault();
        const lastPoint = currentPoints[currentPoints.length - 1];
        const screenX = (lastPoint.x * viewport.zoom) + viewport.panX;
        const screenY = (lastPoint.y * viewport.zoom) + viewport.panY;
        openSmartPopover(screenX, screenY, tool, currentPoints);
        setCurrentPoints([]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();

        // Select & Edit uses Escape to cancel the transient multi-selection
        // without leaving the selection tool. Drawing cancellation keeps its
        // existing behavior below.
        if (selectionGestureRef.current || selectedAnnotationIds.length > 0 || activeAnnotationId) {
          selectionGestureRef.current = null;
          setSelectionBox(null);
          setSelectedAnnotationIds([]);
          setActiveAnnotationId(null);
          setCursorStyle('default');
          return;
        }

        handleCancelDrawing();
        setActiveAnnotationId(null);
        return;
      }

      const state = useStore.getState();
      const { shortcutsSettings } = state as any;
      if (!shortcutsSettings) return;

      // 匹配快捷键
      let matchedTool: string | undefined;
      matchedTool = Object.keys(shortcutsSettings).find((tool) => {
        const setting = shortcutsSettings[tool];
        if (!setting) return false;
        
        return getShortcutBindings(setting).some((binding) => shortcutMatchesEvent(binding, e));
      });

      if (!matchedTool) return;

      e.preventDefault();

      if (focusedReference && ['undo', 'redo', 'paste', 'delete', 'clear'].includes(matchedTool)) return;
      if (matchedTool === 'undo') { handleUndo(); return; }
      if (matchedTool === 'redo') { handleRedo(); return; }

      // 导航操作
      if (matchedTool === 'home') { handleHomeViewport(); return; }
      if (matchedTool === 'prev') { handlePrevStem(); return; }
      if (matchedTool === 'next') { handleNextStem(); return; }
      
      // 手动保存
      if (matchedTool === 'copy') { handleCopy(); return; }
      if (matchedTool === 'paste') { handlePaste(); return; }
      if (matchedTool === 'delete') { handleDelete(); return; }
      if (matchedTool === 'clear') { handleClear(); return; }
      if (matchedTool === 'save') { autoSave(); return; }

      // 工具切换
      handleToolChange(matchedTool);
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isDrawing, handleUndo, handleRedo, handleCopy, handlePaste, selectedAnnotationIds, activeAnnotationId, popoverOpen, floatingObjectEditor, focusedReference]);
  // 当切换图片(Stem)时，清空历史栈，防止跨图像撤销产生 Bug
  useEffect(() => {
    setUndonePoints([]);
  }, [currentStem]);

  // ==========================
  // 🌟 新增：全景展示 (Full Extent) 状态
  // ==========================
  const [showFullExtent, setShowFullExtent] = useState<Record<string, boolean>>({});
  const toggleFullExtent = (viewId: string) => {
      setShowFullExtent(prev => ({ ...prev, [viewId]: !prev[viewId] }));
    };


  const annotationsIndex = useMemo(() => {
      const map = new Map<string, Annotation[]>();
      annotations.forEach(ann => {
          const list = map.get(ann.stem) || [];
          list.push(ann);
          map.set(ann.stem, list);
      });
      return map;
  }, [annotations]);

  const currentAnnotations = annotationsIndex.get(currentStem || '') || [];

  const floatingAnnotation = floatingObjectEditor
    ? currentAnnotations.find((annotation: any) => String(annotation.id) === floatingObjectEditor.annotationId)
    : null;

  const handleFloatingObjectUpdate = useCallback((updates: Record<string, any>) => {
    if (!floatingObjectEditor || !floatingAnnotation) return;
    updateAnnotation(floatingObjectEditor.annotationId, updates);
  }, [floatingAnnotation, floatingObjectEditor, updateAnnotation]);

  const handlePendingObjectUpdate = useCallback((updates: Record<string, any>) => {
    if (Object.prototype.hasOwnProperty.call(updates, 'label')) setFormLabel(updates.label || '');
    if (Object.prototype.hasOwnProperty.call(updates, 'text')) setFormText(updates.text || '');
    if (Object.prototype.hasOwnProperty.call(updates, 'group_id')) setFormGroupId(updates.group_id ?? '');
    if (Object.prototype.hasOwnProperty.call(updates, 'track_id')) setFormTrackId(updates.track_id ?? '');
    if (Object.prototype.hasOwnProperty.call(updates, 'difficult')) setFormDifficult(Boolean(updates.difficult));
    if (Object.prototype.hasOwnProperty.call(updates, 'occluded')) setFormOccluded(Boolean(updates.occluded));
    if (Object.prototype.hasOwnProperty.call(updates, 'truncated')) setFormTruncated(Boolean(updates.truncated));
    if (Object.prototype.hasOwnProperty.call(updates, 'attributes')) setFormAttributes(updates.attributes || {});
  }, []);

  const closeFloatingObjectEditor = useCallback(() => {
    setFloatingObjectEditor(null);
  }, []);

  useEffect(() => {
    selectionGestureRef.current = null;
    setSelectedAnnotationIds([]);
    setSelectionBox(null);
    setFloatingObjectEditor(null);
  }, [currentStem]);

  // Keep the floating editor tied to the current single selection.
  useEffect(() => {
    if (!floatingObjectEditor) return;
    const stillExists = currentAnnotations.some(
      (annotation: any) => String(annotation.id) === floatingObjectEditor.annotationId,
    );
    if (!stillExists || String(activeAnnotationId || '') !== floatingObjectEditor.annotationId) {
      setFloatingObjectEditor(null);
    }
  }, [activeAnnotationId, currentAnnotations, floatingObjectEditor]);

  useEffect(() => {
    if (tool !== 'select') {
      selectionGestureRef.current = null;
      setSelectionBox(null);
    }
  }, [tool]);

  const commitSelection = (ids: string[], event: React.MouseEvent) => {
    const additive = event.shiftKey;
    const subtractive = event.ctrlKey || event.metaKey;
    const normalizedIds = Array.from(new Set(ids.map(String)));

    const nextIds = subtractive
      ? selectedAnnotationIds.filter((id) => !normalizedIds.includes(id))
      : additive
        ? Array.from(new Set([...selectedAnnotationIds, ...normalizedIds]))
        : normalizedIds;

    const activeId = subtractive
      ? (activeAnnotationId && nextIds.includes(String(activeAnnotationId))
        ? String(activeAnnotationId)
        : nextIds[nextIds.length - 1] || null)
      : normalizedIds[normalizedIds.length - 1] || nextIds[nextIds.length - 1] || null;
    setSelectedAnnotationIds(nextIds);
    setActiveAnnotationId(activeId);
  };
  // 提取主视图的物理尺寸 (作为基准裁剪框)
  const mainViewConfig = views.find((v: any) => v.isMain);
  const mainViewFolder = folders?.find((f: any) => f.id === mainViewConfig?.folderId);
  const mainWidth = mainViewFolder?.metadata?.width || 1024;
  const mainHeight = mainViewFolder?.metadata?.height || 1024;

  // ==========================================
  // 🌟 核心引擎：坐标越界静默裁剪与截断检测
  // ==========================================
  const clampAndFlag = useCallback((points: {x: number, y: number}[]) => {
    let truncated = false;
    const clampedPoints = points.map(pt => {
      let cx = pt.x, cy = pt.y;
      if (cx < 0) { cx = 0; truncated = true; }
      if (cx > mainWidth) { cx = mainWidth; truncated = true; }
      if (cy < 0) { cy = 0; truncated = true; }
      if (cy > mainHeight) { cy = mainHeight; truncated = true; }
      return { x: cx, y: cy };
    });
    return { clampedPoints, truncated };
  }, [mainWidth, mainHeight]);

  // 🌟 1. 修复版的重置视口方法 (Home)
  const handleHomeViewport = useCallback(() => {
    if (!containerRef.current || !mainWidth || !mainHeight) return;

    // 🌟 核心修复：不能用外层大容器，必须精准获取单个画布 (Canvas) 的物理尺寸
    const firstCanvas = containerRef.current.querySelector('canvas');
    if (!firstCanvas) return;

    const containerW = firstCanvas.clientWidth;
    const containerH = firstCanvas.clientHeight;

    const padding = 40; // 留出 40px 的边距
    const availableW = Math.max(10, containerW - padding);
    const availableH = Math.max(10, containerH - padding);

    // 计算适合单格屏幕的缩放比 (取宽比和高比的最小值)
    const targetZoom = Math.min(availableW / mainWidth, availableH / mainHeight);

    // 计算居中的偏移量 (相对于单格 Canvas)
    const newPanX = (containerW - mainWidth * targetZoom) / 2;
    const newPanY = (containerH - mainHeight * targetZoom) / 2;

    // 应用新的视口状态
    setViewport(targetZoom, newPanX, newPanY);
  }, [mainWidth, mainHeight, setViewport]);
// 🌟 工具函数：将多边形点集转换为 BBox 点集 (左上角, 右下角)
  const polygonToBBox = (points: {x: number, y: number}[]) => {
    if (!points || points.length === 0) return [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return [
      { x: minX, y: minY },
      { x: maxX, y: maxY }
    ];
  };

  // ==========================================
  // 🖱️ 2. 画布交互逻辑 (加入平移与智能缩放)
  // ==========================================
  // 🌟 升级：以鼠标指针为中心进行缩放
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = 1.1;
    const newZoom = e.deltaY < 0 ? viewport.zoom * zoomFactor : viewport.zoom / zoomFactor;
    
    // 计算鼠标相对于容器的位置
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    // 调整 panX 和 panY，使得鼠标指向的图像位置在缩放后保持不动
    const newPanX = mouseX - (mouseX - viewport.panX) * (newZoom / viewport.zoom);
    const newPanY = mouseY - (mouseY - viewport.panY) * (newZoom / viewport.zoom);

    setViewport(newZoom, newPanX, newPanY);
  };

// 🌟 1. 新增：专门用于清空 Semi 绘图状态的函数
  const handleResetPrompts = useCallback(() => {
    setAiPrompts([]);
    setTempActiveAnno(null); // 彻底清空画面上的蓝色预览块
  }, []);

// 🌟 新增：调用后端推理函数
const handleAIPredict = async (prompts: SAMPoint[]) => {
    const targetView = views.find((v: any) => v.id === selectedAIViewId);
    const fullPath = getFullImagePath(targetView);
    const inferSize = aiSettings.inferenceSize || 644; // 提取设置的尺寸
    
    try {
      setIsPredicting(true);

      // 🌟 1. 正向转换：将用户的 Main View 坐标转为后端所需的 Infer Size 坐标
      const mappedPrompts = prompts.map(p => ({
        ...p,
        ...mapMainToInfer({ x: p.x, y: p.y }, targetView, inferSize)
      }));

      // 注意：使用 mappedPrompts 和 inferSize
      const result = await predictVisionInteractive(
        fullPath || '', 
        mappedPrompts, 
        undefined, 
        aiSettings.confidence,
        inferSize 
      );

      if (result.polygons && result.polygons.length > 0) {
        // 🌟 核心修复 A：映射所有的 polygons，而不是只取 [0]
        const allMappedPolygons = result.polygons.map((poly: any) => 
          poly.map((pt: any) => mapInferToMain(pt, targetView, inferSize))
        );

        let finalType = 'polygon';
        let displayPolys = allMappedPolygons;
        
        if (aiSettings.outputType === 'bbox') {
           displayPolys = allMappedPolygons.map(p => polygonToBBox(p));
           finalType = 'bbox';
        }

        // 🌟 核心修复 B：使用 allPolygons 字段存储多维数组
        setTempActiveAnno({
          id: 'ai_preview',
          type: finalType,
          allPolygons: displayPolys, 
          label: formLabel,
          stem: currentStem
        });
      } else {
        // 没找到任何对象时清空预览
        setTempActiveAnno(null);
      }
    } catch (err) {
      console.error("AI Predict Error:", err);
    } finally {
      setIsPredicting(false);
    }
  };


// 🌟 将这个函数完整替换，注意参数里连 viewId 都不要了
  const handleMouseDown = (e: React.MouseEvent, viewId?: string) => {
    if (popoverOpen) {
      handleCancelDrawing();
      return; 
    }
    
    if (e.button === 1) {
      e.preventDefault();
      setIsPanning(true);
      setPanStart({ mouseX: e.clientX, mouseY: e.clientY, panX: viewport.panX, panY: viewport.panY });
      return;
    }

    const rect = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    // 🌟 核心：直接获取纯正的 Main View 坐标，绝对不要区分辅视图！
    const mainX = (e.clientX - rect.left - viewport.panX) / viewport.zoom;
    const mainY = (e.clientY - rect.top - viewport.panY) / viewport.zoom;
    // 🌟 优先拦截 2：Pan 工具，或者处于 Auto/VQA 模式下的 AI 工具，左键直接变为漫游拖拽！
    const source = views.find(view => view.id === viewId)?.labelSource;
    if ((source && source !== 'workspace' && source !== 'none') || tool === 'pan' || (tool === 'ai_anno' && activeAITab !== 'semi')) {
      e.preventDefault();
      setIsPanning(true);
      setPanStart({ mouseX: e.clientX, mouseY: e.clientY, panX: viewport.panX, panY: viewport.panY });
      return;
    }

    // 🌟 增加拦截检查：如果是切割或擦除工具，且当前不是正在绘制中（即第一笔落下时）
    if ((tool === 'cut' || tool === 'cutout') && !isDrawing) {
      const activeAnno = annotations.find((a: any) => a.id === activeAnnotationId);
      // 检查：1. 是否选中了对象 2. 选中的对象是否是多边形
      if (!activeAnno || activeAnno.type !== 'polygon') {
        alert(t('annotation.selectPolygonFirst'));
        return; // 直接返回，不执行后续的 setIsDrawing(true)
        return; // 直接返回，不执行后续的 setIsDrawing(true)
      }
    }
    // 🌟 AI Semi 模式：真正需要打正负样本点的逻辑
    if (tool === 'ai_anno' && activeAITab === 'semi') {
      if (!isAIReady) return;
      const label = promptMode === 'positive' ? 1 : 0;
      const newPoint: SAMPoint = { x: mainX, y: mainY, label };
      const updatedPrompts = [...aiPrompts, newPoint];
      setAiPrompts(updatedPrompts);
      handleAIPredict(updatedPrompts);
      return;
    }
    // 1. Select 工具精准碰撞检测
   // 1. Select 工具精准碰撞检测 (支持所有图形)
    if (e.button === 0 && tool === 'select') { 
      
      // 🌟 第一层检测：是否点中了当前激活图形的“控制点”
      if (activeAnnotationId) {
         const activeAnno = currentAnnotations.find(a => a.id === activeAnnotationId);
         if (activeAnno) {
            const hitRadius = 8 / viewport.zoom;

            // 🌟 新增：检测是否点击了中心平移点
            const getCenter = (ann: any) => {
              if (!ann.points || ann.points.length === 0) return null;
              if (['bbox', 'ellipse', 'circle'].includes(ann.type) && ann.points.length >= 2) {
                const [p1, p2] = ann.points;
                return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
              }
              const sumX = ann.points.reduce((s: number, p: any) => s + p.x, 0);
              const sumY = ann.points.reduce((s: number, p: any) => s + p.y, 0);
              return { x: sumX / ann.points.length, y: sumY / ann.points.length };
            };
            
            const center = getCenter(activeAnno);
            const centerHitRadius = 10 / viewport.zoom; // 中心点碰撞范围稍大
            
            if (center && Math.hypot(mainX - center.x, mainY - center.y) < centerHitRadius) {
              const state = useStore.getState();
              const activeAnno = state.annotations.find((a: any) => a.id === state.activeAnnotationId);
              
              if (!activeAnno) return;
              
              setCursorStyle('grabbing');
              setDragVertex({ 
                index: -1,
                type: 'center-translate',
                startPos: { x: mainX, y: mainY },
                originalPoints: JSON.parse(JSON.stringify(activeAnno.points)),
                originalHoles: JSON.parse(JSON.stringify(activeAnno.holes || []))
              } as any);
              setTempActiveAnno(JSON.parse(JSON.stringify(activeAnno)));
              return;
            }

            const ctrlPoints = getControlPoints(activeAnno); // 🌟 使用全能解析引擎

            const hit = ctrlPoints.find(p => Math.hypot(mainX - p.x, mainY - p.y) < hitRadius);

            if (hit) {
               // 🎯 点击聚焦，变实心拖拽光标
               setCursorStyle(CURSOR_DRAG);
               setDragVertex({ index: hit.id, type: hit.type as any });
               setTempActiveAnno(JSON.parse(JSON.stringify(activeAnno))); // 深拷贝，丝滑渲染
               return; // 拦截后续，开始拖拽
            }
         }
      }
      // The main canvas and Track ID canvas share the same geometry-aware hit
      // testing rules, including hidden-object filtering and top-most order.
      const hitIds = findAnnotationIdsAtPoint(currentAnnotations, mainX, mainY, {
        tolerance: 8 / Math.max(viewport.zoom, 0.01),
        hiddenClasses,
        hiddenAnnotations,
      });

      // 延迟到 mouseup 再决定是单击还是框选。这样从对象上开始拖动
      // 也可以框选，同时保留原有的重叠对象循环选择行为。
      selectionGestureRef.current = {
        startX: mainX,
        startY: mainY,
        startClientX: e.clientX,
        startClientY: e.clientY,
        currentX: mainX,
        currentY: mainY,
        hitIds,
        viewId,
        isBoxSelecting: false,
      };
      setSelectionBox(null);
      return;
    }
    // 2. 漫游拦截
    if (e.button === 1 || tool === 'pan') {
      e.preventDefault();
      setIsPanning(true);
      setPanStart({ mouseX: e.clientX, mouseY: e.clientY, panX: viewport.panX, panY: viewport.panY });
      return;
    }

    // 🌟 3. Rotated Box & 3D Cuboid (纯点击3次交互)
    if (tool === 'rbbox' || tool === 'cuboid') {
      if (drawStep === 0) {
        setIsDrawing(true);
        setDrawStep(1);
        setCurrentPoints([{ x: mainX, y: mainY }]); // 第 1 击
      } else if (drawStep === 1) {
        setDrawStep(2);
        setCurrentPoints([...currentPoints, { x: mainX, y: mainY }]); // 第 2 击
      } else if (drawStep === 2) {
        const finalPoints = [...currentPoints, { x: mainX, y: mainY }]; // 第 3 击
        const finalType = tool === 'rbbox' ? 'oriented_bbox' : 'cuboid';
        openSmartPopover(e.clientX, e.clientY, finalType, finalPoints);
        setCurrentPoints([]);
        setDrawStep(0);
        setIsDrawing(false);
      }
      return;
    }

    // 3. 各种画图工具的逻辑分支
    if (tool === 'bbox' || tool === 'ellipse' || tool === 'circle') {
      if (!isDrawing) {
        setIsDrawing(true);
        setCurrentPoints([{ x: mainX, y: mainY }, { x: mainX, y: mainY }]);
      } else {
        setIsDrawing(false);
        if (currentPoints.length > 0 && currentPoints[0]) {
          const [p1] = currentPoints;
          const screenW = Math.abs(mainX - p1.x) * viewport.zoom;
          const screenH = Math.abs(mainY - p1.y) * viewport.zoom;
          if (screenW > 5 || screenH > 5) {
            openSmartPopover(e.clientX, e.clientY, tool, [p1, { x: mainX, y: mainY }]);
          }
        }
        setCurrentPoints([]); // 清空草图
      }
    } else if (tool === 'polygon' || tool === 'line' || tool === 'cut' || tool === 'cutout') {
      setIsDrawing(true); 
      setCurrentPoints([...currentPoints, { x: mainX, y: mainY }]);
      setUndonePoints([]); 
    } else if (tool === 'lasso'|| tool === 'freemask') {
      setIsDrawing(true);
      setCurrentPoints([{ x: mainX, y: mainY }]);
      setUndonePoints([]); // 顺手清空重做栈
    } else if (tool === 'point') {
      openSmartPopover(e.clientX, e.clientY, 'point', [{ x: mainX, y: mainY }]);
    }
  };

// 🌟 将这个函数完整替换，同样不需要 viewId
  const handleMouseMove = (e: React.MouseEvent, viewId: string) => {
    if (isPanning) {
      const dx = e.clientX - panStart.mouseX;
      const dy = e.clientY - panStart.mouseY;
      setViewport(viewport.zoom, panStart.panX + dx, panStart.panY + dy);
      return;
    }

    const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    // 🌟 计算鼠标是否处于危险重叠区 (TL=左上角, TR=右上角)
    setMouseQuad(prev => ({
      ...prev,
      [viewId]: {
        tl: localX < 150 && localY < 80,
        tr: localX > rect.width - 150 && localY < 100
      }
    }));
    
    // 🌟 核心：永远只获取纯正的主视图坐标系
    const mainX = (e.clientX - rect.left - viewport.panX) / viewport.zoom;
    const mainY = (e.clientY - rect.top - viewport.panY) / viewport.zoom;

    const selectionGesture = selectionGestureRef.current;
    if (tool === 'select' && selectionGesture && !dragVertex) {
      selectionGesture.currentX = mainX;
      selectionGesture.currentY = mainY;
      const distance = Math.hypot(
        e.clientX - selectionGesture.startClientX,
        e.clientY - selectionGesture.startClientY,
      );

      if (!selectionGesture.isBoxSelecting && distance >= 4) {
        selectionGesture.isBoxSelecting = true;
        setCursorStyle('crosshair');
      }

      if (selectionGesture.isBoxSelecting) {
        setSelectionBox({
          startX: selectionGesture.startX,
          startY: selectionGesture.startY,
          endX: mainX,
          endY: mainY,
          viewId: selectionGesture.viewId,
        });
        return;
      }
    }

    // 🌟 智能光标反馈：悬停在控制点附近变空心光标
    if (tool === 'select' && activeAnnotationId && !dragVertex) {
      const activeAnno = currentAnnotations.find((a: any) => a.id === activeAnnotationId);
      if (activeAnno) {
        // 检查是否在中心点上
        const getCenter = (ann: any) => {
          if (!ann.points || ann.points.length === 0) return null;
          if (['bbox', 'ellipse', 'circle'].includes(ann.type) && ann.points.length >= 2) {
            const [p1, p2] = ann.points;
            return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
          }
          const sumX = ann.points.reduce((s: number, p: any) => s + p.x, 0);
          const sumY = ann.points.reduce((s: number, p: any) => s + p.y, 0);
          return { x: sumX / ann.points.length, y: sumY / ann.points.length };
        };
        
        const center = getCenter(activeAnno);
        const centerHitRadius = 10 / viewport.zoom;
        
        if (center && Math.hypot(mainX - center.x, mainY - center.y) < centerHitRadius) {
          setCursorStyle('grab'); // 手型光标表示可拖动
        } else {
          // 原有的顶点检测逻辑...
          const hitRadius = 8 / viewport.zoom;
          const ctrlPoints = getControlPoints(activeAnno);
          const isNearVertex = ctrlPoints.some((p: any) => Math.hypot(mainX - p.x, mainY - p.y) < hitRadius);
          setCursorStyle(isNearVertex ? CURSOR_FOCUS : 'default');
        }
      }
    }

    // 🌟 临时拖拽更新逻辑
    // 🌟 全能拖拽更新逻辑：区分普通点和 BBox 的角点
    // 🌟 临时拖拽更新逻辑：智能处理角点与普通点
    if (tool === 'select' && dragVertex && tempActiveAnno) {
      const updatedAnno = { ...tempActiveAnno };
      
      if (dragVertex.type === 'bbox-corner') {
        // 如果是 BBox 或 椭圆 的包围盒角点
        const [p1, p2] = updatedAnno.points;
        if (dragVertex.index === 0) { p1.x = mainX; p1.y = mainY; }
        else if (dragVertex.index === 1) { p2.x = mainX; p1.y = mainY; }
        else if (dragVertex.index === 2) { p2.x = mainX; p2.y = mainY; }
        else if (dragVertex.index === 3) { p1.x = mainX; p2.y = mainY; }
        updatedAnno.points = [{ ...p1 }, { ...p2 }];
      }else if (dragVertex.type === 'center-translate') {
        // 🌟 中心平移：计算位移并应用到所有点
        const dx = mainX - (dragVertex as any).startPos.x;
        const dy = mainY - (dragVertex as any).startPos.y;
        
        updatedAnno.points = (dragVertex as any).originalPoints.map((p: any) => ({
          x: p.x + dx,
          y: p.y + dy
        }));
        
        // 如果有孔洞，也一起平移
        if (updatedAnno.holes) {
          updatedAnno.holes = updatedAnno.holes.map((hole: any) =>
            hole.map((p: any) => ({ x: p.x + dx, y: p.y + dy }))
          );
        }
      } else {
        // 多边形、线段等，直接更新对应的点
        updatedAnno.points[dragVertex.index] = { x: mainX, y: mainY };
      }
      
      setTempActiveAnno(updatedAnno);
      return;
    }

    setHoverPos({ x: mainX, y: mainY, viewId });

    // 🌟 复杂三点绘制拖拽更新
    if (isDrawing && (tool === 'rbbox' || tool === 'cuboid')) {
      if (drawStep === 1) {
        // 第一步：拖动形成线 / 矩形面
        setCurrentPoints([currentPoints[0], { x: mainX, y: mainY }]);
      } else if (drawStep === 2) {
        // 第二步：拖动拉伸厚度 / 景深
        setCurrentPoints([currentPoints[0], currentPoints[1], { x: mainX, y: mainY }]);
      }
      return;
    }

    // 严密保护的预览逻辑
    if (isDrawing && (tool === 'bbox' || tool === 'ellipse' || tool === 'circle')) {
      if (currentPoints.length > 0 && currentPoints[0]) {
        setCurrentPoints([currentPoints[0], { x: mainX, y: mainY }]);
      }
    } else if (isDrawing && (tool === 'lasso' || tool === 'freemask')) {
      const lastP = currentPoints[currentPoints.length - 1];
      if (lastP && Math.hypot(mainX - lastP.x, mainY - lastP.y) * viewport.zoom > 5) {
        setCurrentPoints([...currentPoints, { x: mainX, y: mainY }]);
      }
    }
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    if (dragVertex) {
      setCursorStyle('default'); // 🌟 抬手恢复
    }

    // 🌟 结束拖拽顶点并保存到全局 Store
    if (tool === 'select' && dragVertex && tempActiveAnno) {
      const { clampedPoints, truncated } = clampAndFlag(tempActiveAnno.points);
      const clampedHoles = tempActiveAnno.holes?.map((hole: any) => clampAndFlag(hole).clampedPoints);

      // 🌟 从 Store 获取修改前的原始状态
      const state = useStore.getState();
      const activeAnno = state.annotations.find((a: any) => a.id === state.activeAnnotationId);
      
      if (activeAnno) {
        pushAction({ type: 'edit', anno: JSON.parse(JSON.stringify(activeAnno)) });
      }

      updateAnnotation(tempActiveAnno.id, { 
        points: clampedPoints, 
        holes: clampedHoles, 
        truncated 
      }); 
      
      setDragVertex(null);
      setTempActiveAnno(null);
      setCursorStyle('default'); 
      return;
    }

    const selectionGesture = selectionGestureRef.current;
    if (tool === 'select' && selectionGesture && !dragVertex) {
      const wasBoxSelecting = selectionGesture.isBoxSelecting;
      selectionGestureRef.current = null;
      setSelectionBox(null);
      setCursorStyle('default');

      if (wasBoxSelecting) {
        const selectedIds = findAnnotationIdsInRect(
          currentAnnotations,
          selectionGesture.startX,
          selectionGesture.startY,
          selectionGesture.currentX,
          selectionGesture.currentY,
          { hiddenClasses, hiddenAnnotations },
        );
        commitSelection(selectedIds, e);
      } else if (selectionGesture.hitIds.length > 0) {
        const hitIds = selectionGesture.hitIds;
        const currentIdx = hitIds.indexOf(String(activeAnnotationId));
        const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % hitIds.length : 0;
        const clickedId = hitIds[nextIdx];
        commitSelection([clickedId], e);
      } else if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
        commitSelection([], e);
      }
      return;
    }


    // 🌟 在这套体系下，只有 Lasso, freemask 是靠“松开鼠标”来结束绘制的
    if ((tool === 'lasso' || tool === 'freemask') && isDrawing) {
      setIsDrawing(false);
      if (currentPoints.length > 5) {
        // 🌟 核心修复：如果是 lasso 则保存为线(line)，freemask 存为多边形(polygon)
        const saveType = tool === 'lasso' ? 'line' : 'polygon';
        openSmartPopover(e.clientX, e.clientY, saveType, currentPoints);
      }
      setCurrentPoints([]); 
    }
    // 注意：bbox 等工具的结束移交给了 handleMouseDown 的第二次点击
    // Polygon 等工具的结束移交给了 handleDoubleClick / Enter 键
  };

  // 🌟 处理双击结束绘制
  const handleDoubleClick = (e: React.MouseEvent) => {
    if ((tool === 'polygon' || tool === 'line' || tool === 'cut' || tool === 'cutout') && currentPoints.length > 1) {
      e.preventDefault();
      e.stopPropagation();

      if ((tool === 'polygon' || tool === 'cutout') && currentPoints.length < 3) return;

      // 🌟 新增：如果是 Cut 或 Cutout，执行几何修改逻辑
      if (tool === 'cut' || tool === 'cutout') {
        if (!activeAnnotationId) {
          alert(t('annotation.selectPolygonFirst'));
          setCurrentPoints([]); setIsDrawing(false);
          return;
        }
        
        const activeAnno = currentAnnotations.find((a: any) => a.id === activeAnnotationId);
        if (!activeAnno || activeAnno.type !== 'polygon') {
          alert(t('annotation.cutCutoutOnlyPolygons'));
          setCurrentPoints([]); setIsDrawing(false);
          return;
        }

        if (tool === 'cutout') {
          try {
            const polyA = { regions: [activeAnno.points.map((p: any) => [p.x, p.y])], inverted: false };
            const polyB = { regions: [currentPoints.map((p: any) => [p.x, p.y])], inverted: false };
            const result = PolyBool.difference(polyA, polyB);

            pushAction({ type: 'edit', anno: JSON.parse(JSON.stringify(activeAnno)) });

            if (result.regions.length === 0) {
              removeAnnotation(activeAnno.id);
              pushAction({ type: 'delete', anno: activeAnno });
              setActiveAnnotationId(null);
            } else {
              const newPoints = result.regions[0].map((pt: any) => ({ x: pt[0], y: pt[1] }));
              updateAnnotation(activeAnno.id, { points: newPoints, holes: [] }); 

              for (let i = 1; i < result.regions.length; i++) {
                 const extraPoints = result.regions[i].map((pt: any) => ({ x: pt[0], y: pt[1] }));
                 const newId = createAnnotationId();
                 addAnnotation({ ...activeAnno, id: newId, points: extraPoints, holes: [] });
              }
            }
          } catch (err) {
            pushAction({ type: 'edit', anno: JSON.parse(JSON.stringify(activeAnno)) });
            const newHoles = activeAnno.holes ? [...activeAnno.holes, currentPoints] : [currentPoints];
            updateAnnotation(activeAnno.id, { holes: newHoles });
          }
        }
        else if (tool === 'cut') {
          const splitResult = splitPolygonPureJS(activeAnno.points, currentPoints);
          if (splitResult && splitResult.length === 2) {
            pushAction({ 
              type: 'batch', 
              batch: [
                { type: 'edit', anno: JSON.parse(JSON.stringify(activeAnno)) },
              ]
            });
            updateAnnotation(activeAnno.id, { points: splitResult[0] });
            const newId = createAnnotationId();
            addAnnotation({ ...activeAnno, id: newId, points: splitResult[1], holes: [] });
          }
        }

      } else {
        // 常规的新建 Polygon / Line 逻辑
        openSmartPopover(e.clientX, e.clientY, tool, currentPoints);
      }

      // 清空状态
      setCurrentPoints([]);
      setIsDrawing(false);
      return;
    }

    // In Select & Edit, a double-click narrows any existing multi-selection to
    // the top-most object under the cursor and opens its floating editor.
    if (tool !== 'select' || isDrawing || popoverOpen) return;

    const canvas = e.currentTarget as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const mainX = (e.clientX - rect.left - viewport.panX) / viewport.zoom;
    const mainY = (e.clientY - rect.top - viewport.panY) / viewport.zoom;
    const hitIds = findAnnotationIdsAtPoint(currentAnnotations, mainX, mainY, {
      tolerance: 8 / Math.max(viewport.zoom, 0.01),
      hiddenClasses,
      hiddenAnnotations,
    });
    const targetId = hitIds[0];
    if (!targetId) return;

    const editorWidth = 340;
    const editorHeight = 480;
    const padding = 12;
    const x = Math.max(
      padding,
      Math.min(e.clientX + 14, window.innerWidth - editorWidth - padding),
    );
    const y = Math.max(
      padding,
      Math.min(e.clientY + 14, window.innerHeight - editorHeight - padding),
    );

    e.preventDefault();
    e.stopPropagation();
    setSelectedAnnotationIds([targetId]);
    setActiveAnnotationId(targetId);
    setFloatingObjectEditor({ annotationId: targetId, x, y });
  };

  const handleMouseLeave = (viewId: string) => {
    setHoverPos(null);
    setMouseQuad(prev => {
      const n = { ...prev };
      delete n[viewId];
      return n;
    });
    setCursorStyle('default'); 
  };



// 🌟 升级版：统一处理属性初始化、保存草稿、以及智能计算坐标
  const openSmartPopover = useCallback((
    clientX: number, 
    clientY: number, 
    annoType: string, 
    points: {x: number, y: number}[]
  ) => {
    const { truncated: isMathTruncated } = clampAndFlag(points);
    setFormTruncated(isMathTruncated);

    const initialAttrs: Record<string, any> = {};
    taxonomyAttributes?.forEach((attr: any) => {
      initialAttrs[attr.name] = attr.defaultValue || (attr.options?.[0] || '');
    });
    setFormAttributes(initialAttrs);

    setPendingAnnotation({ type: annoType, points });

    const popoverW = 300;
    const popoverH = 400;
    const padding = 20;
    const winW = window.innerWidth;
    const winH = window.innerHeight;

    // 🌟 直接用鼠标屏幕坐标
    let safeX = clientX + 15;
    let safeY = clientY + 15;

    if (safeX + popoverW > winW - padding) safeX = winW - popoverW - padding;
    if (safeY + popoverH > winH - padding) safeY = winH - popoverH - padding;
    if (safeX < padding) safeX = padding;
    if (safeY < padding) safeY = padding;

    setPopoverPos({ x: safeX, y: safeY });
    setPopoverOpen(true);
  }, [taxonomyAttributes]);





  const savePendingAnnotationToStore = () => {
    if (pendingAnnotation && currentStem) {
      const newId = createAnnotationId();
      
      // 🌟 1. 对主图形执行裁剪与越界检测
      const { clampedPoints } = clampAndFlag(pendingAnnotation.points);

      // 🌟 2. 对可能存在的孔洞执行裁剪
      let holesTruncated = false;
      const clampedHoles = pendingAnnotation.holes?.map((hole: any) => {
        const res = clampAndFlag(hole);
        if (res.truncated) holesTruncated = true;
        return res.clampedPoints;
      });
      
      const fullAnno = {
        id: newId,
        ...pendingAnnotation,
        points: clampedPoints,       // 🌟 写入裁剪后的点
        holes: clampedHoles,         // 🌟 写入裁剪后的孔洞
        label: formLabel,
        text: formText, // 🌟 对象的描述
        group_id: formGroupId ? Number(formGroupId) : null, // 🌟 确保转换为数字或 null
        // Track IDs may be composite values such as `1001-1`; keep them as
        // strings instead of coercing them with Number() (which would become NaN).
        track_id: formTrackId.trim() || null,
        stem: currentStem,
        difficult: formDifficult,
        occluded: formOccluded,
        truncated: formTruncated,
        attributes: formAttributes // 🌟 核心修正：使用弹窗中实际修改的属性，而不是 defaultAttrs
      };

      addAnnotation(fullAnno);
      pushAction({ type: 'add', anno: fullAnno });

      if (typeof setUndonePoints === 'function') {
        setUndonePoints([]);
      }
  
      setPopoverOpen(false);
      setPendingAnnotation(null);
      setFormText('');
      setFormDifficult(false);
      setFormOccluded(false);
      setFormGroupId('');
      setFormTrackId('');
      setFormAttributes({});
      setActiveAnnotationId(newId);
      setFormTruncated(false);
    }

    if (!state.editorSettings?.continuousDrawing) {
      handleToolChange('pan'); // 使用我们之前封装的拦截器切换
    }
  };

  const navigationStems = sceneSubset ?? stems;
  const stemIndex = navigationStems.indexOf(currentStem);
  const handlePrevStem = () => {
    const state = useStore.getState();
    const { currentStem, setCurrentStem } = state;
    const stems = sceneSubsetRef.current ?? state.stems;
    const idx = stems.indexOf(currentStem);
    const newStem = idx < 0 ? stems.at(-1) : stems[idx - 1];
    if (newStem) {
      setRenderState('loading');
      setCurrentStem(newStem);
      setActiveAnnotationId(null);
    }
  };

  const handleNextStem = () => {
    const state = useStore.getState();
    const { currentStem, setCurrentStem } = state;
    const stems = sceneSubsetRef.current ?? state.stems;
    const idx = stems.indexOf(currentStem);
    if (idx < stems.length - 1) {
      const newStem = stems[idx + 1];
      setRenderState('loading');
      setCurrentStem(newStem);
      setActiveAnnotationId(null);
    } else {
    }
  };

  const handleClearSelection = useCallback(() => {
    selectionGestureRef.current = null;
    setSelectionBox(null);
    setSelectedAnnotationIds([]);
    setActiveAnnotationId(null);
    setCursorStyle('default');
  }, [setActiveAnnotationId, setSelectedAnnotationIds]);


// 🌟 辅助：根据视图计算磁盘物理路径
const getFullImagePath = (view: any) => {
  const folder = folders.find((f: any) => f.id === view.folderId);
  if (!folder) return null;
  const exactFileName = currentStem ? sceneGroups?.[currentStem]?.[folder.path] : '';
  const ext = folder.extension || '.tif';
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
  const fileName = exactFileName || `${currentStem}${folder.suffix || ''}${normalizedExt}`;
  return `${folder.path}/${fileName}`;
};

// 🌟 引擎 1：解析当前视图的真实物理尺寸与可能存在的裁剪框 (Crop)
// 🌟 引擎 1：解析当前视图的真实物理尺寸与百分比裁剪框 (Crop)
  const getViewDimensions = (view: any) => {
    const folder = folders?.find((f: any) => f.id === view.folderId);
    // 提取原图尺寸，如果没有则给兜底值
    const rawWidth = folder?.metadata?.width || 1024;
    const rawHeight = folder?.metadata?.height || 1024;
    
    // Crop lives on the view contract; transform.crop is kept only as a legacy fallback.
    const crop = view.crop || (view.transform as any)?.crop;

    if (!crop) {
      // 如果没有裁剪，返回整图尺寸
      return { rawWidth, rawHeight, cropX: 0, cropY: 0, cropW: rawWidth, cropH: rawHeight };
    }

    // t(Top), r(Right), b(Bottom), l(Left) 是 0-100 的百分比
    // 根据百分比换算出实际的物理像素坐标和宽高
    const cropX = (crop.l / 100) * rawWidth;
    const cropY = (crop.t / 100) * rawHeight;
    const cropW = ((crop.r - crop.l) / 100) * rawWidth;
    const cropH = ((crop.b - crop.t) / 100) * rawHeight;
    
    return { rawWidth, rawHeight, cropX, cropY, cropW, cropH };
  };

  // 🌟 引擎 2：【正向投影】 发送给 AI 前：主坐标系 -> AI 推理坐标系
  const mapMainToInfer = (pt: {x: number, y: number}, targetView: any, inferSize: number) => {
    // 1. 解除矩阵变换：Main -> Aug Raw
    const { offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1 } = targetView.transform || {};
    const targetRawX = (pt.x - offsetX) / scaleX;
    const targetRawY = (pt.y - offsetY) / (scaleY || scaleX);

    // 2. 解除裁剪偏移：Aug Raw -> Aug Crop
    const { cropX, cropY, cropW, cropH } = getViewDimensions(targetView);
    const targetCropX = targetRawX - cropX;
    const targetCropY = targetRawY - cropY;

    // 3. 计算缩放比并映射：Aug Crop -> Infer Size
    const scaleToInfer = inferSize / Math.max(cropW, cropH);
    return {
      x: targetCropX * scaleToInfer,
      y: targetCropY * scaleToInfer
    };
  };

  // 🌟 引擎 3：【逆向投影】 接收 AI 结果入库前：AI 推理坐标系 -> 主坐标系
  const mapInferToMain = (pt: {x: number, y: number}, targetView: any, inferSize: number) => {
    const { offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1 } = targetView.transform || {};
    const { cropX, cropY, cropW, cropH } = getViewDimensions(targetView);

    // 1. 解除缩放：Infer Size -> Aug Crop
    const scaleToInfer = inferSize / Math.max(cropW, cropH);
    const targetCropX = pt.x / scaleToInfer;
    const targetCropY = pt.y / scaleToInfer;

    // 2. 加上裁剪偏移：Aug Crop -> Aug Raw
    const targetRawX = targetCropX + cropX;
    const targetRawY = targetCropY + cropY;

    // 3. 加上矩阵变换重回主坐标系：Aug Raw -> Main View
    return {
      x: targetRawX * scaleX + offsetX,
      y: targetRawY * (scaleY || scaleX) + offsetY
    };
  };

// 🌟 修改工具栏点击拦截
// 🌟 修复关键：在参数列表前加上 async 关键字
const handleToolChange = async (newTool: string) => { 
  if (newTool === 'ai_anno') {
    // 🌟 核心探针逻辑：点开前先 ping 一下后端
    // 现在这里可以使用 await 了
    const status = await checkVisionAIStatus();
    
    if (!status.is_loaded) {
      setAISettings({ isConfigured: false });
      alert(t('annotation.visionOffline'));
      setSettingsOpen?.(true);
      return;
    } else {
      setAISettings({ isConfigured: true });
    }

    if (tool === 'ai_anno') {
      setAIPanelOpen(!isAIPanelOpen); 
      return; 
    } else {
      setAIPanelOpen(true); 
    }
  } else {
    setAIPanelOpen(false); 
  }
    
  if (newTool === 'cut' || newTool === 'cutout') {
    const activeAnno = currentAnnotations.find((a: any) => a.id === activeAnnotationId);
    if (!activeAnno || activeAnno.type !== 'polygon') {
      alert(t('annotation.selectPolygonFirst'));
      setTool('select'); 
      setCursorStyle('default');
      return; 
    }
  }
  if (['bbox', 'polygon', 'ellipse', 'circle', 'line', 'point', 'cut', 'cutout', 'lasso', 'freemask', 'rbbox', 'cuboid'].includes(newTool)) {
    setCursorStyle('crosshair');
  } else if (newTool === 'pan' || newTool === 'ai_anno') {
    setCursorStyle('grab');
  } else if (newTool === 'select') {
    setCursorStyle('default');
  }
  setTool(newTool as any);
};


// 🌟 核心：AI 初始化函数（带参数修复）
// src/components/SyncAnnotation.tsx 内部修改
const handleAIInit = async () => {
    const targetView = views.find((v: any) => v.id === selectedAIViewId);
    if (!targetView) return;

    const fullPath = getFullImagePath(targetView);
    // 🌟 直接调用我们写好的强力引擎获取真实裁剪框
    const { cropX, cropY, cropW, cropH } = getViewDimensions(targetView);

    try {
      setIsInitializing(true); 
      
      const renderedData = sourceMode === 'view' 
        ? document.querySelector('img[alt="Base Layer"]')?.getAttribute('src') 
        : null;

      await initVisionModel({
        image_path: fullPath || '', 
        image_data: renderedData || undefined,
        image_size: aiSettings.inferenceSize,
        // 🌟 修复：把裁剪框传给后端
        crop_x: Math.round(cropX),
        crop_y: Math.round(cropY),
        crop_w: Math.round(cropW),
        crop_h: Math.round(cropH)
      });
      
      setIsAIReady(true); 
    } catch (err: any) {
    console.error("AI Init Error:", err);
    setIsAIReady(false);
    
    // 🌟 核心修复：智能捕捉“模型丢失”错误，自动纠正前端状态
    if (err.message && err.message.includes("模型尚未装载")) {
      // 强制把前端状态改回未配置
      setAISettings({ isConfigured: false });
      alert(t('annotation.backendRestarted'));
    } else {
      alert(t('annotation.initFailed', { message: err.message }));
    }
  } finally {
    setIsInitializing(false); 
  }
};
// 🌟 处理 Auto Tab 下的推理点击事件
// 🌟 替换 1：彻底对齐手工工具的默认属性提取逻辑 (Auto 模式)
const handleAutoPredict = async (tags: string[], mappingDict: Record<string, string>) => {
    if (!isAIReady) return;
    const targetView = views.find((v: any) => v.id === selectedAIViewId);
    const fullPath = getFullImagePath(targetView);
    const inferSize = aiSettings.inferenceSize || 644;

    // 🎯 核心：直接使用组件顶层解构出的 taxonomyAttributes，和手工工具 100% 一致
    const defaultAttrs: Record<string, any> = {};
    taxonomyAttributes?.forEach((attr: any) => {
      defaultAttrs[attr.name] = attr.defaultValue || (attr.options?.[0] || '');
    });

    try {
      setIsPredicting(true);
      setAutoResultMsg(''); 
      
      const result = await predictVisionAuto(
        fullPath || '',
        tags,
        aiSettings.confidence,
        inferSize
      );
      
      const groupedResults = result.results || [];
      let totalFound = 0;
      const knownClassNames = new Set(taxonomyClasses.map((cls: any) => cls.name));
      const ensureClass = (className: string) => {
        if (!className || className === 'Uncategorized' || knownClassNames.has(className)) {
          return;
        }
        const color = TAXONOMY_COLORS[knownClassNames.size % TAXONOMY_COLORS.length] || '#10B981';
        addTaxonomyClass({
          id: `class-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: className,
          color,
        });
        knownClassNames.add(className);
      };
      
      if (groupedResults.length > 0) {
        groupedResults.forEach((group: { prompt: string, polygons: any[] }) => {
          const { prompt, polygons } = group;
          const finalClassName = mappingDict[prompt] || prompt || 'Uncategorized';
          ensureClass(finalClassName);

          polygons.forEach((poly: any, index: number) => {
            const { rawWidth, rawHeight } = getViewDimensions(targetView);
            const { scaleX = 1, scaleY = 1 } = targetView.transform || {};
            const trueMainWidth = rawWidth * scaleX;
            const trueMainHeight = rawHeight * (scaleY || scaleX);

            let mappedPoly = poly.map((pt: any) => mapInferToMain(pt, targetView, inferSize));

            const filterVal = Number(aiSettings.filterThreshold || 0);
            if (filterVal > 0) {
              const bbox = polygonToBBox(mappedPoly);
              const w = bbox[1].x - bbox[0].x;
              const h = bbox[1].y - bbox[0].y;
              if (w < trueMainWidth * (filterVal / 100) || h < trueMainHeight * (filterVal / 100)) {
                return; 
              }
            }

            totalFound++;

            let finalType = 'polygon';
            if (aiSettings.outputType === 'bbox') {
              mappedPoly = polygonToBBox(mappedPoly);
              finalType = 'bbox';
            }
            
            const { clampedPoints, truncated } = clampAndFlag(mappedPoly);
            const newId = createAnnotationId();
            const finalAnno = {
              id: newId,
              type: finalType, 
              points: clampedPoints, 
              label: finalClassName,
              stem: currentStem,
              attributes: { ...defaultAttrs }, // 🎯 注入计算好的默认属性
              difficult: false,
              occluded: false,
              truncated: truncated
            };
            addAnnotation(finalAnno);
            pushAction({ type: 'add', anno: finalAnno });
          });
        });
        
        setAutoResultMsg(t('annotation.foundObjects', { count: totalFound }));
      } else {
        setAutoResultMsg(t('annotation.foundObjects', { count: 0 }));
      }

    } catch (e: any) {
      console.error(e);
      alert(t('annotation.inferenceFailed', { message: e.message }));
    } finally {
      setIsPredicting(false); 
    }
};

// 🌟 替换 2：彻底对齐手工工具的默认属性提取逻辑 (Semi 模式)
  const handleAIConfirm = useCallback(() => {
    if (!tempActiveAnno) return;

    // 🎯 核心：直接使用组件顶层解构出的 taxonomyAttributes
    const defaultAttrs: Record<string, any> = {};
    taxonomyAttributes?.forEach((attr: any) => {
      defaultAttrs[attr.name] = attr.defaultValue || (attr.options?.[0] || '');
    });

    const targetLabel = (aiSettings.semiClass && aiSettings.semiClass !== 'None') 
      ? aiSettings.semiClass 
      : formLabel;

    tempActiveAnno.allPolygons.forEach((polyPoints: any) => {
      const { clampedPoints, truncated } = clampAndFlag(polyPoints);
      const newId = createAnnotationId();
      const finalAnno = {
        id: newId,
        type: tempActiveAnno.type, 
        points: clampedPoints,
        label: targetLabel,
        stem: currentStem,
        attributes: { ...defaultAttrs }, // 🎯 注入计算好的默认属性
        difficult: false,
        occluded: false,
        truncated: truncated,        // 🌟 截断标志
      };
      addAnnotation(finalAnno);
      pushAction({ type: 'add', anno: finalAnno });
    });

    setTempActiveAnno(null);
    setAiPrompts([]);
    
    if (!state.editorSettings?.continuousDrawing) {
      setTool('pan');
      setAIPanelOpen(false);
    }
  }, [tempActiveAnno, formLabel, aiSettings.semiClass, currentStem, addAnnotation, pushAction, state.editorSettings, taxonomyAttributes]); 
  // 🎯 极度关键：必须把 taxonomyAttributes 放在依赖数组里！否则 React 会永远记住你刚刷新页面时空的属性列表。

  const handleApplyVLMAttributes = useCallback((updates: Record<string, string>) => {
    const currentState = useStore.getState() as any;
    const activeId = currentState.activeAnnotationId;
    const activeAnnotation = currentState.annotations?.find((annotation: Annotation) => annotation.id === activeId);
    if (!activeAnnotation || activeAnnotation.stem !== currentState.currentStem) return;

    // The backend already validates the VLM response. Repeat the taxonomy
    // check in the browser so a stale response cannot write unknown fields.
    const attributesByName = new Map<string, any>(
      (currentState.taxonomyAttributes || []).map((attribute: any) => [attribute.name, attribute]),
    );
    const safeUpdates: Record<string, string> = {};
    Object.entries(updates || {}).forEach(([name, rawValue]) => {
      const attribute = attributesByName.get(name);
      if (!attribute) return;
      const value = String(rawValue);
      const options = Array.isArray(attribute.options) ? attribute.options : [];
      if (options.length > 0) {
        const canonical = options.find((option: string) => option === value || option.toLowerCase() === value.toLowerCase());
        if (!canonical) return;
        safeUpdates[name] = canonical;
      } else {
        safeUpdates[name] = value;
      }
    });

    if (Object.keys(safeUpdates).length === 0) return;
    updateAnnotation(activeId, {
      attributes: { ...(activeAnnotation.attributes || {}), ...safeUpdates },
    });
  }, [updateAnnotation]);



  const [toolbarPos, setToolbarPos] = useState({ x: -9999, y: 32 });
  const [isToolbarDragging, setIsToolbarDragging] = useState(false);
  const toolbarDragRef = useRef({ startX: 0, startY: 0, origX: 0, origY: 0 });

  useEffect(() => {
    if (focusedViewId) {
      setToolbarPos({ x:60, y: 2 });
    }
  }, [focusedViewId]);
  useEffect(() => {
    if (!isToolbarDragging) return;
    
    const handleMove = (e: PointerEvent) => {
      setToolbarPos({
        x: toolbarDragRef.current.origX + e.clientX - toolbarDragRef.current.startX,
        y: toolbarDragRef.current.origY + e.clientY - toolbarDragRef.current.startY,
      });
    };
    const handleUp = () => setIsToolbarDragging(false);
    
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [isToolbarDragging]);

  const trackIdCanvasProps = {
    view: mainViewConfig || views[0],
    annotations,
    activeAnnotationId,
    selectedAnnotationIds,
    selectionBox,
    isDrawing,
    popoverOpen,
    clearSelection: handleClearSelection,
    handleCancelDrawing,
    savePendingAnnotationToStore,
    openSmartPopover,
    popoverPos,
    setActiveAnnotationId,
    viewport,
    setViewport,
    taxonomyClasses: sortedClasses,
    taxonomyAttributes,
    theme,
    folders,
    sceneGroups,
    isPanning,
    cursorStyle,
    mouseQuad,
    mainWidth,
    mainHeight,
    tool,
    setTool: handleToolChange,
    currentPoints,
    setCurrentPoints,
    pendingAnnotation: tool === 'ai_anno' && tempActiveAnno ? tempActiveAnno : pendingAnnotation,
    formLabel,
    setFormLabel,
    formText,
    setFormText,
    formGroupId,
    setFormGroupId,
    formTrackId,
    setFormTrackId,
    formDifficult,
    setFormDifficult,
    formOccluded,
    setFormOccluded,
    formTruncated,
    setFormTruncated,
    formAttributes,
    setFormAttributes,
    hoverPos,
    onMouseDown: handleMouseDown,
    onMouseMove: handleMouseMove,
    onMouseUp: handleMouseUp,
    onDoubleClick: handleDoubleClick,
    onMouseLeave: handleMouseLeave,
    canUndo: undoCount > 0 || currentPoints.length > 0,
    canRedo: redoCount > 0 || undonePoints.length > 0,
    canPaste: !!clipboard,
    handlePrevStem,
    handleNextStem,
    handleUndo,
    handleRedo,
    handleCopy,
    handlePaste,
    handleDelete,
    handleClear,
    handleSave: autoSave,
    editorSettings,
    tempViewSettings,
  };

  const trackIdRightPanelProps = {
    tool,
    showFullExtent,
    toggleFullExtent,
    pushAction,
    focusedViewId,
    setFocusedViewId,
    layerOrder,
    setLayerOrder,
    visibleLayers,
    setVisibleLayers,
    hiddenAnnotations,
    toggleAnnotationVisibility,
    handleClear,
    handleSave: autoSave,
    handleRefreshAnnotations: handleRefreshCurrentAnnotations,
    isRefreshingAnnotations,
    onOpenTrackIdWindow,
    onOpenTrackIdMap,
  };

  return (
    <>
    <div 
    className="flex h-full overflow-hidden bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 relative"
    style={{ cursor: cursorStyle }}
    >
      
      {/* 👈 Left Toolbar */}
      <div className="relative">
        {leftPanelOpen ? (
          <LeftToolbar 
            tool={tool} 
            hasPrev={stemIndex > 0 || (stemIndex < 0 && navigationStems.length > 0)}
            hasNext={stemIndex < navigationStems.length - 1}
            canUndo={undoCount > 0 || currentPoints.length > 0}
            canRedo={redoCount > 0 || undonePoints.length > 0}
            canCopy={!!activeAnnotationId}
            canPaste={!!clipboard}
            setTool={handleToolChange}
            onHomeClick={handleHomeViewport}
            handlePrevStem={handlePrevStem}
            handleNextStem={handleNextStem}
            handleUndo={handleUndo} 
            handleRedo={handleRedo} 
            handleCopy={handleCopy}
            handlePaste={handlePaste}
            handleDelete={handleDelete}
            handleClear={handleClear}
            handleSave={autoSave}
          />
        ) : (
          <button
            onClick={() => setLeftPanelOpen(true)}
            className="h-full w-6 bg-neutral-100 dark:bg-neutral-900 border-r border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-200 dark:hover:bg-neutral-800 transition-colors"
            title={t('annotation.expandLeftPanel')}
          >
            <ChevronRight className="w-4 h-4 text-neutral-500" />
          </button>
        )}
        
        {/* 🌟 折叠按钮（面板展开时显示） */}
        {leftPanelOpen && (
          <button
            onClick={() => setLeftPanelOpen(false)}
            className="absolute top-2 -right-3 w-6 h-6 rounded-full bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors z-20 shadow-sm"
            title={t('annotation.collapseLeftPanel')}
          >
            <ChevronLeft className="w-3.5 h-3.5 text-neutral-500" />
          </button>
        )}
      </div>

    {/* 🤖 🌟 新增：左侧 AI 二级悬浮面板 */}
     {/* 🤖 窄版 AI 面板 */}
      <AIToolPanel 
        isOpen={isAIPanelOpen}
        onClose={() => setAIPanelOpen(false)}
        views={views}
        selectedViewId={selectedAIViewId}
        onViewChange={setSelectedAIViewId}
        taxonomyClasses={sortedClasses}
        aiPrompts={aiPrompts}
        setAiPrompts={setAiPrompts}
        isPredicting={isPredicting}
        onConfirmPreview={handleAIConfirm}
        sourceMode={sourceMode}
        setSourceMode={setSourceMode}
        isAIReady={isAIReady}        
        promptMode={promptMode}       
        setPromptMode={setPromptMode}
        activeTab={activeAITab}
        setActiveTab={setActiveAITab}
        isInitializing={isInitializing} 
        onConfirmInit={handleAIInit}
        onResetInit={handleAIReset}
        onAutoPredict={handleAutoPredict}
        autoResultMsg={autoResultMsg}
        onResetPrompts={handleResetPrompts}
        activeAnnotation={currentAnnotations.find((annotation: Annotation) => annotation.id === activeAnnotationId)}
        vlmImagePath={(mainViewConfig || views[0]) ? getFullImagePath(mainViewConfig || views[0]) || '' : ''}
        taxonomyAttributes={taxonomyAttributes}
        onApplyVLMAttributes={handleApplyVLMAttributes}
      />

      {/* 🎯 Grid Workspace */}
      <div className="flex-grow p-4 overflow-hidden relative" ref={containerRef} onWheel={handleWheel}>
        
        {/* 🌟 升级：多图层悬浮叠加控制器 (TopBar) */}
        {focusedViewId && views.length > 0 && (
          <div 
            className="fixed z-50 bg-white/95 dark:bg-neutral-900/95 backdrop-blur-md p-1.5 rounded-full shadow-lg border border-neutral-200 dark:border-neutral-700 flex items-center gap-3 animate-in slide-in-from-top-4 cursor-grab active:cursor-grabbing select-none"
            style={{ left: `${toolbarPos.x}px`, top: `${toolbarPos.y}px`, transform: 'translate(0, 0)' }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setIsToolbarDragging(true);
              toolbarDragRef.current = { 
                startX: e.clientX, startY: e.clientY, 
                origX: toolbarPos.x, origY: toolbarPos.y 
              };
            }}
            onWheel={(e) => e.stopPropagation()}
          >
            <div className="px-2 py-1 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-[10px] font-bold rounded-full uppercase tracking-wider">
              {t('annotation.singleView')}
            </div>
            <div className="w-px h-5 bg-neutral-300 dark:bg-neutral-700 mx-1" />

            {/* 🌟 终极修复 2：彻底放弃坑人的 Radix 自动回显，直接手动硬编码匹配文字！ */}
            <Select value={activeControlLayer || 'none'} onValueChange={setActiveControlLayer}>
              <SelectTrigger className="h-7 w-36 text-xs bg-transparent border-none focus:ring-0 font-bold">
                <SelectValue>
                  {/* 强制要求它渲染我们手写的逻辑，再也不会出现乱码或 ID 暴露 */}
                  {(!activeControlLayer || activeControlLayer === 'none') ? (
                    <span className="text-neutral-500">{t('annotation.noneDisableFx')}</span>
                  ) : (
                    (() => {
                      const v = views.find((v:any) => v.id === activeControlLayer);
                      if (!v) return t('annotation.noneDisableFx');
                      return `${activeControlLayer === focusedViewId ? '● ' : ''}${v.isMain ? t('view.mainView') : `${t('view.augView')} ${views.indexOf(v)}`}`;
                    })()
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none" className="text-xs text-neutral-500">{t('annotation.noneDisableFx')}</SelectItem>
                {operableLayers.map((layerId) => {
                  const v = views.find((v:any) => v.id === layerId);
                  if (!v) return null;
                  return (
                    <SelectItem key={layerId} value={layerId} className="text-xs">
                      {layerId === focusedViewId ? '● ' : ''}
                      {v.isMain ? t('view.mainView') : `${t('view.augView')} ${views.indexOf(v)}`}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>

            {/* 图层特效控制器 */}
            {activeControlLayer && activeControlLayer !== 'none' && (
              <>
                <div className="w-px h-5 bg-neutral-300 dark:bg-neutral-700" />
                <Select 
                  value={activeConfig.mode} 
                  onValueChange={(val: any) => setLayerConfigs(p => ({ ...p, [activeControlLayer]: { mode: val, value: val === 'opacity' ? 0.5 : 50 } }))}
                >
                  <SelectTrigger className="h-7 w-24 text-xs bg-transparent border-none focus:ring-0">
                    {/* 🌟 终极修复：放弃自动匹配，直接根据状态写死屏幕上该显示的文字 */}
                    <SelectValue>
                      {activeConfig.mode === 'opacity' && t('annotation.opacity')}
                      {activeConfig.mode === 'swipeX' && t('annotation.hSwipe')}
                      {activeConfig.mode === 'swipeY' && t('annotation.vSwipe')}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="opacity" className="text-xs">{t('annotation.opacity')}</SelectItem>
                    <SelectItem value="swipeX" className="text-xs">{t('annotation.hSwipe')}</SelectItem>
                    <SelectItem value="swipeY" className="text-xs">{t('annotation.vSwipe')}</SelectItem>
                  </SelectContent>
                </Select>
                
                {/* 调整了父级宽度，留出文字空间，并设置 gap-2 */}
                <div className="w-44 px-2 flex items-center gap-2">
                  <input 
                    type="range"
                    onPointerDown={(e) => e.stopPropagation()}
                    min={0}
                    max={activeConfig.mode === 'opacity' ? 1 : 100}
                    step={activeConfig.mode === 'opacity' ? 0.01 : 1}
                    value={activeConfig.value}
                    onChange={(e) => setLayerConfigs(p => ({ 
                      ...p, 
                      [activeControlLayer]: { 
                        ...(p[activeControlLayer] || { mode: 'opacity', value: 1 }), 
                        value: parseFloat(e.target.value) 
                      } 
                    }))}
                    // flex-1 让滑块占据剩下的所有空间
                    className="flex-1 h-1.5 bg-neutral-200 dark:bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
                  />
                  {/* 🌟 修复 1：新增动态数字回显 */}
                  <span className="text-[10px] text-neutral-500 font-mono w-9 text-right shrink-0 select-none">
                    {activeConfig.mode === 'opacity' 
                      ? `${Math.round(activeConfig.value * 100)}%` 
                      : `${Math.round(activeConfig.value)}%`
                    }
                  </span>
                </div>
              </>
            )}

            <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full hover:bg-red-100 hover:text-red-600 dark:hover:bg-red-900/30" onClick={() => setFocusedViewId(null)}>
              <X className="w-4 h-4" />
            </Button>
          </div>
        )}

        {views.length === 0 ? (
          <div className="w-full h-full flex items-center justify-center text-neutral-500 border-2 border-dashed border-neutral-200 dark:border-neutral-800 rounded-lg">
            {t('workspace.noViews')}
          </div>
        ) : (
          <div className="w-full h-full grid gap-4" style={{ gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${gridRows}, minmax(0, 1fr))` }}>
            {displayViews.map((view: any, index: number) => {
              const source = view.labelSource ?? 'workspace';
              const readOnly = source !== 'workspace';
              const reference = referenceLabels?.stem === currentStem ? referenceLabels?.sources[source] : undefined;
              return (
              <div key={view.id} className="relative border border-neutral-200 dark:border-neutral-800 bg-neutral-200 dark:bg-black rounded-lg overflow-hidden transition-colors duration-300">
                <div className={`absolute z-40 px-2 py-1 bg-black/70 text-xs rounded text-neutral-300 transition-all duration-300 ${mouseQuad[view.id]?.tl ? 'top-2 right-2' : 'top-2 left-2'}`}>
                  {view.isMain ? t('view.mainView') : `${t('view.augView')} ${index}`}
                  {source !== 'workspace' && source !== 'none' && (
                    <span title={source}> · {source.split(/[\\/]/).filter(Boolean).at(-1)}
                      {reference === null ? ` · ${t('dataPreload.views.labelFileUnavailable')}` : ''}
                    </span>
                  )}
                </div>
                
                <CanvasView
                  key={`${view.id}-${currentStem || 'none'}`}
                  view={view} 
                  annotations={renderState === 'ready' && readOnly
                    ? (reference ?? []).map(annotation => ({
                      ...annotation,
                      points: annotation.points.map(point => ({
                        x: point.x * (view.transform?.scaleX ?? 1) + (view.transform?.offsetX ?? 0),
                        y: point.y * (view.transform?.scaleY ?? 1) + (view.transform?.offsetY ?? 0),
                      })),
                    }))
                    : renderState === 'ready'
                    ? (tempActiveAnno && tempActiveAnno.id !== 'ai_preview' 
                      ? currentAnnotations.map((a: any) => a.id === tempActiveAnno.id ? tempActiveAnno : a) 
                      : currentAnnotations)
                      .filter((a: any) => !hiddenClasses.includes(a.label))
                      .filter((a: any) => !hiddenAnnotations.includes(a.id))
                    : []
                  }
                  onImageLoaded={handleImageLoaded}
                  activeAnnotationId={readOnly ? null : activeAnnotationId}
                  selectedAnnotationIds={readOnly ? [] : selectedAnnotationIds}
                  selectionBox={readOnly ? null : selectionBox}
                  taxonomyClasses={sortedClasses}
                  taxonomyAttributes={taxonomyAttributes}
                  currentPoints={readOnly ? [] : currentPoints}
                  tool={readOnly || (tool === 'ai_anno' && activeAITab !== 'semi') ? 'pan' : tool}
                  theme={theme}
                  folders={folders}
                  currentStem={currentStem}
                  isPanning={isPanning}
                  mainWidth={mainWidth}
                  mainHeight={mainHeight}
                  isFullExtent={!!showFullExtent[view.id]}
                  formLabel={formLabel}
                  pendingAnnotation={readOnly ? null : tool === 'ai_anno' && tempActiveAnno ? tempActiveAnno : pendingAnnotation}
                  onDoubleClick={readOnly ? undefined : handleDoubleClick}
                  onMouseDown={(e: any) => handleMouseDown(e, view.id)}
                  onMouseMove={(e: any) => { if (!readOnly) handleMouseMove(e, view.id); }}
                  onMouseUp={readOnly ? undefined : handleMouseUp}
                  hoverPos={hoverPos}
                  onMouseLeave={handleMouseLeave}
                  editorSettings={editorSettings}
                  mouseQuad={mouseQuad[view.id]}
                  /* 🌟 传递图层引擎数据 */
                  layerOrder={layerOrder}
                  visibleLayers={visibleLayers}
                  layerConfigs={layerConfigs}
                  allViews={views}
                  isSingleViewMode={!!focusedViewId}
                  showFullExtent={showFullExtent} // 🌟 修复 2：把裁剪范围控制权传给覆盖层引擎
                  tempViewSettings={tempViewSettings}
                  cursorStyle={readOnly ? 'grab' : cursorStyle}
                  aiPrompts={readOnly ? undefined : aiPrompts}
                />
                {renderState === 'loading' && (
                  <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
                    <div className="flex flex-col items-center gap-2">
                      <Loader2 className="w-8 h-8 text-white animate-spin" />
                      <span className="text-xs text-white/80">{t('workspace.switchingImage')}</span>
                    </div>
                  </div>
                )}
              </div>
            ); })}
          </div>
        )}

        {/* 🎈 Floating Popover for Class Selection */}
        {/* 2. 悬浮弹窗 */}
      {popoverOpen && pendingAnnotation && !trackIdWindowOpen && createPortal(
        <ObjectEditorPopover
          annotation={{
            id: 'new',
            label: formLabel,
            text: formText,
            group_id: formGroupId,
            track_id: formTrackId,
            difficult: formDifficult,
            occluded: formOccluded,
            truncated: formTruncated,
            attributes: formAttributes,
          }}
          position={popoverPos}
          taxonomyClasses={sortedClasses}
          taxonomyAttributes={taxonomyAttributes}
          onUpdate={handlePendingObjectUpdate}
          onClose={handleCancelDrawing}
          onSave={savePendingAnnotationToStore}
          mode="create"
          template={drawingEditorTemplate}
          visibleFields={editorSettings?.drawingObjectEditorVisibleFields}
        />,
        document.body
      )}
      {floatingObjectEditor && floatingAnnotation && createPortal(
        <ObjectEditorPopover
          annotation={floatingAnnotation}
          position={{ x: floatingObjectEditor.x, y: floatingObjectEditor.y }}
          taxonomyClasses={sortedClasses}
          taxonomyAttributes={taxonomyAttributes}
          onUpdate={handleFloatingObjectUpdate}
          onClose={closeFloatingObjectEditor}
          template={drawingEditorTemplate}
          visibleFields={editorSettings?.drawingObjectEditorVisibleFields}
        />,
        document.body,
      )}
      </div>
      
      {/* 👉 Right Panel */}
      <div className="relative shrink-0">
        {rightPanelOpen ? (
          <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('annotation.resizeRightPanel')}
            aria-valuemin={RIGHT_PANEL_MIN_WIDTH}
            aria-valuemax={RIGHT_PANEL_MAX_WIDTH}
            aria-valuenow={rightPanelWidth}
            tabIndex={0}
            onPointerDown={handleRightPanelResizeStart}
            onKeyDown={handleRightPanelResizeKeyDown}
            className={`group absolute -left-1.5 top-10 z-30 flex h-[calc(100%-2.5rem)] w-3 cursor-col-resize items-center justify-center outline-none ${isRightPanelResizing ? 'bg-blue-500/10' : 'hover:bg-blue-500/5'}`}
            title={t('annotation.resizeRightPanel')}
          >
            <span className={`h-12 w-1 rounded-full transition-colors ${isRightPanelResizing ? 'bg-blue-500' : 'bg-neutral-300/0 group-hover:bg-blue-400/70 dark:bg-neutral-700/0 dark:group-hover:bg-blue-500/70'}`} />
          </div>
          <RightPanel
            onSceneSubsetChange={updateSceneSubset}
            referenceObjects={focusedReferenceObjects}
            referenceSource={focusedLabelSource}
            panelWidth={rightPanelWidth}
            tool={tool} 
            showFullExtent={showFullExtent} toggleFullExtent={toggleFullExtent} 
            pushAction={pushAction}
            focusedViewId={focusedViewId} setFocusedViewId={setFocusedViewId}
            layerOrder={layerOrder} setLayerOrder={setLayerOrder}
            visibleLayers={visibleLayers} setVisibleLayers={setVisibleLayers}
            hiddenAnnotations={hiddenAnnotations}
            toggleAnnotationVisibility={toggleAnnotationVisibility}
            handleClear={handleClear}
            handleSave={autoSave}
            handleRefreshAnnotations={handleRefreshCurrentAnnotations}
            isRefreshingAnnotations={isRefreshingAnnotations}
            onOpenTrackIdWindow={onOpenTrackIdWindow}
            onOpenTrackIdMap={onOpenTrackIdMap}
          />
          </>
        ) : (
          <button
            onClick={() => setRightPanelOpen(true)}
            className="h-full w-6 bg-neutral-100 dark:bg-neutral-900 border-l border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-200 dark:hover:bg-neutral-800 transition-colors"
            title={t('annotation.expandRightPanel')}
          >
            <ChevronLeft className="w-4 h-4 text-neutral-500" />
          </button>
        )}
        
        {/* 🌟 折叠按钮（面板展开时显示） */}
        {rightPanelOpen && (
          <button
            onClick={() => setRightPanelOpen(false)}
            className="absolute top-2 -left-3 w-6 h-6 rounded-full bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors z-20 shadow-sm"
            title={t('annotation.collapseRightPanel')}
          >
            <ChevronRight className="w-3.5 h-3.5 text-neutral-500" />
          </button>
        )}
      </div>
    </div>
    <TrackIdAnnotationModal
      open={trackIdWindowOpen}
      initialMapOpen={trackIdMapOpen}
      onClose={onCloseTrackIdWindow}
      rightPanelProps={trackIdRightPanelProps}
      canvasProps={trackIdCanvasProps}
    />
    </>
  );
}
