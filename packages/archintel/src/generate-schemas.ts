import { writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ZodTypeAny } from "zod";
import { SnapshotSchema, FindingSchema, RemediationContractSchema, ValidationReceiptSchema, ArchitectureEventSchema, AuthorizationSchema } from "./contracts.js";

const directory = fileURLToPath(new URL("../../../docs/architecture-intelligence/contracts/v1/", import.meta.url));
await mkdir(directory, { recursive: true });
const schemas: Record<string, ZodTypeAny> = { Snapshot: SnapshotSchema, Finding: FindingSchema, RemediationContract: RemediationContractSchema, ValidationReceipt: ValidationReceiptSchema, ArchitectureEvent: ArchitectureEventSchema, Authorization: AuthorizationSchema };
for (const [name, schema] of Object.entries(schemas)) {
  await writeFile(`${directory}/${name}.schema.json`, `${JSON.stringify(zodToJsonSchema(schema, { name, target: "jsonSchema7" }), null, 2)}\n`);
}
