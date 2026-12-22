import { Hono } from "hono";
import { cors } from "hono/cors";
import { ExecPodError } from "@execpod/shared";
import { LIMITS, type AppDeps } from "./context.js";
import { jobRoutes } from "./routes/jobs.js";
import { publicRoutes } from "./routes/public.js";
import { clientIp } from "./routes/util.js";

export function createApp(d: AppDeps) {
  const app = new Hono();

  app.use(
    "/v1/*",
    cors({
      // Read-only GETs are open to any origin; writes only from the web app.
      origin: (origin, c) =>
        c.req.method === "GET" ? origin || "*" : origin === d.settings.webOrigin ? origin : null,
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: [
        "content-type",
        "authorization",
        "payment-signature",
        "x-execpod-signature",
        "x-execpod-timestamp",
      ],
      exposeHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"],
      maxAge: 600,
    }),
  );

  // Free endpoints: 60 req/min/IP. POST /v1/jobs has its own, stricter limits.
  app.use("/v1/*", async (c, next) => {
    const isJobPost = c.req.method === "POST" && c.req.path === "/v1/jobs";
    if (!isJobPost && c.req.method !== "OPTIONS" && c.req.path !== "/v1/health") {
      if (!(await d.limiter.hit(`free:${clientIp(c)}`, LIMITS.freePerIpPerMin, 60_000))) {
        throw new ExecPodError("RATE_LIMITED", "Rate limit exceeded (60 requests/min).");
      }
    }
    await next();
  });

  app.route("/v1", publicRoutes(d));
  app.route("/v1", jobRoutes(d));

  app.notFound((c) =>
    c.json({ error: { code: "INVALID_REQUEST", message: "Not found.", details: {} } }, 404),
  );
  app.onError((err, c) => {
    if (err instanceof ExecPodError) return c.json(err.toJSON(), err.status as 400);
    d.log.error({ err: String(err), stack: err.stack?.split("\n").slice(0, 5).join(" | ") }, "unhandled");
    return c.json({ error: { code: "INTERNAL", message: "Internal error.", details: {} } }, 500);
  });

  return app;
}
