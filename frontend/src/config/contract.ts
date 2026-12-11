// src/config/contract.ts
import { COLOR_MAPS } from './colors';
/**
 * 🌟 核心数据契约 (Project Meta Contract)
 * 定义了前端 Workspace 与 Python 后端交互的 project_meta.json 标准格式
 */

// 针对单个标注对象的结构定义
export interface AnnotationShape {
  id: string;
  label: string;
  text: string;
  points: number[][]; // 例如: [[x1, y1], [x2, y2], ...]
  group_id: number | null;
  track_id: string | number | null;
  shape_type: 'polygon' | 'bbox' | 'point' | 'line';
  flags: Record<string, boolean>;
  // 🌟 核心新增：灵活的属性字典与困难样本标记
  attributes: Record<string, string | number | boolean>;
  difficult: boolean;
  occluded: boolean;
  truncated?: boolean;
}
export interface SceneAnnotationJSON {
  version: string;
  flags: Record<string, boolean>;
  stem: string;
  // 🌟 1. 关联 project meta 的字段 (你可以存项目名称或 ID)
  projectName: string;
  // 🌟 5. 新增的描述字段
  imageDescription: string;
  // 🌟 2 & 3. 剥离了 imageData，将路径明确为主视图的文件名
  imageNameMain: string;
  // 🌟 4. 严格对应主视图的物理尺寸
  imageHeight: number;
  imageWidth: number;
  shapes: AnnotationShape[];
}

type ColormapNames = (typeof COLOR_MAPS)[number]['name'];

export interface ProjectImageEntry {
  id: number;
  path: string;
  suffix?: string;
  extension?: string;
  rawProfile?: Record<string, any>;
  filesInSceneGroups?: number;
  filesSkipped?: number;
  filesTotal?: number;
  imageMeta?: {
    width: number | string;
    height: number | string;
    bands: number | string;
    dataType?: string;
  };
}

export interface ProjectLabelEntry {
  id: string;
  name?: string;
  path: string;
  format?: string;
  suffix?: string;
  extension?: string;
  readOnly?: boolean;
}

/**
 * Normalize a project meta document to the legacy in-memory shape.
 *
 * schema v2 wrote `folders` (image folders) and `labelFolders`; schema v3
 * adds structured `images`/`labels` plus `views[].imageId` and
 * `labelSourceIds`. The rest of the application keeps consuming the legacy
 * fields, so every reader funnels through this function instead of branching
 * between schema versions.
 */
export function normalizeProjectMeta(raw: any): ProjectMetaContract {
  if (!raw || typeof raw !== 'object') return raw as ProjectMetaContract;

  const images: any[] | null = Array.isArray(raw.images) ? raw.images : null;
  const legacyFolders: any[] = Array.isArray(raw.folders) ? raw.folders : [];
  const folders = images
    ? images.map((image: any, index: number) => ({
      Id: Number(image.id ?? image.Id ?? index + 1),
      path: image.path,
      suffix: image.suffix || '',
      extension: image.extension || '',
      rawProfile: image.rawProfile,
      'files in sceneGroups': image.filesInSceneGroups ?? image['files in sceneGroups'] ?? 0,
      'files Skipped': image.filesSkipped ?? image['files Skipped'] ?? 0,
      'files total': image.filesTotal ?? image['files total'] ?? 0,
      'image meta': image.imageMeta ?? image['image meta'] ?? {
        width: 'Unknown',
        height: 'Unknown',
        bands: 'Unknown',
        'data type': 'uint8',
      },
    }))
    : legacyFolders;

  const labels: any[] | null = Array.isArray(raw.labels) ? raw.labels : null;
  const labelPathById: Record<string, string> = {};
  labels?.forEach((label: any) => {
    if (label?.id && typeof label.path === 'string') {
      labelPathById[String(label.id)] = label.path;
    }
  });
  const labelFolders = labels
    ? labels.map((label: any) => label?.path).filter((path: unknown): path is string => typeof path === 'string' && path.length > 0)
    : (Array.isArray(raw.labelFolders) ? raw.labelFolders : []);

  const views = (Array.isArray(raw.views) ? raw.views : []).map((view: any) => {
    let labelSource = view.labelSource;
    if (!labelSource && Array.isArray(view.labelSourceIds) && view.labelSourceIds.length > 0) {
      const firstId = String(view.labelSourceIds[0]);
      labelSource = labelPathById[firstId] ?? firstId;
    }
    if (!labelSource && view.editLabelSourceId) {
      const editId = String(view.editLabelSourceId);
      labelSource = labelPathById[editId] ?? editId;
    }
    return {
      ...view,
      'folder id': view.imageId ?? view['folder id'],
      labelSource,
    };
  });

  return {
    ...raw,
    folders,
    labelFolders,
    views,
  } as ProjectMetaContract;
}

export interface ProjectMetaV3 {
  schemaVersion: number;
  projectName: string;
  workspacePath: string;
  activeWorkspacePath?: string;
  images: ProjectImageEntry[];
  labels: ProjectLabelEntry[];
  sceneGroups?: Record<string, Record<string, string>>;
  taxonomyClasses?: ProjectMetaContract['taxonomyClasses'];
  classOrder?: string[];
  taxonomyAttributes?: ProjectMetaContract['taxonomyAttributes'];
  views: ProjectViewV3[];
}

export interface ProjectViewV3 {
  id: string;
  imageId: number | string;
  labelSourceIds: string[];
  editLabelSourceId: string | null;
  bands: number[];
  renderMode: 'rgb' | ColormapNames;
  isMain: boolean;
  transform: {
    scaleX: number;
    scaleY: number;
    offsetX: number;
    offsetY: number;
  };
  crop: { t: number; r: number; b: number; l: number };
  settings?: ProjectMetaContract['views'][number]['settings'];
}

export interface ProjectMetaContract {
  schemaVersion: number;
  projectName: string;
  workspacePath: string;
  activeWorkspacePath?: string;
  labelFolders?: string[];
  // schema v3: structured image / label collections. `folders` and
  // `labelFolders` remain the legacy surface used by the rest of the UI.
  images?: ProjectImageEntry[];
  labels?: ProjectLabelEntry[];
  sceneGroups?: Record<string, Record<string, string>>;
  folders: {
    Id: number;                  
    path: string;                
    suffix: string;
    extension: string;
    "files in sceneGroups": number;
    "files Skipped": number;
    "files total": number;
    rawProfile?: {
      kind?: 'camera_raw' | 'dng' | 'plain_raw';
      width?: number;
      height?: number;
      bit?: number;
      bitDepth?: number;
      pattern?: 'RGGB' | 'BGGR' | 'GRBG' | 'GBRG';
      bayer?: 'RGGB' | 'BGGR' | 'GRBG' | 'GBRG';
      packing?: 'u16' | 'u8' | 'mipi10' | 'mipi12';
    };
    "image meta": {
      width: number | string;
      height: number | string;
      bands: number | string;
      "data type": string;       
    };
  }[];
  views: {
    id: string;
    "folder id": number | string;
    /** schema v3 image reference (same value as "folder id"). */
    imageId?: number | string;
    /** schema v3 structured label references. */
    labelSourceIds?: string[];
    editLabelSourceId?: string | null;
    labelSource?: string;
    bands: number[];             
    renderMode: 'rgb' | ColormapNames;   
    isMain: boolean;             
    transform: {
      scaleX: number;
      scaleY: number;
      offsetX: number;           
      offsetY: number;
    };
    crop: { t: number; r: number; b: number; l: number }; 
    settings?: {
      brightness?: number;
      contrast?: number;
      saturation?: number;
      minMax?: [number, number];
      gamma?: number;
      enhancementMode?: 'manual' | 'he' | 'clahe';
      spatialFilter?: 'none' | 'sharpen';
      invert?: boolean;
      binarize?: { enabled: boolean; threshold: number };
      rawChannel?: 'ALL' | 'R' | 'G1' | 'G2' | 'B';
      displayBit?: number;
      blackLevel?: number;
      whiteLevel?: number;
      exposureGain?: number;
      wbEnabled?: boolean;
      wbR?: number;
      wbG?: number;
      wbB?: number;
    };
  }[];
  taxonomyClasses?: {
    id: string;
    name: string;
    color: string;
    description?: string;
  }[];
  /** Stable class IDs in the user's preferred display/export order. */
  classOrder?: string[];
  taxonomyAttributes?: {
    id: string;
    name: string;
    type: 'boolean' | 'select' | 'text';
    options?: string[];
    defaultValue?: string;
    applyToAll: boolean;
  }[];
}
