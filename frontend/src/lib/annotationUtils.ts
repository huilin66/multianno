// src/lib/annotationUtils.ts
import { AppState, useStore, Annotation } from '../store/useStore';
import { getFileContent } from '../api/client';
import {
  createAnnotationId,
  ensureUniqueAnnotationIds,
  normalizeAnnotationId,
} from './annotationIds';

/**
 * ==========================================
 * 1. 核心工具：前后端 Shape Type 双向映射
 * ==========================================
 */
const mapDiskTypeToFrontend = (diskType?: string) => {
  const normalized = diskType || 'bbox';
  if (normalized === 'rectangle') return 'bbox';
  if (normalized === 'linestrip') return 'line';
  return normalized;
};

const mapFrontendTypeToDiskType = (frontendType: string) => {
  const typeMap: Record<string, string> = {
    'bbox': 'bbox',
    'point': 'point',
    'line': 'linestrip',
    'ellipse': 'ellipse',
    'circle': 'circle',
    'lasso': 'lasso',
  };
  return typeMap[frontendType] || 'polygon';
};

/**
 * Normalize the track identifier used by the native MultiAnno shape format.
 *
 * Older exports and a few external tools used camelCase (`trackId` or
 * `trackID`).  Track IDs are also allowed to contain composite values such as
 * `1001-1`, so they must never be coerced with Number().
 */
export const normalizeAnnotationTrackId = (...values: unknown[]): string | number | null => {
  for (const value of values) {
    if (typeof value === 'string') {
      const normalized = value.trim();
      if (normalized) return normalized;
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
};

type StemAnnotationLoadResult = {
  annotations: Annotation[];
  found: boolean;
};

const getAnnotationPath = (stem: string, mainFolderPath: string) => {
  const separator = mainFolderPath.includes('\\') ? '\\' : '/';
  const cleanPath = mainFolderPath.endsWith(separator)
    ? mainFolderPath
    : mainFolderPath + separator;
  return `${cleanPath}${stem}.json`;
};

export const readStemAnnotations = async (
  stem: string,
  mainFolderPath: string,
  requireShapes = false,
): Promise<StemAnnotationLoadResult> => {
  const rawData = await getFileContent(getAnnotationPath(stem, mainFolderPath));
  const data = typeof rawData.content === 'string'
    ? JSON.parse(rawData.content)
    : rawData;
  if (requireShapes && !Array.isArray(data?.shapes)) {
    throw new Error('Invalid MultiAnno annotation file');
  }
  const shapes = Array.isArray(data?.shapes) ? data.shapes : [];

  const annotations = shapes
    .map((shape: any, sourceIndex: number) => ({ shape, sourceIndex }))
    .filter(({ shape }) => Array.isArray(shape.points))
    .map(({ shape, sourceIndex }) => ({
      // Keep IDs already written by MultiAnno. Legacy files without an ID get
      // one now and can be persisted by Data Update or the next annotation save.
      id: normalizeAnnotationId(shape.id) || createAnnotationId(),
      stem,
      label: shape.label,
      text: shape.text || '',
      type: mapDiskTypeToFrontend(shape.shape_type ?? shape.type),
      points: shape.points.map((p: any) => ({ x: p[0] ?? p.x, y: p[1] ?? p.y })),
      // Keep the raw attribute container intact. Some YOLO-family exporters
      // use `attributes`, `attrs`, or an ordered attribute vector; the canvas
      // renderer resolves all of these forms against the loaded taxonomy.
      attributes: shape.attributes ?? shape.attrs ?? shape.attribute ?? {},
      difficult: shape.difficult || false,
      occluded: shape.occluded || false,
      truncated: shape.truncated || false,
      group_id: shape.group_id,
      // Accept both the canonical snake_case key and legacy camelCase keys.
      track_id: normalizeAnnotationTrackId(shape.track_id, shape.trackId, shape.trackID),
      flags: shape.flags || {},
      sourceIndex,
    }));

  return {
    annotations: ensureUniqueAnnotationIds(annotations),
    found: true,
  };
};

/** 清理当前场景的前端持久化缓存，并从磁盘重新读取该场景 JSON。 */
export const reloadProjectAnnotation = async (
  stem: string,
  mainFolderPath: string,
): Promise<{ found: boolean; annotationCount: number }> => {
  const currentState = useStore.getState();
  const remainingDirtyStems = (currentState.dirtyAnnotationStems || [])
    .filter((dirtyStem) => dirtyStem !== stem);

  // Zustand persist 会同步更新 localStorage；先移除旧缓存，避免读取失败时继续显示旧数据。
  useStore.setState({
    annotations: currentState.annotations.filter((annotation) => annotation.stem !== stem),
    isAnnotationDirty: remainingDirtyStems.length > 0,
    dirtyAnnotationStems: remainingDirtyStems,
    activeAnnotationId: null,
    selectedAnnotationIds: [],
  });

  let result: StemAnnotationLoadResult = { annotations: [], found: false };
  try {
    result = await readStemAnnotations(stem, mainFolderPath);
  } catch {
    // 文件不存在或网络文件读取失败时，按空标注处理；调用方会展示 found=false。
  }

  const latestState = useStore.getState();
  const reservedIds = new Set(
    latestState.annotations
      .filter((annotation) => annotation.stem !== stem)
      .map((annotation) => annotation.id),
  );
  const normalizedAnnotations = ensureUniqueAnnotationIds(result.annotations, reservedIds);
  const latestDirtyStems = latestState.dirtyAnnotationStems.filter((dirtyStem) => dirtyStem !== stem);
  useStore.setState({
    annotations: [
      ...latestState.annotations.filter((annotation) => annotation.stem !== stem),
      ...normalizedAnnotations,
    ],
    isAnnotationDirty: latestDirtyStems.length > 0,
    dirtyAnnotationStems: latestDirtyStems,
    activeAnnotationId: null,
    selectedAnnotationIds: [],
  });

  return {
    found: result.found,
    annotationCount: result.annotations.length,
  };
};

export const loadAllProjectAnnotations = async (
  stems: string[], 
  mainFolderPath: string,
  onProgress?: (current: number, total: number) => void,
  chunkSize?: number,
  stageOnly = false,
) => {
  if (!stems || stems.length === 0 || !mainFolderPath) return;

  const allLoadedAnnotations: Annotation[] = [];
  let loadedSceneCount = 0;
  let missingSceneCount = 0;
  const CHUNK_SIZE = chunkSize || 50; 
  const initialWorkspace = useStore.getState().workspacePath;

  for (let i = 0; i < stems.length; i += CHUNK_SIZE) {
    const chunk = stems.slice(i, i + CHUNK_SIZE);
    
    const promises = chunk.map(async (stem) => {
      try {
        return await readStemAnnotations(stem, mainFolderPath, stageOnly);
      } catch (error) {
        if (stageOnly && (error as { status?: number })?.status !== 404) throw error;
        return { annotations: [], found: false };
      }
    });

    const chunkResults = await Promise.all(promises);
    
    const chunkAnnotations: Annotation[] = [];
    chunkResults.forEach(result => {
      if (result.found) {
        loadedSceneCount += 1;
      } else {
        missingSceneCount += 1;
      }
      if (result.annotations.length > 0) {
        chunkAnnotations.push(...result.annotations);
      }
    });

    const normalizedChunkAnnotations = ensureUniqueAnnotationIds(
      chunkAnnotations,
      allLoadedAnnotations.map((annotation) => annotation.id),
    );
    allLoadedAnnotations.push(...normalizedChunkAnnotations);

    if (!stageOnly) {
      if (useStore.getState().workspacePath !== initialWorkspace) {
        throw new Error('Workspace changed while loading annotations');
      }
      useStore.setState({ annotations: [...allLoadedAnnotations] });
    }

    // 🆕 每完成一个 chunk，回调进度
    const completed = Math.min(i + CHUNK_SIZE, stems.length);
    onProgress?.(completed, stems.length);
  }

  return {
    totalScenes: stems.length,
    loadedSceneCount,
    missingSceneCount,
    annotationCount: allLoadedAnnotations.length,
    annotations: allLoadedAnnotations,
  };
};

/**
 * Load annotations for newly discovered scenes without replacing the existing
 * in-memory annotations. This is used by incremental data updates so adding
 * images does not reset the user's current scene or unsaved edits.
 */
export const loadProjectAnnotationsForStems = async (
  stems: string[],
  mainFolderPath: string,
  onProgress?: (current: number, total: number) => void,
) => {
  if (!stems || stems.length === 0 || !mainFolderPath) {
    return {
      totalScenes: 0,
      loadedSceneCount: 0,
      missingSceneCount: 0,
      annotationCount: 0,
    };
  }

  const targetStems = Array.from(new Set(stems));
  const loadedAnnotations: Annotation[] = [];
  let loadedSceneCount = 0;
  let missingSceneCount = 0;

  for (let i = 0; i < targetStems.length; i += 1) {
    const stem = targetStems[i];
    try {
      const result = await readStemAnnotations(stem, mainFolderPath);
      if (result.found) loadedSceneCount += 1;
      loadedAnnotations.push(...result.annotations);
    } catch {
      missingSceneCount += 1;
    }

    onProgress?.(i + 1, targetStems.length);
  }

  const targetStemSet = new Set(targetStems);
  const latestState = useStore.getState();
  const reservedIds = new Set(
    latestState.annotations
      .filter((annotation) => !targetStemSet.has(annotation.stem))
      .map((annotation) => annotation.id),
  );
  const normalizedAnnotations = ensureUniqueAnnotationIds(loadedAnnotations, reservedIds);
  useStore.setState({
    annotations: [
      ...latestState.annotations.filter((annotation) => !targetStemSet.has(annotation.stem)),
      ...normalizedAnnotations,
    ],
  });

  return {
    totalScenes: targetStems.length,
    loadedSceneCount,
    missingSceneCount,
    annotationCount: loadedAnnotations.length,
  };
};

/**
 * ==========================================
 * 3. 写逻辑 (Write / Export)
 * ==========================================
 * 根据当前的全局状态和目标 Stem，生成符合系统落盘标准的标注 JSON Payload
 */
export const generateAnnotationPayload = (state: AppState, currentStem: string) => {
  // 1. 获取主视图所在的文件夹，以确定主图像基准
  const mainViewFolder = state.folders.find(
    (f: any) => f.id === state.views.find((v: any) => v.isMain)?.folderId
  ) || state.folders[0];

  // 2. 过滤出当前场景组下的所有标注
  const currentAnnotations = state.annotations.filter((a: any) => a.stem === currentStem);

  // 3. 构建并返回标准化 Payload (兼容 LabelMe / AnyLabeling 格式)
  return {
    version: "1.0.0",
    flags: {},
    stem: currentStem,
    projectName: state.projectName || 'Untitled Project',
    imageDescription: "",
    // 主视图图像名称和尺寸映射
    imageNameMain: state.sceneGroups?.[currentStem]?.[mainViewFolder?.path] || `${currentStem}.tif`,
    imageHeight: mainViewFolder?.metadata?.height || 1024,
    imageWidth: mainViewFolder?.metadata?.width || 1024,
    
    // 逆向映射：前端状态 -> 后端落盘格式
    shapes: currentAnnotations.map((ann: any) => ({
      id: normalizeAnnotationId(ann.id) || createAnnotationId(),
      label: ann.label,
      text: ann.text || "",
      // 将前端的 {x, y} 转换为后端的 [x, y] 数组
      points: ann.points.map((p: any) => [p.x, p.y]), 
      group_id: ann.group_id || null,
      // Track ID is part of the native MultiAnno shape and must survive
      // ordinary saves as well as the save-before-export flow.
      track_id: normalizeAnnotationTrackId(ann.track_id, ann.trackId, ann.trackID),
      shape_type: mapFrontendTypeToDiskType(ann.type), // 使用映射函数
      flags: {},
      attributes: ann.attributes || {},
      difficult: ann.difficult || false,
      occluded: ann.occluded || false,
      truncated: ann.truncated || false
    }))
  };
};
