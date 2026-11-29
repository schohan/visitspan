# How VisitSpan works

VisitSpan turns recorded security-camera footage into entry and exit events, visit history, dwell time, occupancy, and recording coverage. The diagrams describe the documented batch-first cloud MVP. Later milestones include live video, the Local Agent, and dedicated NVR adapters.

## Customer workflow

![Customer workflow](customer-workflow.svg)

Customers start with their existing cameras and MP4 recordings. Each recording belongs to a camera. The configured line and direction tell the pipeline how to interpret a crossing. Coverage shows missing footage and processing gaps so people can interpret visit and occupancy counts in context.

[Product requirements §§3–5, 16](../requirements/PRD.md)

## System architecture

![System architecture](system-architecture.svg)

Astro owns the customer experience and queues work in MongoDB. The separate Python worker opens uploaded files and writes derived results. MongoDB is the shared system of record, and tenant-owned records carry `organizationId`. FastAPI serves internal health and job inspection.

[Platform brief](../platform-brief.md) · [Processing plane](../architecture/processing-plane.md)

## Batch processing

![Batch processing](processing-pipeline.svg)

The default segment window is 300 seconds with 5 seconds of overlap. Consolidation waits for the segment jobs, then merges overlapping tracks and deduplicates crossings so one physical passage produces one crossing. Jobs retain the pipeline settings captured at queue time. Reprocessing creates a new pipeline version's results, which require activation to replace the current active results.

Biometrics default off. Face stages depend on the queued identity setting, and writing embeddings requires a commercially usable recognition model with installed weights.

[Product requirements §§6, 8–10, 17](../requirements/PRD.md) · [Processing plane](../architecture/processing-plane.md)

## How events become visits

![Visit correlation](visit-correlation.svg)

A shared link key can pair anonymous events from the same track. Cross-camera matching depends on a shared person or link key. An unpaired event leaves the missing timestamp and duration empty. The review stage records findings for uncertain matches and missing events. Authorized users can make corrections.

[Product requirements §§4, 11](../requirements/PRD.md) · [Processing plane](../architecture/processing-plane.md)

The `.mmd` files contain the editable Mermaid source. The `.excalidraw` files can be opened in Excalidraw, and the SVG and PNG files are rendered exports.
