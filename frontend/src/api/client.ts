// frontend/src/api/client.ts

import { normalizeProgress, type ProgressEvent } from '../lib/progress';

export const API_BASE_URL = 'http://127.0.0.1:8090/api';
const VISION_AI_API_URL = `${API_BASE_URL}/ai/vision`;
const VLM_API_URL = `${API_BASE_URL}/ai/vlm`;
const TRACK_ID_REID_API_URL = `${API_BASE_URL}/track-id/reid`;

const post = async (url: string, body: any, signal?: AbortSignal) => {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new Error('Backend unreachable. Please check if the server is running.');
  }
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Request failed (${response.status})`);
  }
  return response.json();
};

const get = async (url: string, init?: RequestInit) => {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error('Backend unreachable. Please check if the server is running.');
  }
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw Object.assign(new Error(err.detail || err.error || `Request failed (${response.status})`), { status: response.status });
  }
  return response.json();
};

const del = async (url: string) => {
  let response: Response;
  try {
    response = await fetch(url, { method: 'DELETE' });
  } catch {
    throw new Error('Backend unreachable. Please check if the server is running.');
  }
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Request failed (${response.status})`);
  }
  return response.json();
};

const compactQueryObject = (value?: Record<string, any>) => {
  if (!value) return undefined;
  const compacted = Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined && item !== null && item !== '')
  );
  return Object.keys(compacted).length > 0 ? compacted : undefined;
};

export const saveProjectMeta = (payload: { file_path: string; content: any }) =>
  post(`${API_BASE_URL}/project/save_meta`, payload);

export const loadProjectMetaFromServer = (file_path: string) =>
  get(`${API_BASE_URL}/project/load_meta?file_path=${encodeURIComponent(file_path)}`);

export const analyzeWorkspaceFolders = (folders: { path: string; suffix?: string; rawProfile?: Record<string, any> }[]) =>
  post(`${API_BASE_URL}/project/analyze`, { folders });

export interface AnnotationSourceCandidate {
  source_path: string;
  format: 'yolo' | 'coco' | 'multianno' | 'mask';
  task_type: string;
  extension: string;
  classes_file?: string;
  attributes_file?: string;
  source_file_count: number;
  matched_count: number;
  shape_count: number;
  match_ratio: number;
  sample_files: string[];
  score: number;
}

export const detectAnnotationSources = (payload: {
  image_folders: string[];
  stems: string[];
  workspace_path?: string;
}, signal?: AbortSignal) =>
  post(`${API_BASE_URL}/project/detect-annotations`, payload, signal);

export const checkWorkspaceJson = (path: string) =>
  post(`${API_BASE_URL}/workspace/check-json`, { path });

export const verifyWorkspaceWritable = (path: string) =>
  post(`${API_BASE_URL}/fs/check-workspace-writable?path=${encodeURIComponent(path)}`, {});

export type LabelFolderStats = { files: number; matched: number; objects: number; unreadable: number };

export const getLabelFolderStats = (paths: string[], stems: string[], signal: AbortSignal):
  Promise<Record<string, LabelFolderStats | null>> =>
  post(`${API_BASE_URL}/project/label-folder-stats`, { paths, stems }, signal);

export const saveAnnotation = (payload: {
  save_dir: string;
  file_name: string;
  content: Record<string, any>;
  image_path?: string;
  image_raw_profile?: Record<string, any>;
}) => post(`${API_BASE_URL}/annotations/save`, payload);

export const getFileContent = (path: string) =>
  get(`${API_BASE_URL}/exchange/read_text?path=${encodeURIComponent(path)}`, {
    cache: 'no-store',
  });

export const resolveAttributeConfig = (sourcePath: string) =>
  get(`${API_BASE_URL}/exchange/resolve_attributes?source_path=${encodeURIComponent(sourcePath)}`, {
    cache: 'no-store',
  });

export const batchMergeClass = (payload: {
  save_dirs: string[];
  old_names: string[];
  new_name: string;
}) => post(`${API_BASE_URL}/taxonomy/merge_class`, payload);

export const batchDeleteClass = (payload: {
  save_dirs: string[];
  class_name: string;
  hard_delete: boolean;
}) => post(`${API_BASE_URL}/taxonomy/delete_class`, payload);

export const batchApplyAttribute = (payload: {
  save_dirs: string[];
  attribute_name: string;
  new_default: string;
  old_default?: string;
  value_replacements?: Record<string, string>;
}) => post(`${API_BASE_URL}/taxonomy/apply_attribute`, payload);

export const batchDeleteAttribute = (payload: {
  save_dirs: string[];
  attribute_name: string;
}) => post(`${API_BASE_URL}/taxonomy/delete_attribute`, payload);

export const batchRenameAttribute = (payload: {
  save_dirs: string[];
  old_name: string;
  new_name: string;
}) => post(`${API_BASE_URL}/taxonomy/rename_attribute`, payload);

export const repairData = (
  saveDirs: string[],
  stems: string[],
  repairTypes: string[] = ['stem'],
  imagePaths: Record<string, string> = {},
  imageRawProfile?: Record<string, any>,
  dryRun = false,
) => post(`${API_BASE_URL}/taxonomy/repair`, {
  save_dirs: saveDirs,
  stems,
  repair_types: repairTypes,
  image_paths: imagePaths,
  image_raw_profile: imageRawProfile,
  dry_run: dryRun,
});

export const batchMergeClassWithAttribute = (params: {
  save_dirs: string[];
  merges: {
    old_name: string;
    new_name: string;
    attributes: Record<string, string>;
  }[];
}) => post(`${API_BASE_URL}/taxonomy/merge_with_attribute`, params);

export type TaxonomyJobOperation =
  | 'statistics'
  | 'merge_class'
  | 'delete_class'
  | 'delete_attribute'
  | 'rename_attribute'
  | 'apply_attribute'
  | 'merge_with_attribute';

export interface TaxonomyJobState {
  job_id: string;
  operation: TaxonomyJobOperation;
  status: 'queued' | 'running' | 'completed' | 'failed';
  stage_index: number;
  stage_count: number;
  stage_name: string;
  current: number;
  total: number;
  percent: number;
  message?: string;
  result?: Record<string, any> | null;
  error?: string | null;
}

export const startTaxonomyJob = (
  operation: TaxonomyJobOperation,
  payload: Record<string, any>,
) => post(`${API_BASE_URL}/taxonomy/jobs`, { operation, payload }) as Promise<TaxonomyJobState>;

export const getTaxonomyJob = (jobId: string, signal?: AbortSignal) =>
  get(`${API_BASE_URL}/taxonomy/jobs/${encodeURIComponent(jobId)}`, {
    signal,
    cache: 'no-store',
  }) as Promise<TaxonomyJobState>;

const waitForTaxonomyJobPoll = (milliseconds: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }

    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });

export const runTaxonomyJob = async (
  operation: TaxonomyJobOperation,
  payload: Record<string, any>,
  onProgress?: (job: TaxonomyJobState) => void,
  signal?: AbortSignal,
) => {
  let job = await startTaxonomyJob(operation, payload);
  onProgress?.(job);

  for (let attempt = 0; attempt < 3600; attempt += 1) {
    if (job.status === 'completed') return job.result || {};
    if (job.status === 'failed') {
      throw new Error(job.error || job.message || 'Taxonomy update failed.');
    }

    await waitForTaxonomyJobPoll(200, signal);
    job = await getTaxonomyJob(job.job_id, signal);
    onProgress?.(job);
  }

  throw new Error('Taxonomy update timed out.');
};

export const fetchProjectStatistics = (saveDirs: string[], forceRefresh = false) =>
  post(`${API_BASE_URL}/taxonomy/statistics`, { save_dirs: saveDirs, force_refresh: forceRefresh });

export interface TaxonomyCacheStatus {
  cache_exists: boolean;
  cache_valid: boolean;
  cache_path?: string | null;
  cache_last_updated?: string | null;
  cache_revision?: string | null;
  annotation_revision: string;
  annotation_file_count: number;
}

export const getTaxonomyCacheStatus = (saveDirs: string[]) =>
  post(`${API_BASE_URL}/taxonomy/cache-status`, { save_dirs: saveDirs }) as Promise<TaxonomyCacheStatus>;

export const exportData = (payload: any, signal?: AbortSignal) =>
  post(`${API_BASE_URL}/exchange/export`, payload, signal);

export const importData = (payload: any) =>
  post(`${API_BASE_URL}/exchange/import`, payload);

export interface ImportProgressEvent extends ProgressEvent {
  format?: string;
  stem?: string;
}

export const importDataStream = async (
  payload: any,
  onProgress?: (event: ImportProgressEvent) => void,
  signal?: AbortSignal,
) => {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/exchange/import/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error: any) {
    if (error?.name === 'AbortError') throw error;
    throw new Error('Backend unreachable. Please check if the server is running.');
  }

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Import failed (${response.status})`);
  }
  if (!response.body) throw new Error('No import progress stream');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const consumeEvent = (line: string) => {
    if (!line.trim()) return null;
    const data = JSON.parse(line);
    if (data.type === 'progress') {
      const progress = normalizeProgress(data);
      onProgress?.({
        ...progress,
        format: data.format,
        stem: data.stem,
      });
      return null;
    }
    if (data.type === 'heartbeat') return null;
    if (data.type === 'error') throw new Error(data.message || 'Annotation import failed');
    if (data.type === 'complete') {
      const { type: _type, ...result } = data;
      return result.result ?? result;
    }
    return null;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const result = consumeEvent(line);
        if (result !== null) {
          await reader.cancel();
          return result;
        }
      }
    }

    if (buffer.trim()) {
      const result = consumeEvent(buffer);
      if (result !== null) return result;
    }
  } finally {
    reader.releaseLock();
  }

  throw new Error('Import progress stream ended before completion');
};

export const checkDirectoryStatus = (path: string) =>
  get(`${API_BASE_URL}/fs/dir_status?path=${encodeURIComponent(path)}`);

export const exportDataStream = async (
  payload: any,
  onProgress: (progress: ProgressEvent) => void,
  signal?: AbortSignal
) => {
  const response = await fetch(`${API_BASE_URL}/exchange/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.detail || err.error || `Export failed (${response.status})`);
  }
  if (!response.body) throw new Error('No response body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const data = JSON.parse(line);
        if (data.type === 'progress') {
          onProgress(normalizeProgress(data));
        } else if (data.type === 'complete') {
          await reader.cancel();
          return data;
        } else if (data.type === 'error') {
          throw new Error(data.message);
        }
      }
    }

    if (buffer.trim()) {
      const data = JSON.parse(buffer);
      if (data.type === 'complete') return data;
      if (data.type === 'error') throw new Error(data.message);
    }
  } finally {
    reader.releaseLock();
  }
};

export const exportDatasetStream = exportDataStream;

export const exploreDirectory = async (path: string) => {
  const savedHistory = localStorage.getItem('multiAnno_recentPaths');
  let historyParams = '';
  if (savedHistory) {
    try {
      const paths = JSON.parse(savedHistory);
      if (Array.isArray(paths)) {
        historyParams = paths.map((p: string) => `&history=${encodeURIComponent(p)}`).join('');
      }
    } catch (e) {
      console.error('Failed to parse history', e);
    }
  }
  return get(`${API_BASE_URL}/fs/explore?path=${encodeURIComponent(path)}${historyParams}`);
};

export const createFolder = (path: string, name: string) =>
  post(`${API_BASE_URL}/fs/mkdir`, { path, name: name.trim() });

export const checkVisionAIStatus = async () => {
  try {
    return await get(`${VISION_AI_API_URL}/status`);
  } catch {
    return { is_loaded: false };
  }
};

export const updateAIConfig = (config: {
  model_path: string;
  model_type: string;
  confidence: number;
  classes_file?: string;
}) => post(`${VISION_AI_API_URL}/config`, config);

export const initSAM = (req: {
  image_path?: string;
  image_data?: string;
  image_size?: number;
  crop_x?: number;
  crop_y?: number;
  crop_w?: number;
  crop_h?: number;
}) => post(`${VISION_AI_API_URL}/init`, req);

export const predictSAM = (
  imagePath: string,
  points?: { x: number; y: number; label: 1 | 0 }[],
  box?: number[],
  conf?: number,
  image_size?: number
) => post(`${VISION_AI_API_URL}/predict`, { image_path: imagePath, points, box, conf, image_size });

export const predictAutoSAM = (
  imagePath: string,
  texts: string[],
  conf: number,
  image_size?: number
) => post(`${VISION_AI_API_URL}/auto`, { image_path: imagePath, texts, conf, image_size });

export const initVisionModel = initSAM;
export const predictVisionInteractive = predictSAM;
export const predictVisionAuto = predictAutoSAM;

export interface TrackIdReIDStatus {
  runtime_available: boolean;
  configured: boolean;
  model_exists: boolean;
  loaded: boolean;
  model_path?: string;
  model_name: string;
  providers: string[];
  detail?: string | null;
}

export const checkTrackIdReIDStatus = async (): Promise<TrackIdReIDStatus> => {
  try {
    return await get(`${TRACK_ID_REID_API_URL}/status`);
  } catch {
    return {
      runtime_available: false,
      configured: false,
      model_exists: false,
      loaded: false,
      model_name: '',
      providers: [],
      detail: 'ReID backend unavailable',
    };
  }
};

export const configureTrackIdReID = (payload: { model_path: string }): Promise<TrackIdReIDStatus> =>
  post(`${TRACK_ID_REID_API_URL}/config`, payload);

export const loadTrackIdReID = (): Promise<TrackIdReIDStatus> =>
  post(`${TRACK_ID_REID_API_URL}/load`, {});

export const unloadTrackIdReID = (): Promise<TrackIdReIDStatus> =>
  post(`${TRACK_ID_REID_API_URL}/unload`, {});

export interface TrackIdReIDCandidate {
  stem: string;
  annotation_id: string;
  label?: string;
  track_id?: string;
  points: Array<{ x: number; y: number } | [number, number]>;
}

export interface TrackIdReIDFrame {
  stem: string;
  image_path: string;
  candidates: TrackIdReIDCandidate[];
}

export interface TrackIdReIDResult {
  track_id: string;
  assignments: Array<{
    stem: string;
    annotation_id: string;
    track_id: string;
    score: number;
    combined_score?: number;
    iou?: number;
    method: string;
  }>;
  missing_stems: string[];
  matched_frames: number;
  total_frames: number;
  model_name: string;
}

export type TrackIdReIDJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface TrackIdReIDJob {
  job_id: string;
  status: TrackIdReIDJobStatus;
  stage_index: number;
  stage_count: number;
  stage_name: string;
  current: number;
  total: number;
  percent: number;
  message: string;
  result?: TrackIdReIDResult | null;
  error?: string | null;
}

export interface TrackIdReIDRequest {
  track_id: string;
  start: TrackIdReIDCandidate;
  end: TrackIdReIDCandidate;
  frames: TrackIdReIDFrame[];
  min_similarity?: number;
  location_weight?: number;
  same_label_only?: boolean;
  batch_size?: number;
}

export const startTrackIdReID = (
  payload: TrackIdReIDRequest,
  signal?: AbortSignal,
): Promise<TrackIdReIDJob> => post(`${TRACK_ID_REID_API_URL}/associate`, payload, signal);

export const getTrackIdReIDJob = (
  jobId: string,
  signal?: AbortSignal,
): Promise<TrackIdReIDJob> => get(`${TRACK_ID_REID_API_URL}/jobs/${encodeURIComponent(jobId)}`, { signal });

export const cancelTrackIdReID = (jobId: string): Promise<TrackIdReIDJob> =>
  del(`${TRACK_ID_REID_API_URL}/jobs/${encodeURIComponent(jobId)}`);

export interface VLMAttributeResult {
  name: string;
  value: string;
  confidence?: number;
  evidence?: string;
}

export interface VLMStatus {
  is_available: boolean;
  is_configured: boolean;
  base_url: string;
  model: string;
  has_api_key: boolean;
  timeout?: number;
  temperature?: number;
  max_tokens?: number;
  detail?: string | null;
}

export interface VLMInferenceResponse {
  mode: 'attributes' | 'vqa';
  attributes: VLMAttributeResult[];
  answer?: string | null;
  usage?: Record<string, number> | null;
  image_width?: number;
  image_height?: number;
  crop_bbox?: number[] | null;
}

export const checkVLMStatus = async (): Promise<VLMStatus> => {
  try {
    return await get(`${VLM_API_URL}/status`);
  } catch {
    return {
      is_available: false,
      is_configured: false,
      base_url: '',
      model: '',
      has_api_key: false,
      detail: 'VLM backend unavailable',
    };
  }
};

export const updateVLMConfig = (config: {
  base_url: string;
  model: string;
  api_key?: string;
  timeout: number;
  temperature: number;
  max_tokens: number;
}): Promise<VLMStatus & { status: string }> => post(`${VLM_API_URL}/config`, config);

export const inferVLM = (
  payload: {
    image_path?: string;
    image_data?: string;
    bbox?: number[];
    prompt?: string;
    mode: 'attributes' | 'vqa';
    class_name?: string;
    taxonomy?: { attributes: Array<{ name: string; values: string[] }> };
  },
  signal?: AbortSignal,
): Promise<VLMInferenceResponse> => post(`${VLM_API_URL}/infer`, payload, signal);

export const requestVisPreview = (payload: any) =>
  post(`${API_BASE_URL}/vis/preview`, payload);

export const requestVisExportStream = async (
  payload: any,
  onProgress: (progress: ProgressEvent) => void,
) => {
  const response = await fetch(`${API_BASE_URL}/vis/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) throw new Error('Export service unavailable');
  if (!response.body) throw new Error('No response body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastProgress: ProgressEvent = { current: 0, total: 0, percent: 0 };

  const consumeEvent = (line: string) => {
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.type === 'progress') {
      lastProgress = normalizeProgress(data, lastProgress.total);
      onProgress(lastProgress);
      return;
    }
    if (data.type === 'complete') {
      lastProgress = normalizeProgress({
        ...lastProgress,
        ...data,
        current: data.current ?? lastProgress.total,
        total: data.total ?? lastProgress.total,
        percent: 100,
      }, lastProgress.total);
      onProgress(lastProgress);
      return;
    }
    if (data.type === 'error') throw new Error(data.message);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        consumeEvent(line);
      }
    }
    if (buffer.trim()) consumeEvent(buffer);
  } finally {
    reader.releaseLock();
  }

  return { success: true };
};

export const getPreviewImageUrl = (
  folderPath: string,
  fileName: string | undefined,
  bands: number[],
  colormap = 'gray',
  settings?: Record<string, any>,
  rawProfile?: Record<string, any>
) => {
  const params = new URLSearchParams({ folderPath, bands: bands.join(','), colormap });
  if (fileName) params.append('fileName', fileName);
  const compactSettings = compactQueryObject(settings);
  const compactRawProfile = compactQueryObject(rawProfile);
  if (compactSettings) params.append('settings', JSON.stringify(compactSettings));
  if (compactRawProfile) params.append('rawProfile', JSON.stringify(compactRawProfile));
  return `${API_BASE_URL}/project/preview?${params.toString()}`;
};

export const prefetchImages = async (paths: string[]) => {
  try {
    await post(`${API_BASE_URL}/project/prefetch`, { paths });
  } catch (e) {
    console.error('Image prefetch failed:', e);
  }
};

export const sampleProjectPixel = (params: {
  folderPath: string;
  fileName?: string;
  x: number;
  y: number;
  mode?: 'render' | 'raw';
  displayWidth?: number;
  displayHeight?: number;
  settings?: Record<string, any>;
  rawProfile?: Record<string, any>;
}) => {
  const query = new URLSearchParams({
    folderPath: params.folderPath,
    x: String(params.x),
    y: String(params.y),
    mode: params.mode || 'render',
  });
  if (params.fileName) query.append('fileName', params.fileName);
  if (params.displayWidth) query.append('displayWidth', String(params.displayWidth));
  if (params.displayHeight) query.append('displayHeight', String(params.displayHeight));
  const compactSettings = compactQueryObject(params.settings);
  const compactRawProfile = compactQueryObject(params.rawProfile);
  if (compactSettings) query.append('settings', JSON.stringify(compactSettings));
  if (compactRawProfile) query.append('rawProfile', JSON.stringify(compactRawProfile));
  return get(`${API_BASE_URL}/project/sample_pixel?${query.toString()}`);
};

export const inferSuffix = (folders: { path: string; suffix?: string; rawProfile?: Record<string, any> }[]) =>
  post(`${API_BASE_URL}/project/infer_suffix`, { folders });
