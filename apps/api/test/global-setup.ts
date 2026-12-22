import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import type { TestProject } from "vitest/node";
import { runMigrations } from "../src/db/migrate.js";

let pg: StartedPostgreSqlContainer;
let redis: StartedTestContainer;

export async function setup(project: TestProject) {
  [pg, redis] = await Promise.all([
    new PostgreSqlContainer("postgres:16-alpine").start(),
    new GenericContainer("redis:7-alpine").withExposedPorts(6379).start(),
  ]);
  await runMigrations(pg.getConnectionUri());
  project.provide("databaseUrl", pg.getConnectionUri());
  project.provide("redisUrl", `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`);
}

export async function teardown() {
  await Promise.all([pg?.stop(), redis?.stop()]);
}

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    redisUrl: string;
  }
}
