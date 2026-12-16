import { describe, expect, it } from "vitest";
import { DaemonClient } from "../../src/internal-client.js";
import {
  handleEnqueueIntegration,
  handleListIntegrations,
  handleVerifyIntegration,
  handleResolveIntegration,
  EnqueueIntegrationInputSchema,
  EnqueueIntegrationOutputSchema,
} from "../../src/tools/enqueue-integration.js";
import { createFakeFetch } from "../support/fake-fetch.js";

const SAMPLE_CANDIDATE = {
  integration_id: "integ_1",
  repository_id: "repo_1",
  task_id: "task_1",
  source_branch: "feat/one",
  target_branch: "main",
  status: "queued" as const,
  claimed_by_agent_id: null,
  notes: "ready for review",
  changed_paths: ["src/a.ts"],
  conflict_reason: null,
  created_at: "2026-11-09T20:00:00.000Z",
  updated_at: "2026-11-09T20:00:00.000Z",
  completed_at: null,
};

describe("gitamesh_enqueue_integration and lifecycle tools", () => {
  it("enqueues, lists, verifies, and resolves integration candidates via DaemonClient", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/integrations": {
        status: 201,
        body: { candidate: SAMPLE_CANDIDATE, replayed: false },
      },
      "GET /v1/integrations": {
        status: 200,
        body: { candidates: [SAMPLE_CANDIDATE] },
      },
      "POST /v1/integrations/integ_1/verify": {
        status: 200,
        body: { candidate: { ...SAMPLE_CANDIDATE, status: "ready" } },
      },
      "POST /v1/integrations/integ_1/resolve": {
        status: 200,
        body: {
          candidate: {
            ...SAMPLE_CANDIDATE,
            status: "integrated",
            completed_at: "2026-11-09T20:05:00.000Z",
          },
          invalidated_ids: ["integ_2"],
        },
      },
    });
    const client = new DaemonClient({
      baseUrl: "http://daemon.test",
      token: "gm_tok",
      fetchImpl,
    });

    const input = EnqueueIntegrationInputSchema.parse({
      taskId: "task_1",
      repositoryId: "repo_1",
      branch: "feat/one",
      notes: "ready for review",
    });
    const enqueued = await handleEnqueueIntegration(input, client);
    const parsed = EnqueueIntegrationOutputSchema.parse(enqueued);
    expect(parsed).toMatchObject({
      ok: true,
      supported: true,
      replayed: false,
      candidate: { integration_id: "integ_1", status: "queued" },
    });
    expect(calls[0]?.url).toBe("http://daemon.test/v1/integrations");

    const listed = await handleListIntegrations({ repositoryId: "repo_1" }, client);
    expect(listed).toMatchObject({ ok: true, candidates: [{ integration_id: "integ_1" }] });

    const verified = await handleVerifyIntegration(
      { integrationId: "integ_1", outcome: "ready" },
      client,
    );
    expect(verified).toMatchObject({ ok: true, candidate: { status: "ready" } });

    const resolved = await handleResolveIntegration(
      { integrationId: "integ_1", resolution: "integrated" },
      client,
    );
    expect(resolved).toMatchObject({
      ok: true,
      candidate: { status: "integrated" },
      invalidatedIds: ["integ_2"],
    });
  });

  it("rejects malformed input via schema validation", () => {
    expect(() => EnqueueIntegrationInputSchema.parse({ repositoryId: "repo_1" })).toThrow();
  });
});
