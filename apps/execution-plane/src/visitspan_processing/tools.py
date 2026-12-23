import subprocess
import time

from visitspan_processing import shutdown

PROBE_SECONDS = 60
CONVERT_SECONDS = 2 * 60 * 60


class ToolTimeout(RuntimeError):
    pass


def run_tool(command: list[str], *, timeout: float) -> subprocess.CompletedProcess[str]:
    """Run ffmpeg or ffprobe, ending it at the time limit or when the worker stops."""
    deadline = time.monotonic() + timeout
    with subprocess.Popen(
        command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    ) as process:
        try:
            while True:
                shutdown.check()
                left = deadline - time.monotonic()
                if left <= 0:
                    raise ToolTimeout(f"{command[0]} took longer than {timeout:g} seconds")
                try:
                    stdout, stderr = process.communicate(timeout=min(left, 0.5))
                except subprocess.TimeoutExpired:
                    continue
                return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
        except BaseException:
            process.kill()
            raise
