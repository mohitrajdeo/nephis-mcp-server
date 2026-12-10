"""Interactive client for the sandbox PTY WebSocket endpoint."""
import json
import os
import re
import select
import shutil
import sys
import threading
from urllib.parse import quote, urlsplit, urlunsplit


def attach_terminal(base_url, api_key, sandbox_id):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', sandbox_id):
        raise ValueError('invalid sandbox ID')
    if not api_key or '\r' in api_key or '\n' in api_key:
        raise ValueError('an API key is required to attach')
    try:
        import websocket
    except ImportError as exc:
        raise RuntimeError('install the websocket-client package to attach') from exc
    parts = urlsplit(base_url)
    if (parts.scheme not in ('http', 'https') or not parts.netloc or parts.username
            or parts.password or parts.query or parts.fragment):
        raise ValueError('invalid API base URL')
    url = urlunsplit(('wss' if parts.scheme == 'https' else 'ws', parts.netloc,
                      parts.path.rstrip('/') + '/v1/sandboxes/' + quote(sandbox_id, safe='') + '/pty', '', ''))
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise RuntimeError('attach requires an interactive terminal')
    options = {'header': ['Authorization: Bearer ' + api_key, 'X-API-Key: ' + api_key], 'timeout': 10,
               'enable_multithread': True}
    if os.environ.get('NEPHIS_CA_BUNDLE'):
        options['sslopt'] = {'ca_certs': os.environ['NEPHIS_CA_BUNDLE']}
    ws = websocket.create_connection(url, **options)
    ws.settimeout(None)
    done = threading.Event()
    failure = []

    def receive():
        try:
            while not done.is_set():
                kind, data = ws.recv_data()
                if kind == websocket.ABNF.OPCODE_CLOSE:
                    break
                if kind in (websocket.ABNF.OPCODE_BINARY, websocket.ABNF.OPCODE_TEXT):
                    if isinstance(data, str):
                        data = data.encode('utf-8')
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
        except Exception as exc:
            if not done.is_set():
                failure.append(exc)
        finally:
            done.set()

    reader = threading.Thread(target=receive, daemon=True)
    old_settings = None
    try:
        if os.name != 'nt':
            import termios
            import tty
            old_settings = termios.tcgetattr(sys.stdin.fileno())
            tty.setraw(sys.stdin.fileno())
        reader.start()
        last_size = None
        while not done.is_set():
            size = shutil.get_terminal_size((80, 24))
            if size != last_size:
                ws.send(json.dumps({'type': 'resize', 'cols': size.columns, 'rows': size.lines}))
                last_size = size
            if os.name == 'nt':
                import msvcrt
                if not msvcrt.kbhit():
                    done.wait(0.1)
                    continue
                char = msvcrt.getwch()
                if char in ('\x00', '\xe0'):
                    code = msvcrt.getwch()
                    char = {'H': '\x1b[A', 'P': '\x1b[B', 'M': '\x1b[C', 'K': '\x1b[D',
                            'G': '\x1b[H', 'O': '\x1b[F', 'S': '\x1b[3~'}.get(code, '')
                data = char.encode('utf-8')
            else:
                ready, _, _ = select.select([sys.stdin.fileno()], [], [], 0.1)
                if not ready:
                    continue
                data = os.read(sys.stdin.fileno(), 4096)
                if not data:
                    break
            if data:
                ws.send_binary(data)
    finally:
        done.set()
        try:
            ws.close()
        except Exception:
            pass
        if old_settings is not None:
            try:
                termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, old_settings)
            except Exception:
                pass
        if reader.is_alive():
            reader.join(timeout=1)
    if failure:
        raise RuntimeError('terminal connection ended: ' + str(failure[0]))
