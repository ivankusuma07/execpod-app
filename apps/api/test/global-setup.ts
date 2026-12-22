import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, Wait, type StartedTestContainer } from "testcontainers";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../src/db/migrate.js";

let pg: StartedPostgreSqlContainer;
let redis: StartedTestContainer;
let s3: StartedTestContainer;

const S3_IDENTITY = JSON.stringify({
  identities: [
    {
      name: "test",
      credentials: [{ accessKey: "test", secretKey: "test-secret" }],
      actions: ["Read", "Write", "List", "Tagging", "Admin"],
    },
  ],
});

export async function setup(project: TestProject) {
  [pg, redis, s3] = await Promise.all([
    new PostgreSqlContainer("postgres:16-alpine").start(),
    new GenericContainer("redis:7-alpine").withExposedPorts(6379).start(),
    new GenericContainer("chrislusf/seaweedfs:4.58")
      .withCopyContentToContainer([{ content: S3_IDENTITY, target: "/etc/s3.json" }])
      .withCommand([
        "server",
        "-dir=/data",
        "-ip.bind=0.0.0.0",
        "-s3",
        "-s3.port=9000",
        "-s3.config=/etc/s3.json",
      ])
      .withExposedPorts(9000)
      .withWaitStrategy(Wait.forHttp("/", 9000).forStatusCodeMatching((c) => c === 403 || c === 200))
      .start(),
  ]);
  await runMigrations(pg.getConnectionUri());
  project.provide("databaseUrl", pg.getConnectionUri());
  project.provide("s3Endpoint", `http://${s3.getHost()}:${s3.getMappedPort(9000)}`);
  project.provide("redisUrl", `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`);
}

export async function teardown() {
  await Promise.all([pg?.stop(), redis?.stop(), s3?.stop()]);
}

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
    s3Endpoint: string;
  }
}
