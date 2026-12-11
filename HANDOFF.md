# MultiAnno Handoff Guide

This is the living engineering handoff for MultiAnno. It is written for maintainers, new contributors, PR reviewers, and AI coding agents. It records the long-term system design together with the current implementation baseline, operational workflows, recent changes, risk areas, and the recommended takeover order.

Last code review for this handoff: 2026-07-28, based on `main` at `4ab02be` before the documentation rename.

Recommended reading order:

1. Handoff Snapshot
2. Project Purpose and Design Background
3. Quick Start
4. Architecture Overview
5. Core Data Contracts
6. File and Directory Map
7. Development Invariants
8. Current Risks and Next Steps
9. PR Workflow and Review Checklist
10. AI Collaboration Guide

## 0. Handoff Snapshot

### 0.1 Current Baseline

The repository is a local-first FastAPI and React application launched from a single root script. The working tree was clean when this handoff was prepared. The main annotation workflow is usable, while automated end-to-end coverage and release packaging remain incomplete.

Current runtime:

```text
python app.py
  -> FastAPI backend: http://127.0.0.1:8090
  -> health gate:     http://127.0.0.1:8090/api/health
  -> Vite frontend:   http://127.0.0.1:5173
  -> browser does not open automatically

python app.py --open-browser
  -> opens the frontend after both services are ready
```

Current persistence:

```text
project_meta.json
  -> project configuration, folders, scene groups, views, taxonomy

<workspace>/<stem>.json
  -> one native MultiAnno annotation document per scene group

export target
  -> converted annotations and optionally images, split files, classes.txt, report
```

There is no database, account system, cloud synchronization, or background job service. Local files are the source of truth.

### 0.2 User Workflow and Ownership

The primary annotation workflow is:

1. Create or load a project.
2. Select local image folders and infer filename suffixes.
3. Bind folders into scene groups and configure views.
4. Align augmented views to the main view with crop and transform.
5. Define classes and attributes.
6. Annotate scene groups in the synchronized workspace.
7. Inspect class distribution and objects in Taxonomy.
8. Import existing labels or export annotations/full datasets.

| Workflow | Frontend owner | Backend owner | Persistent output |
| --- | --- | --- | --- |
| Create/load project | `CreateProject.tsx`, `LoadProject.tsx`, `DataPreload.tsx` | `project.py`, `filesystem.py` | `project_meta.json` |
| View alignment | `ViewExtentCheck.tsx`, `projectUtils.ts` | project meta save API | `views[].crop`, `views[].transform` |
| Annotation | `SyncAnnotation.tsx`, annotation components and hooks | `annotation.py` | `<stem>.json` |
| Taxonomy/statistics | `TaxonomyDashboard.tsx` | `taxonomy.py` | project meta and annotation JSON |
| Import/export | `DataImport.tsx`, `DataExport.tsx` | `exchange.py`, `format_converters.py` | selected target directory |
| AI assistance | `AIToolPanel.tsx`, `AISettingsModal.tsx` | `ai.py`, `ai_engine.py` | preview shapes, then normal annotation state |
| Local visualization | `LocalVisualization.tsx` | `vis.py`, `visualizer.py` | rendered preview/export images |

### 0.3 Recently Completed Changes

- The Track ID window follows the existing large-dialog width convention (95vw) and reuses the main workspace CanvasView, so the three temporal slots load real images and annotations instead of placeholder cards.

- The Track ID window reuses the main annotation right-panel structure. View Layers are read-only in this mode, and Track ID Editor is added as a dedicated section in the same panel.

- The Track ID annotation window is available from the top-left Annotation System menu and the Object Editor title action. It currently provides a single-modality, three-canvas layout, center-frame object double-click selection, filmstrip navigation, existing Track ID selection/assignment, and sequence placeholders; locking, missing-frame marking, interpolation, and ReID are not connected yet.

These behaviors are part of the current baseline and should not be accidentally regressed:

- Native bounding boxes use `shape_type: "bbox"`. External or legacy `rectangle` values are normalized at compatibility boundaries.
- View crop is saved at `view.crop`; `view.transform` contains only scale and offsets.
- Dataset export checks a non-empty target and requires explicit overwrite confirmation before cleanup.
- Dataset export includes unlabeled images by default and exposes a checkbox to exclude them.
- Full-dataset and annotation-only exports both stream NDJSON progress to the same progress UI.
- Annotation-only exports write `classes.txt` into the selected export directory.
- Import/export dialogs ignore accidental outside clicks; users close them explicitly.
- Taxonomy scene rows show per-class object counts. Single click opens a read-only multi-view preview; selecting an object zooms to it; double click opens the annotation workspace.
- Crop snapping uses hysteresis so a snapped edge can be dragged away without feeling locked.
- Vision AI supports SAM-3 and Ultralytics YOLO adapters, including YOLOv8/v9/v10/11/12/26 and custom `.pt`, `.onnx`, or `.pth` model paths. Optional class files are parsed by the engine.
- Basic mode remains startable without AI packages. RAW/DNG support is also an optional dependency group.

### 0.4 Release Readiness

Before publishing a release, run at minimum:

```bash
python -m compileall -q backend app.py

cd frontend
npm run lint
npm run build
```

Then complete a manual smoke test with a disposable project:

- Create and reopen a project.
- Save crop/transform alignment, restart, and verify restoration.
- Draw/edit/delete `bbox` and polygon annotations and verify autosave.
- Run one annotation-only export and one full-dataset export.
- Verify progress, `classes.txt`, unlabeled-image selection, and overwrite confirmation.
- Open Taxonomy preview, switch views, select Full and individual object IDs.
- Start once with base dependencies only; test AI separately in an AI-enabled environment.

There is currently no automated end-to-end suite that proves these workflows. A successful type/syntax check is necessary but not sufficient for release.

### 0.5 First Tasks for the Next Maintainer

Recommended order:

1. Add fixture-based backend tests for import/export conversion and target-directory safety.
2. Add browser smoke tests for project creation, alignment persistence, annotation autosave, and export progress.
3. Decide on a release distribution model: source launcher, built frontend served by FastAPI, or packaged desktop application.
4. Consolidate duplicated legacy and streaming export implementations after output parity tests exist.
5. Add large-project performance measurements for Taxonomy statistics/preview and image prefetching.
6. Improve structured logging and user-facing diagnostics without exposing local filesystem data unnecessarily.

## 1. Project Purpose and Design Background

MultiAnno is a local image annotation tool for multi-view and multi-modal imagery. It is designed for research and dataset preparation workflows where several image sources belong to the same scene group.

The project focuses on:

- Binding multiple image folders into synchronized scene groups.
- Viewing, aligning, cropping, and comparing multiple views.
- Previewing and rendering multi-band imagery.
- Managing annotation classes, attributes, statistics, and batch cleanup.
- Importing and exporting annotations in common dataset formats.
- Visualizing multi-view images, annotations, and model predictions locally.
- Providing optional AI-assisted annotation with SAM-3 and Ultralytics YOLO detection/segmentation models.

### Design Direction

MultiAnno is a local-first tool. It prioritizes:

- Convenient local filesystem access.
- Multi-view and multi-band image processing.
- Continuity of annotation workflows.
- Compatibility with existing annotation formats.
- A lightweight basic mode that does not require AI or GPU dependencies.

It does not currently prioritize:

- Multi-user online collaboration.
- Cloud authentication or permission systems.
- A large database backend.
- A fully packaged desktop application.

## 2. Quick Start

### 2.1 Environment

Recommended:

- Python 3.10
- Node.js 18 or later
- npm
- Conda or venv

Basic mode requires only non-AI backend dependencies. AI features require extra packages such as `torch`, `torchvision`, and `ultralytics`.

### 2.2 Install Basic Dependencies

```bash
conda create -n multianno python=3.10
conda activate multianno

cd backend
pip install -r requirements.txt
cd ..

cd frontend
npm install
cd ..
```

### 2.3 Install AI Dependencies

AI support is optional. Install it only if you need AI-assisted annotation.

```bash
cd backend
# Install torch and torchvision for your CUDA/CPU environment first.
# Then install the remaining AI dependencies.
pip install -r requirements-gpu.txt
cd ..
```

Note: `requirements-gpu.txt` does not guarantee the correct PyTorch/CUDA combination for your machine. Follow the official PyTorch installation instructions.

### 2.4 Start the App

Run from the repository root:

```bash
python app.py
```

The launcher will:

- Check basic backend dependencies.
- Check `npm` and `frontend/node_modules`.
- Check required ports.
- Start the backend.
- Wait for `/api/health`.
- Start the frontend Vite server.
- Open the browser only when `--open-browser` is provided.

Default addresses:

- Frontend: `http://127.0.0.1:5173`
- Backend: `http://127.0.0.1:8090`
- Backend health check: `http://127.0.0.1:8090/api/health`

Press `Ctrl+C` in the launcher terminal to stop both services.

## 3. Architecture Overview

MultiAnno uses a frontend/backend architecture.

```text
app.py
  - backend FastAPI, 127.0.0.1:8090
  - frontend Vite/React, 127.0.0.1:5173

frontend
  - React UI
  - Zustand state management
  - Canvas annotation and multi-view interaction
  - HTTP API client

backend
  - FastAPI routers
  - Local filesystem access
  - Image reading, preview, and rendering
  - Annotation import/export
  - Statistics and visualization
  - Optional AI module
```

### Frontend Responsibilities

The frontend owns:

- UI and interaction.
- Annotation drawing, editing, selection, undo, and redo.
- Project configuration workflow.
- View alignment interaction.
- Client-side state management.
- Backend API calls.

The frontend should not directly own:

- Local filesystem scanning.
- Large image decoding.
- TIFF or multi-band image parsing.
- Batch dataset conversion.
- Persistent backend writes.

### Backend Responsibilities

The backend owns:

- Local filesystem access.
- Project folder scanning.
- Image preview generation.
- Annotation JSON writes.
- Dataset import and export.
- Annotation statistics and repair.
- Local visualization.
- AI inference service.

The backend should not own:

- UI state.
- Active drawing tool state.
- Temporary canvas drawing state.

## 4. Frontend Design Style

MultiAnno is a work-focused annotation tool, not a marketing website.

The UI should remain:

- Information-dense but readable.
- Stable during repeated annotation work.
- Clear in active tool states.
- Predictable in form and panel behavior.
- Free from excessive decoration.
- Optimized for image and annotation workspace area.

### UI Principles

- Prefer icon buttons with tooltips for tools.
- Make active states visually explicit.
- Use clear labels for form controls.
- Confirm destructive actions.
- Explain the consequence of export, deletion, overwrite, and cleanup operations.
- Avoid decorative page sections that compete with the annotation workspace.

### Visual Constraints

- Keep the main workspace reserved for images and annotations.
- Avoid nested card-heavy layouts.
- Ensure labels fit in both English and Chinese.
- Use compact headings inside side panels.
- Check contrast in both light and dark themes.

### Button Color and Size Conventions

- Buttons at the same interaction level use a consistent `h-8` (32px) height, `text-xs` (12px) size, `rounded-md` radius, and `font-semibold` weight.
- Normal confirmation and submit actions use the blue primary style: `bg-blue-600`, `bg-blue-700` on hover, and white text. This applies to `Rename`, `Confirm`, and `Confirm & Close`.
- Secondary actions use a neutral outline style with neutral border/text and a light neutral hover background. This applies to `Advanced` and `Reload`.
- Delete, cleanup, and their second-step confirmations use the red destructive style; red is the only semantic color exception for destructive actions.
- Do not introduce one-off orange, purple, black, or other colors for actions at the same interaction level. New buttons should reuse these semantic and size rules.
- Check text, border, hover, and disabled-state contrast in both light and dark themes.

## 5. Main Features

### 5.1 Project Creation and Data Preload

Users select image folders, analyze files, infer stems, bind views, and generate project metadata.

Relevant files:

- `frontend/src/components/modules/DataPreload.tsx`
- `frontend/src/components/modals/CreateProject.tsx`
- `frontend/src/components/modals/LoadProject.tsx`
- `backend/routers/project.py`

### 5.2 Multi-View Alignment

Users align augmented views with the main view by adjusting crop and geometric transform.

Key concepts:

- `view.crop` stores percentage crop bounds.
- `view.transform` stores scale and offset.
- `crop` must not be written to `view.transform.crop`.

Relevant files:

- `frontend/src/components/modules/ViewExtentCheck.tsx`
- `frontend/src/lib/projectUtils.ts`
- `frontend/src/store/useStore.ts`

### 5.3 Synchronized Annotation Workspace

The main workspace supports multi-view images, canvas annotation, object editing, attributes, AI panel, and right-side settings.

Relevant files:

- `frontend/src/components/modules/SyncAnnotation.tsx`
- `frontend/src/components/modules/annotation/CanvasView.tsx`
- `frontend/src/components/modules/annotation/LeftToolbar.tsx`
- `frontend/src/components/modules/annotation/RightPanel.tsx`
- `frontend/src/lib/canvasRenderer.ts`
- `frontend/src/lib/annotationUtils.ts`

### 5.4 Taxonomy and Statistics

Supports class management, attributes, statistics, batch merge, delete, repair, and synchronization.

Relevant files:

- `frontend/src/components/modules/TaxonomyDashboard.tsx`
- `backend/routers/taxonomy.py`

### 5.5 Import and Export

Supports MultiAnno, YOLO, COCO, VOC, masks, and related conversion workflows.

Important constraints:

- Dataset export must confirm before overwriting a non-empty target directory.
- Backend destructive target cleanup must be protected by `overwrite_target`.

Relevant files:

- `frontend/src/components/modules/DataImport.tsx`
- `frontend/src/components/modules/DataExport.tsx`
- `backend/routers/exchange.py`
- `backend/utils/format_converters.py`

### 5.6 Local Visualization

Supports project-based or local-folder-based preview of multi-view images, annotations, and prediction results.

Relevant files:

- `frontend/src/components/modules/LocalVisualization.tsx`
- `backend/routers/vis.py`
- `backend/utils/visualizer.py`

### 5.7 AI-Assisted Annotation

AI is optional. Basic mode must not require `torch` or `ultralytics`.

Relevant files:

- `frontend/src/components/modules/annotation/AIToolPanel.tsx`
- `frontend/src/components/modals/settings/AISettingsModal.tsx`
- `backend/routers/ai.py`
- `backend/utils/ai_engine.py`

If AI dependencies are missing:

- The backend must still start.
- `/api/ai/vision/status` should report unavailable status.
- AI endpoints should return clear errors without affecting non-AI features.

## 6. Core Data Contracts

Data contracts are the most important stability boundary in MultiAnno. If a PR changes data structures, it must explain compatibility.

Primary files:

- `frontend/src/config/contract.ts`
- `frontend/src/store/useStore.ts`
- `frontend/src/lib/projectUtils.ts`
- `frontend/src/lib/annotationUtils.ts`
- `backend/models.py`

### 6.1 project_meta.json

Project metadata describes workspace paths, image folders, views, taxonomy, and scene groups.

Current schema is v3 (`schemaVersion: 3`) and is the only supported format since MultiAnno 4.0; v2 project files (`folders` / `labelFolders` / `"folder id"`) are rejected on load. Convert an existing v2 file once with:

```bash
python scripts/migrate_project_meta_v3.py path/to/project_meta.json --in-place
```

Core fields:

```text
schemaVersion
projectName
workspacePath
images
labels
views
sceneGroups
taxonomyClasses
taxonomyAttributes
classOrder
```

### 6.2 images and labels

`images` represents image folders; `labels` represents label folders.

Important `images` fields:

- `id`
- `path`
- `suffix`
- `extension`
- `filesInSceneGroups`
- `filesSkipped`
- `filesTotal`
- `imageMeta` (`width`, `height`, `bands`, `dataType`)

Important `labels` fields:

- `id` (`ls_1`, `ls_2`, ... referenced by views)
- `name`
- `path`
- `format`
- `readOnly`

### 6.3 sceneGroups

`sceneGroups` links files from different folders into the same scene.

```text
sceneGroups[stem][folderPath] = fileName
```

- `stem` is the scene group key.
- `folderPath` is an image folder.
- `fileName` is the exact file under that folder.

### 6.4 views

`views` describes main and augmented views.

Important fields:

- `id`
- `imageId` (references `images[].id`)
- `labelSourceIds` (references `labels[].id`)
- `editLabelSourceId`: `'workspace'` (edits go to `workspacePath`), `'none'` (view loads no labels), or a `labels[].id` (read-only reference set)
- `bands`
- `renderMode`
- `isMain`
- `transform`
- `crop`
- `settings`

### 6.5 crop and transform

This is a system invariant.

`crop` lives on the view object:

```json
{
  "crop": { "t": 0, "r": 100, "b": 100, "l": 0 }
}
```

`transform` only stores geometry:

```json
{
  "transform": {
    "scaleX": 1,
    "scaleY": 1,
    "offsetX": 0,
    "offsetY": 0
  }
}
```

Do not write:

```json
{
  "transform": {
    "crop": {}
  }
}
```

Legacy `transform.crop` may be read as fallback, but newly saved data must use `view.crop`.

### 6.6 Annotation JSON

Each scene may have a corresponding annotation JSON.

Core fields:

```text
version
flags
stem
projectName
imageDescription
imageNameMain
imageHeight
imageWidth
shapes
```

Shape fields:

```text
label
text
points
group_id
track_id
shape_type
flags
attributes
difficult
occluded
truncated
```

### 6.7 shape_type Naming

Internal names:

- `bbox`
- `polygon`
- `point`
- `line`
- `ellipse`
- `circle`
- `oriented_bbox`
- `cuboid`
- `keypoints`

Rules:

- Bounding boxes are named `bbox`.
- Do not write `rectangle` in native MultiAnno data.
- Legacy or external `rectangle` may be read and normalized to `bbox`.
- Format-specific names should stay in conversion layers only.

### 6.8 Coordinate Systems

MultiAnno uses several coordinate systems:

- Main view annotation coordinates.
- Augmented view raw image coordinates.
- Augmented view cropped coordinates.
- AI inference input coordinates.
- Canvas screen coordinates.

Before changing AI, alignment, or canvas rendering, inspect:

- `SyncAnnotation.tsx`
- `CanvasView.tsx`
- `canvasRenderer.ts`
- `ViewExtentCheck.tsx`

### 6.9 Two-Stage Instance Annotation Model (Design Baseline)

To handle low frame rates, occlusion, viewpoint changes, and continuous structures that appear as multiple visible fragments, instance annotation follows a two-stage model:

```text
Stage 1: image-level annotation
  visible geometry + class + attributes + optional local track_id
                              ↓
Stage 2: spatial consistency correction
  GPS/road coordinates/optional point cloud → merge, split, review, and group_id
```

#### Stage 1: Image-Level Annotation

- In each scene group and its multi-view context, annotate the geometry actually visible in the image (`bbox`, polygon, line, etc.), together with class and attributes.
- `track_id` may represent a locally continuous track across neighboring scenes, but Stage 1 does not require a final global identity.
- Geometry must describe the visible portion in the current image; do not draw a fictitious large box across an occluded region merely to preserve identity.
- Discrete objects such as signs and poles can use a local track as an association candidate. Continuous structures such as fences, guardrails, and walls may remain as multiple visible fragments until spatial merging.
- Stage 1 follows the normal object-detection/attribute workflow; attributes and instance-association metadata remain separate concerns.

The core Stage 1 interaction constraints are now defined below. The UI, state transitions, and APIs are not implemented yet and still require implementation-level detail and validation.

#### Confirmed Stage 1 Interaction Constraints

- ID annotation uses a separate window rather than changing the normal annotation workspace mode in place.
- The first version selects one modality only; multiple modalities are not opened together in the ID window.
- Exactly three temporal slots are displayed: frame 1, frame 2, and frame 3. Frame 2 is the editable frame; frames 1 and 3 are read-only.
- Frames 1 and 3 can independently switch between `previous/next frame` and `start/end frame` display.
- Frame 2 is used to find a scene group, select an object, and draw or edit a box. The thumbnail filmstrip at the bottom is for fast navigation and does not replace the clear three-canvas display.

Keyboard behavior follows the main workspace:

- `A/D`: change the current editable scene group. In synchronized browsing, all three temporal slots move with the center frame.
- `W/S`: move through the previous/next temporal slots in browsing mode, or switch/load the start/end anchors in endpoint mode. `W` means previous/start direction and `S` means next/end direction.
- Global shortcuts must not fire while a text input, Track ID input, or other editable control has focus.

The right panel should reuse the main annotation panel structure as much as possible:

- Keep Object List, Object Editor, class, text, and attributes.
- Make View Layers read-only. It shows the selected single modality but does not allow adding, removing, or switching view layers.
- Add a Track ID Editor for selecting existing IDs, creating/editing IDs, managing sequences, locking endpoint objects, marking missing frames, and starting interpolation + ReID.
- The current track, sequence, and object must not reset unexpectedly when changing scene groups or browsing frames. If the object is absent in the current frame, retain the track context and show a missing state.

Single-track workflow:

1. Select an existing Track ID or enter a new one.
2. Select an object in frame 2 and set it as a start or end candidate.
3. Frames 1 and 3 show the corresponding scene group and box while remaining read-only.
4. Double-click the highlighted object or click the lock control to commit the endpoint.
5. Repeat for the other endpoint.
6. Add observations for the same track at any other scene and use them as keyframes.
7. Add multiple independent sequences to the same Track ID. Each sequence has its own start frame, end frame, keyframes, and missing frames.
8. Run interpolation + ReID explicitly. Generated results remain pending review and must not overwrite manually confirmed boxes.

The missing state belongs to a Track ID, a sequence, and a scene; it is not a global object deletion. A missing frame should not create an empty box, and interpolation must not cross a missing interval by default. `occluded`, `truncated`, and track missing are separate states.

Track IDs support an entity/part hierarchy, for example:

```text
Entity ID: 1
1-a: sign
1-b: pole
```

Here `1` is the entity root, `a/b` are parts, and `1-a`/`1-b` are local Stage 1 Track IDs. Later, parts may be merged into one `group_id`, or expanded to numeric suffixes such as `1-1` and `1-2`. Letter-to-number conversion must be explicit and must not renumber existing IDs automatically after deletion or sorting.

#### Stable Shape ID Implementation

- Every shape uses a persistent UUID `id`. New, copied, split, AI-generated, and imported annotations generate or preserve a stable ID.
- Annotation-save and import endpoints validate missing or duplicate IDs again on the backend instead of relying only on frontend state.
- Legacy JSON files can use the Data Update setting `Assign annotation IDs` to scan and, after confirmation, repair missing and cross-file duplicate IDs at project scope.
- `track_id` and future `group_id` must retain string semantics; editors and APIs must not force numeric conversion.
- Stage 2 should add a `group_id` mapping without destroying the original `id`, `track_id`, sequence, or review history.

#### Stage 2: Spatial Consistency Correction

- Use GPS, road/trajectory coordinates, and optional point-cloud or 2D-map information to merge, split, and manually review local tracks and visible fragments from Stage 1.
- Create or revise a global `group_id` across scenes and views, and detect duplicate, broken, or conflicting associations.
- Implement 2D map/top-down correction first. 3D point-cloud association is optional later because the current point-cloud registration may be imperfect.
- Spatial correction should not rewrite per-image visible geometry by default. Any write-back must be an explicit user action and preserve source references.

#### ID Semantics

| ID | Meaning | Scope |
| --- | --- | --- |
| `id` | Unique ID of one annotation shape | One image annotation record |
| `track_id` | Local track ID across a continuous sequence | Neighboring scenes or a local tracklet |
| `group_id` | Global ID of the same physical object or facility | Final association across scenes and views |

For a continuous facility such as a fence, `group_id` represents the same spatial facility or facility segment; it does not require one shape per image. For a discrete object such as a sign, `group_id` can identify one physical sign. When cross-image identity is not reliable, keep only `id` rather than forcing a `track_id` or `group_id`.

#### Spatial Association Layer

Each scene's native JSON continues to store image-level shapes. Stage 2 should use a separate spatial-association layer instead of putting cross-image identity into `project_meta.json`. A candidate path is `<workspace>/annos/spatial_groups.json`; the final path and schema must be confirmed together with the Stage 1 interaction design. It should be able to store at least:

- `group_id`, class, and optional facility type.
- Source references such as `stem`, shape `id`, and `track_id`.
- 2D map geometry and optional future 3D geometry.
- GPS/road coordinates, association confidence, and review state.

#### Constraints from the Current Data

- At 0.5–1 FPS, conventional frame-to-frame MOT/ReID can generate local candidates, but cannot be the sole basis for global identity.
- With imperfect point-cloud registration, do not depend on exact pixel projection or exact point overlap; use tolerance bands, local transforms, and manual correction.
- Detection-training labels must remain the visible geometry in each image. `group_id` is a separate cross-image relationship and must not replace detection boxes.

## 7. Backend API Groups

Backend entry:

- `backend/main.py`

Default base URL:

- `http://127.0.0.1:8090/api`

### `/api/health`

Health check endpoint used by the launcher.

### `/api/fs`

Local filesystem access.

Relevant file:

- `backend/routers/filesystem.py`

### `/api/project`

Project scanning, preview, metadata load/save.

Relevant file:

- `backend/routers/project.py`

### `/api/annotations`

Annotation save endpoint.

Relevant file:

- `backend/routers/annotation.py`

### `/api/taxonomy`

Class, attribute, statistics, repair, and batch maintenance.

Relevant file:

- `backend/routers/taxonomy.py`

### `/api/exchange`

Import/export and format conversion.

Relevant files:

- `backend/routers/exchange.py`
- `backend/utils/format_converters.py`

### `/api/vis`

Local visualization preview and export.

Relevant files:

- `backend/routers/vis.py`
- `backend/utils/visualizer.py`

### `/api/ai/vision`

Optional AI-assisted annotation.

Relevant files:

- `backend/routers/ai.py`
- `backend/utils/ai_engine.py`

AI must remain optional.

## 8. File and Directory Map

### Root

| Path | Purpose |
| --- | --- |
| `app.py` | Launcher with dependency checks, port checks, health checks, frontend startup, and process cleanup. |
| `README.md` | English README. |
| `README_zh-CN.md` | Chinese README. |
| `task_en.md` | English task description. |
| `task_zh-CN.md` | Chinese task description. |
| `HANDOFF.md` | English engineering handoff and contribution guide. |
| `HANDOFF_zh-CN.md` | Chinese engineering handoff and contribution guide. |
| `doc/` | Static documentation assets. |

### Backend

| Path | Purpose |
| --- | --- |
| `backend/main.py` | FastAPI app entry and router registration. |
| `backend/models.py` | Pydantic request models. |
| `backend/requirements.txt` | Basic backend dependencies, excluding AI/GPU dependencies. |
| `backend/requirements-gpu.txt` | Optional AI/GPU dependencies. |
| `backend/requirements-raw.txt` | Optional RAW/DNG image dependencies. |
| `backend/routers/filesystem.py` | File browser, mkdir, directory status. |
| `backend/routers/project.py` | Project scan, preview, metadata load/save. |
| `backend/routers/annotation.py` | Annotation save. |
| `backend/routers/taxonomy.py` | Taxonomy, attributes, stats, repair, batch maintenance. |
| `backend/routers/exchange.py` | Import/export, dataset conversion, split files. |
| `backend/routers/vis.py` | Local visualization API. |
| `backend/routers/ai.py` | AI API with optional dependency fallback. |
| `backend/utils/format_converters.py` | Annotation format conversion utilities. |
| `backend/utils/visualizer.py` | Local visualization rendering. |
| `backend/utils/ai_engine.py` | AI inference engine. Depends on torch/ultralytics. |

### Frontend

| Path | Purpose |
| --- | --- |
| `frontend/package.json` | Frontend dependencies and npm scripts. |
| `frontend/vite.config.ts` | Vite config with fixed dev port 5173. |
| `frontend/src/main.tsx` | React entry. |
| `frontend/src/App.tsx` | Application shell. |
| `frontend/src/api/client.ts` | Backend API client. |
| `frontend/src/store/useStore.ts` | Global Zustand store. |
| `frontend/src/store/useDialogStore.ts` | Global confirm dialog store. |
| `frontend/src/store/useToastStore.ts` | Toast store. |
| `frontend/src/config/contract.ts` | Core frontend/backend data contracts. |
| `frontend/src/config/supportedFormats.ts` | Supported tasks, formats, and shape mappings. |
| `frontend/src/config/colors.ts` | Colors and colormap settings. |
| `frontend/src/lib/projectUtils.ts` | Project meta load/save generation. |
| `frontend/src/lib/annotationUtils.ts` | Annotation load/save payload helpers. |
| `frontend/src/lib/canvasRenderer.ts` | Canvas rendering. |
| `frontend/src/hooks/` | Autosave, backend health, history, and helper hooks. |
| `frontend/src/locales/` | English and Chinese UI strings. |

### Frontend Modules

| Path | Purpose |
| --- | --- |
| `DataPreload.tsx` | Data preload, folder binding, view binding. |
| `ViewExtentCheck.tsx` | Multi-view crop and alignment. |
| `SyncAnnotation.tsx` | Main annotation workspace. |
| `DataImport.tsx` | Data import. |
| `DataExport.tsx` | Data export. |
| `TaxonomyDashboard.tsx` | Taxonomy, stats, batch operations. |
| `ProjectMetaDashboard.tsx` | Project metadata viewer. |
| `LocalVisualization.tsx` | Local visualization workflow. |

## 9. Development Invariants

These rules are more important than local implementation details.

### 9.1 Basic Mode Must Not Depend on AI

The backend must start after installing only `backend/requirements.txt`.

Missing AI dependencies must not break:

- Project creation.
- Annotation.
- Import/export.
- Local visualization.
- Statistics.

### 9.2 crop Lives on view

New project metadata must use:

```text
view.crop
```

Do not write:

```text
view.transform.crop
```

### 9.3 bbox Naming Is Canonical

Use `bbox` internally. Do not write `rectangle` in native MultiAnno data.

### 9.4 Destructive File Operations Require Confirmation

The following operations require clear confirmation:

- Delete annotations.
- Batch delete classes or attributes.
- Export dataset over a non-empty target directory.
- Mirror cleanup.

Backend code must also enforce safety. Do not rely only on frontend UI.

### 9.5 Ports Must Stay in Sync

Current convention:

- Backend: `127.0.0.1:8090`
- Frontend: `127.0.0.1:5173`

If changed, update:

- `app.py`
- `frontend/vite.config.ts`
- `frontend/src/api/client.ts`
- README files

### 9.6 Data Format Changes Need Compatibility

If changing project metadata, annotation JSON, shape naming, view config, or taxonomy structure, explain:

- How old data is read.
- How new data is saved.
- Whether migration is needed.
- Whether import/export is affected.

### 9.7 Avoid Unrelated Large Refactors

Keep each PR focused. Do not mix bug fixes, formatting, UI rewrites, dependency upgrades, and unrelated cleanup.

## 10. Local Development and Validation

### 10.1 Start

```bash
python app.py
```

### 10.2 Frontend Check

```bash
cd frontend
npm run lint
```

This currently runs:

```bash
tsc --noEmit
```

### 10.3 Backend Syntax Check

```bash
python -m compileall -q backend app.py
```

For targeted checks:

```bash
python -m py_compile backend/main.py backend/routers/exchange.py
```

### 10.4 Manual Validation

Choose validation based on the change:

- Project creation: folder scan, view add, project meta save.
- View alignment: crop/transform save and reload.
- Annotation: draw, edit, switch stem, autosave.
- Import/export: format, class order, shape filter.
- Local visualization: preview, merge, export.
- AI: basic startup without AI deps, model load and inference with AI deps.

## 11. PR Workflow

### 11.1 Branch Names

Examples:

```text
fix/export-overwrite-confirm
fix/view-crop-contract
feat/local-visualization-layout
docs/handoff
refactor/annotation-payload
```

### 11.2 Commit Messages

Examples:

```text
fix: prevent dataset export from deleting target dir without confirmation
feat: add optional AI dependency fallback
docs: update engineering handoff for contributors
refactor: normalize view crop contract
```

### 11.3 PR Template

```md
## Changes
- Describe the focused change.

## Impact
- Frontend:
- Backend:
- Data format:

## Core Contracts
- [ ] project_meta.json
- [ ] Annotation JSON
- [ ] shape_type
- [ ] view.crop / view.transform
- [ ] Import/export formats
- [ ] AI dependencies

## Validation
- [ ] npm run lint
- [ ] python -m compileall -q backend app.py
- [ ] Manual validation:

## Compatibility
- Describe migration or backward-compatibility impact.
```

### 11.4 Review Severity

- P0: data loss, startup failure, broken core workflow, severe compatibility break.
- P1: important logic bug, unsafe workflow, major UX issue, missing guard.
- P2: cleanup, wording, minor UI polish, low-risk structure improvement.

## 12. PR Acceptance Checklist

Before submitting:

- The PR is focused.
- Basic mode still starts.
- AI remains optional.
- Project metadata contract is preserved.
- `bbox` naming is preserved.
- Import/export behavior is checked if relevant.
- No new hardcoded local path was added.
- Port changes are synchronized if any.
- New UI text has both English and Chinese locale entries.
- Required checks were run.

## 13. AI Collaboration Guide

This section is for AI coding agents and human contributors who need quick orientation.

### 13.1 Read First

General tasks:

- `HANDOFF.md`
- `HANDOFF_zh-CN.md` when Chinese details are useful
- `README.md` or `README_zh-CN.md`
- Any task-specific review notes supplied with the issue or branch
- Relevant source modules

Data contract tasks:

- `frontend/src/config/contract.ts`
- `frontend/src/store/useStore.ts`
- `frontend/src/lib/projectUtils.ts`
- `frontend/src/lib/annotationUtils.ts`
- `backend/models.py`

Import/export tasks:

- `frontend/src/components/modules/DataImport.tsx`
- `frontend/src/components/modules/DataExport.tsx`
- `backend/routers/exchange.py`
- `backend/utils/format_converters.py`

Canvas/annotation tasks:

- `frontend/src/components/modules/SyncAnnotation.tsx`
- `frontend/src/components/modules/annotation/CanvasView.tsx`
- `frontend/src/lib/canvasRenderer.ts`

AI tasks:

- `backend/routers/ai.py`
- `backend/utils/ai_engine.py`
- `frontend/src/components/modules/annotation/AIToolPanel.tsx`
- `frontend/src/components/modals/settings/AISettingsModal.tsx`

### 13.2 AI Must Follow

- Do not make AI dependencies mandatory for basic mode.
- Do not write `crop` into `transform`.
- Do not rename internal `bbox` back to `rectangle`.
- Do not remove destructive-operation confirmations.
- Do not format unrelated files.
- Do not overwrite unrelated user changes.
- Do not add dependencies without explaining why.
- Add compatibility logic when changing data structures.

### 13.3 AI Review Output

When a review artifact is requested, write it to the requested Markdown path and use:

```text
P0: must fix before release
P1: should fix before release
P2: can improve later
```

Each finding should include:

- File path.
- Relevant code location.
- Cause.
- Consequence.
- Suggested fix.

## 14. High-Risk Modules

Be careful before changing:

- `frontend/src/store/useStore.ts`
- `frontend/src/config/contract.ts`
- `frontend/src/lib/projectUtils.ts`
- `frontend/src/lib/annotationUtils.ts`
- `frontend/src/components/modules/SyncAnnotation.tsx`
- `frontend/src/components/modules/ViewExtentCheck.tsx`
- `frontend/src/components/modules/DataExport.tsx`
- `backend/routers/exchange.py`
- `backend/utils/format_converters.py`
- `backend/routers/ai.py`
- `backend/utils/ai_engine.py`

These files often affect data contracts, coordinate transforms, import/export, startup compatibility, or AI optionality.

## 15. Known Limits and Roadmap

Future contribution areas:

- End-to-end tests.
- More stable release-mode frontend hosting.
- Frontend bundle splitting: the current production build reports a JavaScript chunk above 500 kB, and `projectUtils.ts` is both statically and dynamically imported, so that dynamic import does not create a separate chunk.
- Import/export cleanup: streaming and older synchronous implementations coexist in `backend/routers/exchange.py`; preserve both until parity tests make consolidation safe.
- More complete API documentation.
- Better sample datasets.
- Clearer AI installation guide.
- Large image performance improvements.
- Better error messages and logging.
- More import/export compatibility tests.
- UI polish and accessibility.

## 16. Suggestions for New Contributors

Good first contributions:

- Documentation improvements.
- Error message improvements.
- Small UI alignment fixes.
- Non-destructive validation improvements.
- P1/P2 issues from review notes.

Avoid as a first contribution:

- Annotation coordinate transforms.
- Project metadata structure.
- Core import/export conversion.
- AI engine internals.
- Global state structure.

## 17. Maintenance Principles

Long-term maintainability depends on:

- Stable data contracts.
- Lightweight basic startup.
- Optional AI enhancement.
- Safe file operations.
- Features that fit existing workflows.
- Documentation that evolves with code.

If a change makes the system more powerful but harder to start, harder to understand, or easier to lose data with, redesign it first.
