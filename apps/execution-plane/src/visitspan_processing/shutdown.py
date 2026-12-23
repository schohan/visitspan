import signal
import threading

requested = threading.Event()


class WorkerStopped(Exception):
    """The worker was asked to stop. Its job goes back to the queue."""


def install() -> None:
    """Remember a stop signal. Work stops at its next safe point."""
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: requested.set())


def check() -> None:
    if requested.is_set():
        raise WorkerStopped("Worker is stopping")
