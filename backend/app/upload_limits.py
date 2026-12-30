"""Request size limits enforced while the body is being received."""

from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import HTTPException, Request, Response, params, status
from fastapi.routing import APIRoute
from starlette.formparsers import MultiPartException, MultiPartParser

from app.config import get_settings

MULTIPART_OVERHEAD = 1024 * 1024


def format_bytes(value: int) -> str:
    if value >= 1024**3:
        return f"{value / 1024**3:.1f}".removesuffix(".0") + " GB"
    if value >= 1024**2:
        return f"{value / 1024**2:.1f}".removesuffix(".0") + " MB"
    if value >= 1024:
        return f"{value / 1024:.1f}".removesuffix(".0") + " KB"
    return f"{value} bytes"


def _too_large(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail)


class _LimitedParser(MultiPartParser):
    """Multipart parser that rejects a file part as soon as it passes its limit."""

    def __init__(self, request: Request, *, file_limit: int, file_message: str, total_limit: int, total_message: str,
                 max_files: int, payload_limit: int | None = None):
        super().__init__(request.headers, request.stream(), max_files=max_files, max_fields=10)
        self.file_limit = file_limit
        self.file_message = file_message
        self.total_limit = total_limit
        self.total_message = total_message
        self.payload_limit = payload_limit
        self.part_bytes = 0
        self.total_bytes = 0
        self.header_bytes = 0

    def on_part_begin(self) -> None:
        super().on_part_begin()
        self.part_bytes = 0
        self.header_bytes = 0

    def _count_header(self, size: int) -> None:
        self.header_bytes += size
        if self.header_bytes > 16 * 1024:
            raise MultiPartException("Multipart headers are too large.")

    def on_header_field(self, data: bytes, start: int, end: int) -> None:
        self._count_header(end - start)
        super().on_header_field(data, start, end)

    def on_header_value(self, data: bytes, start: int, end: int) -> None:
        self._count_header(end - start)
        super().on_header_value(data, start, end)

    def on_part_data(self, data: bytes, start: int, end: int) -> None:
        if self._current_part.file is not None:
            size = end - start
            self.part_bytes += size
            if self.payload_limit is not None and self._current_part.field_name == "payload":
                if self.part_bytes > self.payload_limit:
                    raise _too_large(f"Project data exceeds the {format_bytes(self.payload_limit)} limit.")
            else:
                self.total_bytes += size
                if self.part_bytes > self.file_limit:
                    raise _too_large(self.file_message)
                if self.total_bytes > self.total_limit:
                    raise _too_large(self.total_message)
        super().on_part_data(data, start, end)

    def discard(self) -> None:
        for handle in self._files_to_close_on_error:
            handle.close()


class LimitedBodyRoute(APIRoute):
    """Route that stops reading a request body as soon as it passes its limit."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()
        if self.body_field is None:
            return handler
        is_form = isinstance(self.body_field.field_info, params.Form)
        is_save_as = self.path.endswith("/save-as")
        is_analysis = self.path.endswith("/extract-midi")

        async def limited(request: Request) -> Response:
            settings = get_settings()
            parser_options: dict[str, Any] = {}
            if is_save_as:
                file_message = f"Recording exceeds the {format_bytes(settings.max_take_bytes)} storage limit."
                message = f"Recordings exceed the total {format_bytes(settings.max_save_as_bytes)} Save As limit."
                body_limit = settings.max_save_as_bytes + settings.max_json_body_bytes + MULTIPART_OVERHEAD
                parser_options = dict(
                    file_limit=settings.max_take_bytes, file_message=file_message,
                    total_limit=settings.max_save_as_bytes, total_message=message,
                    max_files=settings.max_save_as_files + 1, payload_limit=settings.max_json_body_bytes,
                )
            elif is_form:
                if is_analysis:
                    limit = settings.max_audio_upload_bytes
                    message = f"Audio file exceeds the {limit // (1024 * 1024)} MB upload limit."
                else:
                    limit = settings.max_take_bytes
                    message = f"Recording exceeds the {format_bytes(limit)} storage limit."
                body_limit = limit + 2 * MULTIPART_OVERHEAD
                parser_options = dict(file_limit=limit, file_message=message, total_limit=limit, total_message=message, max_files=1)
            else:
                body_limit = settings.max_json_body_bytes
                message = f"Request exceeds the {format_bytes(body_limit)} limit."

            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > body_limit:
                raise _too_large(message)

            received = 0
            receive = request.receive

            async def counting_receive():
                nonlocal received
                event = await receive()
                received += len(event.get("body", b""))
                if received > body_limit:
                    raise _too_large(message)
                return event

            request = Request(request.scope, counting_receive)
            content_type = request.headers.get("content-type", "").strip().lower()
            if is_form and content_type.startswith("multipart/form-data"):
                parser = _LimitedParser(request, **parser_options)
                try:
                    # FastAPI reuses an already parsed form from this attribute.
                    request._form = await parser.parse()
                except MultiPartException as exc:
                    parser.discard()
                    raise HTTPException(status.HTTP_400_BAD_REQUEST, exc.message) from exc
                except HTTPException:
                    parser.discard()
                    raise
                except Exception as exc:  # noqa: BLE001
                    parser.discard()
                    raise HTTPException(status.HTTP_400_BAD_REQUEST, "There was an error parsing the body") from exc
                try:
                    return await handler(request)
                finally:
                    parser.discard()
            return await handler(request)

        return limited
