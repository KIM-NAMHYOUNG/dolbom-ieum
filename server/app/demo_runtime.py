from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from threading import RLock
from typing import Any
from uuid import uuid4

from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from app.domain.changes import KOREA_TIME
from app.domain.models import SessionState
from app.settings import Settings


def seoul_today() -> date:
    return datetime.now(KOREA_TIME).date()


class DemoResetConflict(Exception):
    pass


class DemoInitializationError(Exception):
    pass


class DemoRuntime:
    """One app's active synthetic workspace; SQLite files are never deleted or reused."""

    def __init__(self, config: Settings, project_root: Path,
                 factory: Callable[[Path | None, Path | None, date], dict[str, Any]],
                 publish: Callable[[dict[str, Any]], None], *, today: Callable[[], date] | None = None):
        self.enabled = config.demo_records
        self.today = today or seoul_today
        self.factory, self.publish = factory, publish
        self.lock = RLock()
        self.inflight = 0
        self.base_paths = tuple((project_root / path).resolve() if path is not None else None
                                for path in (config.session_db_path, config.draft_db_path))
        identity = "|".join(str(path) if path else "memory" for path in self.base_paths)
        self.identity = sha256(identity.encode("utf-8")).hexdigest()[:16]
        anchor = next((path.parent for path in self.base_paths if path is not None), None)
        self.manifest_path = anchor / f"dolbom-demo-{self.identity}.json" if self.enabled and anchor else None
        self.day, self.run_id = self.today(), "initial"
        self.paths = self.base_paths
        if self.manifest_path is not None and (self.manifest_path.exists() or self.manifest_path.is_symlink()):
            self._restore_manifest()
        self.bundle = self.factory(*self.paths, self.day)
        if self.enabled and self.manifest_path is not None and not self.manifest_path.exists():
            self._save_manifest(self.day, self.run_id, self.paths)
        self.publish(self.bundle)

    def _filename(self, index: int, run_id: str) -> str:
        kind = "sessions" if index == 0 else "records"
        return f"dolbom-demo-{self.identity}-{run_id}-{kind}.db"

    def _restore_manifest(self) -> None:
        try:
            if self.manifest_path.is_symlink():
                raise ValueError("unsafe manifest path")
            with self.manifest_path.open(encoding="utf-8") as stream:
                raw = stream.read(4097)
            if len(raw) > 4096:
                raise ValueError("oversized manifest")
            payload = json.loads(raw)
            if not isinstance(payload, dict) or set(payload) != {"version", "day", "run_id", "files"}:
                raise ValueError("invalid manifest fields")
            if type(payload["version"]) is not int or payload["version"] != 1:
                raise ValueError("invalid manifest version")
            day = date.fromisoformat(payload["day"])
            run_id = payload["run_id"]
            if run_id != "initial" and (not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f]{32}", run_id)):
                raise ValueError("invalid run id")
            files = payload["files"]
            if not isinstance(files, list) or len(files) != 2:
                raise ValueError("invalid file list")
            paths = []
            for index, (base, filename) in enumerate(zip(self.base_paths, files)):
                if base is None:
                    if filename is not None:
                        raise ValueError("unexpected file path")
                    paths.append(None)
                    continue
                expected = base.name if run_id == "initial" else self._filename(index, run_id)
                if filename != expected:
                    raise ValueError("unexpected file path")
                candidate = base.parent / expected
                if candidate.is_symlink() or candidate.resolve().parent != base.parent or not candidate.is_file():
                    raise ValueError("missing or unsafe workspace file")
                paths.append(candidate)
            self.day, self.run_id, self.paths = day, run_id, tuple(paths)
        except (OSError, TypeError, ValueError, KeyError) as exc:
            raise ValueError("Demo workspace manifest is invalid; existing files were not changed") from exc

    def _save_manifest(self, day: date, run_id: str, paths) -> None:
        if self.manifest_path is None:
            return
        self.manifest_path.parent.mkdir(parents=True, exist_ok=True)
        if self.manifest_path.is_symlink():
            raise ValueError("Demo manifest cannot be a symbolic link")
        payload = {"version": 1, "day": day.isoformat(), "run_id": run_id,
                   "files": [path.name if path is not None else None for path in paths]}
        temporary = self.manifest_path.with_name(self.manifest_path.name + f".{uuid4().hex}.tmp")
        with temporary.open("x", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, self.manifest_path)

    def _has_work(self) -> bool:
        phone = self.bundle.get("call_service")
        if phone is not None and phone.has_active_calls():
            return True
        store = self.bundle["store"]
        with store.lock:
            return any(record.session.state == SessionState.IN_PROGRESS or record.extracting
                       or record.extraction == "pending" for record in store.sessions.values())

    def status(self) -> dict:
        with self.lock:
            return {"enabled": self.enabled, "day": self.day.isoformat() if self.enabled else None,
                    "reset_due": self.enabled and self.day < self.today(),
                    "run_id": self.run_id if self.enabled else None,
                    "busy": self.enabled and (self.inflight > 1 or self._has_work())}

    def _switch(self) -> None:
        day, run_id = self.today(), uuid4().hex
        paths = []
        try:
            for index, base in enumerate(self.base_paths):
                if base is None:
                    paths.append(None)
                    continue
                base.parent.mkdir(parents=True, exist_ok=True)
                candidate = base.parent / self._filename(index, run_id)
                # Exclusive creation refuses symlinks and any existing file, including old runs.
                with candidate.open("xb"):
                    pass
                paths.append(candidate)
            candidate_bundle = self.factory(*paths, day)
            self._save_manifest(day, run_id, paths)
        except Exception as exc:
            raise DemoInitializationError("새 시연 공간을 준비하지 못했어요. 기존 기록은 그대로 보관되어 있어요.") from exc
        self.bundle, self.paths, self.day, self.run_id = candidate_bundle, tuple(paths), day, run_id
        self.publish(self.bundle)

    def begin(self, *, explicit_reset: bool = False) -> None:
        with self.lock:
            if (self.enabled and not explicit_reset and self.day < self.today()
                    and self.inflight == 0 and not self._has_work()):
                self._switch()
            self.inflight += 1

    def finish(self) -> None:
        with self.lock:
            self.inflight -= 1

    def reset(self) -> dict:
        with self.lock:
            if not self.enabled:
                raise DemoResetConflict("모의 시연 모드에서만 초기화할 수 있어요.")
            if self.inflight > 1 or self._has_work():
                raise DemoResetConflict("진행 중인 안부·정리 또는 요청이 있어요. 끝난 뒤 다시 초기화해 주세요.")
            self._switch()
            return self.status()


class DemoRuntimeMiddleware:
    """Hold the workspace lease through streaming responses and BackgroundTasks."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        runtime: DemoRuntime = scope["app"].state.demo_runtime

        async def send_with_epoch(message):
            if runtime.enabled and message["type"] == "http.response.start":
                headers = [(name, value) for name, value in message.get("headers", [])
                           if name.lower() != b"x-demo-run-id"]
                # A successful reset publishes a new workspace before its response starts.
                headers.append((b"x-demo-run-id", runtime.run_id.encode("ascii")))
                message = {**message, "headers": headers}
            await send(message)

        if scope["path"] == "/api/health":
            return await self.app(scope, receive, send_with_epoch)
        try:
            await run_in_threadpool(runtime.begin, explicit_reset=scope["path"] == "/api/demo/reset")
        except DemoInitializationError as exc:
            return await JSONResponse({"detail": str(exc)}, status_code=503)(scope, receive, send_with_epoch)
        try:
            epoch = next((value.decode("latin-1") for name, value in scope.get("headers", [])
                          if name.lower() == b"x-demo-run-id"), None)
            if (runtime.enabled and scope["method"] in {"POST", "PATCH", "PUT", "DELETE"}
                    and epoch is not None and epoch != runtime.run_id):
                response = JSONResponse(
                    {"detail": "시연 데이터가 초기화됐어요. 작성 중인 내용을 확인하고 새 시연 화면을 불러와 주세요."},
                    status_code=409, headers={"Cache-Control": "no-store"},
                )
                return await response(scope, receive, send_with_epoch)
            await self.app(scope, receive, send_with_epoch)
        finally:
            runtime.finish()
