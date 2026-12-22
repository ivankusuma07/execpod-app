-- GPU workers moved from Modal to Runpod Serverless: the column holds "<endpoint_id>:<runpod_job_id>".
ALTER TABLE "jobs" RENAME COLUMN "modal_call_id" TO "worker_call_id";
