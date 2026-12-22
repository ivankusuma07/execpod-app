from common import runpod_base


def _handler(monkeypatch, exit_status: str):
    def fake_execute(job, **_kwargs):
        return {"job_id": job["job_id"], "exit_status": exit_status}

    monkeypatch.setattr(runpod_base, "execute", fake_execute)
    return runpod_base.make_handler(
        "embedding", parse=lambda *_: None, ensure_loaded=lambda *_: None, work=lambda *_: None
    )


def test_infra_failure_asks_runpod_to_replace_the_worker(monkeypatch):
    out = _handler(monkeypatch, "failed_infra")({"input": {"job_id": "0x01"}})
    assert out[runpod_base.REFRESH_WORKER_KEY] is True
    assert out["exit_status"] == "failed_infra"


def test_other_outcomes_keep_the_worker(monkeypatch):
    for status in ("completed", "failed_user", "timeout"):
        out = _handler(monkeypatch, status)({"input": {"job_id": "0x01"}})
        assert runpod_base.REFRESH_WORKER_KEY not in out


def test_hub_kernels_are_off_because_workers_are_offline():
    import os

    assert runpod_base.OFFLINE_ENV["USE_HUB_KERNELS"] == "NO"
    assert os.environ["USE_HUB_KERNELS"] == "NO"
