import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { retiredEntryName } from "@task-handoff/core/storage/retention";
import type { ControlPlaneStorePaths } from "../paths.ts";
import type { ControlPlaneDatabase } from "./index.ts";
import {
  ControlPlaneTriggerTemplateRecordSchema,
  normalizeTriggerTemplateRecord,
  type ControlPlaneTriggerTemplateRecord,
} from "./trigger-template-records.ts";

const APPLICATION_MIGRATION_ID = "app_0003_import_v2_session_trigger_templates";
const APPLICATION_MIGRATION_CHECKSUM = crypto.createHash("sha256").update("session-trigger-template-json:v1").digest("hex");

type TriggerTemplateImportPlan = {
  sourceDigest: string;
  records: ControlPlaneTriggerTemplateRecord[];
  files: string[];
};

function migrationError(code: string, message: string, details: Record<string, unknown> = {}, cause?: unknown) {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code, statusCode: 500, details });
}

function readImportPlan(directory: string): TriggerTemplateImportPlan {
  if (!fs.existsSync(directory)) return { sourceDigest: digestEntries([]), records: [], files: [] };
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw migrationError("CONTROL_PLANE_TRIGGER_TEMPLATE_MIGRATION_SOURCE_INVALID", "Legacy trigger template source is not a private directory.");
  }
  const entries = fs.readdirSync(directory).filter((name) => name.endsWith(".json")).sort().map((name) => {
    const filePath = path.join(directory, name);
    const content = fs.readFileSync(filePath, "utf8");
    try {
      const parsed = normalizeTriggerTemplateRecord(ControlPlaneTriggerTemplateRecordSchema.parse(JSON.parse(content)));
      return { name, content, record: parsed };
    } catch (error) {
      throw migrationError("CONTROL_PLANE_TRIGGER_TEMPLATE_MIGRATION_JSON_INVALID", "Legacy trigger template JSON is invalid.", { file: name }, error);
    }
  });
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.record.id)) {
      throw migrationError("CONTROL_PLANE_TRIGGER_TEMPLATE_MIGRATION_IDENTITY_CONFLICT", "Legacy trigger template identity is duplicated.", {
        file: entry.name,
        templateId: entry.record.id,
      });
    }
    seen.add(entry.record.id);
  }
  return {
    sourceDigest: digestEntries(entries.map((entry) => [entry.name, entry.content])),
    records: entries.map((entry) => entry.record),
    files: entries.map((entry) => entry.name),
  };
}

function digestEntries(entries: ReadonlyArray<readonly [string, string]>) {
  const digest = crypto.createHash("sha256");
  for (const [name, content] of entries) {
    digest.update(name);
    digest.update("\0");
    digest.update(content);
    digest.update("\0");
  }
  return digest.digest("hex");
}

function protectArchiveTree(target: string) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
    throw migrationError("CONTROL_PLANE_TRIGGER_TEMPLATE_ARCHIVE_INVALID", "Legacy trigger template archive contains an unsupported file type.", {
      entry: path.basename(target),
    });
  }
  if (stat.isDirectory()) {
    fs.chmodSync(target, 0o700);
    for (const entry of fs.readdirSync(target)) protectArchiveTree(path.join(target, entry));
    return;
  }
  fs.chmodSync(target, 0o600);
}

function archiveLegacySources(
  paths: ControlPlaneStorePaths,
  options: { now?: () => Date; onWarning?: (warning: Record<string, unknown>) => void },
) {
  if (!fs.existsSync(paths.triggersDir)) return false;
  const retiredAt = options.now?.() || new Date();
  const destination = path.join(
    paths.dataDir,
    "retired-persistence",
    retiredEntryName("v2-session-trigger-templates", retiredAt.getTime()),
  );
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(destination), 0o700);
    protectArchiveTree(paths.triggersDir);
    fs.renameSync(paths.triggersDir, destination);
    return true;
  } catch (error) {
    options.onWarning?.({
      code: "CONTROL_PLANE_TRIGGER_TEMPLATE_ARCHIVE_FAILED",
      source: path.relative(paths.dataDir, paths.triggersDir),
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function importLegacyTriggerTemplatesJson(
  database: ControlPlaneDatabase,
  paths: ControlPlaneStorePaths,
  options: { archive?: boolean; now?: () => Date; onWarning?: (warning: Record<string, unknown>) => void } = {},
) {
  const previous = await database.migration(APPLICATION_MIGRATION_ID);
  if (previous) {
    if (previous.checksum !== APPLICATION_MIGRATION_CHECKSUM) {
      throw migrationError("CONTROL_PLANE_TRIGGER_TEMPLATE_MIGRATION_CHECKSUM_MISMATCH", "Trigger template application migration checksum does not match.");
    }
    const plan = readImportPlan(paths.triggersDir);
    if (plan.records.length && previous.details.sourceDigest !== plan.sourceDigest) {
      throw migrationError("CONTROL_PLANE_TRIGGER_TEMPLATE_MIGRATION_SOURCE_CONFLICT", "Legacy trigger templates changed after database migration.", {
        expectedSourceDigest: previous.details.sourceDigest,
        actualSourceDigest: plan.sourceDigest,
      });
    }
    if (options.archive !== false) archiveLegacySources(paths, options);
    return { imported: 0, skipped: plan.records.length, archived: options.archive !== false && !fs.existsSync(paths.triggersDir) };
  }

  const plan = readImportPlan(paths.triggersDir);
  const appliedAt = (options.now?.() || new Date()).toISOString();
  let imported = 0;
  let skipped = 0;
  await database.transaction(async (transaction) => {
    for (const record of plan.records) {
      if (await transaction.triggerTemplates.get(record.id)) {
        skipped += 1;
        continue;
      }
      await transaction.triggerTemplates.put(record);
      imported += 1;
    }
    await transaction.putMigration({
      id: APPLICATION_MIGRATION_ID,
      checksum: APPLICATION_MIGRATION_CHECKSUM,
      appliedAt,
      details: {
        sourceVersion: "v2-session-trigger-json",
        sourceDigest: plan.sourceDigest,
        files: plan.files.length,
        imported,
        skipped,
      },
    });
  });
  if (options.archive !== false) archiveLegacySources(paths, options);
  return { imported, skipped, archived: options.archive !== false && !fs.existsSync(paths.triggersDir) };
}
