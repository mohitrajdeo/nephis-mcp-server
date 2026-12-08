"""Linux cgroup memory snapshots and a pre-OOM recorder."""
import argparse
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from typing import Any, Dict, Optional

from .license import LicenseAuthority


def _read(path: Path, limit: int = 1024 * 1024) -> Dict[str, Any]:
    try:
        with path.open('rb') as stream:
            data = stream.read(limit + 1)
        return {'content': data[:limit].decode('utf-8', errors='replace'),
                'truncated': len(data) > limit}
    except OSError as exc:
        return {'error': str(exc)}


def capture(cgroup_path: str, output_path: str, reason: str = 'manual') -> Dict[str, Any]:
    """Capture actual kernel files; unavailable fields contain their OS error."""
    if sys.platform != 'linux':
        raise OSError('flight recorder requires Linux')
    group = Path(cgroup_path).resolve(strict=True)
    if not group.is_dir() or not (group / 'cgroup.procs').is_file():
        raise ValueError('cgroup_path must name a cgroup v2 directory')
    memory = {name: _read(group / name) for name in (
        'memory.current', 'memory.peak', 'memory.max', 'memory.events',
        'memory.stat', 'memory.pressure', 'memory.swap.current', 'cgroup.procs')}
    pids = memory['cgroup.procs'].get('content', '').split()
    processes = {}
    for pid in pids[:32]:
        if not pid.isdigit():
            continue
        proc = Path('/proc') / pid
        processes[pid] = {name: _read(proc / name) for name in ('status', 'smaps', 'smaps_rollup')}
    bundle = {'captured_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'reason': reason, 'cgroup': str(group), 'meminfo': _read(Path('/proc/meminfo')),
              'memory': memory, 'processes': processes, 'processes_truncated': len(pids) > 32}
    output = Path(output_path).absolute()
    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temp_path = tempfile.mkstemp(prefix='.flight-', dir=str(output.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(bundle, stream, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_path, output)
        dir_fd = os.open(output.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)
    return bundle


def monitor(cgroup_path: str, threshold_pct: int, output_path: str, interval: float = 0.25) -> None:
    if not 1 <= threshold_pct <= 100 or interval <= 0:
        raise ValueError('threshold and interval must be positive')
    group = Path(cgroup_path).resolve(strict=True)
    armed = True
    while True:
        current = int((group / 'memory.current').read_text().strip())
        maximum = (group / 'memory.max').read_text().strip()
        if maximum == 'max':
            raise ValueError('cgroup memory.max must be finite')
        limit = int(maximum)
        if limit <= 0:
            raise ValueError('invalid cgroup memory.max')
        percent = current * 100 / limit
        if armed and percent >= threshold_pct:
            capture(str(group), output_path, 'memory_threshold')
            armed = False
        elif percent < threshold_pct * 0.8:
            armed = True
        time.sleep(interval)


class DiagnosticsManager:
    def __init__(self, client: Any, authority: Optional[LicenseAuthority] = None):
        self._client = client
        self._authority = authority or getattr(client, 'authority', LicenseAuthority())

    def inspect(self, tombstone_file: str) -> Dict[str, Any]:
        self._authority.assert_feature('flight_recorder')
        with open(tombstone_file, encoding='utf-8') as stream:
            bundle = json.load(stream)
        return {'exit_code': 0, 'autopsy': json.dumps(bundle, indent=2), 'stderr': ''}

    def capture(self, cgroup_path: str, output_path: str) -> Dict[str, Any]:
        self._authority.assert_feature('flight_recorder')
        return capture(cgroup_path, output_path)

    def start_recorder(self, cgroup_path: str, threshold_pct: int = 80,
                       output_path: str = '/tmp/tombstone.json') -> subprocess.Popen:
        self._authority.assert_feature('flight_recorder')
        if sys.platform != 'linux':
            raise OSError('flight recorder requires Linux')
        return subprocess.Popen([sys.executable, '-m', 'ananke.diagnostics', '--cgroup', cgroup_path,
                                 '--threshold', str(threshold_pct), '--output', output_path])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cgroup', required=True)
    parser.add_argument('--threshold', type=int, default=80)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    monitor(args.cgroup, args.threshold, args.output)


if __name__ == '__main__':
    main()
