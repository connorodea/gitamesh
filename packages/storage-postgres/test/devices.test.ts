import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Device } from "@gitamesh/protocol";
import {
  createEmbeddedPostgresStorageForTests,
  PostgresStorageAdapter,
} from "../src/index.js";

const openAdapters: PostgresStorageAdapter[] = [];
function freshStorage(): PostgresStorageAdapter {
  const storage = createEmbeddedPostgresStorageForTests();
  openAdapters.push(storage);
  return storage;
}

beforeAll(() => {
  createEmbeddedPostgresStorageForTests().close();
}, 60_000);

afterEach(() => {
  while (openAdapters.length > 0) {
    openAdapters.pop()!.close();
  }
});

describe("PostgresStorageAdapter: Device mesh storage", () => {
  it("persists, updates, lists, and filters devices by capability via JSONB @>", () => {
    const storage = freshStorage();
    const now = storage.now();

    const dev1: Device = {
      device_id: "device_pg_1",
      namespace_id: "ns_pg",
      hostname: "gpu-01.mesh.local",
      display_name: "GPU Worker 01",
      capabilities: ["gpu", "cuda:12.4", "mlx"],
      status: "online",
      agent_id: "agent_1",
      last_heartbeat_at: now,
      created_at: now,
      metadata: { vram_gb: 64 },
    };
    const dev2: Device = {
      device_id: "device_pg_2",
      namespace_id: "ns_pg",
      hostname: "cpu-01.mesh.local",
      display_name: "CPU Worker 01",
      capabilities: ["cpu", "docker"],
      status: "registered",
      agent_id: "agent_2",
      last_heartbeat_at: null,
      created_at: now,
      metadata: { cores: 16 },
    };

    storage.saveDevice(dev1);
    storage.saveDevice(dev2);

    expect(storage.getDevice("device_pg_1")).toEqual(dev1);
    expect(storage.getDevice("device_missing")).toBeUndefined();
    expect(storage.listDevices().map((d) => d.device_id)).toEqual(["device_pg_1", "device_pg_2"]);

    const mlxDevices = storage.listDevicesWithCapability("mlx");
    expect(mlxDevices.map((d) => d.device_id)).toEqual(["device_pg_1"]);

    storage.saveDevice({ ...dev2, status: "online", capabilities: ["cpu", "docker", "mlx"] });
    expect(storage.listDevicesWithCapability("mlx").map((d) => d.device_id)).toEqual([
      "device_pg_1",
      "device_pg_2",
    ]);
  });
});
