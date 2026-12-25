import type { ObjectId } from "mongodb";
import type { PersonEventType, ReviewStatus } from "@/lib/features/video-processing/person-event/events";
import type { VisitStatus } from "@/lib/features/video-processing/visit/correlate";
import { iso } from "@/lib/types";
import type { SealedSecret } from "@/lib/modules/premises/secrets";
import type { LocationType } from "@/lib/modules/premises/wording";

export const PremisesCollections = {
  locations: "locations",
  cameras: "cameras",
  secrets: "cameraSecrets",
  categories: "personCategories",
  people: "people",
  faces: "faceProfiles",
  pipelines: "pipelines",
} as const;

export const CAMERA_ROLES = ["entrance", "exit", "combined", "internal", "restricted", "occupancy"] as const;
export type CameraRole = (typeof CAMERA_ROLES)[number];

export const CATEGORY_KINDS = ["staff", "employee", "visitor", "contractor", "vendor", "guest", "customer", "other"] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const PIPELINE_MODULES = [
  "frame_preprocessing",
  "person_detection",
  "detection_aggregation",
  "person_tracking",
  "face_detection",
  "face_quality",
  "face_alignment",
  "face_embedding",
  "identity_resolution",
  "direction_detection",
  "event_generation",
  "event_correlation",
] as const;

export const PIPELINE_STRATEGIES = ["single", "primary_fallback", "parallel", "conditional", "ensemble"] as const;
export type PipelineStrategy = (typeof PIPELINE_STRATEGIES)[number];

export type OperatingHours = { start: string; end: string };

export type LocationDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  name: string;
  /** Missing on older locations. */
  type?: LocationType;
  address: string;
  timezone: string;
  /** `capacity` is how many people fit. */
  configuration: { operatingHours: OperatingHours | null; samplingFps?: number | null; capacity?: number | null };
  status: "active" | "inactive";
  createdAt: Date;
  updatedAt: Date;
};

export type PublicStream = {
  source: "rtsp" | "file";
  host: string | null;
  port: number | null;
  path: string | null;
  hasCredentials: boolean;
};

export type DetectionZone = {
  id: string;
  name: string;
  kind: "line" | "zone";
  points: Array<{ x: number; y: number }>;
  entryDirection: "positive" | "negative" | null;
};

export type CameraProcessing = {
  width: number | null;
  height: number | null;
  fps: number | null;
  pipelineId: ObjectId | null;
};

export type CameraHealth = {
  status: "unknown" | "online" | "offline";
  lastCheckedAt: Date | null;
  lastSuccessfulConnection: Date | null;
  detail: string | null;
};

export type CameraDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  name: string;
  role: CameraRole;
  manufacturer: string | null;
  model: string | null;
  stream: PublicStream;
  zones: DetectionZone[];
  processing: CameraProcessing;
  retentionDays: number | null;
  edgeDeviceId: string | null;
  status: "active" | "inactive";
  health: CameraHealth;
  createdAt: Date;
  updatedAt: Date;
};

export type CameraSecretDoc = SealedSecret & {
  _id: ObjectId;
  organizationId: ObjectId;
  cameraId: ObjectId;
  updatedAt: Date;
};

export type PersonCategoryDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  name: string;
  description: string;
  kind: CategoryKind;
  createdAt: Date;
  updatedAt: Date;
};

export type ClassificationChange = {
  categoryId: string | null;
  at: Date;
  actorId: string;
};

export type PersonDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  displayName: string;
  categoryId: ObjectId | null;
  status: "active" | "inactive" | "deleted";
  enrollmentStatus: "none" | "pending" | "enrolled" | "rejected";
  metadata: Record<string, string | number | boolean>;
  classificationHistory: ClassificationChange[];
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type FaceProfileDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  personId: ObjectId;
  modelProvider: string;
  modelVersion: string | null;
  qualityScore: number;
  accepted: boolean;
  reasons: string[];
  usableForMatch: boolean;
  embeddingPresent: false;
  imageReference: string | null;
  createdAt: Date;
};

export type PipelineStage = {
  id: string;
  module: (typeof PIPELINE_MODULES)[number];
  strategy: PipelineStrategy;
  provider: string | null;
  providers: string[];
  dependsOn: string[];
  timeoutMs: number | null;
  failurePolicy: "retry" | "skip" | "fail" | null;
};

export type PipelineConfiguration = {
  stages: PipelineStage[];
};

export type PipelineDoc = {
  _id: ObjectId;
  organizationId: ObjectId;
  name: string;
  version: number;
  versionLabel: string;
  configuration: PipelineConfiguration;
  status: "draft" | "active" | "retired";
  createdAt: Date;
  updatedAt: Date;
};

export type CorrectionRecord = {
  at: Date;
  actorId: string;
  note: string;
  personId: string | null;
};

export type StoredEvent = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  cameraId: ObjectId;
  videoFileId?: ObjectId;
  processingJobId: ObjectId;
  personId: ObjectId | null;
  trackKey: string;
  eventType: PersonEventType;
  sourceTimestamp: Date;
  confidence: number;
  reviewStatus: ReviewStatus;
  identityStatus?: "known" | "unknown" | "ambiguous" | "pending_review" | "verified";
  linkKey?: string | null;
  corrections?: CorrectionRecord[];
  createdAt: Date;
};

export type StoredVisit = {
  _id: ObjectId;
  organizationId: ObjectId;
  locationId: ObjectId;
  processingJobId: ObjectId;
  personId: ObjectId | null;
  entryEventId: ObjectId | null;
  exitEventId: ObjectId | null;
  entryTimestamp: Date | null;
  exitTimestamp: Date | null;
  durationSeconds: number | null;
  status: VisitStatus;
  confidence: number | null;
  corrections?: CorrectionRecord[];
  createdAt: Date;
};

export function publicLocation(location: LocationDoc) {
  return {
    id: location._id.toHexString(),
    organizationId: location.organizationId.toHexString(),
    name: location.name,
    type: location.type ?? "other",
    address: location.address,
    timezone: location.timezone,
    configuration: location.configuration,
    status: location.status,
    createdAt: iso(location.createdAt),
    updatedAt: iso(location.updatedAt),
  };
}

export function publicCamera(camera: CameraDoc) {
  return {
    id: camera._id.toHexString(),
    organizationId: camera.organizationId.toHexString(),
    locationId: camera.locationId.toHexString(),
    name: camera.name,
    role: camera.role,
    manufacturer: camera.manufacturer,
    model: camera.model,
    stream: camera.stream,
    zones: camera.zones,
    processing: {
      width: camera.processing.width,
      height: camera.processing.height,
      fps: camera.processing.fps,
      pipelineId: camera.processing.pipelineId?.toHexString() ?? null,
    },
    retentionDays: camera.retentionDays,
    edgeDeviceId: camera.edgeDeviceId,
    status: camera.status,
    health: {
      status: camera.health.status,
      lastCheckedAt: iso(camera.health.lastCheckedAt),
      lastSuccessfulConnection: iso(camera.health.lastSuccessfulConnection),
      detail: camera.health.detail,
    },
    createdAt: iso(camera.createdAt),
    updatedAt: iso(camera.updatedAt),
  };
}

export function publicCategory(category: PersonCategoryDoc) {
  return {
    id: category._id.toHexString(),
    organizationId: category.organizationId.toHexString(),
    name: category.name,
    description: category.description,
    kind: category.kind,
    createdAt: iso(category.createdAt),
    updatedAt: iso(category.updatedAt),
  };
}

export function publicPerson(person: PersonDoc) {
  return {
    id: person._id.toHexString(),
    organizationId: person.organizationId.toHexString(),
    displayName: person.displayName,
    categoryId: person.categoryId?.toHexString() ?? null,
    status: person.status,
    enrollmentStatus: person.enrollmentStatus,
    metadata: person.metadata,
    classificationHistory: person.classificationHistory.map((row) => ({
      categoryId: row.categoryId,
      at: iso(row.at),
      actorId: row.actorId,
    })),
    createdAt: iso(person.createdAt),
    updatedAt: iso(person.updatedAt),
  };
}

export function publicFaceProfile(profile: FaceProfileDoc) {
  return {
    id: profile._id.toHexString(),
    personId: profile.personId.toHexString(),
    modelProvider: profile.modelProvider,
    modelVersion: profile.modelVersion,
    qualityScore: profile.qualityScore,
    accepted: profile.accepted,
    reasons: profile.reasons,
    usableForMatch: profile.usableForMatch,
    embeddingPresent: profile.embeddingPresent,
    imageReference: profile.imageReference,
    createdAt: iso(profile.createdAt),
  };
}

export function publicPipeline(pipeline: PipelineDoc) {
  return {
    id: pipeline._id.toHexString(),
    organizationId: pipeline.organizationId.toHexString(),
    name: pipeline.name,
    version: pipeline.version,
    versionLabel: pipeline.versionLabel,
    configuration: pipeline.configuration,
    status: pipeline.status,
    createdAt: iso(pipeline.createdAt),
    updatedAt: iso(pipeline.updatedAt),
  };
}

export function publicCorrections(rows: CorrectionRecord[] | undefined) {
  return (rows ?? []).map((row) => ({
    at: iso(row.at),
    actorId: row.actorId,
    note: row.note,
    personId: row.personId,
  }));
}

export function publicEvent(event: StoredEvent) {
  return {
    id: event._id.toHexString(),
    organizationId: event.organizationId.toHexString(),
    locationId: event.locationId.toHexString(),
    cameraId: event.cameraId.toHexString(),
    videoFileId: event.videoFileId?.toHexString() ?? null,
    processingJobId: event.processingJobId.toHexString(),
    personId: event.personId?.toHexString() ?? null,
    trackKey: event.trackKey,
    eventType: event.eventType,
    sourceTimestamp: iso(event.sourceTimestamp),
    confidence: event.confidence,
    reviewStatus: event.reviewStatus,
    identityStatus: event.identityStatus ?? null,
    linkKey: event.linkKey ?? null,
    corrections: publicCorrections(event.corrections),
    createdAt: iso(event.createdAt),
  };
}

export function publicVisit(visit: StoredVisit) {
  return {
    id: visit._id.toHexString(),
    organizationId: visit.organizationId.toHexString(),
    locationId: visit.locationId.toHexString(),
    processingJobId: visit.processingJobId.toHexString(),
    personId: visit.personId?.toHexString() ?? null,
    entryEventId: visit.entryEventId?.toHexString() ?? null,
    exitEventId: visit.exitEventId?.toHexString() ?? null,
    entryTimestamp: iso(visit.entryTimestamp),
    exitTimestamp: iso(visit.exitTimestamp),
    durationSeconds: visit.durationSeconds,
    status: visit.status,
    confidence: visit.confidence,
    corrections: publicCorrections(visit.corrections),
    createdAt: iso(visit.createdAt),
  };
}
