# VisitSpan — Product Requirements & Technical Specification

**Version:** 1.1
**Product:** VisitSpan
**Tagline:** Intelligence for Every Physical Space
**Status:** Batch-first cloud MVP. MongoDB is the system of record. The implementation decisions for this milestone are in `docs/architecture/processing-plane.md`.

The current proof of concept focuses on anonymous entry and exit counts from a single fixed door camera. Uploads use motion and apparent size without requiring a drawn line. Superadmins see its processing details. Customers see footage, entries and exits. The acceptance target is 90% passage F1 separately for entries and exits on labeled clips. The [video-processing specification](../../apps/control-plane/src/lib/features/video-processing/SPEC.md) describes the prototype and benchmark. The broader production scope below includes later work.

**Architecture:** Multi-tenant SaaS, batch-first video processing, modular AI pipeline, open-source-first.

The control plane is the Astro application. The execution plane runs the Python worker and private API. `processingJobs` is the queue. `VIDEO_STORAGE_DIR` stores uploaded recordings. PostgreSQL, RabbitMQ, Kubernetes, and the Local Agent are outside this milestone.

---

# 1. Product Vision

VisitSpan is a multi-tenant SaaS platform that helps businesses understand who enters and exits their physical premises, when they arrive, how long they stay, and how space is being used.

The platform uses existing CCTV, NVR, DVR, NAS, and other video recording infrastructure. Customers do not install new cameras for the first release, and the product does not require real-time video processing. VisitSpan processes previously recorded video.

The platform identifies people, detects movement across designated entry and exit boundaries, correlates observations across cameras, and generates visit records and occupancy analytics.

A customer can onboard from existing recordings, configure cameras, and read results without operating video streaming, model runtimes, or infrastructure.

## 1.1 Core value proposition

- Use existing CCTV infrastructure.
- Process recorded video as the primary path.
- Identify people entering and exiting premises.
- Calculate visit duration.
- Categorize people as employees, visitors, contractors, vendors, guests, customers, or another configured category.
- Support anonymous occupancy tracking when biometric identification is off.
- Provide historical analytics and reporting.
- Offer guided onboarding.
- Improve recognition and detection through interchangeable providers.

## 1.2 Target customers

Office buildings, hotels, warehouses, manufacturing facilities, construction sites, retail locations, educational institutions, healthcare facilities, shared workspaces, and commercial property operators.

---

# 2. Product Principles

1. **Batch-first processing.** Recorded video is the primary input.
2. **Existing infrastructure first.** Customers do not replace cameras for this release.
3. **Open-source-first.** Prefer commercially usable open-source components.
4. **Modular AI architecture.** Each AI capability has interchangeable providers.
5. **Pipeline-based processing.** Stages are configurable, composable, and versioned.
6. **Quality through orchestration.** The runner supports a primary provider with fallback, and a benchmark mode that keeps each provider's confidence.
7. **Simple customer experience.** Guided onboarding hides codecs, model names, and embeddings.
8. **Cloud processing first.** Local and hybrid deployment are later milestones.
9. **Tenant isolation.** Every tenant-owned document includes `organizationId`.
10. **Privacy by design.** Biometric identification is optional.
11. **Reproducibility.** The same recording can be processed again under a new pipeline version. The previous active result stays in place until someone activates the new job.

---

# 3. Product Scope

## 3.1 Core capabilities in this milestone

- Organization and location management
- Camera registration and boundary configuration
- MP4 upload with checksum deduplication
- Configurable frame sampling FPS
- Segmented batch processing
- Person detection and tracking with interchangeable providers
- Optional face identity when a commercially cleared model is configured
- Direction and boundary-crossing detection
- Entry and exit events
- Visit creation, closure, and duration
- Manual identity correction
- Occupancy analytics
- Recording and processing coverage
- Retention of video, frames, and embeddings
- Pipeline versions and reprocessing

## 3.2 Out of scope for this milestone

- The Local Agent and folder watching
- NVR and DVR adapters
- Live RTSP as the onboarding path
- Mandatory real-time streaming
- Kubernetes
- Proprietary camera hardware
- Using an AI identity prediction as the only basis for a consequential decision
- Averaging confidence across detectors

---

# 4. User Roles

| Role | Recorded as | Capabilities |
|---|---|---|
| Platform Administrator | `superadmin` | Manage the platform across organizations |
| Organization Administrator | `org_admin` | Manage the organization, locations, users, and policies |
| Location Administrator | `location_admin` | Configure locations, cameras, people, and pipelines for the organization |
| Reviewer | `reviewer` | Review uncertain identities and correct events and visits |
| Analyst | `analyst` | View visits, occupancy, and reports |
| Viewer | `viewer` | Read-only dashboard access |

Existing roles remain so current memberships keep working. Location membership is organization-wide in this milestone. Per-location access control is later.

Role checks run on every tenant API.

---

# 5. Customer Onboarding and Video Sources

## 5.1 Video input in this milestone

Customers upload MP4 recordings.

- H.264 and H.265 are accepted when ffprobe reports `h264`, `hevc`, or `h265`.
- Other readable files are stored as unsupported and are not queued.
- Multiple files can be uploaded.
- Each file is associated with a camera.
- The caller supplies the source start time when the container has no creation time.
- Upload and processing status are visible.
- Duplicate uploads for the same organization and camera are detected with SHA-256.

Folder ingestion, NVR export, and live streams are later adapters. They must produce the same `videoFiles` and `processingJobs` documents.

## 5.2 Guided onboarding

1. Create the organization.
2. Create a location with a timezone and operating hours.
3. Register entrance and exit cameras.
4. Upload a sample recording for each camera.
5. Draw the entry and exit line and choose the entry direction.
6. Run a sample processing job.
7. Review detected people, uncertain matches, and visits.
8. Activate the pipeline.

The wizard does not show FFmpeg, codecs, GPU runtimes, provider names, or embeddings. Those stay on the pipeline screen for someone who can manage pipelines.

## 5.3 Camera configuration

Each camera has a name, location, purpose, timezone through its location, recording association, virtual line, entry direction, enabled state, and processing profile. Purposes include entrance, exit, combined, and observation roles already stored on the camera.

A location can have more than one entrance and exit.

---

# 6. Batch Video Processing

Files are registered, split into jobs, processed, and consolidated into events.

## 6.1 Stages

Discovery, validation, metadata, timestamp normalization, segmentation, frame extraction, person detection, tracking, optional face stages, direction, events, consolidation, and visit correlation.

The worker executes the snapshot stored on the job. A later edit to the pipeline document does not change a queued job.

## 6.2 Sampling

Video mode is the primary mode. Frames are sampled at a configurable FPS. Resolution order is the camera profile, then the location, then the organization, then 5. The job stores the resolved value.

The worker keeps the original file path, source timestamp, presentation timestamp, frame sequence, camera id, segment index, and pipeline version. Timestamps come from presentation time plus the recording's source start. They are not computed from frame numbers alone.

## 6.3 Segmentation

The default segment length is 300 seconds, with a 5 second overlap. Each segment is its own job and can fail and be retried alone. A consolidation job merges tracks that continue across the overlap and emits one crossing for one physical passage. A person at a segment boundary remains one track.

A file shorter than one segment is a single job and emits its own events.

## 6.4 Reprocessing

Original `videoFiles` documents stay immutable. A new pipeline version inserts new jobs. The first completed job for a file and segment stays active. Later completions stay inactive until `activateProcessingJob`. Corrections remain on the event and visit documents.

---

# 7. Local Agent

The Local Agent is a later milestone. This release uploads through the customer application. The job contract above is what the agent will write when it exists.

---

# 8. Modular AI Processing

Each provider implements initialize, process, health check, and metadata. Metadata includes the provider name, model version, license id, inputs, and runtime.

Downstream stages read normalized boxes, tracks, and events.

Detection providers in this milestone:

- `opencv-yolox` for real recordings
- `scripted-crossing` for tests and the demo worker
- `scripted-alt` so a pipeline can name a second detector without weights
- An ONNX provider that loads a registry weight only when that row is marked commercially usable

Tracking providers:

- `iou`, the current associator
- `bytetrack`, a score-split associator without an appearance model

Face detection, face quality, face embedding, and re-identification have provider slots. Re-identification ships as `none` and cannot assign a person id. InsightFace weights are not vendored.

The runner implements `single` and `primary_fallback`. `benchmark` runs the named providers and merges boxes with non-maximum suppression. It keeps each provider's confidence. It does not average them.

The worker refuses a provider that the registry does not mark commercially usable.

---

# 9. Pipeline Orchestration

Pipeline documents stay in MongoDB. Queue time copies the resolved stages onto the job.

Identity is a conditional stage. It is skipped when the snapshot disables it.

---

# 10. Jobs

Processing is asynchronous through `processingJobs`. Consumers claim a job once. A failed job drops only its own derived documents. Segment jobs retry independently. Consolidation waits in `blocked` until every segment for that file and pipeline version has completed.

Frame images stay on disk. The queue carries ids and paths.

---

# 11. Visits and Events

Identity and category are separate. A person can be known and also classified as an employee, visitor, contractor, vendor, guest, customer, or other. `staff` remains a valid stored category.

An event stores the organization, location, camera, nullable person id, type, source time, confidence, review status, identity status, and link key.

Identity status is one of `known`, `unknown`, `ambiguous`, `pending_review`, or `verified`. Manual correction is the path to `verified`. A weak or missing face match does not force a person id.

Visit states are open, closed, needs review, incomplete, and manually corrected.

A visit stores entry and exit events, timestamps, duration, confidence, and status. Duration is null when the exit or the entry is missing. The system does not invent a missing exit time.

Anonymous observations match only when they share a link key. The same track on one camera shares a link key, so one person who enters and leaves that camera becomes one visit. Two anonymous tracks do not collapse into one person. Cross-camera correlation uses the same link key when identity resolution produced one.

Multiple visits per person per day are allowed. Overnight visits are allowed inside the job's maximum visit length. Late recordings rebuild the location's visits for that pipeline version. Manually corrected visits are left in place.

---

# 12. Data Model

Tenant-owned records include `organizationId`. Collections already in use stay: organizations, locations, cameras, people, person categories, face profiles, pipelines, video files, processing jobs, frames, tracks, crossings, person events, visits, and audit logs.

Biometric samples stay on `faceProfiles`. Embeddings are absent until a commercially cleared model writes them. Deleting a person deletes that person's face profiles.

---

# 13. Technology

| Area | Choice for this milestone |
|---|---|
| Customer application | Astro and Svelte 5 |
| Processing | Python, FastAPI control API, worker process |
| Database | MongoDB |
| Video tools | FFmpeg and FFprobe |
| Detection runtime | Scripted providers, optional ONNX Runtime |
| Queue | `processingJobs` |
| Authentication | Better Auth |
| Files | `VIDEO_STORAGE_DIR` |

Model source and weight licenses are recorded in `apps/execution-plane/src/visitspan_processing/models/registry.json` before a provider can run.

---

# 14. System Shape

One customer application and one processing package. The worker can run as multiple processes later. Kubernetes is not introduced here.

---

# 15. API

Base path: `/api/v1` is not used. Routes live under `/api/orgs/:orgId`.

This milestone adds:

- `POST /api/orgs/:orgId/videos` and `GET /api/orgs/:orgId/videos`
- `POST /api/orgs/:orgId/videos/:videoId/reprocess`
- `DELETE /api/orgs/:orgId/videos/:videoId`
- `GET /api/orgs/:orgId/analytics/coverage`
- `GET /api/orgs/:orgId/analytics/traffic`
- `GET /api/orgs/:orgId/preview`, `/preview/:videoId` and `/preview/:videoId/media`

Existing organization, location, camera, people, event, visit, pipeline, and occupancy routes remain. Camera credentials and embeddings are not returned.

---

# 16. Recording Coverage

The coverage response reports, per camera: configured state, recording ranges, gaps against operating hours, uploaded files, processed files, failed files, unsupported files, backlog, and the last successful completion.

Occupancy includes `coverageComplete`. The workspace states that visit counts omit footage inside a gap.

---

# 17. Security, Privacy, and Retention

Tenant queries filter `organizationId`. Sessions and API keys are unchanged. Audit logs record corrections, uploads, deletes, and retention sweeps.

`settings.biometricProcessing` defaults off. Enrollment stores quality and leaves `embeddingPresent` false until a licensed model is configured.

Retention settings are video days, face-image days, embedding days, and event days. Null means keep. The worker sweep deletes expired video files, frame images, and embedding payloads, then writes an audit row. An authorized delete removes the recording, normalized media, frame images, and diagnostic samples, and writes an audit row.

---

# 18. Performance Goals

Ingestion is resumable at the file level and idempotent on checksum. Dashboard reads stay on indexed tenant queries. A failed worker attempt leaves other pipeline versions in place. Missing recording periods stay visible.

Camera-capacity claims wait for benchmark recordings. This milestone does not publish a camera-count limit.

---

# 19. Testing

The scripted harness covers one person crossing, a missed line, a missing exit, two anonymous tracks that must not merge, two detectors selected by the job snapshot, segment overlap, duplicate upload, reprocessing, a biometric flag that skips face stages, and a coverage gap.

The superadmin video processing page explains one recording: its stages, input, settings, checks and log lines. With an assumed role in the tenant it also plays the footage with time-aligned boxes and anonymous tracks. See the [video-processing specification](../../apps/control-plane/src/lib/features/video-processing/SPEC.md) for details and open product decisions.

Labeled accuracy scoring runs only when a ground-truth file is present. CI does not download model weights.

---

# 20. Milestone Boundary

This document is the cloud MVP: two cameras, uploaded recordings, configurable FPS, interchangeable detectors, tracking across a segment boundary, direction, optional identity, visit duration, review, coverage, retention, and reprocessing.

The Local Agent, NVR adapters, on-prem inference, and live video are later milestones. They must feed the same file and job documents.

---

# 21. Success Criteria

1. Accept recordings from two cameras.
2. Associate each recording with the camera and a source time.
3. Sample at a configurable FPS.
4. Run the detector named on the job snapshot.
5. Keep one person on one track across an overlap.
6. Determine entry and exit direction.
7. Leave identity anonymous unless biometrics and a licensed model are enabled.
8. Correlate an entrance and an exit that share a link key.
9. Calculate duration only when both times exist.
10. Show uncertain matches for review.
11. Show processing and recording coverage.
12. Reprocess the same file under a new pipeline version without replacing the active result until activation.
