import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { HttpError, json, rethrowDuplicate } from "@/lib/errors";
import { auditMutation, runTenant, withRequest } from "@/lib/middleware/tenant";
import { VideoCollections } from "@/lib/features/video-processing/collections";
import type { ProcessingJobDoc } from "@/lib/features/video-processing/processing-job/jobs";
import {
  PIPELINE_MODULES,
  PIPELINE_STRATEGIES,
  PremisesCollections,
  publicPipeline,
  type PipelineConfiguration,
  type PipelineDoc,
  type PipelineStage,
} from "@/lib/modules/premises/documents";
import { boundedString, jsonBody, oneOf } from "@/lib/modules/premises/shared";
import { iso } from "@/lib/types";
import { isRecord, pageArgs, requireName, requireObjectId, slugify } from "@/lib/validate";

export function listPipelines(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.view", async (tenant) => {
      const { limit, cursor } = pageArgs(new URL(request.url));
      const filter: Record<string, unknown> = { organizationId: tenant.orgId };
      if (cursor) filter._id = { $gt: cursor };
      const items = await tenant.db
        .collection<PipelineDoc>(PremisesCollections.pipelines)
        .find(filter)
        .sort({ _id: 1 })
        .limit(limit)
        .toArray();
      return json({
        items: items.map(publicPipeline),
        nextCursor: items.length === limit ? items[items.length - 1]?._id.toHexString() ?? null : null,
      });
    }),
  );
}

export function createPipeline(request: Request, orgId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.manage", async (tenant) => {
      const body = await jsonBody(request);
      const name = requireName(body.name);
      const configuration = parseConfiguration(body.configuration);
      const latest = await tenant.db
        .collection<PipelineDoc>(PremisesCollections.pipelines)
        .find({ organizationId: tenant.orgId, name })
        .sort({ version: -1 })
        .limit(1)
        .next();
      const version = (latest?.version ?? 0) + 1;
      const versionLabel = body.versionLabel === undefined ? `${slugify(name) || "pipeline"}-v${version}` : boundedString(body.versionLabel, "versionLabel", 80);
      const now = new Date();
      const pipeline: PipelineDoc = {
        _id: new ObjectId(),
        organizationId: tenant.orgId,
        name,
        version,
        versionLabel,
        configuration,
        status: "draft",
        createdAt: now,
        updatedAt: now,
      };
      try {
        await tenant.db.collection<PipelineDoc>(PremisesCollections.pipelines).insertOne(pipeline);
      } catch (error) {
        rethrowDuplicate(error, "Pipeline version already exists", "VERSION_TAKEN");
      }
      await auditMutation(tenant, "pipeline.create", "pipeline", pipeline._id.toHexString(), null, publicPipeline(pipeline));
      return json({ pipeline: publicPipeline(pipeline) }, 201);
    }),
  );
}

export function getPipeline(request: Request, orgId: string, pipelineId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.view", async (tenant) => {
      const pipeline = await findPipeline(tenant.db, tenant.orgId, requireObjectId(pipelineId, "INVALID_PIPELINE_ID"));
      if (!pipeline) throw new HttpError(404, "Pipeline not found", "PIPELINE_NOT_FOUND");
      return json({ pipeline: publicPipeline(pipeline) });
    }),
  );
}

export function updatePipeline(request: Request, orgId: string, pipelineId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.manage", async (tenant) => {
      const id = requireObjectId(pipelineId, "INVALID_PIPELINE_ID");
      const before = await findPipeline(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Pipeline not found", "PIPELINE_NOT_FOUND");
      if (before.status !== "draft") throw new HttpError(409, "Only a draft pipeline can be edited", "PIPELINE_LOCKED");
      const body = await jsonBody(request);
      const next: PipelineDoc = { ...before, updatedAt: new Date() };
      if (body.configuration !== undefined) next.configuration = parseConfiguration(body.configuration);
      if (body.versionLabel !== undefined) next.versionLabel = boundedString(body.versionLabel, "versionLabel", 80);
      await tenant.db.collection<PipelineDoc>(PremisesCollections.pipelines).replaceOne(
        { _id: id, organizationId: tenant.orgId },
        next,
      );
      await auditMutation(tenant, "pipeline.update", "pipeline", id.toHexString(), publicPipeline(before), publicPipeline(next));
      return json({ pipeline: publicPipeline(next) });
    }),
  );
}

export function activatePipeline(request: Request, orgId: string, pipelineId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.manage", async (tenant) => {
      const id = requireObjectId(pipelineId, "INVALID_PIPELINE_ID");
      const before = await findPipeline(tenant.db, tenant.orgId, id);
      if (!before) throw new HttpError(404, "Pipeline not found", "PIPELINE_NOT_FOUND");
      const updatedAt = new Date();
      await tenant.db.collection<PipelineDoc>(PremisesCollections.pipelines).updateMany(
        { organizationId: tenant.orgId, name: before.name, status: "active", _id: { $ne: id } },
        { $set: { status: "retired", updatedAt } },
      );
      await tenant.db.collection<PipelineDoc>(PremisesCollections.pipelines).updateOne(
        { _id: id, organizationId: tenant.orgId },
        { $set: { status: "active", updatedAt } },
      );
      const after = { ...before, status: "active" as const, updatedAt };
      await auditMutation(tenant, "pipeline.activate", "pipeline", id.toHexString(), publicPipeline(before), publicPipeline(after));
      return json({ pipeline: publicPipeline(after) });
    }),
  );
}

export function listPipelineExecutions(request: Request, orgId: string, pipelineId: string): Promise<Response> {
  return withRequest(request, (ctx) =>
    runTenant(ctx, orgId, "pipeline.view", async (tenant) => {
      const pipeline = await findPipeline(tenant.db, tenant.orgId, requireObjectId(pipelineId, "INVALID_PIPELINE_ID"));
      if (!pipeline) throw new HttpError(404, "Pipeline not found", "PIPELINE_NOT_FOUND");
      const { limit } = pageArgs(new URL(request.url));
      const jobs = await tenant.db
        .collection<ProcessingJobDoc>(VideoCollections.jobs)
        .find({ organizationId: tenant.orgId, pipelineVersion: pipeline.versionLabel })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();
      return json({
        items: jobs.map((job) => ({
          id: job._id.toHexString(),
          pipelineVersion: job.pipelineVersion,
          status: job.status,
          cameraId: job.cameraId.toHexString(),
          locationId: job.locationId.toHexString(),
          videoFileId: job.videoFileId.toHexString(),
          result: job.result,
          createdAt: iso(job.createdAt),
          startedAt: iso(job.startedAt),
          completedAt: iso(job.completedAt),
        })),
      });
    }),
  );
}

async function findPipeline(db: Db, organizationId: ObjectId, id: ObjectId): Promise<PipelineDoc | null> {
  return db.collection<PipelineDoc>(PremisesCollections.pipelines).findOne({ _id: id, organizationId });
}

export function parseConfiguration(value: unknown): PipelineConfiguration {
  if (!isRecord(value) || !Array.isArray(value.stages) || value.stages.length === 0 || value.stages.length > 32) {
    throw new HttpError(400, "configuration.stages is required", "VALIDATION_ERROR");
  }
  const stages = value.stages.map((stage) => parseStage(stage));
  const ids = new Set(stages.map((stage) => stage.id));
  if (ids.size !== stages.length) throw new HttpError(400, "Stage ids must be unique", "VALIDATION_ERROR");
  for (const stage of stages) {
    for (const dependency of stage.dependsOn) {
      if (!ids.has(dependency)) throw new HttpError(400, "Stage dependency is unknown", "VALIDATION_ERROR");
    }
  }
  return { stages };
}

function parseStage(value: unknown): PipelineStage {
  if (!isRecord(value)) throw new HttpError(400, "stage must be an object", "VALIDATION_ERROR");
  const providers = Array.isArray(value.providers) ? value.providers.map((provider) => boundedString(provider, "provider", 80)) : [];
  if (providers.length > 8) throw new HttpError(400, "A stage accepts at most 8 providers", "VALIDATION_ERROR");
  const dependsOn = Array.isArray(value.dependsOn) ? value.dependsOn.map((dependency) => boundedString(dependency, "dependsOn", 80)) : [];
  return {
    id: boundedString(value.id, "id", 80),
    module: oneOf(value.module, "module", PIPELINE_MODULES),
    strategy: value.strategy === undefined ? "single" : oneOf(value.strategy, "strategy", PIPELINE_STRATEGIES),
    provider: value.provider === undefined || value.provider === null ? null : boundedString(value.provider, "provider", 80),
    providers,
    dependsOn,
    timeoutMs: timeout(value.timeoutMs),
    failurePolicy:
      value.failurePolicy === undefined || value.failurePolicy === null
        ? null
        : oneOf(value.failurePolicy, "failurePolicy", ["retry", "skip", "fail"] as const),
  };
}

function timeout(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 120000) {
    throw new HttpError(400, "timeoutMs must be a whole number of milliseconds", "VALIDATION_ERROR");
  }
  return value;
}
